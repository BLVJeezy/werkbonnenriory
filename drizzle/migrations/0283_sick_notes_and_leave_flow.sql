CREATE TABLE public.tk_leave_request_documents (
  request_id uuid NOT NULL REFERENCES public.tk_leave_requests(id),
  document_id uuid NOT NULL REFERENCES public.tk_employee_documents(id),
  employee_id uuid NOT NULL REFERENCES public.tk_employees(id) ON DELETE CASCADE,
  file_sha256 text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  PRIMARY KEY (request_id, document_id),
  UNIQUE (document_id)
);
COMMENT ON TABLE public.tk_leave_request_documents IS 'Ziektebriefjes bij een aanvraag (tk_leave_requests.request_type = sick). Het bestand zelf staat in tk_employee_documents en in de private bucket.';
CREATE INDEX tk_leave_request_documents_employee_idx ON public.tk_leave_request_documents (employee_id, file_sha256);
CREATE INDEX tk_leave_request_documents_tenant_idx ON public.tk_leave_request_documents (tenant_id);
REVOKE ALL ON public.tk_leave_request_documents FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.tk_leave_request_documents TO authenticated;
GRANT ALL ON public.tk_leave_request_documents TO service_role;
ALTER TABLE public.tk_leave_request_documents ENABLE ROW LEVEL SECURITY;
CREATE POLICY tk_admin_read ON public.tk_leave_request_documents FOR SELECT TO authenticated USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role)));
CREATE POLICY tenant_isolation ON public.tk_leave_request_documents AS RESTRICTIVE TO authenticated
  USING (tenant_id = (SELECT public.current_tenant_id())) WITH CHECK (tenant_id = (SELECT public.current_tenant_id()));
CREATE POLICY home_only ON public.tk_leave_request_documents AS RESTRICTIVE TO authenticated
  USING (tenant_id = (SELECT public.home_tenant_id())) WITH CHECK (tenant_id = (SELECT public.home_tenant_id()));

CREATE FUNCTION public.tg_same_tenant_tk_leave_request_documents() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.tk_leave_requests r JOIN public.tk_employee_documents d ON d.id = NEW.document_id
                  WHERE r.id = NEW.request_id AND r.tenant_id = NEW.tenant_id AND d.tenant_id = NEW.tenant_id
                    AND r.employee_id = NEW.employee_id AND d.employee_id = NEW.employee_id) THEN
    RAISE EXCEPTION 'Verwijzing naar gegevens van een ander bedrijf of andere medewerker geweigerd' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.tg_same_tenant_tk_leave_request_documents() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.tk_leave_request_documents FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id();
CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON public.tk_leave_request_documents FOR EACH ROW EXECUTE FUNCTION public.tg_same_tenant_tk_leave_request_documents();

-- Wat een periode raakt: dagen met registraties (Belgische kalenderdag), al betaalde loonmaanden en andere goedgekeurde afwezigheid.
CREATE FUNCTION public.tk_leave_conflicts(p_employee uuid, p_type text, p_start date, p_end date) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'workedDays', coalesce((SELECT jsonb_agg(to_char(g.d, 'YYYY-MM-DD') ORDER BY g.d) FROM generate_series(p_start::timestamp, p_end::timestamp, interval '1 day') g(d)
      WHERE EXISTS (SELECT 1 FROM public.tk_time_entries t WHERE t.employee_id = p_employee
        AND t.clock_in < ((g.d + interval '1 day') AT TIME ZONE 'Europe/Brussels')
        AND coalesce(t.clock_out, greatest(now(), t.clock_in)) > (g.d AT TIME ZONE 'Europe/Brussels'))), '[]'::jsonb),
    'paidMonths', coalesce((SELECT jsonb_agg(to_char(r.period_month, 'YYYY-MM') ORDER BY r.period_month) FROM public.tk_payroll_runs r
      WHERE r.employee_id = p_employee AND r.paid_at IS NOT NULL AND r.period_month <= p_end AND (r.period_month + interval '1 month')::date > p_start), '[]'::jsonb),
    'absences', coalesce((SELECT jsonb_agg(jsonb_build_object('type', a.absence_type, 'from', a.starts_on, 'to', a.ends_on) ORDER BY a.starts_on) FROM public.tk_employee_absences a
      WHERE a.employee_id = p_employee AND a.status = 'approved' AND a.starts_on <= p_end AND a.ends_on >= p_start AND NOT (p_type = 'sick' AND a.absence_type = 'sick')), '[]'::jsonb))
$$;

