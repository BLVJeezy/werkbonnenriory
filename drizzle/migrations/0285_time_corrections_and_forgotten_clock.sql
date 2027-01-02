-- Uren verbeteren en vergeten tikken: één gecontroleerde schrijfweg met onuitwisbaar logboek.
-- Bestaande tabellen krijgen geen extra kolommen: de overdrachtscontrole neemt er een vingerafdruk van.

CREATE TABLE public.tk_time_entry_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL,
  entry_id uuid NOT NULL,
  request_id uuid,
  action text NOT NULL CHECK (action IN ('add', 'change', 'delete')),
  before_row jsonb,
  after_row jsonb,
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 3 AND 600),
  effects jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  CHECK ((action = 'add') = (before_row IS NULL)),
  CHECK ((action = 'delete') = (after_row IS NULL))
);
COMMENT ON TABLE public.tk_time_entry_changes IS 'Logboek van elke toegevoegde, verbeterde of verwijderde registratie: toestand voor en na, wie, wanneer en waarom. Alleen aanvullen. Zonder verwijzing naar de medewerker of registratie, zodat de geschiedenis blijft wanneer die verdwijnen.';
CREATE INDEX tk_time_entry_changes_employee_idx ON public.tk_time_entry_changes (employee_id, created_at DESC);
CREATE INDEX tk_time_entry_changes_tenant_idx ON public.tk_time_entry_changes (tenant_id);

-- Een aanvraag die een bestaande open registratie afsluit. Zonder rij hier is de aanvraag een volledig nieuw blok uren.
CREATE TABLE public.tk_time_entry_request_targets (
  request_id uuid PRIMARY KEY REFERENCES public.tk_time_entry_requests(id) ON DELETE CASCADE,
  entry_id uuid REFERENCES public.tk_time_entries(id) ON DELETE SET NULL,
  employee_id uuid NOT NULL REFERENCES public.tk_employees(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id)
);
CREATE INDEX tk_time_entry_request_targets_entry_idx ON public.tk_time_entry_request_targets (entry_id);
CREATE INDEX tk_time_entry_request_targets_employee_idx ON public.tk_time_entry_request_targets (employee_id);
CREATE INDEX tk_time_entry_request_targets_tenant_idx ON public.tk_time_entry_request_targets (tenant_id);

REVOKE ALL ON public.tk_time_entry_changes, public.tk_time_entry_request_targets FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.tk_time_entry_changes, public.tk_time_entry_request_targets TO authenticated, service_role;
ALTER TABLE public.tk_time_entry_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tk_time_entry_request_targets ENABLE ROW LEVEL SECURITY;
CREATE POLICY tk_admin_read ON public.tk_time_entry_changes FOR SELECT TO authenticated USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role)));
CREATE POLICY tenant_isolation ON public.tk_time_entry_changes AS RESTRICTIVE TO authenticated USING (tenant_id = (SELECT public.current_tenant_id())) WITH CHECK (tenant_id = (SELECT public.current_tenant_id()));
CREATE POLICY home_only ON public.tk_time_entry_changes AS RESTRICTIVE TO authenticated USING (tenant_id = (SELECT public.home_tenant_id())) WITH CHECK (tenant_id = (SELECT public.home_tenant_id()));
CREATE POLICY tk_admin_read ON public.tk_time_entry_request_targets FOR SELECT TO authenticated USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role)));
CREATE POLICY tenant_isolation ON public.tk_time_entry_request_targets AS RESTRICTIVE TO authenticated USING (tenant_id = (SELECT public.current_tenant_id())) WITH CHECK (tenant_id = (SELECT public.current_tenant_id()));
CREATE POLICY home_only ON public.tk_time_entry_request_targets AS RESTRICTIVE TO authenticated USING (tenant_id = (SELECT public.home_tenant_id())) WITH CHECK (tenant_id = (SELECT public.home_tenant_id()));

CREATE FUNCTION public.tk_time_entry_changes_keep() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN RAISE EXCEPTION 'TKE_HISTORY' USING ERRCODE = '42501'; END $$;
CREATE TRIGGER aa_keep BEFORE UPDATE OR DELETE ON public.tk_time_entry_changes FOR EACH ROW EXECUTE FUNCTION public.tk_time_entry_changes_keep();
CREATE TRIGGER aa_keep_all BEFORE TRUNCATE ON public.tk_time_entry_changes FOR EACH STATEMENT EXECUTE FUNCTION public.tk_time_entry_changes_keep();

