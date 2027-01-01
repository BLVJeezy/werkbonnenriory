-- TIKKLOK-CUTOVER-2027 (5). Hoort na 0267-0270. Additief; geen dynamische SQL, geen uitgeschakelde triggers.
--  1. Een foutieve historische registratie die alleen hier staat: per rij beoordeeld uitsluiten. De volledige originele
--     rij gaat naar het onveranderlijke logboek (tk_import_run_rows) en telt niet meer mee. Terugdraaien zet ze exact terug.
--  2. Een beoordeelde tijdcorrectie uit de bron bewaart voortaan de volledige vorige rij en haar exacte basis.
--  3. Elke schrijvende stap verwijst naar de proefrun, de export en de stand waarop ze steunt.
--  4. Een auteur uit de oude tikklok kan alleen leeg, de eigen login of een bevestigde beheerder van dit bedrijf worden.
--  5. Een betaalde loonberekening is herkenbaar aan paid_at; de eerdere controle keek alleen naar status.

ALTER TABLE public.tk_import_runs DROP CONSTRAINT tk_import_runs_kind_check;
ALTER TABLE public.tk_import_runs ADD CONSTRAINT tk_import_runs_kind_check CHECK (kind IN ('dry_run','apply','reconcile','exclude','rollback','activate'));
ALTER TABLE public.tk_import_run_rows DROP CONSTRAINT tk_import_run_rows_op_check;
ALTER TABLE public.tk_import_run_rows ADD CONSTRAINT tk_import_run_rows_op_check CHECK (op IN ('insert','update','exclude'));
ALTER TABLE public.tk_import_run_rows ADD COLUMN reason text;
ALTER TABLE public.tk_import_run_rows ADD COLUMN detail jsonb;
ALTER TABLE public.tk_import_run_rows ADD CONSTRAINT tk_import_run_rows_exclude_check
  CHECK (op <> 'exclude' OR (reason IS NOT NULL AND length(btrim(reason)) BETWEEN 10 AND 500 AND before_values IS NOT NULL AND detail IS NOT NULL));
REVOKE UPDATE, DELETE, TRUNCATE ON public.tk_import_runs, public.tk_import_run_rows FROM service_role;

-- De vingerafdruk van een volledige registratie, gelijk voor scherm, proefrun en uitvoering.
CREATE FUNCTION public.tk_import_entry_hash(p jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public AS $$ SELECT encode(sha256(convert_to(p::text, 'UTF8')), 'hex') $$;
REVOKE ALL ON FUNCTION public.tk_import_entry_hash(jsonb) FROM PUBLIC, anon, authenticated;

-- Betaalde loonberekeningen van de maanden die een registratie raakt: alleen om vast te leggen, nooit om te herrekenen.
CREATE FUNCTION public.tk_import_paid_basis(p_tenant uuid, p_row jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public SET timezone = 'UTC' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'period_month', p.period_month, 'paid_at', p.paid_at, 'hash', public.tk_import_entry_hash(to_jsonb(p))) ORDER BY p.period_month, p.id), '[]'::jsonb)
  FROM public.tk_payroll_runs p
  WHERE p.tenant_id = p_tenant AND p.employee_id = (p_row->>'employee_id')::uuid AND (p.paid_at IS NOT NULL OR p.status = 'paid')
    AND p.period_month BETWEEN date_trunc('month', (p_row->>'clock_in')::timestamptz AT TIME ZONE 'Europe/Brussels')::date
      AND date_trunc('month', coalesce((p_row->>'clock_out')::timestamptz, (p_row->>'clock_in')::timestamptz) AT TIME ZONE 'Europe/Brussels')::date
$$;
REVOKE ALL ON FUNCTION public.tk_import_paid_basis(uuid, jsonb) FROM PUBLIC, anon, authenticated;

