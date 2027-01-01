-- TIKKLOK-CUTOVER-2027 · draft "Tikklok volledige veilige overstap 01-01-2027".
-- Additief. Raakt uitsluitend tk_import_* (nieuw), tk_cutover_preflight (nieuw) en tk_set_clock_writer (vervangen, strenger).
-- REBASE-LABEL: deelt geen objecten met de bankdraft (#18, mogelijk 0242-0247). Bij samenvoegen op de
-- finale hoofdversie alleen hernummeren na het laatste nummer van main; inhoudelijk is er geen conflict.
-- Geen dynamische SQL: elk onderdeel heeft een eigen vaste opdracht.

CREATE TABLE public.tk_import_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid,
  kind text NOT NULL CHECK (kind IN ('dry_run','apply','rollback')),
  category text,
  source_hash text NOT NULL,
  plan_hash text NOT NULL,
  source_exported_at timestamptz,
  source_frozen_at timestamptz,
  to_insert integer NOT NULL DEFAULT 0 CHECK (to_insert >= 0),
  held integer NOT NULL DEFAULT 0 CHECK (held >= 0),
  blockers integer NOT NULL DEFAULT 0 CHECK (blockers >= 0),
  rows_written integer NOT NULL DEFAULT 0,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  of_run uuid REFERENCES public.tk_import_runs(id),
  actor uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tk_import_runs_tenant_idx ON public.tk_import_runs(tenant_id, created_at DESC);
CREATE UNIQUE INDEX tk_import_runs_rollback_once ON public.tk_import_runs(of_run) WHERE kind = 'rollback';

CREATE TABLE public.tk_import_run_rows (
  run_id uuid NOT NULL REFERENCES public.tk_import_runs(id),
  tenant_id uuid,
  table_name text NOT NULL,
  row_key text NOT NULL,
  row_hash text NOT NULL,
  PRIMARY KEY (run_id, table_name, row_key)
);
CREATE INDEX tk_import_run_rows_tenant_idx ON public.tk_import_run_rows(tenant_id);

REVOKE ALL ON public.tk_import_runs, public.tk_import_run_rows FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.tk_import_runs, public.tk_import_run_rows TO service_role;
ALTER TABLE public.tk_import_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tk_import_run_rows ENABLE ROW LEVEL SECURITY;
-- Geen toelatende regel: lezen en schrijven kan alleen via de functies hieronder.
CREATE POLICY tenant_isolation ON public.tk_import_runs AS RESTRICTIVE FOR ALL TO authenticated
  USING (tenant_id = (SELECT public.current_tenant_id())) WITH CHECK (tenant_id = (SELECT public.current_tenant_id()));
CREATE POLICY tenant_isolation ON public.tk_import_run_rows AS RESTRICTIVE FOR ALL TO authenticated
  USING (tenant_id = (SELECT public.current_tenant_id())) WITH CHECK (tenant_id = (SELECT public.current_tenant_id()));

CREATE FUNCTION public.tk_import_home_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM public.home_tenant_id() THEN
    RAISE EXCEPTION 'TKI_HOME_ONLY' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.tk_import_runs FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id();
CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON public.tk_import_runs FOR EACH ROW EXECUTE FUNCTION public.tk_import_home_only();
CREATE TRIGGER tk_import_runs_append_only BEFORE UPDATE OR DELETE ON public.tk_import_runs FOR EACH ROW EXECUTE FUNCTION public.tk_clock_events_append_only();
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.tk_import_run_rows FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('tk_import_runs', 'run_id');
CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON public.tk_import_run_rows FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('tk_import_runs', 'run_id');
CREATE TRIGGER tk_import_run_rows_append_only BEFORE UPDATE OR DELETE ON public.tk_import_run_rows FOR EACH ROW EXECUTE FUNCTION public.tk_clock_events_append_only();

-- Wie mag: alleen de beheerder van het eerste bedrijf. Geeft het bedrijf terug.
CREATE FUNCTION public.tk_import_guard() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid := public.current_tenant_id();
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Alleen de beheerder' USING ERRCODE = '42501';
  END IF;
  IF t IS NULL OR t IS DISTINCT FROM public.home_tenant_id() THEN
    RAISE EXCEPTION 'TKI_HOME_ONLY' USING ERRCODE = '42501';
  END IF;
  RETURN t;
END $$;
REVOKE ALL ON FUNCTION public.tk_import_guard() FROM PUBLIC, anon, authenticated;

-- Sleutel van een rij; gelijk aan de proefrunregels in src/lib/tikklok/reconcile.ts.
CREATE FUNCTION public.tk_import_row_key(p_table text, r jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE p_table
    WHEN 'tk_employee_profiles' THEN r->>'employee_id'
    WHEN 'tk_payroll_profiles' THEN r->>'employee_id'
    WHEN 'tk_overtime_week_notes' THEN concat_ws('|', r->>'employee_id', r->>'week_start')
    WHEN 'tk_employee_message_reads' THEN concat_ws('|', r->>'employee_id', r->>'message_id')
    WHEN 'tk_calendar_notification_reads' THEN concat_ws('|', r->>'employee_id', r->>'notification_key', r->>'occurrence_date')
    ELSE r->>'id' END
$$;
REVOKE ALL ON FUNCTION public.tk_import_row_key(text, jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.tk_import_record_dry_run(
  p_source_hash text, p_plan_hash text, p_exported_at timestamptz, p_frozen_at timestamptz,
  p_to_insert integer, p_held integer, p_blockers integer, p_summary jsonb
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid := public.tk_import_guard(); v uuid;
BEGIN
  IF coalesce(p_source_hash, '') !~ '^[0-9a-f]{64}$' OR coalesce(p_plan_hash, '') !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'TKI_HASH'; END IF;
  IF p_frozen_at IS NOT NULL AND p_frozen_at > now() THEN RAISE EXCEPTION 'TKI_FROZEN_FUTURE'; END IF;
  INSERT INTO public.tk_import_runs (tenant_id, kind, source_hash, plan_hash, source_exported_at, source_frozen_at, to_insert, held, blockers, summary, actor)
    VALUES (t, 'dry_run', p_source_hash, p_plan_hash, p_exported_at, p_frozen_at, greatest(coalesce(p_to_insert, 0), 0), greatest(coalesce(p_held, 0), 0), greatest(coalesce(p_blockers, 0), 0), coalesce(p_summary, '{}'::jsonb), auth.uid())
    RETURNING id INTO v;
  RETURN v;
END $$;
REVOKE ALL ON FUNCTION public.tk_import_record_dry_run(text, text, timestamptz, timestamptz, integer, integer, integer, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_import_record_dry_run(text, text, timestamptz, timestamptz, integer, integer, integer, jsonb) TO authenticated, service_role;

-- Een onderdeel overnemen: alles of niets. Vereist een proefrun met hetzelfde plan zonder blokkerende punten.
CREATE FUNCTION public.tk_import_apply(p_category text, p_rows jsonb, p_source_hash text, p_plan_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  t uuid := public.tk_import_guard(); v_run uuid := gen_random_uuid(); v_prev record; v_rows jsonb; v_expected integer; v_written integer;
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
      AND r.plan_hash = p_plan_hash AND r.source_hash = p_source_hash AND r.blockers = 0) THEN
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
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) a WHERE NOT EXISTS (
        SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'tikklok-documents' AND o.name = a->>'storage_path')) THEN RAISE EXCEPTION 'TKI_FILE_MISSING'; END IF;
  END IF;

  INSERT INTO public.tk_import_runs (id, tenant_id, kind, category, source_hash, plan_hash, to_insert, rows_written, actor)
    VALUES (v_run, t, 'apply', p_category, p_source_hash, p_plan_hash, v_expected, v_expected, auth.uid());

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
REVOKE ALL ON FUNCTION public.tk_import_apply(text, jsonb, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_import_apply(text, jsonb, text, text) TO authenticated, service_role;

-- Een overname terugdraaien: alleen de laatste nog niet teruggedraaide, en alleen ongewijzigde rijen.
CREATE FUNCTION public.tk_import_rollback(p_run uuid, p_confirmation text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid := public.tk_import_guard(); v_run record; v_deleted integer := 0; v_new uuid;
BEGIN
  IF p_confirmation IS DISTINCT FROM 'OVERNAME TERUGDRAAIEN' THEN RAISE EXCEPTION 'TKI_CONFIRM_REQUIRED'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('tk_import:' || t::text));
  SELECT r.id, r.category, r.rows_written, r.created_at, r.source_hash, r.plan_hash INTO v_run FROM public.tk_import_runs r WHERE r.id = p_run AND r.tenant_id = t AND r.kind = 'apply';
  IF NOT FOUND THEN RAISE EXCEPTION 'TKI_NOT_FOUND'; END IF;
  SELECT id INTO v_new FROM public.tk_import_runs WHERE kind = 'rollback' AND of_run = p_run;
  IF FOUND THEN RETURN jsonb_build_object('run', v_new, 'deleted', v_run.rows_written, 'already', true); END IF;
  IF EXISTS (SELECT 1 FROM public.tk_import_runs a WHERE a.tenant_id = t AND a.kind = 'apply' AND a.created_at > v_run.created_at
      AND NOT EXISTS (SELECT 1 FROM public.tk_import_runs b WHERE b.kind = 'rollback' AND b.of_run = a.id)) THEN RAISE EXCEPTION 'TKI_ORDER'; END IF;
  IF v_run.category = 'tk_time_entries'
     AND coalesce((SELECT clock_writer FROM public.tk_clock_settings WHERE tenant_id = t), 'standalone') <> 'standalone' THEN RAISE EXCEPTION 'TKI_WRITER'; END IF;

  IF v_run.category = 'tk_time_entries' THEN
    DELETE FROM public.tk_time_entries x USING public.tk_import_run_rows rr
      WHERE rr.run_id = p_run AND x.tenant_id = t AND public.tk_import_row_key('tk_time_entries', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF v_run.category = 'tk_employee_profiles' THEN
    DELETE FROM public.tk_employee_profiles x USING public.tk_import_run_rows rr
      WHERE rr.run_id = p_run AND x.tenant_id = t AND public.tk_import_row_key('tk_employee_profiles', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF v_run.category = 'tk_employee_absences' THEN
    DELETE FROM public.tk_employee_absences x USING public.tk_import_run_rows rr
      WHERE rr.run_id = p_run AND x.tenant_id = t AND public.tk_import_row_key('tk_employee_absences', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF v_run.category = 'tk_employee_documents' THEN
    DELETE FROM public.tk_employee_documents x USING public.tk_import_run_rows rr
      WHERE rr.run_id = p_run AND x.tenant_id = t AND public.tk_import_row_key('tk_employee_documents', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF v_run.category = 'tk_employee_notes' THEN
    DELETE FROM public.tk_employee_notes x USING public.tk_import_run_rows rr
      WHERE rr.run_id = p_run AND x.tenant_id = t AND public.tk_import_row_key('tk_employee_notes', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF v_run.category = 'tk_payroll_profiles' THEN
    DELETE FROM public.tk_payroll_profiles x USING public.tk_import_run_rows rr
      WHERE rr.run_id = p_run AND x.tenant_id = t AND public.tk_import_row_key('tk_payroll_profiles', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF v_run.category = 'tk_payroll_runs' THEN
    DELETE FROM public.tk_payroll_runs x USING public.tk_import_run_rows rr
      WHERE rr.run_id = p_run AND x.tenant_id = t AND public.tk_import_row_key('tk_payroll_runs', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF v_run.category = 'tk_leave_requests' THEN
    DELETE FROM public.tk_leave_requests x USING public.tk_import_run_rows rr
      WHERE rr.run_id = p_run AND x.tenant_id = t AND public.tk_import_row_key('tk_leave_requests', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF v_run.category = 'tk_employee_messages' THEN
    DELETE FROM public.tk_employee_messages x USING public.tk_import_run_rows rr
      WHERE rr.run_id = p_run AND x.tenant_id = t AND public.tk_import_row_key('tk_employee_messages', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF v_run.category = 'tk_employee_message_reads' THEN
    DELETE FROM public.tk_employee_message_reads x USING public.tk_import_run_rows rr
      WHERE rr.run_id = p_run AND x.tenant_id = t AND public.tk_import_row_key('tk_employee_message_reads', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF v_run.category = 'tk_employment_contracts' THEN
    DELETE FROM public.tk_employment_contracts x USING public.tk_import_run_rows rr
      WHERE rr.run_id = p_run AND x.tenant_id = t AND public.tk_import_row_key('tk_employment_contracts', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF v_run.category = 'tk_overtime_adjustments' THEN
    DELETE FROM public.tk_overtime_adjustments x USING public.tk_import_run_rows rr
      WHERE rr.run_id = p_run AND x.tenant_id = t AND public.tk_import_row_key('tk_overtime_adjustments', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF v_run.category = 'tk_overtime_week_notes' THEN
    DELETE FROM public.tk_overtime_week_notes x USING public.tk_import_run_rows rr
      WHERE rr.run_id = p_run AND x.tenant_id = t AND public.tk_import_row_key('tk_overtime_week_notes', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF v_run.category = 'tk_employee_hours_history' THEN
    DELETE FROM public.tk_employee_hours_history x USING public.tk_import_run_rows rr
      WHERE rr.run_id = p_run AND x.tenant_id = t AND public.tk_import_row_key('tk_employee_hours_history', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF v_run.category = 'tk_calendar_events' THEN
    DELETE FROM public.tk_calendar_events x USING public.tk_import_run_rows rr
      WHERE rr.run_id = p_run AND x.tenant_id = t AND public.tk_import_row_key('tk_calendar_events', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF v_run.category = 'tk_calendar_notification_reads' THEN
    DELETE FROM public.tk_calendar_notification_reads x USING public.tk_import_run_rows rr
      WHERE rr.run_id = p_run AND x.tenant_id = t AND public.tk_import_row_key('tk_calendar_notification_reads', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF v_run.category = 'tk_employee_incidents' THEN
    DELETE FROM public.tk_employee_incidents x USING public.tk_import_run_rows rr
      WHERE rr.run_id = p_run AND x.tenant_id = t AND public.tk_import_row_key('tk_employee_incidents', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF v_run.category = 'tk_time_entry_requests' THEN
    DELETE FROM public.tk_time_entry_requests x USING public.tk_import_run_rows rr
      WHERE rr.run_id = p_run AND x.tenant_id = t AND public.tk_import_row_key('tk_time_entry_requests', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  END IF;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  -- Een gewijzigde of verdwenen rij telt niet mee: dan gaat de hele terugdraai niet door.
  IF v_deleted <> v_run.rows_written THEN RAISE EXCEPTION 'TKI_CHANGED'; END IF;
  INSERT INTO public.tk_import_runs (tenant_id, kind, category, source_hash, plan_hash, rows_written, of_run, actor)
    VALUES (t, 'rollback', v_run.category, v_run.source_hash, v_run.plan_hash, v_deleted, p_run, auth.uid()) RETURNING id INTO v_new;
  RETURN jsonb_build_object('run', v_new, 'deleted', v_deleted, 'already', false);
END $$;
REVOKE ALL ON FUNCTION public.tk_import_rollback(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_import_rollback(uuid, text) TO authenticated, service_role;

CREATE FUNCTION public.tk_import_state() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid := public.tk_import_guard();
BEGIN
  RETURN coalesce((SELECT jsonb_agg(x ORDER BY x->>'created_at' DESC) FROM (
    SELECT jsonb_build_object('id', r.id, 'kind', r.kind, 'category', r.category, 'plan_hash', r.plan_hash, 'source_hash', r.source_hash,
      'to_insert', r.to_insert, 'held', r.held, 'blockers', r.blockers, 'rows_written', r.rows_written, 'created_at', r.created_at,
      'source_exported_at', r.source_exported_at, 'source_frozen_at', r.source_frozen_at, 'of_run', r.of_run,
      'rolled_back', EXISTS (SELECT 1 FROM public.tk_import_runs b WHERE b.kind = 'rollback' AND b.of_run = r.id)) AS x
    FROM public.tk_import_runs r WHERE r.tenant_id = t ORDER BY r.created_at DESC LIMIT 60) s), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.tk_import_state() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_import_state() TO authenticated, service_role;

-- Controle voor de overschakeling. Leest alleen; "ready" is waar als een klok veilig kan overnemen.
CREATE FUNCTION public.tk_cutover_preflight() RETURNS jsonb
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
  SELECT r.id, r.created_at, r.to_insert, r.held, r.blockers, r.source_exported_at, r.source_frozen_at INTO d
    FROM public.tk_import_runs r WHERE r.tenant_id = t AND r.kind = 'dry_run' ORDER BY r.created_at DESC LIMIT 1;
  v_has := FOUND;
  IF v_has THEN
    v_fresh := d.created_at >= now() - interval '6 hours';
    v_frozen := d.source_frozen_at IS NOT NULL AND d.source_exported_at IS NOT NULL AND d.source_exported_at >= d.source_frozen_at;
    v_clean := d.to_insert = 0 AND d.held = 0 AND d.blockers = 0;
  END IF;
  v_ready := v_has AND v_fresh AND v_frozen AND v_clean AND v_open = 0 AND v_multi = 0 AND v_overlaps = 0 AND v_undecided = 0 AND v_allowed >= 1;
  RETURN jsonb_build_object(
    'writer', v_writer, 'open_shifts', v_open, 'multiple_open', v_multi, 'overlaps', v_overlaps, 'undecided', v_undecided,
    'active_employees', v_active, 'logins', v_logins, 'allowed', v_allowed,
    'dry_run', CASE WHEN v_has THEN jsonb_build_object('id', d.id, 'created_at', d.created_at, 'to_insert', d.to_insert, 'held', d.held, 'blockers', d.blockers,
      'source_exported_at', d.source_exported_at, 'source_frozen_at', d.source_frozen_at, 'fresh', v_fresh, 'frozen', v_frozen, 'clean', v_clean) ELSE NULL END,
    'ready', v_ready);
END $$;
REVOKE ALL ON FUNCTION public.tk_cutover_preflight() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_cutover_preflight() TO authenticated, service_role;

-- Een schrijvende klok: naar 'integrated' kan alleen nog als de controle hierboven slaagt.
-- Terug naar 'standalone' blijft altijd mogelijk (noodrem).
CREATE OR REPLACE FUNCTION public.tk_set_clock_writer(p_writer text, p_confirmation text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Alleen de beheerder' USING ERRCODE = '42501';
  END IF;
  IF p_writer IS NULL OR p_writer NOT IN ('standalone', 'integrated') THEN RAISE EXCEPTION 'TKC_INVALID'; END IF;
  IF p_writer = 'integrated' AND p_confirmation IS DISTINCT FROM 'OUDE TIKKLOK GESTOPT' THEN RAISE EXCEPTION 'TKC_CONFIRM_REQUIRED'; END IF;
  INSERT INTO public.tk_clock_settings (tenant_id) VALUES (public.current_tenant_id()) ON CONFLICT (tenant_id) DO NOTHING;
  IF p_writer = 'integrated'
     AND (SELECT clock_writer FROM public.tk_clock_settings WHERE tenant_id = public.current_tenant_id()) <> 'integrated'
     AND NOT coalesce((public.tk_cutover_preflight()->>'ready')::boolean, false) THEN
    RAISE EXCEPTION 'TKC_PREFLIGHT';
  END IF;
  UPDATE public.tk_clock_settings SET clock_writer = p_writer, updated_by = auth.uid(), updated_at = now()
    WHERE tenant_id = public.current_tenant_id() AND clock_writer <> p_writer;
  IF FOUND THEN
    INSERT INTO public.tk_clock_access_events (action, actor)
      VALUES (CASE WHEN p_writer = 'integrated' THEN 'writer_integrated' ELSE 'writer_standalone' END, auth.uid());
  END IF;
END $$;
