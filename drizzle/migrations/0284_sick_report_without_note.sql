-- Ziek melden kan zonder briefje; briefje, tweede briefje en verlenging komen bij dezelfde ziekteperiode.
CREATE OR REPLACE FUNCTION public.tk_submit_leave_request(p_id uuid, p_employee uuid, p_type text, p_start date, p_end date, p_hours numeric, p_note text, p_available_minutes integer DEFAULT NULL, p_document jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e public.tk_employees%ROWTYPE; r public.tk_leave_requests%ROWTYPE; v_doc uuid; v_start date; v_contractor boolean;
  v_note text := nullif(left(btrim(coalesce(p_note, '')), 500), ''); v_sha text := p_document ->> 'sha256'; v_new boolean := false; v_extended boolean := false; v_stored boolean := false;
BEGIN
  SELECT * INTO e FROM public.tk_employees WHERE id = p_employee FOR UPDATE;
  IF NOT FOUND OR NOT e.active THEN RAISE EXCEPTION 'TKL_NOT_ACTIVE'; END IF;
  SELECT is_contractor, employment_start_date INTO v_contractor, v_start FROM public.tk_employee_profiles WHERE employee_id = p_employee;
  IF coalesce(v_contractor, false) THEN RAISE EXCEPTION 'TKL_CONTRACTOR'; END IF;
  IF p_id IS NULL OR p_type IS NULL OR p_type NOT IN ('vacation','overtime_recovery','unpaid','sick') OR (p_type <> 'sick' AND p_document IS NOT NULL) THEN RAISE EXCEPTION 'TKL_TYPE'; END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_end < p_start OR p_end - p_start > 366 THEN RAISE EXCEPTION 'TKL_DATES'; END IF;
  IF v_start IS NOT NULL AND p_start < v_start THEN RAISE EXCEPTION 'TKL_BEFORE_START'; END IF;

  SELECT * INTO r FROM public.tk_leave_requests WHERE id = p_id;
  IF FOUND THEN
    IF r.employee_id <> p_employee OR r.request_type <> p_type OR (p_type = 'sick' AND r.status = 'rejected') OR (p_type <> 'sick' AND (r.starts_on <> p_start OR r.ends_on <> p_end)) THEN RAISE EXCEPTION 'TKL_CONFLICT'; END IF;
    -- Een ziekteperiode kan intussen verlengd zijn; die vindt hieronder haar eigen dossier terug.
    IF p_type <> 'sick' THEN RETURN jsonb_build_object('id', r.id, 'status', r.status, 'stored', false); END IF;
  END IF;

  IF p_type = 'sick' THEN
    -- Eén ziekteperiode is één dossier: een briefje of een latere melding over dezelfde dagen hoort daarbij.
    SELECT q.* INTO r FROM public.tk_leave_requests q
     WHERE q.employee_id = p_employee AND q.request_type = 'sick' AND q.status <> 'rejected' AND q.starts_on <= p_start AND q.ends_on >= p_end
     ORDER BY EXISTS (SELECT 1 FROM public.tk_leave_request_documents l WHERE l.request_id = q.id AND l.file_sha256 = v_sha) DESC, (q.status = 'pending') DESC, q.created_at, q.id LIMIT 1;
    IF NOT FOUND THEN
      -- Nog niet beoordeeld en aansluitend of overlappend: dezelfde periode wordt langer. Een beoordeelde periode wijzigt nooit meer.
      SELECT q.* INTO r FROM public.tk_leave_requests q
       WHERE q.employee_id = p_employee AND q.request_type = 'sick' AND q.status = 'pending' AND q.starts_on <= p_end + 1 AND q.ends_on >= p_start - 1 ORDER BY q.created_at, q.id LIMIT 1;
      IF FOUND THEN
        IF greatest(r.ends_on, p_end) - least(r.starts_on, p_start) > 366 THEN RAISE EXCEPTION 'TKL_DATES'; END IF;
        UPDATE public.tk_leave_requests SET starts_on = least(starts_on, p_start), ends_on = greatest(ends_on, p_end) WHERE id = r.id RETURNING * INTO r;
        v_extended := true;
      ELSE
        -- Alles al als ziekte geregistreerd (bijvoorbeeld door de beheerder): een melding zonder briefje voegt niets toe.
        IF p_document IS NULL AND NOT EXISTS (SELECT 1 FROM generate_series(p_start::timestamp, p_end::timestamp, interval '1 day') g(d) WHERE NOT EXISTS (
             SELECT 1 FROM public.tk_employee_absences a WHERE a.employee_id = p_employee AND a.absence_type = 'sick' AND a.status = 'approved' AND g.d::date BETWEEN a.starts_on AND a.ends_on)) THEN
          RETURN jsonb_build_object('id', NULL, 'status', 'approved', 'stored', false, 'extended', false, 'from', p_start, 'to', p_end);
        END IF;
        INSERT INTO public.tk_leave_requests (id, employee_id, request_type, starts_on, ends_on, note, tenant_id) VALUES (p_id, p_employee, 'sick', p_start, p_end, v_note, e.tenant_id) RETURNING * INTO r;
        v_new := true;
      END IF;
    END IF;
    IF v_extended AND v_note IS NOT NULL AND position(v_note IN coalesce(r.note, '')) = 0 THEN
      UPDATE public.tk_leave_requests SET note = left(concat_ws(E'\n', note, v_note), 500) WHERE id = r.id;
    END IF;
    IF p_document IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.tk_leave_request_documents l WHERE l.request_id = r.id AND l.file_sha256 = v_sha) THEN
      INSERT INTO public.tk_employee_documents (employee_id, title, document_type, storage_path, file_name, mime_type, file_size, tenant_id)
        VALUES (p_employee, 'Ziektebriefje ' || to_char(p_start, 'DD/MM/YYYY') || ' t/m ' || to_char(p_end, 'DD/MM/YYYY'), 'sick_note', p_document ->> 'path', p_document ->> 'name', p_document ->> 'mime', (p_document ->> 'size')::bigint, e.tenant_id)
        RETURNING id INTO v_doc;
      INSERT INTO public.tk_leave_request_documents (request_id, document_id, employee_id, file_sha256, tenant_id) VALUES (r.id, v_doc, p_employee, v_sha, e.tenant_id);
      -- Het eigen briefje blijft voor de medewerker zelf te openen.
      INSERT INTO public.tk_employee_document_shares (document_id, shared_by, tenant_id) VALUES (v_doc, e.user_id, e.tenant_id);
      v_stored := true;
    END IF;
    RETURN jsonb_build_object('id', r.id, 'status', r.status, 'stored', v_stored OR (p_document IS NULL AND (v_new OR v_extended)), 'extended', v_extended, 'from', r.starts_on, 'to', r.ends_on,
      'conflicts', public.tk_leave_conflicts(p_employee, 'sick', p_start, p_end));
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
    VALUES (p_id, p_employee, p_type, p_start, p_end, CASE WHEN p_type = 'overtime_recovery' THEN p_hours END, v_note, e.tenant_id);
  RETURN jsonb_build_object('id', p_id, 'status', 'pending', 'stored', true);
END $$;

CREATE OR REPLACE FUNCTION public.tk_review_leave_request(p_id uuid, p_action text, p_note text, p_admin uuid, p_confirmed boolean DEFAULT false) RETURNS jsonb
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
          VALUES (r.employee_id, 'sick', i.a, i.b, 'approved',
            CASE WHEN EXISTS (SELECT 1 FROM public.tk_leave_request_documents l WHERE l.request_id = r.id) THEN 'Ziektebriefje ingediend door de medewerker' ELSE 'Ziekmelding door de medewerker, zonder briefje' END, r.tenant_id) RETURNING id INTO v_new;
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