CREATE FUNCTION public.tg_same_tenant_tk_time_entry_changes() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.tk_employees e WHERE e.id = NEW.employee_id AND e.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'Verwijzing naar gegevens van een ander bedrijf geweigerd' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION public.tg_same_tenant_tk_time_entry_request_targets() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- Een verwijderde registratie maakt alleen de verwijzing leeg.
  IF TG_OP = 'UPDATE' AND NEW.entry_id IS NULL AND (to_jsonb(NEW) - 'entry_id') = (to_jsonb(OLD) - 'entry_id') THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND (NEW.request_id, NEW.employee_id, NEW.tenant_id) IS DISTINCT FROM (OLD.request_id, OLD.employee_id, OLD.tenant_id)
     OR NOT EXISTS (SELECT 1 FROM public.tk_time_entry_requests r WHERE r.id = NEW.request_id AND r.employee_id = NEW.employee_id AND r.tenant_id = NEW.tenant_id)
     OR (NEW.entry_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.tk_time_entries t WHERE t.id = NEW.entry_id AND t.employee_id = NEW.employee_id AND t.tenant_id = NEW.tenant_id)) THEN
    RAISE EXCEPTION 'Verwijzing naar gegevens van een ander bedrijf of andere medewerker geweigerd' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.tk_time_entry_changes FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id();
CREATE TRIGGER ab_same_tenant BEFORE INSERT ON public.tk_time_entry_changes FOR EACH ROW EXECUTE FUNCTION public.tg_same_tenant_tk_time_entry_changes();
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.tk_time_entry_request_targets FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id();
CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON public.tk_time_entry_request_targets FOR EACH ROW EXECUTE FUNCTION public.tg_same_tenant_tk_time_entry_request_targets();

-- Tot wanneer een registratie tijd inneemt. Een open registratie telt, net als in de bestaande controle, hoogstens 12 uur als bezig.
CREATE FUNCTION public.tk_entry_until(p_in timestamptz, p_out timestamptz) RETURNS timestamptz LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT coalesce(p_out, greatest(p_in, least(now(), p_in + interval '12 hours')))
$$;

