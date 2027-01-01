-- TIKKLOK-CUTOVER-2027 (2/2) · draft "Tikklok volledige veilige overstap 01-01-2027".
-- Additief bovenop 0242. Raakt uitsluitend tk_import_* en tk_cutover_preflight.
-- REBASE-LABEL: hoort onmiddellijk na 0242 van deze draft; deelt geen objecten met de bankdraft (#18) of met
-- de migraties van Time Keeper Pro. Bij samenvoegen op de finale hoofdversie beide samen hernummeren.
-- Wat verandert:
--  1. Een proefrun vastleggen en een onderdeel overnemen kan alleen nog via de server (service_role), die de
--     export eerst zelf controleert. De handelende beheerder wordt uitdrukkelijk meegegeven en hier opnieuw
--     gecontroleerd. Een aangemelde gebruiker kan deze functies niet meer rechtstreeks aanroepen.
--  2. Het stilzettijdstip komt uit de gecontroleerde export, nooit uit een ingetypt veld. "proof_final"
--     wordt hier zelf berekend en is een voorwaarde voor de overschakeling.
--  3. Logboek van private bestanden die via de overname klaargezet of weer verwijderd zijn.
-- De vingerafdruk van de export bewijst alleen dat het bestand ongewijzigd is, niet wie het gemaakt heeft.

ALTER TABLE public.tk_import_runs
  ADD COLUMN source_manifest_hash text,
  ADD COLUMN source_format text,
  ADD COLUMN source_kind text,
  ADD COLUMN source_commit text,
  ADD COLUMN source_confirmed boolean NOT NULL DEFAULT false,
  ADD COLUMN proof_final boolean NOT NULL DEFAULT false;

CREATE TABLE public.tk_import_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid,
  kind text NOT NULL CHECK (kind IN ('staged','removed')),
  run_id uuid NOT NULL REFERENCES public.tk_import_runs(id),
  document_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  storage_path text NOT NULL CHECK (storage_path <> ''),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  byte_size bigint NOT NULL CHECK (byte_size > 0),
  actor uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX tk_import_files_path_idx ON public.tk_import_files(tenant_id, storage_path, created_at DESC);
CREATE INDEX tk_import_files_run_idx ON public.tk_import_files(run_id);
REVOKE ALL ON public.tk_import_files FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.tk_import_files TO service_role;
ALTER TABLE public.tk_import_files ENABLE ROW LEVEL SECURITY;
-- Geen toelatende regel: lezen en schrijven kan alleen via de functies hieronder.
CREATE POLICY tenant_isolation ON public.tk_import_files AS RESTRICTIVE FOR ALL TO authenticated
  USING (tenant_id = (SELECT public.current_tenant_id())) WITH CHECK (tenant_id = (SELECT public.current_tenant_id()));
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.tk_import_files FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('tk_import_runs', 'run_id');
CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON public.tk_import_files FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('tk_import_runs', 'run_id');
CREATE TRIGGER tk_import_files_append_only BEFORE UPDATE OR DELETE ON public.tk_import_files FOR EACH ROW EXECUTE FUNCTION public.tk_clock_events_append_only();

-- De server geeft de handelende gebruiker mee; die moet beheerder van het eerste bedrijf zijn.
CREATE FUNCTION public.tk_import_actor_guard(p_actor uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid := public.home_tenant_id();
BEGIN
  IF p_actor IS NULL OR t IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.user_roles r JOIN public.tenants x ON x.id = r.tenant_id AND x.status = 'open'
     WHERE r.user_id = p_actor AND r.role::text = 'admin' AND r.tenant_id = t) THEN
    RAISE EXCEPTION 'Alleen de beheerder' USING ERRCODE = '42501';
  END IF;
  RETURN t;
END $$;
REVOKE ALL ON FUNCTION public.tk_import_actor_guard(uuid) FROM PUBLIC, anon, authenticated;

DROP FUNCTION public.tk_import_record_dry_run(text, text, timestamptz, timestamptz, integer, integer, integer, jsonb);
CREATE FUNCTION public.tk_import_record_dry_run(
  p_actor uuid, p_source_hash text, p_plan_hash text, p_to_insert integer, p_held integer, p_blockers integer, p_summary jsonb, p_proof jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  t uuid := public.tk_import_actor_guard(p_actor); v uuid;
  v_format text := p_proof->>'format'; v_kind text := p_proof->>'kind'; v_commit text := p_proof->>'source_commit';
  v_manifest text := p_proof->>'manifest_hash'; v_exported timestamptz; v_frozen timestamptz; v_confirmed boolean; v_final boolean;
BEGIN
  IF coalesce(p_source_hash, '') !~ '^[0-9a-f]{64}$' OR coalesce(p_plan_hash, '') !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'TKI_HASH'; END IF;
  IF v_format IS NULL OR v_format NOT IN ('tikklok-cutover-export/1', 'legacy') THEN RAISE EXCEPTION 'TKI_FORMAT'; END IF;
  IF v_format = 'tikklok-cutover-export/1' AND coalesce(v_manifest, '') !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'TKI_HASH'; END IF;
  v_exported := nullif(p_proof->>'exported_at', '')::timestamptz;
  -- Een oud of los exportformaat heeft nooit een stilzettijdstip: het is hoogstens een oefening.
  v_frozen := CASE WHEN v_format = 'tikklok-cutover-export/1' THEN nullif(p_proof->>'frozen_at', '')::timestamptz END;
  v_confirmed := coalesce((p_proof->>'source_confirmed')::boolean, false);
  v_final := v_format = 'tikklok-cutover-export/1'
    AND v_kind = 'final'
    AND coalesce((p_proof->>'complete')::boolean, false)
    AND coalesce((p_proof->>'source_blockers')::integer, 1) = 0
    AND coalesce((p_proof->>'missing_files')::integer, 1) = 0
    AND coalesce((p_proof->>'integrity_blockers')::integer, 1) = 0
    AND coalesce(v_commit, '') ~ '^[0-9a-f]{40}$' AND v_commit !~ '^0+$'
    AND v_frozen IS NOT NULL AND v_exported IS NOT NULL
    AND v_exported > v_frozen AND v_exported <= now() AND v_exported >= now() - interval '12 hours'
    AND v_confirmed;
  INSERT INTO public.tk_import_runs (tenant_id, kind, source_hash, plan_hash, source_exported_at, source_frozen_at, to_insert, held, blockers, summary, actor,
      source_manifest_hash, source_format, source_kind, source_commit, source_confirmed, proof_final)
    VALUES (t, 'dry_run', p_source_hash, p_plan_hash, v_exported, v_frozen, greatest(coalesce(p_to_insert, 0), 0), greatest(coalesce(p_held, 0), 0), greatest(coalesce(p_blockers, 0), 0), coalesce(p_summary, '{}'::jsonb), p_actor,
      CASE WHEN v_format = 'tikklok-cutover-export/1' THEN v_manifest END, v_format, v_kind, v_commit, v_confirmed AND v_format = 'tikklok-cutover-export/1', v_final)
    RETURNING id INTO v;
  RETURN jsonb_build_object('run', v, 'proof_final', v_final);
END $$;
REVOKE ALL ON FUNCTION public.tk_import_record_dry_run(uuid, text, text, integer, integer, integer, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_import_record_dry_run(uuid, text, text, integer, integer, integer, jsonb, jsonb) TO service_role;

-- Een onderdeel overnemen: alles of niets. Alleen via de server, met een proefrun van hetzelfde plan zonder blokkering.
DROP FUNCTION public.tk_import_apply(text, jsonb, text, text);
CREATE FUNCTION public.tk_import_apply(p_actor uuid, p_category text, p_rows jsonb, p_source_hash text, p_plan_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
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
REVOKE ALL ON FUNCTION public.tk_import_apply(uuid, text, jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_import_apply(uuid, text, jsonb, text, text) TO service_role;

-- Een privaat bestand klaarzetten: alleen een document uit een recente, gecontroleerde export, met exact pad, grootte en vingerafdruk.
CREATE FUNCTION public.tk_import_file_staged(p_actor uuid, p_run uuid, p_document uuid, p_path text, p_sha256 text, p_size bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid := public.tk_import_actor_guard(p_actor); v_doc jsonb; v_last text; v uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('tk_import:' || t::text));
  SELECT d INTO v_doc FROM public.tk_import_runs r, jsonb_array_elements(coalesce(r.summary->'documents', '[]'::jsonb)) d
    WHERE r.id = p_run AND r.tenant_id = t AND r.kind = 'dry_run' AND r.source_format = 'tikklok-cutover-export/1'
      AND r.created_at >= now() - interval '12 hours'
      AND d->>'id' = p_document::text AND d->>'path' = p_path AND d->>'sha256' = p_sha256 AND (d->>'size')::bigint = p_size
    LIMIT 1;
  IF v_doc IS NULL THEN RAISE EXCEPTION 'TKI_FILE_NOT_IN_EXPORT'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tk_employees e WHERE e.id = (v_doc->>'employee_id')::uuid AND e.tenant_id = t) THEN RAISE EXCEPTION 'TKI_FILE_EMPLOYEE'; END IF;
  SELECT f.kind INTO v_last FROM public.tk_import_files f WHERE f.tenant_id = t AND f.storage_path = p_path ORDER BY f.created_at DESC, f.id DESC LIMIT 1;
  IF v_last = 'staged' THEN RETURN jsonb_build_object('already', true); END IF;
  INSERT INTO public.tk_import_files (tenant_id, kind, run_id, document_id, employee_id, storage_path, sha256, byte_size, actor)
    VALUES (t, 'staged', p_run, p_document, (v_doc->>'employee_id')::uuid, p_path, p_sha256, p_size, p_actor) RETURNING id INTO v;
  RETURN jsonb_build_object('already', false, 'id', v);
END $$;
REVOKE ALL ON FUNCTION public.tk_import_file_staged(uuid, uuid, uuid, text, text, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_import_file_staged(uuid, uuid, uuid, text, text, bigint) TO service_role;

-- Een klaargezet bestand weer weghalen: alleen wat via de overname is klaargezet en waar geen enkel document naar verwijst.
CREATE FUNCTION public.tk_import_file_removed(p_actor uuid, p_path text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid := public.tk_import_actor_guard(p_actor); v_last record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('tk_import:' || t::text));
  SELECT f.kind, f.run_id, f.document_id, f.employee_id, f.sha256, f.byte_size INTO v_last FROM public.tk_import_files f
    WHERE f.tenant_id = t AND f.storage_path = p_path ORDER BY f.created_at DESC, f.id DESC LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'TKI_FILE_NOT_STAGED'; END IF;
  IF EXISTS (SELECT 1 FROM public.tk_employee_documents d WHERE d.storage_path = p_path) THEN RAISE EXCEPTION 'TKI_FILE_REFERENCED'; END IF;
  IF v_last.kind = 'removed' THEN RETURN jsonb_build_object('already', true); END IF;
  INSERT INTO public.tk_import_files (tenant_id, kind, run_id, document_id, employee_id, storage_path, sha256, byte_size, actor)
    VALUES (t, 'removed', v_last.run_id, v_last.document_id, v_last.employee_id, p_path, v_last.sha256, v_last.byte_size, p_actor);
  RETURN jsonb_build_object('already', false);
END $$;
REVOKE ALL ON FUNCTION public.tk_import_file_removed(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_import_file_removed(uuid, text) TO service_role;

-- Stand van de klaargezette bestanden, voor de beheerder.
CREATE FUNCTION public.tk_import_file_state() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid := public.tk_import_guard();
BEGIN
  RETURN coalesce((SELECT jsonb_agg(x ORDER BY x->>'path') FROM (
    SELECT DISTINCT ON (f.storage_path) jsonb_build_object('path', f.storage_path, 'document_id', f.document_id, 'kind', f.kind, 'byte_size', f.byte_size, 'at', f.created_at,
      'referenced', EXISTS (SELECT 1 FROM public.tk_employee_documents d WHERE d.storage_path = f.storage_path),
      'present', EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'tikklok-documents' AND o.name = f.storage_path)) AS x
    FROM public.tk_import_files f WHERE f.tenant_id = t ORDER BY f.storage_path, f.created_at DESC, f.id DESC) s), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.tk_import_file_state() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_import_file_state() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.tk_import_state() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid := public.tk_import_guard();
BEGIN
  RETURN coalesce((SELECT jsonb_agg(x ORDER BY x->>'created_at' DESC) FROM (
    SELECT jsonb_build_object('id', r.id, 'kind', r.kind, 'category', r.category, 'plan_hash', r.plan_hash, 'source_hash', r.source_hash,
      'to_insert', r.to_insert, 'held', r.held, 'blockers', r.blockers, 'rows_written', r.rows_written, 'created_at', r.created_at,
      'source_exported_at', r.source_exported_at, 'source_frozen_at', r.source_frozen_at, 'of_run', r.of_run,
      'source_format', r.source_format, 'source_kind', r.source_kind, 'proof_final', r.proof_final,
      'rolled_back', EXISTS (SELECT 1 FROM public.tk_import_runs b WHERE b.kind = 'rollback' AND b.of_run = r.id)) AS x
    FROM public.tk_import_runs r WHERE r.tenant_id = t ORDER BY r.created_at DESC LIMIT 60) s), '[]'::jsonb);
END $$;

-- Controle voor de overschakeling: het bewijs dat de oude tikklok stilstaat komt uit de gecontroleerde finale export.
CREATE OR REPLACE FUNCTION public.tk_cutover_preflight() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  t uuid := public.tk_import_guard(); v_writer text; v_open integer; v_multi integer; v_overlaps integer; v_undecided integer; v_allowed integer; v_active integer; v_logins integer;
  d record; v_has boolean; v_fresh boolean := false; v_frozen boolean := false; v_clean boolean := false; v_ready boolean;
BEGIN
  SELECT coalesce((SELECT clock_writer FROM public.tk_clock_settings WHERE tenant_id = t), 'standalone') INTO v_writer;
  SELECT count(*) INTO v_open FROM public.tk_time_entries WHERE tenant_id = t AND clock_out IS NULL;
  SELECT count(*) INTO v_multi FROM (SELECT employee_id FROM public.tk_time_entries WHERE tenant_id = t AND clock_out IS NULL GROUP BY employee_id HAVING count(*) > 1) m;
  SELECT count(*) INTO v_overlaps FROM public.tk_time_entries a JOIN public.tk_time_entries b
    ON a.tenant_id = t AND b.tenant_id = t AND a.employee_id = b.employee_id AND a.id < b.id
    AND a.clock_in < coalesce(b.clock_out, 'infinity'::timestamptz) AND b.clock_in < coalesce(a.clock_out, 'infinity'::timestamptz);
  SELECT count(*) INTO v_undecided FROM public.tk_employees e WHERE e.tenant_id = t AND e.active
    AND NOT EXISTS (SELECT 1 FROM public.tk_employee_clock_access a WHERE a.employee_id = e.id)
    AND EXISTS (SELECT 1 FROM public.tk_time_entries x WHERE x.employee_id = e.id AND x.clock_in >= now() - interval '90 days');
  SELECT count(*), count(*) FILTER (WHERE e.user_id IS NOT NULL), count(*) FILTER (WHERE public.tk_clock_allowed(e.id))
    INTO v_active, v_logins, v_allowed FROM public.tk_employees e WHERE e.tenant_id = t AND e.active;
  SELECT r.id, r.created_at, r.to_insert, r.held, r.blockers, r.source_exported_at, r.source_frozen_at, r.proof_final, r.source_format, r.source_kind, r.source_commit, r.source_confirmed INTO d
    FROM public.tk_import_runs r WHERE r.tenant_id = t AND r.kind = 'dry_run' ORDER BY r.created_at DESC LIMIT 1;
  v_has := FOUND;
  IF v_has THEN
    v_fresh := d.created_at >= now() - interval '6 hours';
    v_frozen := d.proof_final AND d.source_frozen_at IS NOT NULL AND d.source_exported_at > d.source_frozen_at;
    v_clean := d.to_insert = 0 AND d.held = 0 AND d.blockers = 0;
  END IF;
  v_ready := v_has AND v_fresh AND v_frozen AND v_clean AND v_open = 0 AND v_multi = 0 AND v_overlaps = 0 AND v_undecided = 0 AND v_allowed >= 1;
  RETURN jsonb_build_object(
    'writer', v_writer, 'open_shifts', v_open, 'multiple_open', v_multi, 'overlaps', v_overlaps, 'undecided', v_undecided,
    'active_employees', v_active, 'logins', v_logins, 'allowed', v_allowed,
    'dry_run', CASE WHEN v_has THEN jsonb_build_object('id', d.id, 'created_at', d.created_at, 'to_insert', d.to_insert, 'held', d.held, 'blockers', d.blockers,
      'source_exported_at', d.source_exported_at, 'source_frozen_at', d.source_frozen_at, 'fresh', v_fresh, 'frozen', v_frozen, 'clean', v_clean,
      'source_format', d.source_format, 'source_kind', d.source_kind, 'source_commit', d.source_commit, 'source_confirmed', d.source_confirmed) ELSE NULL END,
    'ready', v_ready);
END $$;