-- Per registratie: vingerafdruk en of de maand al betaald is. Alleen voor de server, alleen het eigen bedrijf.
CREATE FUNCTION public.tk_import_entry_hashes(p_actor uuid, p_ids uuid[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public SET timezone = 'UTC' AS $$
DECLARE t uuid := public.tk_import_actor_guard(p_actor);
BEGIN
  RETURN coalesce((SELECT jsonb_object_agg(x.id, jsonb_build_object('hash', public.tk_import_entry_hash(to_jsonb(x)), 'paid', jsonb_array_length(public.tk_import_paid_basis(t, to_jsonb(x))) > 0))
    FROM public.tk_time_entries x WHERE x.tenant_id = t AND x.id = ANY (p_ids)), '{}'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.tk_import_entry_hashes(uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_import_entry_hashes(uuid, uuid[]) TO service_role;

-- Beheerders van het eigen bedrijf met een bevestigd e-mailadres. De algemene platformbeheerder hoort daar niet bij.
CREATE FUNCTION public.tk_import_verified_admins(p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid := public.tk_import_actor_guard(p_actor);
BEGIN
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id', u.id, 'email', lower(u.email)) ORDER BY lower(u.email))
    FROM public.user_roles r JOIN auth.users u ON u.id = r.user_id
    WHERE r.tenant_id = t AND r.role::text = 'admin' AND u.email IS NOT NULL AND u.email_confirmed_at IS NOT NULL
      AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until <= now())
      AND NOT EXISTS (SELECT 1 FROM public.platform_admins p WHERE p.user_id = u.id AND NOT p.company_login)), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.tk_import_verified_admins(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_import_verified_admins(uuid) TO service_role;

-- Elke gekozen auteur: leeg, de handelende beheerder zelf, of een bevestigde beheerder met het bevestigde e-mailadres.
CREATE FUNCTION public.tk_import_check_authors(p_actor uuid, p_authors jsonb) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_authors IS NULL THEN RETURN; END IF;
  IF jsonb_typeof(p_authors) <> 'array' OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_authors) a
    WHERE coalesce(a->>'source', '') = '' OR (a->>'target' IS NOT NULL AND a->>'target' <> p_actor::text AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(public.tk_import_verified_admins(p_actor)) v
      WHERE v->>'id' = a->>'target' AND v->>'email' = lower(btrim(coalesce(a->>'email', '')))))) THEN RAISE EXCEPTION 'TKI_AUTHOR'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.tk_import_check_authors(uuid, jsonb) FROM PUBLIC, anon, authenticated;

-- Elke schrijvende stap: alleen op de stand van de laatste proefrun, en met die basis in het logboek.
CREATE OR REPLACE FUNCTION public.tk_import_run_bound() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d record;
BEGIN
  IF NEW.kind = 'dry_run' THEN PERFORM public.tk_import_check_authors(NEW.actor, NEW.summary->'authors'); END IF;
  IF NEW.kind IN ('apply', 'reconcile', 'exclude') THEN
    SELECT r.* INTO d FROM public.tk_import_runs r
      WHERE r.tenant_id = NEW.tenant_id AND r.kind = 'dry_run' ORDER BY r.created_at DESC, r.id DESC LIMIT 1;
    IF NOT FOUND OR d.plan_hash <> NEW.plan_hash OR d.source_hash <> NEW.source_hash OR d.blockers <> 0 THEN RAISE EXCEPTION 'TKI_NO_DRY_RUN'; END IF;
    IF d.target_fingerprint IS DISTINCT FROM public.tk_import_fingerprint_of(NEW.tenant_id) THEN RAISE EXCEPTION 'TKI_TARGET_CHANGED'; END IF;
    PERFORM public.tk_import_check_authors(d.actor, d.summary->'authors');
    IF NEW.kind = 'reconcile' AND NEW.category = 'tk_time_entries' AND d.source_format IS DISTINCT FROM 'tikklok-cutover-export/1' THEN RAISE EXCEPTION 'TKI_VERIFIED_EXPORT'; END IF;
    IF NEW.kind = 'exclude' AND NOT coalesce(d.proof_final AND d.source_exported_at <= clock_timestamp() AND d.source_exported_at >= clock_timestamp() - interval '12 hours'
        AND d.created_at >= clock_timestamp() - interval '6 hours', false) THEN RAISE EXCEPTION 'TKI_PROOF_REQUIRED'; END IF;
    NEW.of_run := d.id; NEW.target_fingerprint := d.target_fingerprint; NEW.source_manifest_hash := d.source_manifest_hash;
    NEW.source_exported_at := d.source_exported_at; NEW.source_frozen_at := d.source_frozen_at; NEW.source_format := d.source_format;
    NEW.source_kind := d.source_kind; NEW.source_commit := d.source_commit; NEW.source_confirmed := d.source_confirmed;
  END IF;
  IF NEW.kind IN ('apply', 'reconcile', 'exclude', 'rollback') THEN PERFORM set_config('tk_import.writing', 'on', true); END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.tk_import_run_bound() FROM PUBLIC, anon, authenticated;

-- Uitsluiten: p_rows = [{id, hash, reason}], exact zoals vastgelegd in de laatste proefrun met een geldig eindbewijs.
CREATE FUNCTION public.tk_import_exclude(p_actor uuid, p_rows jsonb, p_source_hash text, p_plan_hash text, p_confirmation text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public SET timezone = 'UTC' SET lock_timeout = '15s' AS $$
DECLARE t uuid := public.tk_import_actor_guard(p_actor); v_run uuid := gen_random_uuid(); v_count integer; d record; c jsonb; e record; v_raw jsonb; v_done integer := 0;
BEGIN
  IF p_confirmation IS DISTINCT FROM 'REGISTRATIES UITSLUITEN' THEN RAISE EXCEPTION 'TKI_EXCLUDE_CONFIRM'; END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) = 0 THEN RAISE EXCEPTION 'TKI_EMPTY'; END IF;
  v_count := jsonb_array_length(p_rows);
  IF v_count > 20 OR (SELECT count(DISTINCT x->>'id') FROM jsonb_array_elements(p_rows) x) <> v_count THEN RAISE EXCEPTION 'TKI_EXCLUDE_SET'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('tk_import:' || t::text));
  LOCK TABLE public.tk_clock_settings, public.tk_employees, public.tk_company_settings, public.tk_payroll_settings, public.tk_calendar_settings, public.tk_time_entries, public.tk_employee_profiles, public.tk_employee_absences, public.tk_employee_documents, public.tk_employee_notes, public.tk_payroll_profiles, public.tk_payroll_runs, public.tk_leave_requests, public.tk_employee_messages, public.tk_employee_message_reads, public.tk_employment_contracts, public.tk_overtime_adjustments, public.tk_overtime_week_notes, public.tk_employee_hours_history, public.tk_calendar_events, public.tk_calendar_notification_reads, public.tk_employee_incidents, public.tk_time_entry_requests IN SHARE ROW EXCLUSIVE MODE;
  IF coalesce((SELECT clock_writer FROM public.tk_clock_settings WHERE tenant_id = t), 'standalone') <> 'standalone' THEN RAISE EXCEPTION 'TKI_WRITER'; END IF;
  INSERT INTO public.tk_import_runs (id, tenant_id, kind, category, source_hash, plan_hash, to_insert, rows_written, actor)
    VALUES (v_run, t, 'exclude', 'tk_time_entries', p_source_hash, p_plan_hash, 0, v_count, p_actor);
  SELECT r.* INTO d FROM public.tk_import_runs r JOIN public.tk_import_runs w ON w.of_run = r.id WHERE w.id = v_run;
  IF jsonb_typeof(d.summary->'exclusions') IS DISTINCT FROM 'array' OR jsonb_typeof(d.summary->'sourceEntryIds') IS DISTINCT FROM 'array'
     OR EXISTS ((SELECT x->>'id', x->>'hash', x->>'reason' FROM jsonb_array_elements(p_rows) x) EXCEPT (SELECT x->>'id', x->>'hash', x->>'reason' FROM jsonb_array_elements(d.summary->'exclusions') x))
     OR jsonb_array_length(d.summary->'exclusions') <> v_count THEN RAISE EXCEPTION 'TKI_EXCLUDE_SET'; END IF;
  FOR c IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    IF length(btrim(coalesce(c->>'reason', ''))) NOT BETWEEN 10 AND 500 THEN RAISE EXCEPTION 'TKI_REASON'; END IF;
    IF d.summary->'sourceEntryIds' ? (c->>'id') THEN RAISE EXCEPTION 'TKI_IN_SOURCE'; END IF;
    SELECT x.id, x.employee_id, x.clock_in, x.clock_out INTO e FROM public.tk_time_entries x WHERE x.id = (c->>'id')::uuid AND x.tenant_id = t;
    IF NOT FOUND THEN RAISE EXCEPTION 'TKI_NOT_FOUND'; END IF;
    v_raw := public.tk_import_read_row('tk_time_entries', t, e.id::text);
    IF public.tk_import_entry_hash(v_raw) IS DISTINCT FROM c->>'hash' THEN RAISE EXCEPTION 'TKI_ROW_CHANGED'; END IF;
    IF EXISTS (SELECT 1 FROM public.tk_time_entries o WHERE o.employee_id = e.employee_id AND o.clock_out IS NULL) THEN RAISE EXCEPTION 'TKI_OPEN'; END IF;
    IF e.clock_out > d.source_frozen_at THEN RAISE EXCEPTION 'TKI_NOT_HISTORICAL'; END IF;
    IF EXISTS (SELECT 1 FROM public.tk_time_entry_requests q WHERE q.approved_entry_id = e.id) THEN RAISE EXCEPTION 'TKI_LINKED'; END IF;
    INSERT INTO public.tk_import_run_rows (run_id, tenant_id, table_name, row_key, row_hash, op, before_values, reason, detail)
      VALUES (v_run, t, 'tk_time_entries', e.id::text, c->>'hash', 'exclude', v_raw, btrim(c->>'reason'),
        jsonb_build_object('dry_run', d.id, 'approved_by', p_actor, 'paid_payroll', public.tk_import_paid_basis(t, v_raw)));
    DELETE FROM public.tk_time_entries x WHERE x.id = e.id AND x.tenant_id = t AND public.tk_import_entry_hash(to_jsonb(x)) = c->>'hash';
    IF NOT FOUND THEN RAISE EXCEPTION 'TKI_ROW_CHANGED'; END IF;
    v_done := v_done + 1;
  END LOOP;
  IF v_done <> v_count THEN RAISE EXCEPTION 'TKI_COUNT'; END IF;
  RETURN jsonb_build_object('run', v_run, 'written', v_done, 'already', false);