-- Alle regels voor één wijziging, zonder iets te schrijven. Voorbeeld en bewaren gebruiken exact deze controle.
CREATE FUNCTION public.tk_time_entry_check(p_actor uuid, p_action text, p_employee uuid, p_entry uuid, p_in timestamptz, p_out timestamptz, p_expect_in timestamptz, p_expect_out timestamptz) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e public.tk_employees%ROWTYPE; b public.tk_time_entries%ROWTYPE; v_effects jsonb;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('add', 'change', 'delete') THEN RAISE EXCEPTION 'TKE_ACTION'; END IF;
  SELECT * INTO e FROM public.tk_employees WHERE id = p_employee;
  -- Alleen een beheerder van het bedrijf van deze medewerker; een ander bedrijf krijgt hetzelfde antwoord als "bestaat niet".
  IF e.id IS NULL OR NOT EXISTS (SELECT 1 FROM public.user_roles u JOIN public.tenants t ON t.id = u.tenant_id AND t.status = 'open'
      WHERE u.user_id = p_actor AND u.role = 'admin' AND u.tenant_id = e.tenant_id) THEN RAISE EXCEPTION 'TKE_NOT_FOUND'; END IF;
  IF p_action <> 'add' THEN
    SELECT * INTO b FROM public.tk_time_entries WHERE id = p_entry AND employee_id = e.id AND tenant_id = e.tenant_id;
    IF b.id IS NULL THEN RAISE EXCEPTION 'TKE_NOT_FOUND'; END IF;
    IF b.clock_in IS DISTINCT FROM p_expect_in OR b.clock_out IS DISTINCT FROM p_expect_out THEN RAISE EXCEPTION 'TKE_CHANGED'; END IF;
  ELSIF p_entry IS NOT NULL THEN RAISE EXCEPTION 'TKE_ACTION';
  END IF;
  IF p_action = 'delete' THEN
    p_in := NULL; p_out := NULL;
  ELSE
    IF p_in IS NULL OR (p_action = 'add' AND p_out IS NULL) THEN RAISE EXCEPTION 'TKE_ORDER'; END IF;
    IF p_action = 'change' AND p_in = b.clock_in AND p_out IS NOT DISTINCT FROM b.clock_out THEN RAISE EXCEPTION 'TKE_SAME'; END IF;
    IF p_out <= p_in THEN RAISE EXCEPTION 'TKE_ORDER'; END IF;
    IF p_out - p_in > interval '24 hours' THEN RAISE EXCEPTION 'TKE_LONG'; END IF;
    IF greatest(p_in, p_out) > now() + interval '1 minute' THEN RAISE EXCEPTION 'TKE_FUTURE'; END IF;
    -- Een bestaande overlapping mag kleiner worden; een nieuwe of grotere wordt geweigerd.
    IF EXISTS (SELECT 1 FROM public.tk_time_entries o WHERE o.employee_id = e.id AND o.id IS DISTINCT FROM b.id
        AND greatest(interval '0', least(public.tk_entry_until(p_in, p_out), public.tk_entry_until(o.clock_in, o.clock_out)) - greatest(p_in, o.clock_in))
          > CASE WHEN b.id IS NULL THEN interval '0' ELSE greatest(interval '0', least(public.tk_entry_until(b.clock_in, b.clock_out), public.tk_entry_until(o.clock_in, o.clock_out)) - greatest(b.clock_in, o.clock_in)) END) THEN
      RAISE EXCEPTION 'TKE_OVERLAP';
    END IF;
    IF p_out IS NULL AND EXISTS (SELECT 1 FROM public.tk_time_entries o WHERE o.employee_id = e.id AND o.id <> b.id AND o.clock_out IS NULL) THEN RAISE EXCEPTION 'TK_ALREADY_IN'; END IF;
  END IF;
  -- Zelfde grens als tk_single_clock_writer: zolang de oude tikklok schrijft, kan hier alleen een open registratie afgesloten worden.
  IF e.tenant_id = public.home_tenant_id() AND coalesce((SELECT s.clock_writer FROM public.tk_clock_settings s WHERE s.tenant_id = e.tenant_id), 'standalone') <> 'integrated'
     AND NOT (p_action = 'change' AND b.clock_out IS NULL AND p_out IS NOT NULL AND p_in = b.clock_in) THEN RAISE EXCEPTION 'TK_WRITER_STANDALONE'; END IF;

  WITH span AS (
    SELECT s.i, greatest(coalesce(s.o, s.i), s.i + interval '1 microsecond') AS o FROM (VALUES (b.clock_in, b.clock_out), (p_in, p_out)) s(i, o) WHERE s.i IS NOT NULL
  ), months AS (
    SELECT DISTINCT g.m::date AS m FROM span, generate_series(date_trunc('month', span.i AT TIME ZONE 'Europe/Brussels'), (span.o - interval '1 microsecond') AT TIME ZONE 'Europe/Brussels', interval '1 month') g(m)
  ), weeks AS (SELECT DISTINCT date_trunc('week', span.i AT TIME ZONE 'Europe/Brussels')::date AS w FROM span)
  SELECT jsonb_build_object(
    'paidMonths', coalesce((SELECT jsonb_agg(to_char(r.period_month, 'YYYY-MM') ORDER BY r.period_month) FROM public.tk_payroll_runs r JOIN months ON months.m = r.period_month WHERE r.employee_id = e.id AND r.paid_at IS NOT NULL), '[]'::jsonb),
    'savedMonths', coalesce((SELECT jsonb_agg(to_char(r.period_month, 'YYYY-MM') ORDER BY r.period_month) FROM public.tk_payroll_runs r JOIN months ON months.m = r.period_month WHERE r.employee_id = e.id AND r.paid_at IS NULL), '[]'::jsonb),
    'mailedMonths', coalesce((SELECT jsonb_agg(to_char(j.report_month, 'YYYY-MM') ORDER BY j.report_month) FROM public.tk_monthly_report_jobs j JOIN months ON months.m = j.report_month WHERE j.employee_id = e.id AND j.status = 'sent'), '[]'::jsonb),
    'settledWeeks', coalesce((SELECT jsonb_agg(x.w ORDER BY x.w) FROM (SELECT DISTINCT to_char(weeks.w, 'YYYY-MM-DD') AS w FROM public.tk_overtime_adjustments a JOIN weeks ON a.source_week BETWEEN weeks.w AND weeks.w + 6 WHERE a.employee_id = e.id AND a.adjustment_type IN ('paid', 'recovered')) x), '[]'::jsonb)
  ) INTO v_effects;
  RETURN v_effects;
