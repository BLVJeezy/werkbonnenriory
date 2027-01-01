-- TIKKLOK-CUTOVER-2027 (7). Hoort na 0281. Additief; geen dynamische SQL, geen rechten verruimd, geen gegevens gewijzigd.
-- Vaste volgorde, ook in de databank: eerst uitsluiten, dan bestaande uren corrigeren, dan pas registraties toevoegen,
-- en een verwijzing (bv. een goedgekeurd correctieverzoek) pas na de rij waarnaar ze verwijst. De planner rekent met de
-- goedgekeurde correcties; deze controle belet dat een rij al toegevoegd wordt vóór die correctie echt uitgevoerd is.

CREATE FUNCTION public.tk_import_check_order(p_tenant uuid, p_kind text, p_category text) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE s jsonb;
BEGIN
  SELECT r.summary INTO s FROM public.tk_import_runs r
    WHERE r.tenant_id = p_tenant AND r.kind = 'dry_run' ORDER BY r.created_at DESC, r.id DESC LIMIT 1;
  IF p_kind IN ('apply', 'reconcile') AND coalesce(s->'exclusions', '[]'::jsonb) <> '[]'::jsonb THEN RAISE EXCEPTION 'TKI_FIRST_EXCLUDE'; END IF;
  IF p_kind = 'apply' AND p_category = 'tk_time_entries' AND coalesce(s->'clockUpdates', '[]'::jsonb) <> '[]'::jsonb THEN RAISE EXCEPTION 'TKI_FIRST_CORRECT'; END IF;
  IF p_kind IN ('apply', 'reconcile') AND coalesce(s->'waits', '[]'::jsonb) @> jsonb_build_array(jsonb_build_object('table', p_category)) THEN RAISE EXCEPTION 'TKI_FIRST_PARENT'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.tk_import_check_order(uuid, text, text) FROM PUBLIC, anon, authenticated;

-- Gelijk aan 0281, met de volgordecontrole op elke schrijvende stap.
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
    PERFORM public.tk_import_check_order(NEW.tenant_id, NEW.kind, NEW.category);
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