END $$;
REVOKE ALL ON FUNCTION public.tk_import_exclude(uuid, jsonb, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_import_exclude(uuid, jsonb, text, text, text) TO service_role;

-- Beoordeelde aanpassingen: gelijk aan 0270, met volledige vorige klokrij + basis en de juiste controle op betaald loon.
CREATE OR REPLACE FUNCTION public.tk_import_reconcile(p_actor uuid, p_category text, p_changes jsonb, p_source_hash text, p_plan_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public SET timezone = 'UTC' AS $$
DECLARE
  t uuid := public.tk_import_actor_guard(p_actor); v_run uuid := gen_random_uuid(); c jsonb; v_set jsonb; v_before jsonb; v_after jsonb; v_cols text[]; v_count integer;
  c_signature text[] := ARRAY['body','params','employer_signed_name','employer_signed_at','employer_signature_image','employee_signed_name','employee_signed_at','employee_signature_image'];
BEGIN
  IF p_category IS NULL OR NOT (p_category = ANY (public.tk_import_tables())) THEN RAISE EXCEPTION 'TKI_CATEGORY'; END IF;
  IF jsonb_typeof(p_changes) IS DISTINCT FROM 'array' OR jsonb_array_length(p_changes) = 0 THEN RAISE EXCEPTION 'TKI_EMPTY'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('tk_import:' || t::text));
  IF p_category = 'tk_time_entries' AND coalesce((SELECT clock_writer FROM public.tk_clock_settings WHERE tenant_id = t), 'standalone') <> 'standalone' THEN RAISE EXCEPTION 'TKI_WRITER'; END IF;
  LOCK TABLE public.tk_employees, public.tk_company_settings, public.tk_payroll_settings, public.tk_calendar_settings, public.tk_time_entries, public.tk_employee_profiles, public.tk_employee_absences, public.tk_employee_documents, public.tk_employee_notes, public.tk_payroll_profiles, public.tk_payroll_runs, public.tk_leave_requests, public.tk_employee_messages, public.tk_employee_message_reads, public.tk_employment_contracts, public.tk_overtime_adjustments, public.tk_overtime_week_notes, public.tk_employee_hours_history, public.tk_calendar_events, public.tk_calendar_notification_reads, public.tk_employee_incidents, public.tk_time_entry_requests IN SHARE ROW EXCLUSIVE MODE;
  v_count := jsonb_array_length(p_changes);
  INSERT INTO public.tk_import_runs (id, tenant_id, kind, category, source_hash, plan_hash, to_insert, rows_written, actor)
    VALUES (v_run, t, 'reconcile', p_category, p_source_hash, p_plan_hash, v_count, v_count, p_actor);
  FOR c IN SELECT value FROM jsonb_array_elements(p_changes) LOOP
    v_set := c->'set';
    IF jsonb_typeof(v_set) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'TKI_EMPTY'; END IF;
    SELECT array_agg(k ORDER BY k) INTO v_cols FROM jsonb_object_keys(v_set) k;
    IF v_cols IS NULL THEN RAISE EXCEPTION 'TKI_EMPTY'; END IF;
    IF NOT (v_cols <@ public.tk_import_patchable(p_category)) THEN RAISE EXCEPTION 'TKI_COLUMN'; END IF;
    v_before := public.tk_import_read_row(p_category, t, c->>'key');
    IF v_before IS NULL THEN RAISE EXCEPTION 'TKI_NOT_FOUND'; END IF;
    IF p_category = 'tk_employment_contracts' AND (v_before->>'employer_signed_at' IS NOT NULL OR v_before->>'employee_signed_at' IS NOT NULL)
       AND v_cols && c_signature THEN RAISE EXCEPTION 'TKI_SIGNED'; END IF;
    IF p_category = 'tk_payroll_runs' AND (v_before->>'paid_at' IS NOT NULL OR v_before->>'status' = 'paid') THEN RAISE EXCEPTION 'TKI_PAID'; END IF;
    v_after := public.tk_import_patch_row(p_category, t, c->>'key', v_set, NULL);
    IF v_after IS NULL THEN RAISE EXCEPTION 'TKI_COUNT'; END IF;
    INSERT INTO public.tk_import_run_rows (run_id, tenant_id, table_name, row_key, row_hash, op, before_values, detail)
      VALUES (v_run, t, p_category, c->>'key', md5(v_after::text), 'update', -- Een klokregistratie: de volledige vorige rij en haar basis. Andere onderdelen: alleen de gewijzigde velden.
        CASE WHEN p_category = 'tk_time_entries' THEN v_before ELSE (SELECT jsonb_object_agg(k, v_before->k) FROM unnest(v_cols || CASE WHEN v_before ? 'updated_at' THEN ARRAY['updated_at'] ELSE '{}'::text[] END) k) END,
        CASE WHEN p_category = 'tk_time_entries' THEN jsonb_build_object('set', v_set, 'before_hash', public.tk_import_entry_hash(v_before), 'after', v_after, 'approved_by', p_actor,
          'paid_payroll', public.tk_import_paid_basis(t, v_before), 'linked_requests', (SELECT coalesce(jsonb_agg(q.id ORDER BY q.id), '[]'::jsonb) FROM public.tk_time_entry_requests q WHERE q.approved_entry_id::text = c->>'key')) END);
  END LOOP;
  IF p_category = 'tk_time_entries' THEN
    IF EXISTS (SELECT 1 FROM public.tk_time_entries e JOIN public.tk_import_run_rows rr ON rr.run_id = v_run AND rr.row_key = e.id::text WHERE e.clock_out IS NULL) THEN RAISE EXCEPTION 'TKI_OPEN'; END IF;
    IF EXISTS (SELECT 1 FROM public.tk_time_entries e JOIN public.tk_import_run_rows rr ON rr.run_id = v_run AND rr.row_key = e.id::text WHERE e.clock_out <= e.clock_in) THEN RAISE EXCEPTION 'TKI_INVALID'; END IF;
    IF EXISTS (SELECT 1 FROM public.tk_time_entries e JOIN public.tk_import_run_rows rr ON rr.run_id = v_run AND rr.row_key = e.id::text
      JOIN public.tk_time_entries o ON o.employee_id = e.employee_id AND o.id <> e.id AND e.clock_in < coalesce(o.clock_out, 'infinity'::timestamptz) AND o.clock_in < e.clock_out) THEN RAISE EXCEPTION 'TKI_OVERLAP'; END IF;
  END IF;
  RETURN jsonb_build_object('run', v_run, 'written', v_count, 'already', false);
END $$;

-- Terugdraaien: gelijk aan 0270, met een exacte terugplaatsing van uitgesloten registraties.
CREATE OR REPLACE FUNCTION public.tk_import_rollback(p_run uuid, p_confirmation text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public SET timezone = 'UTC' AS $$
DECLARE t uuid := public.tk_import_guard(); v_run record; v_done integer := 0; v_new uuid; rr record;
BEGIN
  IF p_confirmation IS DISTINCT FROM 'OVERNAME TERUGDRAAIEN' THEN RAISE EXCEPTION 'TKI_CONFIRM_REQUIRED'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('tk_import:' || t::text));
  SELECT r.id, r.kind, r.category, r.rows_written, r.created_at, r.source_hash, r.plan_hash INTO v_run FROM public.tk_import_runs r WHERE r.id = p_run AND r.tenant_id = t AND r.kind IN ('apply', 'reconcile', 'exclude');
  IF NOT FOUND THEN RAISE EXCEPTION 'TKI_NOT_FOUND'; END IF;
  SELECT id INTO v_new FROM public.tk_import_runs WHERE kind = 'rollback' AND of_run = p_run;
  IF FOUND THEN RETURN jsonb_build_object('run', v_new, 'deleted', v_run.rows_written, 'already', true); END IF;
  IF EXISTS (SELECT 1 FROM public.tk_import_runs a WHERE a.tenant_id = t AND a.kind IN ('apply', 'reconcile', 'exclude') AND a.created_at > v_run.created_at
      AND NOT EXISTS (SELECT 1 FROM public.tk_import_runs b WHERE b.kind = 'rollback' AND b.of_run = a.id)) THEN RAISE EXCEPTION 'TKI_ORDER'; END IF;
  IF v_run.category = 'tk_time_entries'
     AND coalesce((SELECT clock_writer FROM public.tk_clock_settings WHERE tenant_id = t), 'standalone') <> 'standalone' THEN RAISE EXCEPTION 'TKI_WRITER'; END IF;
  IF NOT (v_run.category = ANY (public.tk_import_tables())) THEN RAISE EXCEPTION 'TKI_CATEGORY'; END IF;
  INSERT INTO public.tk_import_runs (tenant_id, kind, category, source_hash, plan_hash, rows_written, of_run, actor)
    VALUES (t, 'rollback', v_run.category, v_run.source_hash, v_run.plan_hash, v_run.rows_written, p_run, auth.uid()) RETURNING id INTO v_new;
  IF v_run.kind = 'apply' THEN
    v_done := public.tk_import_delete_rows(v_run.category, t, p_run);
  ELSIF v_run.kind = 'exclude' THEN
    -- De originele rij komt exact terug, alleen als ze nog ontbreekt en niets intussen overlapt.
    FOR rr IN SELECT row_key, row_hash, before_values FROM public.tk_import_run_rows WHERE run_id = p_run AND op = 'exclude' LOOP
      IF public.tk_import_entry_hash(rr.before_values) <> rr.row_hash OR EXISTS (SELECT 1 FROM public.tk_time_entries x WHERE x.id::text = rr.row_key) THEN RAISE EXCEPTION 'TKI_CHANGED'; END IF;
      IF EXISTS (SELECT 1 FROM public.tk_time_entries x WHERE x.employee_id = (rr.before_values->>'employee_id')::uuid
        AND x.clock_in < (rr.before_values->>'clock_out')::timestamptz AND (rr.before_values->>'clock_in')::timestamptz < coalesce(x.clock_out, 'infinity'::timestamptz)
        AND NOT EXISTS (SELECT 1 FROM public.tk_import_run_rows o WHERE o.run_id = p_run AND o.row_key = x.id::text)) THEN RAISE EXCEPTION 'TKI_OVERLAP'; END IF;
      INSERT INTO public.tk_time_entries SELECT * FROM jsonb_populate_record(NULL::public.tk_time_entries, rr.before_values);
      IF public.tk_import_entry_hash(public.tk_import_read_row('tk_time_entries', t, rr.row_key)) IS DISTINCT FROM rr.row_hash THEN RAISE EXCEPTION 'TKI_CHANGED'; END IF;
      v_done := v_done + 1;
    END LOOP;
  ELSE
    FOR rr IN SELECT row_key, row_hash, before_values FROM public.tk_import_run_rows WHERE run_id = p_run LOOP
      IF public.tk_import_patch_row(v_run.category, t, rr.row_key, rr.before_values, rr.row_hash) IS NOT NULL THEN v_done := v_done + 1; END IF;
    END LOOP;
  END IF;
  IF v_done <> v_run.rows_written THEN RAISE EXCEPTION 'TKI_CHANGED'; END IF;
  RETURN jsonb_build_object('run', v_new, 'deleted', v_done, 'already', false);
END $$;

CREATE OR REPLACE FUNCTION public.tk_import_state() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid := public.tk_import_guard();
BEGIN
  RETURN coalesce((SELECT jsonb_agg(x ORDER BY x->>'created_at' DESC) FROM (
    SELECT jsonb_build_object('id', r.id, 'kind', r.kind, 'category', r.category, 'plan_hash', r.plan_hash, 'source_hash', r.source_hash,
      'to_insert', r.to_insert, 'held', r.held, 'blockers', r.blockers, 'rows_written', r.rows_written, 'created_at', r.created_at,
      'source_exported_at', r.source_exported_at, 'source_frozen_at', r.source_frozen_at, 'of_run', r.of_run,
      'source_format', r.source_format, 'source_kind', r.source_kind, 'proof_final', r.proof_final,
      -- Het archief van uitgesloten registraties: alleen nummers, tijden en reden.
      'excluded', CASE WHEN r.kind = 'exclude' THEN (SELECT jsonb_agg(jsonb_build_object('id', a.row_key, 'employee', a.before_values->>'employee_id', 'clock_in', a.before_values->>'clock_in',
        'clock_out', a.before_values->>'clock_out', 'reason', a.reason, 'hash', a.row_hash) ORDER BY a.before_values->>'clock_in') FROM public.tk_import_run_rows a WHERE a.run_id = r.id) END,
      'rolled_back', EXISTS (SELECT 1 FROM public.tk_import_runs b WHERE b.kind = 'rollback' AND b.of_run = r.id)) AS x
    FROM public.tk_import_runs r WHERE r.tenant_id = t ORDER BY r.created_at DESC LIMIT 60) s), '[]'::jsonb);
END $$;