END $$;

-- De enige schrijfweg. Betaald loon en afboekingen blijven staan; raakt de wijziging die, dan is een bevestiging nodig.
CREATE FUNCTION public.tk_time_entry_write(p_actor uuid, p_action text, p_employee uuid, p_entry uuid, p_in timestamptz, p_out timestamptz, p_reason text, p_expect_in timestamptz, p_expect_out timestamptz, p_confirmed boolean, p_request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_effects jsonb; v_before jsonb; v_after jsonb; v_tenant uuid; v_id uuid := p_entry; v_rows integer;
BEGIN
  IF p_reason IS NULL OR char_length(btrim(p_reason)) < 3 THEN RAISE EXCEPTION 'TKE_REASON'; END IF;
  -- Zelfde volgorde van vergrendelen als het tikken zelf: eerst de medewerker.
  SELECT tenant_id INTO v_tenant FROM public.tk_employees WHERE id = p_employee FOR UPDATE;
  v_effects := public.tk_time_entry_check(p_actor, p_action, p_employee, p_entry, p_in, p_out, p_expect_in, p_expect_out);
  IF NOT coalesce(p_confirmed, false) AND jsonb_array_length(v_effects -> 'paidMonths') + jsonb_array_length(v_effects -> 'settledWeeks') > 0 THEN
    RETURN jsonb_build_object('ok', false, 'effects', v_effects);
  END IF;
  IF p_action = 'add' THEN
    INSERT INTO public.tk_time_entries AS t (employee_id, clock_in, clock_out, tenant_id) VALUES (p_employee, p_in, p_out, v_tenant) RETURNING t.id, to_jsonb(t) INTO v_id, v_after;
  ELSE
    SELECT to_jsonb(t) INTO v_before FROM public.tk_time_entries t WHERE t.id = p_entry AND t.employee_id = p_employee AND t.tenant_id = v_tenant FOR UPDATE;
    IF p_action = 'change' THEN
      UPDATE public.tk_time_entries t SET clock_in = p_in, clock_out = p_out
        WHERE t.id = p_entry AND t.employee_id = p_employee AND t.tenant_id = v_tenant AND t.clock_in = p_expect_in AND t.clock_out IS NOT DISTINCT FROM p_expect_out RETURNING to_jsonb(t) INTO v_after;
    ELSE
      DELETE FROM public.tk_time_entries t WHERE t.id = p_entry AND t.employee_id = p_employee AND t.tenant_id = v_tenant AND t.clock_in = p_expect_in AND t.clock_out IS NOT DISTINCT FROM p_expect_out;
    END IF;
  END IF;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN RAISE EXCEPTION 'TKE_CHANGED'; END IF;
  INSERT INTO public.tk_time_entry_changes (employee_id, entry_id, request_id, action, before_row, after_row, reason, effects, actor, tenant_id)
    VALUES (p_employee, v_id, p_request, p_action, v_before, v_after, left(btrim(p_reason), 600), v_effects, p_actor, v_tenant);
  RETURN jsonb_build_object('ok', true, 'id', v_id, 'effects', v_effects);
END $$;

CREATE FUNCTION public.tk_admin_time_entry(p_actor uuid, p_action text, p_employee uuid, p_entry uuid, p_in timestamptz, p_out timestamptz, p_reason text, p_expect_in timestamptz, p_expect_out timestamptz, p_confirmed boolean DEFAULT false) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT public.tk_time_entry_write(p_actor, p_action, p_employee, p_entry, p_in, p_out, p_reason, p_expect_in, p_expect_out, p_confirmed, NULL)
$$;

-- Aanvraag van de medewerker of onderaannemer zelf. Aan de registraties verandert niets tot de beheerder beslist.
CREATE FUNCTION public.tk_submit_time_entry_request(p_id uuid, p_employee uuid, p_in timestamptz, p_out timestamptz, p_note text, p_entry uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e public.tk_employees%ROWTYPE; r public.tk_time_entry_requests%ROWTYPE; v_start date; v_overlaps boolean; v_target uuid;
BEGIN
  SELECT * INTO e FROM public.tk_employees WHERE id = p_employee FOR UPDATE;
  IF e.id IS NULL OR NOT e.active THEN RAISE EXCEPTION 'TKL_NOT_ACTIVE'; END IF;
  IF p_entry IS NOT NULL THEN
    SELECT t.clock_in INTO p_in FROM public.tk_time_entries t WHERE t.id = p_entry AND t.employee_id = e.id AND t.tenant_id = e.tenant_id AND t.clock_out IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'TKE_NOT_OPEN'; END IF;
  END IF;
  IF p_id IS NULL OR p_in IS NULL OR p_out IS NULL OR p_out <= p_in THEN RAISE EXCEPTION 'TKE_ORDER'; END IF;
  IF p_out - p_in > interval '24 hours' THEN RAISE EXCEPTION 'TKE_LONG'; END IF;
  IF p_out > now() THEN RAISE EXCEPTION 'TKE_FUTURE'; END IF;
  SELECT employment_start_date INTO v_start FROM public.tk_employee_profiles WHERE employee_id = e.id;
  IF p_entry IS NULL AND (p_in AT TIME ZONE 'Europe/Brussels')::date < v_start THEN RAISE EXCEPTION 'TKL_BEFORE_START'; END IF;
  v_overlaps := EXISTS (SELECT 1 FROM public.tk_time_entries t WHERE t.employee_id = e.id AND t.id IS DISTINCT FROM p_entry AND t.clock_in < p_out AND public.tk_entry_until(t.clock_in, t.clock_out) > p_in);

  SELECT * INTO r FROM public.tk_time_entry_requests WHERE id = p_id;
  IF NOT FOUND THEN SELECT q.* INTO r FROM public.tk_time_entry_requests q WHERE q.employee_id = e.id AND q.status = 'pending' AND q.clock_in = p_in AND q.clock_out = p_out LIMIT 1; END IF;
  IF r.id IS NOT NULL THEN
    SELECT entry_id INTO v_target FROM public.tk_time_entry_request_targets WHERE request_id = r.id;
    IF r.employee_id <> e.id OR r.clock_in <> p_in OR r.clock_out <> p_out OR v_target IS DISTINCT FROM p_entry THEN RAISE EXCEPTION 'TKE_PENDING'; END IF;
    RETURN jsonb_build_object('stored', false, 'overlaps', v_overlaps);
  END IF;
  IF EXISTS (SELECT 1 FROM public.tk_time_entry_requests q WHERE q.employee_id = e.id AND q.status = 'pending' AND q.clock_in < p_out AND q.clock_out > p_in) THEN RAISE EXCEPTION 'TKE_PENDING'; END IF;
  -- Staat deze tijd al volledig geregistreerd, dan is er niets aan te vragen.
  IF EXISTS (SELECT 1 FROM public.tk_time_entries t WHERE t.employee_id = e.id AND t.clock_in <= p_in AND t.clock_out >= p_out) THEN RAISE EXCEPTION 'TKE_COVERED'; END IF;
  IF p_entry IS NOT NULL AND v_overlaps THEN RAISE EXCEPTION 'TKE_OVERLAP'; END IF;
  INSERT INTO public.tk_time_entry_requests (id, employee_id, clock_in, clock_out, note, status, tenant_id) VALUES (p_id, e.id, p_in, p_out, nullif(left(btrim(coalesce(p_note, '')), 500), ''), 'pending', e.tenant_id);
  IF p_entry IS NOT NULL THEN INSERT INTO public.tk_time_entry_request_targets (request_id, entry_id, employee_id, tenant_id) VALUES (p_id, p_entry, e.id, e.tenant_id); END IF;
  RETURN jsonb_build_object('stored', true, 'overlaps', v_overlaps);
END $$;

CREATE FUNCTION public.tk_review_time_entry_request(p_actor uuid, p_id uuid, p_action text, p_note text, p_confirmed boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.tk_time_entry_requests%ROWTYPE; x public.tk_time_entry_request_targets%ROWTYPE; v_note text := nullif(left(btrim(coalesce(p_note, '')), 500), ''); v_result jsonb; v_entry uuid;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('approve', 'reject') THEN RAISE EXCEPTION 'TKE_ACTION'; END IF;
  PERFORM 1 FROM public.tk_employees WHERE id = (SELECT q.employee_id FROM public.tk_time_entry_requests q WHERE q.id = p_id) FOR UPDATE;
  SELECT * INTO r FROM public.tk_time_entry_requests WHERE id = p_id FOR UPDATE;
  IF r.id IS NULL OR NOT EXISTS (SELECT 1 FROM public.user_roles u JOIN public.tenants t ON t.id = u.tenant_id AND t.status = 'open' WHERE u.user_id = p_actor AND u.role = 'admin' AND u.tenant_id = r.tenant_id) THEN RAISE EXCEPTION 'TKE_NOT_FOUND'; END IF;
  IF r.status <> 'pending' THEN RAISE EXCEPTION 'TKE_DONE'; END IF;
  IF p_action = 'approve' THEN
    SELECT * INTO x FROM public.tk_time_entry_request_targets WHERE request_id = r.id;
    IF x.request_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.tk_time_entries t WHERE t.id = x.entry_id AND t.clock_out IS NULL AND t.clock_in = r.clock_in) THEN RAISE EXCEPTION 'TKE_TARGET'; END IF;
    v_result := public.tk_time_entry_write(p_actor, CASE WHEN x.request_id IS NULL THEN 'add' ELSE 'change' END, r.employee_id, x.entry_id, r.clock_in, r.clock_out,
      'Aanvraag goedgekeurd' || coalesce(': ' || v_note, ''), CASE WHEN x.request_id IS NOT NULL THEN r.clock_in END, NULL, p_confirmed, r.id);
    IF NOT (v_result ->> 'ok')::boolean THEN RETURN v_result; END IF;
    v_entry := (v_result ->> 'id')::uuid;
  END IF;
  UPDATE public.tk_time_entry_requests SET status = CASE WHEN p_action = 'approve' THEN 'approved' ELSE 'rejected' END, reviewed_by = p_actor, reviewed_at = now(), review_note = v_note, approved_entry_id = v_entry WHERE id = r.id;
  RETURN jsonb_build_object('ok', true);
END $$;

-- Alleen de server roept deze aan, nadat hij de beheerder of medewerker uit de sessie heeft afgeleid. De schrijffunctie zelf is voor niemand rechtstreeks.
REVOKE ALL ON FUNCTION public.tk_time_entry_changes_keep(), public.tg_same_tenant_tk_time_entry_changes(), public.tg_same_tenant_tk_time_entry_request_targets(), public.tk_entry_until(timestamptz, timestamptz),
  public.tk_time_entry_write(uuid, text, uuid, uuid, timestamptz, timestamptz, text, timestamptz, timestamptz, boolean, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.tk_time_entry_check(uuid, text, uuid, uuid, timestamptz, timestamptz, timestamptz, timestamptz), public.tk_admin_time_entry(uuid, text, uuid, uuid, timestamptz, timestamptz, text, timestamptz, timestamptz, boolean),
  public.tk_submit_time_entry_request(uuid, uuid, timestamptz, timestamptz, text, uuid), public.tk_review_time_entry_request(uuid, uuid, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_time_entry_check(uuid, text, uuid, uuid, timestamptz, timestamptz, timestamptz, timestamptz), public.tk_admin_time_entry(uuid, text, uuid, uuid, timestamptz, timestamptz, text, timestamptz, timestamptz, boolean),
  public.tk_submit_time_entry_request(uuid, uuid, timestamptz, timestamptz, text, uuid), public.tk_review_time_entry_request(uuid, uuid, text, text, boolean) TO service_role;