-- Gelijk aan 0268 (tijdzone uit 0270), met dezelfde controle vóór de overlapcontrole.
CREATE OR REPLACE FUNCTION public.tk_import_apply(p_actor uuid, p_category text, p_rows jsonb, p_source_hash text, p_plan_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public SET timezone = 'UTC' AS $$
DECLARE
  t uuid := public.tk_import_actor_guard(p_actor); v_run uuid := gen_random_uuid(); v_prev record; v_rows jsonb; v_expected integer; v_written integer;
BEGIN
  IF p_category IS NULL OR p_category NOT IN ('tk_time_entries','tk_employee_profiles','tk_employee_absences','tk_employee_documents','tk_employee_notes','tk_payroll_profiles','tk_payroll_runs','tk_leave_requests','tk_employee_messages','tk_employee_message_reads','tk_employment_contracts','tk_overtime_adjustments','tk_overtime_week_notes','tk_employee_hours_history','tk_calendar_events','tk_calendar_notification_reads','tk_employee_incidents','tk_time_entry_requests') THEN RAISE EXCEPTION 'TKI_CATEGORY'; END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) = 0 THEN RAISE EXCEPTION 'TKI_EMPTY'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('tk_import:' || t::text));

  -- Opnieuw insturen van hetzelfde plan schrijft niets extra.
  SELECT r.id, r.rows_written INTO v_prev FROM public.tk_import_runs r
    WHERE r.tenant_id = t AND r.kind = 'apply' AND r.plan_hash = p_plan_hash AND r.category = p_category
      AND NOT EXISTS (SELECT 1 FROM public.tk_import_runs b WHERE b.kind = 'rollback' AND b.of_run = r.id)
    ORDER BY r.created_at DESC LIMIT 1;
  IF FOUND THEN RETURN jsonb_build_object('run', v_prev.id, 'written', v_prev.rows_written, 'already', true); END IF;

  IF NOT EXISTS (SELECT 1 FROM public.tk_import_runs r WHERE r.tenant_id = t AND r.kind = 'dry_run'
      AND r.plan_hash = p_plan_hash AND r.source_hash = p_source_hash AND r.blockers = 0
      AND r.created_at >= now() - interval '12 hours') THEN
    RAISE EXCEPTION 'TKI_NO_DRY_RUN';
  END IF;

  PERFORM public.tk_import_check_order(t, 'apply', p_category);
  SELECT jsonb_agg(value || jsonb_build_object('tenant_id', t)) INTO v_rows FROM jsonb_array_elements(p_rows);
  v_expected := jsonb_array_length(v_rows);

  IF p_category = 'tk_time_entries' THEN
    IF coalesce((SELECT clock_writer FROM public.tk_clock_settings WHERE tenant_id = t), 'standalone') <> 'standalone' THEN RAISE EXCEPTION 'TKI_WRITER'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) r WHERE r->>'clock_out' IS NULL) THEN RAISE EXCEPTION 'TKI_OPEN'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) r WHERE (r->>'clock_out')::timestamptz <= (r->>'clock_in')::timestamptz) THEN RAISE EXCEPTION 'TKI_INVALID'; END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_rows) a
      JOIN public.tk_time_entries e ON e.employee_id = (a->>'employee_id')::uuid
        AND (a->>'clock_in')::timestamptz < coalesce(e.clock_out, 'infinity'::timestamptz) AND e.clock_in < (a->>'clock_out')::timestamptz
    ) OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_rows) a JOIN jsonb_array_elements(v_rows) b
        ON a->>'employee_id' = b->>'employee_id' AND a->>'id' < b->>'id'
        AND (a->>'clock_in')::timestamptz < (b->>'clock_out')::timestamptz AND (b->>'clock_in')::timestamptz < (a->>'clock_out')::timestamptz
    ) THEN RAISE EXCEPTION 'TKI_OVERLAP'; END IF;
  ELSIF p_category = 'tk_payroll_runs' THEN
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) a JOIN public.tk_payroll_runs p
        ON p.employee_id = (a->>'employee_id')::uuid AND p.period_month = (a->>'period_month')::date) THEN RAISE EXCEPTION 'TKI_PAYROLL_DUPLICATE'; END IF;
  ELSIF p_category = 'tk_employee_documents' THEN
    -- Het bestand staat in de private opslag, heeft de grootte van het document en is niet als verwijderd gemeld.
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) a WHERE NOT EXISTS (
        SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'tikklok-documents' AND o.name = a->>'storage_path'
          AND (o.metadata->>'size')::bigint = (a->>'file_size')::bigint)) THEN RAISE EXCEPTION 'TKI_FILE_MISSING'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) a WHERE 'removed' = (
        SELECT f.kind FROM public.tk_import_files f WHERE f.tenant_id = t AND f.storage_path = a->>'storage_path' ORDER BY f.created_at DESC, f.id DESC LIMIT 1)) THEN RAISE EXCEPTION 'TKI_FILE_MISSING'; END IF;
  END IF;

  INSERT INTO public.tk_import_runs (id, tenant_id, kind, category, source_hash, plan_hash, to_insert, rows_written, actor)
    VALUES (v_run, t, 'apply', p_category, p_source_hash, p_plan_hash, v_expected, v_expected, p_actor);

  IF p_category = 'tk_time_entries' THEN
    WITH ins AS (INSERT INTO public.tk_time_entries SELECT * FROM jsonb_populate_recordset(NULL::public.tk_time_entries, v_rows) RETURNING to_jsonb(tk_time_entries.*) AS j)
    INSERT INTO public.tk_import_run_rows (run_id, tenant_id, table_name, row_key, row_hash)
      SELECT v_run, t, p_category, public.tk_import_row_key(p_category, j), md5(j::text) FROM ins;
  ELSIF p_category = 'tk_employee_profiles' THEN
    WITH ins AS (INSERT INTO public.tk_employee_profiles SELECT * FROM jsonb_populate_recordset(NULL::public.tk_employee_profiles, v_rows) RETURNING to_jsonb(tk_employee_profiles.*) AS j)
    INSERT INTO public.tk_import_run_rows (run_id, tenant_id, table_name, row_key, row_hash)
      SELECT v_run, t, p_category, public.tk_import_row_key(p_category, j), md5(j::text) FROM ins;
  ELSIF p_category = 'tk_employee_absences' THEN
    WITH ins AS (INSERT INTO public.tk_employee_absences SELECT * FROM jsonb_populate_recordset(NULL::public.tk_employee_absences, v_rows) RETURNING to_jsonb(tk_employee_absences.*) AS j)
    INSERT INTO public.tk_import_run_rows (run_id, tenant_id, table_name, row_key, row_hash)
      SELECT v_run, t, p_category, public.tk_import_row_key(p_category, j), md5(j::text) FROM ins;
  ELSIF p_category = 'tk_employee_documents' THEN
    WITH ins AS (INSERT INTO public.tk_employee_documents SELECT * FROM jsonb_populate_recordset(NULL::public.tk_employee_documents, v_rows) RETURNING to_jsonb(tk_employee_documents.*) AS j)
    INSERT INTO public.tk_import_run_rows (run_id, tenant_id, table_name, row_key, row_hash)
      SELECT v_run, t, p_category, public.tk_import_row_key(p_category, j), md5(j::text) FROM ins;
  ELSIF p_category = 'tk_employee_notes' THEN
    WITH ins AS (INSERT INTO public.tk_employee_notes SELECT * FROM jsonb_populate_recordset(NULL::public.tk_employee_notes, v_rows) RETURNING to_jsonb(tk_employee_notes.*) AS j)
    INSERT INTO public.tk_import_run_rows (run_id, tenant_id, table_name, row_key, row_hash)
      SELECT v_run, t, p_category, public.tk_import_row_key(p_category, j), md5(j::text) FROM ins;
  ELSIF p_category = 'tk_payroll_profiles' THEN
    WITH ins AS (INSERT INTO public.tk_payroll_profiles SELECT * FROM jsonb_populate_recordset(NULL::public.tk_payroll_profiles, v_rows) RETURNING to_jsonb(tk_payroll_profiles.*) AS j)
    INSERT INTO public.tk_import_run_rows (run_id, tenant_id, table_name, row_key, row_hash)
      SELECT v_run, t, p_category, public.tk_import_row_key(p_category, j), md5(j::text) FROM ins;
  ELSIF p_category = 'tk_payroll_runs' THEN
    WITH ins AS (INSERT INTO public.tk_payroll_runs SELECT * FROM jsonb_populate_recordset(NULL::public.tk_payroll_runs, v_rows) RETURNING to_jsonb(tk_payroll_runs.*) AS j)
    INSERT INTO public.tk_import_run_rows (run_id, tenant_id, table_name, row_key, row_hash)
      SELECT v_run, t, p_category, public.tk_import_row_key(p_category, j), md5(j::text) FROM ins;
  ELSIF p_category = 'tk_leave_requests' THEN
    WITH ins AS (INSERT INTO public.tk_leave_requests SELECT * FROM jsonb_populate_recordset(NULL::public.tk_leave_requests, v_rows) RETURNING to_jsonb(tk_leave_requests.*) AS j)
    INSERT INTO public.tk_import_run_rows (run_id, tenant_id, table_name, row_key, row_hash)
      SELECT v_run, t, p_category, public.tk_import_row_key(p_category, j), md5(j::text) FROM ins;
  ELSIF p_category = 'tk_employee_messages' THEN
    WITH ins AS (INSERT INTO public.tk_employee_messages SELECT * FROM jsonb_populate_recordset(NULL::public.tk_employee_messages, v_rows) RETURNING to_jsonb(tk_employee_messages.*) AS j)
    INSERT INTO public.tk_import_run_rows (run_id, tenant_id, table_name, row_key, row_hash)
      SELECT v_run, t, p_category, public.tk_import_row_key(p_category, j), md5(j::text) FROM ins;
  ELSIF p_category = 'tk_employee_message_reads' THEN
    WITH ins AS (INSERT INTO public.tk_employee_message_reads SELECT * FROM jsonb_populate_recordset(NULL::public.tk_employee_message_reads, v_rows) RETURNING to_jsonb(tk_employee_message_reads.*) AS j)
    INSERT INTO public.tk_import_run_rows (run_id, tenant_id, table_name, row_key, row_hash)
      SELECT v_run, t, p_category, public.tk_import_row_key(p_category, j), md5(j::text) FROM ins;
  ELSIF p_category = 'tk_employment_contracts' THEN
    WITH ins AS (INSERT INTO public.tk_employment_contracts SELECT * FROM jsonb_populate_recordset(NULL::public.tk_employment_contracts, v_rows) RETURNING to_jsonb(tk_employment_contracts.*) AS j)
    INSERT INTO public.tk_import_run_rows (run_id, tenant_id, table_name, row_key, row_hash)
      SELECT v_run, t, p_category, public.tk_import_row_key(p_category, j), md5(j::text) FROM ins;
  ELSIF p_category = 'tk_overtime_adjustments' THEN
    WITH ins AS (INSERT INTO public.tk_overtime_adjustments SELECT * FROM jsonb_populate_recordset(NULL::public.tk_overtime_adjustments, v_rows) RETURNING to_jsonb(tk_overtime_adjustments.*) AS j)
    INSERT INTO public.tk_import_run_rows (run_id, tenant_id, table_name, row_key, row_hash)
      SELECT v_run, t, p_category, public.tk_import_row_key(p_category, j), md5(j::text) FROM ins;
  ELSIF p_category = 'tk_overtime_week_notes' THEN
    WITH ins AS (INSERT INTO public.tk_overtime_week_notes SELECT * FROM jsonb_populate_recordset(NULL::public.tk_overtime_week_notes, v_rows) RETURNING to_jsonb(tk_overtime_week_notes.*) AS j)
    INSERT INTO public.tk_import_run_rows (run_id, tenant_id, table_name, row_key, row_hash)
      SELECT v_run, t, p_category, public.tk_import_row_key(p_category, j), md5(j::text) FROM ins;
  ELSIF p_category = 'tk_employee_hours_history' THEN
    WITH ins AS (INSERT INTO public.tk_employee_hours_history SELECT * FROM jsonb_populate_recordset(NULL::public.tk_employee_hours_history, v_rows) RETURNING to_jsonb(tk_employee_hours_history.*) AS j)
    INSERT INTO public.tk_import_run_rows (run_id, tenant_id, table_name, row_key, row_hash)
      SELECT v_run, t, p_category, public.tk_import_row_key(p_category, j), md5(j::text) FROM ins;
  ELSIF p_category = 'tk_calendar_events' THEN
    WITH ins AS (INSERT INTO public.tk_calendar_events SELECT * FROM jsonb_populate_recordset(NULL::public.tk_calendar_events, v_rows) RETURNING to_jsonb(tk_calendar_events.*) AS j)
    INSERT INTO public.tk_import_run_rows (run_id, tenant_id, table_name, row_key, row_hash)
      SELECT v_run, t, p_category, public.tk_import_row_key(p_category, j), md5(j::text) FROM ins;
  ELSIF p_category = 'tk_calendar_notification_reads' THEN
    WITH ins AS (INSERT INTO public.tk_calendar_notification_reads SELECT * FROM jsonb_populate_recordset(NULL::public.tk_calendar_notification_reads, v_rows) RETURNING to_jsonb(tk_calendar_notification_reads.*) AS j)
    INSERT INTO public.tk_import_run_rows (run_id, tenant_id, table_name, row_key, row_hash)
      SELECT v_run, t, p_category, public.tk_import_row_key(p_category, j), md5(j::text) FROM ins;
  ELSIF p_category = 'tk_employee_incidents' THEN
    WITH ins AS (INSERT INTO public.tk_employee_incidents SELECT * FROM jsonb_populate_recordset(NULL::public.tk_employee_incidents, v_rows) RETURNING to_jsonb(tk_employee_incidents.*) AS j)
    INSERT INTO public.tk_import_run_rows (run_id, tenant_id, table_name, row_key, row_hash)
      SELECT v_run, t, p_category, public.tk_import_row_key(p_category, j), md5(j::text) FROM ins;
  ELSIF p_category = 'tk_time_entry_requests' THEN
    WITH ins AS (INSERT INTO public.tk_time_entry_requests SELECT * FROM jsonb_populate_recordset(NULL::public.tk_time_entry_requests, v_rows) RETURNING to_jsonb(tk_time_entry_requests.*) AS j)
    INSERT INTO public.tk_import_run_rows (run_id, tenant_id, table_name, row_key, row_hash)
      SELECT v_run, t, p_category, public.tk_import_row_key(p_category, j), md5(j::text) FROM ins;
  END IF;
  SELECT count(*) INTO v_written FROM public.tk_import_run_rows WHERE run_id = v_run;
  IF v_written <> v_expected THEN RAISE EXCEPTION 'TKI_COUNT'; END IF;
  RETURN jsonb_build_object('run', v_run, 'written', v_written, 'already', false);
END $$;
