-- TIKKLOK-CUTOVER-2027 (6). Hoort na 0280. Additief.
--  1. Uren corrigeren vraagt voortaan hetzelfde als uitsluiten: geldig eindbewijs van de stilgezette bron, export hoogstens
--     12 uur en proefrun hoogstens 6 uur oud op het moment van uitvoeren, en exact de rij, bron en stand uit die proefrun.
--  2. Een betaalde loonberekening houdt haar bedragen tot de betaling uitdrukkelijk ongedaan gemaakt is.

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
    -- Een klokregistratie uitsluiten of corrigeren: hetzelfde bewijs van de stilgezette bron, op dit moment nog vers.
    IF (NEW.kind = 'exclude' OR (NEW.kind = 'reconcile' AND NEW.category = 'tk_time_entries'))
       AND NOT coalesce(d.proof_final AND d.source_confirmed AND d.source_kind = 'final' AND d.source_format = 'tikklok-cutover-export/1'
        AND d.source_manifest_hash IS NOT NULL AND d.source_frozen_at < d.source_exported_at AND d.source_exported_at <= clock_timestamp()
        AND d.source_exported_at >= clock_timestamp() - interval '12 hours' AND d.created_at >= clock_timestamp() - interval '6 hours', false) THEN RAISE EXCEPTION 'TKI_PROOF_REQUIRED'; END IF;
    NEW.of_run := d.id; NEW.target_fingerprint := d.target_fingerprint; NEW.source_manifest_hash := d.source_manifest_hash;
    NEW.source_exported_at := d.source_exported_at; NEW.source_frozen_at := d.source_frozen_at; NEW.source_format := d.source_format;
    NEW.source_kind := d.source_kind; NEW.source_commit := d.source_commit; NEW.source_confirmed := d.source_confirmed;
  END IF;
  IF NEW.kind IN ('apply', 'reconcile', 'exclude', 'rollback') THEN PERFORM set_config('tk_import.writing', 'on', true); END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.tk_import_reconcile(p_actor uuid, p_category text, p_changes jsonb, p_source_hash text, p_plan_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public SET timezone = 'UTC' AS $$
DECLARE
  t uuid := public.tk_import_actor_guard(p_actor); v_run uuid := gen_random_uuid(); c jsonb; v_set jsonb; v_before jsonb; v_after jsonb; v_cols text[]; v_count integer; d record;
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
  -- Uren: exact de correcties uit de laatste proefrun, elk met de vingerafdruk van de volledige huidige rij.
  IF p_category = 'tk_time_entries' THEN
    SELECT r.* INTO d FROM public.tk_import_runs r JOIN public.tk_import_runs w ON w.of_run = r.id WHERE w.id = v_run;
    IF jsonb_typeof(d.summary->'clockUpdates') IS DISTINCT FROM 'array' OR jsonb_array_length(d.summary->'clockUpdates') <> v_count
       OR (SELECT count(DISTINCT x->>'key') FROM jsonb_array_elements(p_changes) x) <> v_count
       OR EXISTS ((SELECT x->>'key', x->>'hash', x->'set' FROM jsonb_array_elements(p_changes) x) EXCEPT (SELECT x->>'key', x->>'hash', x->'set' FROM jsonb_array_elements(d.summary->'clockUpdates') x))
    THEN RAISE EXCEPTION 'TKI_CORRECTION_SET'; END IF;
  END IF;
  FOR c IN SELECT value FROM jsonb_array_elements(p_changes) LOOP
    v_set := c->'set';
    IF jsonb_typeof(v_set) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'TKI_EMPTY'; END IF;
    SELECT array_agg(k ORDER BY k) INTO v_cols FROM jsonb_object_keys(v_set) k;
    IF v_cols IS NULL THEN RAISE EXCEPTION 'TKI_EMPTY'; END IF;
    IF NOT (v_cols <@ public.tk_import_patchable(p_category)) THEN RAISE EXCEPTION 'TKI_COLUMN'; END IF;
    v_before := public.tk_import_read_row(p_category, t, c->>'key');
    IF v_before IS NULL THEN RAISE EXCEPTION 'TKI_NOT_FOUND'; END IF;
    IF p_category = 'tk_time_entries' AND public.tk_import_entry_hash(v_before) IS DISTINCT FROM c->>'hash' THEN RAISE EXCEPTION 'TKI_ROW_CHANGED'; END IF;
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
    IF EXISTS (SELECT 1 FROM public.tk_time_entries e JOIN public.tk_import_run_rows rr ON rr.run_id = v_run AND rr.row_key = e.id::text WHERE e.clock_out > d.source_frozen_at) THEN RAISE EXCEPTION 'TKI_NOT_HISTORICAL'; END IF;
    IF EXISTS (SELECT 1 FROM public.tk_time_entries e JOIN public.tk_import_run_rows rr ON rr.run_id = v_run AND rr.row_key = e.id::text
      JOIN public.tk_time_entries o ON o.employee_id = e.employee_id AND o.id <> e.id AND e.clock_in < coalesce(o.clock_out, 'infinity'::timestamptz) AND o.clock_in < e.clock_out) THEN RAISE EXCEPTION 'TKI_OVERLAP'; END IF;
  END IF;
  RETURN jsonb_build_object('run', v_run, 'written', v_count, 'already', false);
END $$;

-- Betaald blijft betaald: herrekenen kan de bedragen niet stil vervangen. De overname zelf controleert dit apart (TKI_PAID).
CREATE FUNCTION public.tk_keep_paid_payroll() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE c_free text[] := ARRAY['paid_at','paid_by','updated_at'];
BEGIN
  IF OLD.paid_at IS NOT NULL AND coalesce(current_setting('tk_import.writing', true), '') <> 'on'
     AND (to_jsonb(NEW) - c_free) IS DISTINCT FROM (to_jsonb(OLD) - c_free) THEN RAISE EXCEPTION 'TK_PAYROLL_PAID'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.tk_keep_paid_payroll() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER tk_keep_paid_payroll BEFORE UPDATE ON public.tk_payroll_runs FOR EACH ROW EXECUTE FUNCTION public.tk_keep_paid_payroll();