CREATE FUNCTION public.tk_submit_leave_request(p_id uuid, p_employee uuid, p_type text, p_start date, p_end date, p_hours numeric, p_note text, p_available_minutes integer DEFAULT NULL, p_document jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e public.tk_employees%ROWTYPE; r public.tk_leave_requests%ROWTYPE; v_doc uuid; v_start date; v_contractor boolean;
BEGIN
  SELECT * INTO e FROM public.tk_employees WHERE id = p_employee FOR UPDATE;
  IF NOT FOUND OR NOT e.active THEN RAISE EXCEPTION 'TKL_NOT_ACTIVE'; END IF;
  SELECT is_contractor, employment_start_date INTO v_contractor, v_start FROM public.tk_employee_profiles WHERE employee_id = p_employee;
  IF coalesce(v_contractor, false) THEN RAISE EXCEPTION 'TKL_CONTRACTOR'; END IF;
  IF p_id IS NULL OR p_type IS NULL OR p_type NOT IN ('vacation','overtime_recovery','unpaid','sick') OR (p_type = 'sick') <> (p_document IS NOT NULL) THEN RAISE EXCEPTION 'TKL_TYPE'; END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_end < p_start OR p_end - p_start > 366 THEN RAISE EXCEPTION 'TKL_DATES'; END IF;
  IF v_start IS NOT NULL AND p_start < v_start THEN RAISE EXCEPTION 'TKL_BEFORE_START'; END IF;

  SELECT * INTO r FROM public.tk_leave_requests WHERE id = p_id;
  IF FOUND THEN
    IF r.employee_id <> p_employee OR r.request_type <> p_type OR r.starts_on <> p_start OR r.ends_on <> p_end THEN RAISE EXCEPTION 'TKL_CONFLICT'; END IF;
    RETURN jsonb_build_object('id', r.id, 'status', r.status, 'stored', false);
  END IF;

  IF p_type = 'sick' THEN
    SELECT q.* INTO r FROM public.tk_leave_requests q JOIN public.tk_leave_request_documents l ON l.request_id = q.id
     WHERE q.employee_id = p_employee AND q.request_type = 'sick' AND q.starts_on = p_start AND q.ends_on = p_end AND q.status <> 'rejected' AND l.file_sha256 = p_document ->> 'sha256' LIMIT 1;
    IF FOUND THEN RETURN jsonb_build_object('id', r.id, 'status', r.status, 'stored', false); END IF;
    -- Een nieuw bestand voor dezelfde, nog niet beoordeelde periode hoort bij dezelfde aanvraag.
    SELECT * INTO r FROM public.tk_leave_requests WHERE employee_id = p_employee AND request_type = 'sick' AND starts_on = p_start AND ends_on = p_end AND status = 'pending' ORDER BY created_at LIMIT 1;
    IF NOT FOUND THEN
      INSERT INTO public.tk_leave_requests (id, employee_id, request_type, starts_on, ends_on, tenant_id) VALUES (p_id, p_employee, 'sick', p_start, p_end, e.tenant_id) RETURNING * INTO r;
    END IF;
    INSERT INTO public.tk_employee_documents (employee_id, title, document_type, storage_path, file_name, mime_type, file_size, tenant_id)
      VALUES (p_employee, 'Ziektebriefje ' || to_char(p_start, 'DD/MM/YYYY') || ' t/m ' || to_char(p_end, 'DD/MM/YYYY'), 'sick_note', p_document ->> 'path', p_document ->> 'name', p_document ->> 'mime', (p_document ->> 'size')::bigint, e.tenant_id)
      RETURNING id INTO v_doc;
    INSERT INTO public.tk_leave_request_documents (request_id, document_id, employee_id, file_sha256, tenant_id) VALUES (r.id, v_doc, p_employee, p_document ->> 'sha256', e.tenant_id);
    RETURN jsonb_build_object('id', r.id, 'status', r.status, 'stored', true, 'conflicts', public.tk_leave_conflicts(p_employee, 'sick', p_start, p_end));
  END IF;

  IF EXISTS (SELECT 1 FROM public.tk_leave_requests q WHERE q.employee_id = p_employee AND q.status = 'pending' AND q.starts_on <= p_end AND q.ends_on >= p_start)
     OR EXISTS (SELECT 1 FROM public.tk_employee_absences a WHERE a.employee_id = p_employee AND a.status IN ('approved','planned') AND a.starts_on <= p_end AND a.ends_on >= p_start) THEN
    RAISE EXCEPTION 'TKL_OVERLAP';
  END IF;
  IF p_type = 'overtime_recovery' THEN
    IF p_hours IS NULL OR p_hours <= 0 OR p_hours > 200 THEN RAISE EXCEPTION 'TKL_HOURS'; END IF;
    IF p_available_minutes IS NULL OR round(60 * (p_hours + coalesce((SELECT sum(q.hours) FROM public.tk_leave_requests q WHERE q.employee_id = p_employee AND q.status = 'pending' AND q.request_type = 'overtime_recovery'), 0))) > p_available_minutes THEN RAISE EXCEPTION 'TKL_BALANCE'; END IF;
  END IF;
  INSERT INTO public.tk_leave_requests (id, employee_id, request_type, starts_on, ends_on, hours, note, tenant_id)
    VALUES (p_id, p_employee, p_type, p_start, p_end, CASE WHEN p_type = 'overtime_recovery' THEN p_hours END, nullif(left(btrim(coalesce(p_note, '')), 500), ''), e.tenant_id);
  RETURN jsonb_build_object('id', p_id, 'status', 'pending', 'stored', true);
END $$;

CREATE FUNCTION public.tk_review_leave_request(p_id uuid, p_action text, p_note text, p_admin uuid, p_confirmed boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.tk_leave_requests%ROWTYPE; e public.tk_employees%ROWTYPE; v_conflicts jsonb; v_absence uuid; v_new uuid; i record;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('approve','reject') THEN RAISE EXCEPTION 'TKL_ACTION'; END IF;
  SELECT x.* INTO e FROM public.tk_employees x WHERE x.id = (SELECT q.employee_id FROM public.tk_leave_requests q WHERE q.id = p_id) FOR UPDATE;
  SELECT * INTO r FROM public.tk_leave_requests WHERE id = p_id FOR UPDATE;
  IF r.id IS NULL OR e.id IS NULL OR NOT EXISTS (SELECT 1 FROM public.user_roles u WHERE u.user_id = p_admin AND u.role = 'admin' AND u.tenant_id = r.tenant_id) THEN RAISE EXCEPTION 'TKL_NOT_FOUND'; END IF;
  IF e.user_id = p_admin THEN RAISE EXCEPTION 'TKL_SELF'; END IF;
  IF r.status <> 'pending' THEN RAISE EXCEPTION 'TKL_DONE'; END IF;
  IF p_action = 'approve' THEN
    v_conflicts := public.tk_leave_conflicts(r.employee_id, r.request_type, r.starts_on, r.ends_on);
    IF NOT coalesce(p_confirmed, false) AND (jsonb_array_length(v_conflicts -> 'workedDays') + jsonb_array_length(v_conflicts -> 'paidMonths') + jsonb_array_length(v_conflicts -> 'absences')) > 0 THEN
      RETURN jsonb_build_object('ok', false, 'conflicts', v_conflicts);
    END IF;
    IF r.request_type = 'sick' THEN
      -- Alleen dagen die nog niet als ziekte geregistreerd zijn; een verlenging telt zo nooit dubbel.
      FOR i IN SELECT min(x.d) AS a, max(x.d) AS b FROM (
          SELECT g.d::date AS d, g.d::date - (row_number() OVER (ORDER BY g.d))::int AS grp FROM generate_series(r.starts_on::timestamp, r.ends_on::timestamp, interval '1 day') g(d)
           WHERE NOT EXISTS (SELECT 1 FROM public.tk_employee_absences a WHERE a.employee_id = r.employee_id AND a.absence_type = 'sick' AND a.status = 'approved' AND g.d::date BETWEEN a.starts_on AND a.ends_on)) x
        GROUP BY x.grp ORDER BY 1 LOOP
        INSERT INTO public.tk_employee_absences (employee_id, absence_type, starts_on, ends_on, status, notes, tenant_id)
          VALUES (r.employee_id, 'sick', i.a, i.b, 'approved', 'Ziektebriefje ingediend door de medewerker', r.tenant_id) RETURNING id INTO v_new;
        v_absence := coalesce(v_absence, v_new);
      END LOOP;
      IF v_absence IS NULL THEN
        SELECT a.id INTO v_absence FROM public.tk_employee_absences a WHERE a.employee_id = r.employee_id AND a.absence_type = 'sick' AND a.status = 'approved' AND a.starts_on <= r.ends_on AND a.ends_on >= r.starts_on ORDER BY a.starts_on LIMIT 1;
      END IF;
    ELSE
      INSERT INTO public.tk_employee_absences (employee_id, absence_type, starts_on, ends_on, status, notes, tenant_id)
        VALUES (r.employee_id, CASE WHEN r.request_type = 'unpaid' THEN 'unpaid' ELSE 'vacation' END, r.starts_on, r.ends_on, 'approved',
          concat_ws(' — ', CASE WHEN r.request_type = 'overtime_recovery' THEN 'Recuperatie overuren (' || trim_scale(coalesce(r.hours, 0))::text || ' u)' ELSE 'Aangevraagd via tikklok' END, r.note), r.tenant_id) RETURNING id INTO v_absence;
    END IF;
  END IF;
  UPDATE public.tk_leave_requests SET status = CASE WHEN p_action = 'approve' THEN 'approved' ELSE 'rejected' END, reviewed_by = p_admin, reviewed_at = now(),
    review_note = nullif(left(btrim(coalesce(p_note, '')), 500), ''), absence_id = v_absence WHERE id = r.id;
  RETURN jsonb_build_object('ok', true);
END $$;

-- Alleen de server roept deze aan, nadat hij de medewerker of beheerder uit de sessie heeft afgeleid.
REVOKE ALL ON FUNCTION public.tk_leave_conflicts(uuid, text, date, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.tk_submit_leave_request(uuid, uuid, text, date, date, numeric, text, integer, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.tk_review_leave_request(uuid, text, text, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_leave_conflicts(uuid, text, date, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.tk_submit_leave_request(uuid, uuid, text, date, date, numeric, text, integer, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.tk_review_leave_request(uuid, text, text, uuid, boolean) TO service_role;