-- TIKKLOK-CUTOVER-2027 (4/4). Hoort na de drie eerdere overstapmigraties (audit/gate, eindbewijs/bestanden, doelkolommen).
--  1. Het eindbewijs is gebonden aan de exacte stand van Werkbonnen (gegevens + private bestanden). Elke latere
--     wijziging, overname, terugdraai of klaargezet bestand maakt het ongeldig.
--  2. Overschakelen kan alleen via tk_cutover_activate (server): alles vergrendeld, opnieuw nagerekend, met de op dat
--     moment opnieuw berekende vingerafdruk van elk document en een export die dan nog geen 12 uur oud is.
--  3. Zolang de oude tikklok de klok is, komt er hier geen registratie bij, behalve via de overname.
--  4. Beoordeelde verschillen: alleen uitdrukkelijk gekozen velden uit de oude tikklok, met herstelbare beginstand.
--  5. Bestanden: eerst reserveren, pas na de eigen geslaagde upload als klaargezet vastleggen. Verwijderen bestaat niet meer.

CREATE FUNCTION public.tk_import_tables() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT ARRAY['tk_employees','tk_company_settings','tk_payroll_settings','tk_calendar_settings','tk_time_entries','tk_employee_profiles','tk_employee_absences','tk_employee_documents','tk_employee_notes','tk_payroll_profiles','tk_payroll_runs','tk_leave_requests','tk_employee_messages','tk_employee_message_reads','tk_employment_contracts','tk_overtime_adjustments','tk_overtime_week_notes','tk_employee_hours_history','tk_calendar_events','tk_calendar_notification_reads','tk_employee_incidents','tk_time_entry_requests']
$$;
REVOKE ALL ON FUNCTION public.tk_import_tables() FROM PUBLIC, anon, authenticated;

-- Logboek uitbreiden.
ALTER TABLE public.tk_import_runs ADD COLUMN target_fingerprint text;
ALTER TABLE public.tk_import_runs ALTER COLUMN created_at SET DEFAULT clock_timestamp();
ALTER TABLE public.tk_import_runs DROP CONSTRAINT tk_import_runs_kind_check;
ALTER TABLE public.tk_import_runs ADD CONSTRAINT tk_import_runs_kind_check CHECK (kind IN ('dry_run','apply','reconcile','rollback','activate'));
ALTER TABLE public.tk_import_run_rows ADD COLUMN op text NOT NULL DEFAULT 'insert' CHECK (op IN ('insert','update'));
ALTER TABLE public.tk_import_run_rows ADD COLUMN before_values jsonb;
ALTER TABLE public.tk_import_files ADD COLUMN reservation_id uuid REFERENCES public.tk_import_files(id);
ALTER TABLE public.tk_import_files ADD COLUMN object_id text;
ALTER TABLE public.tk_import_files ADD COLUMN object_version text;
ALTER TABLE public.tk_import_files DROP CONSTRAINT tk_import_files_kind_check;
ALTER TABLE public.tk_import_files ADD CONSTRAINT tk_import_files_kind_check CHECK (kind IN ('reserved','staged','failed','removed'));
CREATE UNIQUE INDEX tk_import_files_reservation_once ON public.tk_import_files(reservation_id) WHERE reservation_id IS NOT NULL;

-- De exacte stand van Werkbonnen: elke rij van de 22 onderdelen (zonder pincode), elk bestand in de eigen private opslag,
-- en elke eerdere schrijvende stap. Terugdraaien naar dezelfde gegevens geeft dus toch een andere stand.
CREATE FUNCTION public.tk_import_fingerprint_of(p_tenant uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public SET timezone = 'UTC' AS $$
DECLARE v_part text; v_all text := 'tikklok-target/1';
BEGIN
  SELECT coalesce(string_agg(p.n || ':' || p.c || ':' || p.d, '|' ORDER BY p.n), '-') INTO v_part FROM (
    SELECT r.n, count(*) AS c, encode(sha256(convert_to(string_agg(r.h, '' ORDER BY r.h), 'UTF8')), 'hex') AS d FROM (
    SELECT 'tk_employees' AS n, md5((to_jsonb(x) - 'pin')::text) AS h FROM public.tk_employees x WHERE x.tenant_id = p_tenant
    UNION ALL SELECT 'tk_company_settings' AS n, md5((to_jsonb(x))::text) AS h FROM public.tk_company_settings x WHERE x.tenant_id = p_tenant
    UNION ALL SELECT 'tk_payroll_settings' AS n, md5((to_jsonb(x))::text) AS h FROM public.tk_payroll_settings x WHERE x.tenant_id = p_tenant
    UNION ALL SELECT 'tk_calendar_settings' AS n, md5((to_jsonb(x))::text) AS h FROM public.tk_calendar_settings x WHERE x.tenant_id = p_tenant
    UNION ALL SELECT 'tk_time_entries' AS n, md5((to_jsonb(x))::text) AS h FROM public.tk_time_entries x WHERE x.tenant_id = p_tenant
    UNION ALL SELECT 'tk_employee_profiles' AS n, md5((to_jsonb(x))::text) AS h FROM public.tk_employee_profiles x WHERE x.tenant_id = p_tenant
    UNION ALL SELECT 'tk_employee_absences' AS n, md5((to_jsonb(x))::text) AS h FROM public.tk_employee_absences x WHERE x.tenant_id = p_tenant
    UNION ALL SELECT 'tk_employee_documents' AS n, md5((to_jsonb(x))::text) AS h FROM public.tk_employee_documents x WHERE x.tenant_id = p_tenant
    UNION ALL SELECT 'tk_employee_notes' AS n, md5((to_jsonb(x))::text) AS h FROM public.tk_employee_notes x WHERE x.tenant_id = p_tenant
    UNION ALL SELECT 'tk_payroll_profiles' AS n, md5((to_jsonb(x))::text) AS h FROM public.tk_payroll_profiles x WHERE x.tenant_id = p_tenant
    UNION ALL SELECT 'tk_payroll_runs' AS n, md5((to_jsonb(x))::text) AS h FROM public.tk_payroll_runs x WHERE x.tenant_id = p_tenant
    UNION ALL SELECT 'tk_leave_requests' AS n, md5((to_jsonb(x))::text) AS h FROM public.tk_leave_requests x WHERE x.tenant_id = p_tenant
    UNION ALL SELECT 'tk_employee_messages' AS n, md5((to_jsonb(x))::text) AS h FROM public.tk_employee_messages x WHERE x.tenant_id = p_tenant
    UNION ALL SELECT 'tk_employee_message_reads' AS n, md5((to_jsonb(x))::text) AS h FROM public.tk_employee_message_reads x WHERE x.tenant_id = p_tenant
    UNION ALL SELECT 'tk_employment_contracts' AS n, md5((to_jsonb(x))::text) AS h FROM public.tk_employment_contracts x WHERE x.tenant_id = p_tenant
    UNION ALL SELECT 'tk_overtime_adjustments' AS n, md5((to_jsonb(x))::text) AS h FROM public.tk_overtime_adjustments x WHERE x.tenant_id = p_tenant
    UNION ALL SELECT 'tk_overtime_week_notes' AS n, md5((to_jsonb(x))::text) AS h FROM public.tk_overtime_week_notes x WHERE x.tenant_id = p_tenant
    UNION ALL SELECT 'tk_employee_hours_history' AS n, md5((to_jsonb(x))::text) AS h FROM public.tk_employee_hours_history x WHERE x.tenant_id = p_tenant
    UNION ALL SELECT 'tk_calendar_events' AS n, md5((to_jsonb(x))::text) AS h FROM public.tk_calendar_events x WHERE x.tenant_id = p_tenant
    UNION ALL SELECT 'tk_calendar_notification_reads' AS n, md5((to_jsonb(x))::text) AS h FROM public.tk_calendar_notification_reads x WHERE x.tenant_id = p_tenant
    UNION ALL SELECT 'tk_employee_incidents' AS n, md5((to_jsonb(x))::text) AS h FROM public.tk_employee_incidents x WHERE x.tenant_id = p_tenant
    UNION ALL SELECT 'tk_time_entry_requests' AS n, md5((to_jsonb(x))::text) AS h FROM public.tk_time_entry_requests x WHERE x.tenant_id = p_tenant
    ) r GROUP BY r.n) p;
  v_all := v_all || '|' || v_part;
  SELECT count(*) || ':' || coalesce(encode(sha256(convert_to(string_agg(h, ';' ORDER BY h), 'UTF8')), 'hex'), '-') INTO v_part FROM (
    SELECT concat_ws(',', to_jsonb(o)->>'id', o.name, to_jsonb(o)->>'version', o.metadata->>'size', o.metadata->>'eTag', o.metadata->>'lastModified') AS h
    FROM storage.objects o WHERE o.bucket_id = 'tikklok-documents' AND (o.name !~ '^t/[0-9a-f-]{36}/' OR o.name LIKE 't/' || p_tenant::text || '/%')) s;
  v_all := v_all || '|files:' || v_part
    || '|writes:' || (SELECT count(*) FROM public.tk_import_runs r WHERE r.tenant_id = p_tenant AND r.kind <> 'dry_run')
    || '|staged:' || (SELECT count(*) FROM public.tk_import_files f WHERE f.tenant_id = p_tenant);
  RETURN encode(sha256(convert_to(v_all, 'UTF8')), 'hex');
END $$;
REVOKE ALL ON FUNCTION public.tk_import_fingerprint_of(uuid) FROM PUBLIC, anon, authenticated;
CREATE FUNCTION public.tk_import_target_fingerprint(p_actor uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$ SELECT public.tk_import_fingerprint_of(public.tk_import_actor_guard(p_actor)) $$;
REVOKE ALL ON FUNCTION public.tk_import_target_fingerprint(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_import_target_fingerprint(uuid) TO service_role;

-- Proefrun vastleggen: de server geeft de stand mee die hij las vóór hij vergeleek; is die intussen anders, dan telt de vergelijking niet.
DROP FUNCTION public.tk_import_record_dry_run(uuid, text, text, integer, integer, integer, jsonb, jsonb);
CREATE FUNCTION public.tk_import_record_dry_run(
  p_actor uuid, p_source_hash text, p_plan_hash text, p_to_insert integer, p_held integer, p_blockers integer, p_summary jsonb, p_proof jsonb, p_target_fingerprint text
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
  PERFORM pg_advisory_xact_lock(hashtext('tk_import:' || t::text));
  IF p_target_fingerprint IS NULL OR p_target_fingerprint IS DISTINCT FROM public.tk_import_fingerprint_of(t) THEN RAISE EXCEPTION 'TKI_TARGET_CHANGED'; END IF;
  v_exported := nullif(p_proof->>'exported_at', '')::timestamptz;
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
      source_manifest_hash, source_format, source_kind, source_commit, source_confirmed, proof_final, target_fingerprint)
    VALUES (t, 'dry_run', p_source_hash, p_plan_hash, v_exported, v_frozen, greatest(coalesce(p_to_insert, 0), 0), greatest(coalesce(p_held, 0), 0), greatest(coalesce(p_blockers, 0), 0), coalesce(p_summary, '{}'::jsonb), p_actor,
      CASE WHEN v_format = 'tikklok-cutover-export/1' THEN v_manifest END, v_format, v_kind, v_commit, v_confirmed AND v_format = 'tikklok-cutover-export/1', v_final, p_target_fingerprint)
    RETURNING id INTO v;
  RETURN jsonb_build_object('run', v, 'proof_final', v_final);
END $$;
REVOKE ALL ON FUNCTION public.tk_import_record_dry_run(uuid, text, text, integer, integer, integer, jsonb, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_import_record_dry_run(uuid, text, text, integer, integer, integer, jsonb, jsonb, text) TO service_role;

-- Elke schrijvende stap: alleen op de stand van de laatste proefrun. Pas dan mag deze transactie klokregistraties schrijven.
CREATE FUNCTION public.tk_import_run_bound() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d record;
BEGIN
  IF NEW.kind IN ('apply', 'reconcile') THEN
    SELECT r.plan_hash, r.source_hash, r.blockers, r.target_fingerprint INTO d FROM public.tk_import_runs r
      WHERE r.tenant_id = NEW.tenant_id AND r.kind = 'dry_run' ORDER BY r.created_at DESC, r.id DESC LIMIT 1;
    IF NOT FOUND OR d.plan_hash <> NEW.plan_hash OR d.source_hash <> NEW.source_hash OR d.blockers <> 0 THEN RAISE EXCEPTION 'TKI_NO_DRY_RUN'; END IF;
    IF d.target_fingerprint IS DISTINCT FROM public.tk_import_fingerprint_of(NEW.tenant_id) THEN RAISE EXCEPTION 'TKI_TARGET_CHANGED'; END IF;
  END IF;
  IF NEW.kind IN ('apply', 'reconcile', 'rollback') THEN PERFORM set_config('tk_import.writing', 'on', true); END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.tk_import_run_bound() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER ac_import_run_bound BEFORE INSERT ON public.tk_import_runs FOR EACH ROW EXECUTE FUNCTION public.tk_import_run_bound();

-- Een schrijvende klok. Zolang de oude tikklok de klok is, kan hier alleen een open registratie afgesloten worden.
CREATE FUNCTION public.tk_single_clock_writer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_tenant uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END;
BEGIN
  IF v_tenant IS NOT DISTINCT FROM public.home_tenant_id()
     AND coalesce(current_setting('tk_import.writing', true), '') <> 'on'
     AND coalesce((SELECT s.clock_writer FROM public.tk_clock_settings s WHERE s.tenant_id = v_tenant), 'standalone') <> 'integrated' THEN
    IF NOT (TG_OP = 'UPDATE' AND (to_jsonb(NEW) - 'clock_out') = (to_jsonb(OLD) - 'clock_out')
        AND (NEW.clock_out IS NOT DISTINCT FROM OLD.clock_out OR (OLD.clock_out IS NULL AND NEW.clock_out IS NOT NULL))) THEN
      RAISE EXCEPTION 'TK_WRITER_STANDALONE';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
REVOKE ALL ON FUNCTION public.tk_single_clock_writer() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER tk_single_clock_writer BEFORE INSERT OR UPDATE OR DELETE ON public.tk_time_entries FOR EACH ROW EXECUTE FUNCTION public.tk_single_clock_writer();

-- Een beoordeelde aanpassing of terugdraai behoudt het eigen wijzigingstijdstip van de rij.
CREATE OR REPLACE FUNCTION public.tk_set_hr_updated_at() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF coalesce(current_setting('tk_import.writing', true), '') <> 'on' THEN NEW.updated_at = now(); END IF;
  RETURN NEW;
END $$;

-- Vaste opdrachten per onderdeel (geen dynamische SQL). Alleen deze velden kunnen ooit uit de oude tikklok komen.
CREATE FUNCTION public.tk_import_patchable(p_table text) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE p_table
    WHEN 'tk_employees' THEN ARRAY['name','active','created_at']
    WHEN 'tk_company_settings' THEN ARRAY['company_name','legal_form','street_address','postal_code','city','country','enterprise_number','vat_number','rsz_number','joint_committee','representative_name','representative_role','phone','email','website','workplace_address','insurance_company','social_secretariat','default_weekly_hours','default_schedule','extra_clauses','created_at','updated_at']
    WHEN 'tk_payroll_settings' THEN ARRAY['employee_rsz_pct','employer_rsz_pct','student_employee_pct','student_employer_pct','student_yearly_hours_limit','holiday_pay_reserve_pct','year_end_bonus_reserve_pct','bv_brackets','dependent_reduction_per_person','disclaimer','updated_at']
    WHEN 'tk_calendar_settings' THEN ARRAY['birthday_notify_all']
    WHEN 'tk_time_entries' THEN ARRAY['clock_in','clock_out','created_at']
    WHEN 'tk_employee_profiles' THEN ARRAY['email','phone','street_address','postal_code','city','country','birth_date','birth_place','national_number','iban','emergency_contact_name','emergency_contact_phone','job_title','job_category','job_tasks','department','employment_start_date','contract_type','joint_committee','weekly_hours','daily_schedule','overtime_calculation_mode','employment_status','monthly_report_enabled','split_special_hours','is_contractor','day_hourly_rate','special_hourly_rate','salary_advances','salary_settlement_day','created_at','updated_at']
    WHEN 'tk_employee_absences' THEN ARRAY['absence_type','starts_on','ends_on','status','notes','created_at','updated_at']
    WHEN 'tk_employee_documents' THEN ARRAY['title','document_type','file_name','mime_type','file_size','expires_on','created_at','updated_at']
    WHEN 'tk_employee_notes' THEN ARRAY['title','content','note_date','created_by','created_at','updated_at']
    WHEN 'tk_payroll_profiles' THEN ARRAY['status','barema','wage_mode','monthly_wage','hourly_wage','weekly_hours','bv_scale','dependents','holiday_pay_enabled','year_end_bonus_enabled','fixed_bv_monthly','notes','simulation_parameters','created_at','updated_at','holiday_parameters']
    WHEN 'tk_payroll_runs' THEN ARRAY['period_month','status','worked_minutes','worked_day_minutes','worked_special_minutes','gross','rsz_employee','rsz_employer','taxable','bv','net','holiday_pay_reserve','year_end_bonus_reserve','employer_cost','warnings','snapshot','paid_at','paid_by','created_at','updated_at']
    WHEN 'tk_leave_requests' THEN ARRAY['request_type','starts_on','ends_on','hours','note','status','reviewed_by','reviewed_at','review_note','absence_id','created_at','updated_at']
    WHEN 'tk_employee_messages' THEN ARRAY['title','body','active','expires_on','created_by','created_at','updated_at']
    WHEN 'tk_employee_message_reads' THEN ARRAY['read_at']
    WHEN 'tk_employment_contracts' THEN ARRAY['contract_type','status','job_title','workplace','starts_on','ends_on','weekly_hours','schedule','wage_mode','wage_amount','joint_committee','trial_clause','notice_clause','extra_clauses','student_yearly_hours','body','params','employer_signed_name','employer_signed_at','employer_signature_image','employee_signed_name','employee_signed_at','employee_signature_image','created_by','created_at','updated_at']
    WHEN 'tk_overtime_adjustments' THEN ARRAY['source_week','adjustment_type','minutes','effective_on','note','created_by','leave_request_id','created_at','updated_at']
    WHEN 'tk_overtime_week_notes' THEN ARRAY['note','created_by','created_at']
    WHEN 'tk_employee_hours_history' THEN ARRAY['weekly_hours','daily_schedule','effective_from','created_by','created_at']
    WHEN 'tk_calendar_events' THEN ARRAY['title','body','event_date','notify_all','popup_enabled','created_by','created_at','recurrence_unit','recurrence_interval','recurrence_until']
    WHEN 'tk_calendar_notification_reads' THEN ARRAY['read_at']
    WHEN 'tk_employee_incidents' THEN ARRAY['incident_type','occurred_on','ends_on','late_minutes','observation','created_by','created_at','message_id','sent_at']
    WHEN 'tk_time_entry_requests' THEN ARRAY['clock_in','clock_out','note','status','reviewed_by','reviewed_at','review_note','approved_entry_id','created_at','updated_at']
  ELSE ARRAY[]::text[] END
$$;
CREATE FUNCTION public.tk_import_read_row(p_table text, p_tenant uuid, p_key text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public SET timezone = 'UTC' AS $$
DECLARE v jsonb;
BEGIN
  IF p_table = 'tk_employees' THEN SELECT to_jsonb(x) INTO v FROM public.tk_employees x WHERE x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employees', to_jsonb(x)) = p_key;
  ELSIF p_table = 'tk_company_settings' THEN SELECT to_jsonb(x) INTO v FROM public.tk_company_settings x WHERE x.tenant_id = p_tenant AND public.tk_import_row_key('tk_company_settings', to_jsonb(x)) = p_key;
  ELSIF p_table = 'tk_payroll_settings' THEN SELECT to_jsonb(x) INTO v FROM public.tk_payroll_settings x WHERE x.tenant_id = p_tenant AND public.tk_import_row_key('tk_payroll_settings', to_jsonb(x)) = p_key;
  ELSIF p_table = 'tk_calendar_settings' THEN SELECT to_jsonb(x) INTO v FROM public.tk_calendar_settings x WHERE x.tenant_id = p_tenant AND public.tk_import_row_key('tk_calendar_settings', to_jsonb(x)) = p_key;
  ELSIF p_table = 'tk_time_entries' THEN SELECT to_jsonb(x) INTO v FROM public.tk_time_entries x WHERE x.tenant_id = p_tenant AND public.tk_import_row_key('tk_time_entries', to_jsonb(x)) = p_key;
  ELSIF p_table = 'tk_employee_profiles' THEN SELECT to_jsonb(x) INTO v FROM public.tk_employee_profiles x WHERE x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_profiles', to_jsonb(x)) = p_key;
  ELSIF p_table = 'tk_employee_absences' THEN SELECT to_jsonb(x) INTO v FROM public.tk_employee_absences x WHERE x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_absences', to_jsonb(x)) = p_key;
  ELSIF p_table = 'tk_employee_documents' THEN SELECT to_jsonb(x) INTO v FROM public.tk_employee_documents x WHERE x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_documents', to_jsonb(x)) = p_key;
  ELSIF p_table = 'tk_employee_notes' THEN SELECT to_jsonb(x) INTO v FROM public.tk_employee_notes x WHERE x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_notes', to_jsonb(x)) = p_key;
  ELSIF p_table = 'tk_payroll_profiles' THEN SELECT to_jsonb(x) INTO v FROM public.tk_payroll_profiles x WHERE x.tenant_id = p_tenant AND public.tk_import_row_key('tk_payroll_profiles', to_jsonb(x)) = p_key;
  ELSIF p_table = 'tk_payroll_runs' THEN SELECT to_jsonb(x) INTO v FROM public.tk_payroll_runs x WHERE x.tenant_id = p_tenant AND public.tk_import_row_key('tk_payroll_runs', to_jsonb(x)) = p_key;
  ELSIF p_table = 'tk_leave_requests' THEN SELECT to_jsonb(x) INTO v FROM public.tk_leave_requests x WHERE x.tenant_id = p_tenant AND public.tk_import_row_key('tk_leave_requests', to_jsonb(x)) = p_key;
  ELSIF p_table = 'tk_employee_messages' THEN SELECT to_jsonb(x) INTO v FROM public.tk_employee_messages x WHERE x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_messages', to_jsonb(x)) = p_key;
  ELSIF p_table = 'tk_employee_message_reads' THEN SELECT to_jsonb(x) INTO v FROM public.tk_employee_message_reads x WHERE x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_message_reads', to_jsonb(x)) = p_key;
  ELSIF p_table = 'tk_employment_contracts' THEN SELECT to_jsonb(x) INTO v FROM public.tk_employment_contracts x WHERE x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employment_contracts', to_jsonb(x)) = p_key;
  ELSIF p_table = 'tk_overtime_adjustments' THEN SELECT to_jsonb(x) INTO v FROM public.tk_overtime_adjustments x WHERE x.tenant_id = p_tenant AND public.tk_import_row_key('tk_overtime_adjustments', to_jsonb(x)) = p_key;
  ELSIF p_table = 'tk_overtime_week_notes' THEN SELECT to_jsonb(x) INTO v FROM public.tk_overtime_week_notes x WHERE x.tenant_id = p_tenant AND public.tk_import_row_key('tk_overtime_week_notes', to_jsonb(x)) = p_key;
  ELSIF p_table = 'tk_employee_hours_history' THEN SELECT to_jsonb(x) INTO v FROM public.tk_employee_hours_history x WHERE x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_hours_history', to_jsonb(x)) = p_key;
  ELSIF p_table = 'tk_calendar_events' THEN SELECT to_jsonb(x) INTO v FROM public.tk_calendar_events x WHERE x.tenant_id = p_tenant AND public.tk_import_row_key('tk_calendar_events', to_jsonb(x)) = p_key;
  ELSIF p_table = 'tk_calendar_notification_reads' THEN SELECT to_jsonb(x) INTO v FROM public.tk_calendar_notification_reads x WHERE x.tenant_id = p_tenant AND public.tk_import_row_key('tk_calendar_notification_reads', to_jsonb(x)) = p_key;
  ELSIF p_table = 'tk_employee_incidents' THEN SELECT to_jsonb(x) INTO v FROM public.tk_employee_incidents x WHERE x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_incidents', to_jsonb(x)) = p_key;
  ELSIF p_table = 'tk_time_entry_requests' THEN SELECT to_jsonb(x) INTO v FROM public.tk_time_entry_requests x WHERE x.tenant_id = p_tenant AND public.tk_import_row_key('tk_time_entry_requests', to_jsonb(x)) = p_key;
  END IF;
  RETURN v;
END $$;
-- Past alleen de meegegeven velden aan; met p_expect alleen als de rij nog exact die inhoud heeft. Geeft de nieuwe rij terug.
CREATE FUNCTION public.tk_import_patch_row(p_table text, p_tenant uuid, p_key text, p_set jsonb, p_expect text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public SET timezone = 'UTC' AS $$
DECLARE v jsonb;
BEGIN
  IF p_table = 'tk_employees' THEN
    UPDATE public.tk_employees x SET (name, active, created_at) = ROW(n.name, n.active, n.created_at) FROM public.tk_employees b, LATERAL jsonb_populate_record(b, p_set) n
      WHERE b.ctid = x.ctid AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employees', to_jsonb(x)) = p_key AND (p_expect IS NULL OR md5(to_jsonb(x)::text) = p_expect) RETURNING to_jsonb(x) INTO v;
  ELSIF p_table = 'tk_company_settings' THEN
    UPDATE public.tk_company_settings x SET (company_name, legal_form, street_address, postal_code, city, country, enterprise_number, vat_number, rsz_number, joint_committee, representative_name, representative_role, phone, email, website, workplace_address, insurance_company, social_secretariat, default_weekly_hours, default_schedule, extra_clauses, created_at, updated_at) = ROW(n.company_name, n.legal_form, n.street_address, n.postal_code, n.city, n.country, n.enterprise_number, n.vat_number, n.rsz_number, n.joint_committee, n.representative_name, n.representative_role, n.phone, n.email, n.website, n.workplace_address, n.insurance_company, n.social_secretariat, n.default_weekly_hours, n.default_schedule, n.extra_clauses, n.created_at, n.updated_at) FROM public.tk_company_settings b, LATERAL jsonb_populate_record(b, p_set) n
      WHERE b.ctid = x.ctid AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_company_settings', to_jsonb(x)) = p_key AND (p_expect IS NULL OR md5(to_jsonb(x)::text) = p_expect) RETURNING to_jsonb(x) INTO v;
  ELSIF p_table = 'tk_payroll_settings' THEN
    UPDATE public.tk_payroll_settings x SET (employee_rsz_pct, employer_rsz_pct, student_employee_pct, student_employer_pct, student_yearly_hours_limit, holiday_pay_reserve_pct, year_end_bonus_reserve_pct, bv_brackets, dependent_reduction_per_person, disclaimer, updated_at) = ROW(n.employee_rsz_pct, n.employer_rsz_pct, n.student_employee_pct, n.student_employer_pct, n.student_yearly_hours_limit, n.holiday_pay_reserve_pct, n.year_end_bonus_reserve_pct, n.bv_brackets, n.dependent_reduction_per_person, n.disclaimer, n.updated_at) FROM public.tk_payroll_settings b, LATERAL jsonb_populate_record(b, p_set) n
      WHERE b.ctid = x.ctid AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_payroll_settings', to_jsonb(x)) = p_key AND (p_expect IS NULL OR md5(to_jsonb(x)::text) = p_expect) RETURNING to_jsonb(x) INTO v;
  ELSIF p_table = 'tk_calendar_settings' THEN
    UPDATE public.tk_calendar_settings x SET (birthday_notify_all) = ROW(n.birthday_notify_all) FROM public.tk_calendar_settings b, LATERAL jsonb_populate_record(b, p_set) n
      WHERE b.ctid = x.ctid AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_calendar_settings', to_jsonb(x)) = p_key AND (p_expect IS NULL OR md5(to_jsonb(x)::text) = p_expect) RETURNING to_jsonb(x) INTO v;
  ELSIF p_table = 'tk_time_entries' THEN
    UPDATE public.tk_time_entries x SET (clock_in, clock_out, created_at) = ROW(n.clock_in, n.clock_out, n.created_at) FROM public.tk_time_entries b, LATERAL jsonb_populate_record(b, p_set) n
      WHERE b.ctid = x.ctid AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_time_entries', to_jsonb(x)) = p_key AND (p_expect IS NULL OR md5(to_jsonb(x)::text) = p_expect) RETURNING to_jsonb(x) INTO v;
  ELSIF p_table = 'tk_employee_profiles' THEN
    UPDATE public.tk_employee_profiles x SET (email, phone, street_address, postal_code, city, country, birth_date, birth_place, national_number, iban, emergency_contact_name, emergency_contact_phone, job_title, job_category, job_tasks, department, employment_start_date, contract_type, joint_committee, weekly_hours, daily_schedule, overtime_calculation_mode, employment_status, monthly_report_enabled, split_special_hours, is_contractor, day_hourly_rate, special_hourly_rate, salary_advances, salary_settlement_day, created_at, updated_at) = ROW(n.email, n.phone, n.street_address, n.postal_code, n.city, n.country, n.birth_date, n.birth_place, n.national_number, n.iban, n.emergency_contact_name, n.emergency_contact_phone, n.job_title, n.job_category, n.job_tasks, n.department, n.employment_start_date, n.contract_type, n.joint_committee, n.weekly_hours, n.daily_schedule, n.overtime_calculation_mode, n.employment_status, n.monthly_report_enabled, n.split_special_hours, n.is_contractor, n.day_hourly_rate, n.special_hourly_rate, n.salary_advances, n.salary_settlement_day, n.created_at, n.updated_at) FROM public.tk_employee_profiles b, LATERAL jsonb_populate_record(b, p_set) n
      WHERE b.ctid = x.ctid AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_profiles', to_jsonb(x)) = p_key AND (p_expect IS NULL OR md5(to_jsonb(x)::text) = p_expect) RETURNING to_jsonb(x) INTO v;
  ELSIF p_table = 'tk_employee_absences' THEN
    UPDATE public.tk_employee_absences x SET (absence_type, starts_on, ends_on, status, notes, created_at, updated_at) = ROW(n.absence_type, n.starts_on, n.ends_on, n.status, n.notes, n.created_at, n.updated_at) FROM public.tk_employee_absences b, LATERAL jsonb_populate_record(b, p_set) n
      WHERE b.ctid = x.ctid AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_absences', to_jsonb(x)) = p_key AND (p_expect IS NULL OR md5(to_jsonb(x)::text) = p_expect) RETURNING to_jsonb(x) INTO v;
  ELSIF p_table = 'tk_employee_documents' THEN
    UPDATE public.tk_employee_documents x SET (title, document_type, file_name, mime_type, file_size, expires_on, created_at, updated_at) = ROW(n.title, n.document_type, n.file_name, n.mime_type, n.file_size, n.expires_on, n.created_at, n.updated_at) FROM public.tk_employee_documents b, LATERAL jsonb_populate_record(b, p_set) n
      WHERE b.ctid = x.ctid AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_documents', to_jsonb(x)) = p_key AND (p_expect IS NULL OR md5(to_jsonb(x)::text) = p_expect) RETURNING to_jsonb(x) INTO v;
  ELSIF p_table = 'tk_employee_notes' THEN
    UPDATE public.tk_employee_notes x SET (title, content, note_date, created_by, created_at, updated_at) = ROW(n.title, n.content, n.note_date, n.created_by, n.created_at, n.updated_at) FROM public.tk_employee_notes b, LATERAL jsonb_populate_record(b, p_set) n
      WHERE b.ctid = x.ctid AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_notes', to_jsonb(x)) = p_key AND (p_expect IS NULL OR md5(to_jsonb(x)::text) = p_expect) RETURNING to_jsonb(x) INTO v;
  ELSIF p_table = 'tk_payroll_profiles' THEN
    UPDATE public.tk_payroll_profiles x SET (status, barema, wage_mode, monthly_wage, hourly_wage, weekly_hours, bv_scale, dependents, holiday_pay_enabled, year_end_bonus_enabled, fixed_bv_monthly, notes, simulation_parameters, created_at, updated_at, holiday_parameters) = ROW(n.status, n.barema, n.wage_mode, n.monthly_wage, n.hourly_wage, n.weekly_hours, n.bv_scale, n.dependents, n.holiday_pay_enabled, n.year_end_bonus_enabled, n.fixed_bv_monthly, n.notes, n.simulation_parameters, n.created_at, n.updated_at, n.holiday_parameters) FROM public.tk_payroll_profiles b, LATERAL jsonb_populate_record(b, p_set) n
      WHERE b.ctid = x.ctid AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_payroll_profiles', to_jsonb(x)) = p_key AND (p_expect IS NULL OR md5(to_jsonb(x)::text) = p_expect) RETURNING to_jsonb(x) INTO v;
  ELSIF p_table = 'tk_payroll_runs' THEN
    UPDATE public.tk_payroll_runs x SET (period_month, status, worked_minutes, worked_day_minutes, worked_special_minutes, gross, rsz_employee, rsz_employer, taxable, bv, net, holiday_pay_reserve, year_end_bonus_reserve, employer_cost, warnings, snapshot, paid_at, paid_by, created_at, updated_at) = ROW(n.period_month, n.status, n.worked_minutes, n.worked_day_minutes, n.worked_special_minutes, n.gross, n.rsz_employee, n.rsz_employer, n.taxable, n.bv, n.net, n.holiday_pay_reserve, n.year_end_bonus_reserve, n.employer_cost, n.warnings, n.snapshot, n.paid_at, n.paid_by, n.created_at, n.updated_at) FROM public.tk_payroll_runs b, LATERAL jsonb_populate_record(b, p_set) n
      WHERE b.ctid = x.ctid AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_payroll_runs', to_jsonb(x)) = p_key AND (p_expect IS NULL OR md5(to_jsonb(x)::text) = p_expect) RETURNING to_jsonb(x) INTO v;
  ELSIF p_table = 'tk_leave_requests' THEN
    UPDATE public.tk_leave_requests x SET (request_type, starts_on, ends_on, hours, note, status, reviewed_by, reviewed_at, review_note, absence_id, created_at, updated_at) = ROW(n.request_type, n.starts_on, n.ends_on, n.hours, n.note, n.status, n.reviewed_by, n.reviewed_at, n.review_note, n.absence_id, n.created_at, n.updated_at) FROM public.tk_leave_requests b, LATERAL jsonb_populate_record(b, p_set) n
      WHERE b.ctid = x.ctid AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_leave_requests', to_jsonb(x)) = p_key AND (p_expect IS NULL OR md5(to_jsonb(x)::text) = p_expect) RETURNING to_jsonb(x) INTO v;
  ELSIF p_table = 'tk_employee_messages' THEN
    UPDATE public.tk_employee_messages x SET (title, body, active, expires_on, created_by, created_at, updated_at) = ROW(n.title, n.body, n.active, n.expires_on, n.created_by, n.created_at, n.updated_at) FROM public.tk_employee_messages b, LATERAL jsonb_populate_record(b, p_set) n
      WHERE b.ctid = x.ctid AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_messages', to_jsonb(x)) = p_key AND (p_expect IS NULL OR md5(to_jsonb(x)::text) = p_expect) RETURNING to_jsonb(x) INTO v;
  ELSIF p_table = 'tk_employee_message_reads' THEN
    UPDATE public.tk_employee_message_reads x SET (read_at) = ROW(n.read_at) FROM public.tk_employee_message_reads b, LATERAL jsonb_populate_record(b, p_set) n
      WHERE b.ctid = x.ctid AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_message_reads', to_jsonb(x)) = p_key AND (p_expect IS NULL OR md5(to_jsonb(x)::text) = p_expect) RETURNING to_jsonb(x) INTO v;
  ELSIF p_table = 'tk_employment_contracts' THEN
    UPDATE public.tk_employment_contracts x SET (contract_type, status, job_title, workplace, starts_on, ends_on, weekly_hours, schedule, wage_mode, wage_amount, joint_committee, trial_clause, notice_clause, extra_clauses, student_yearly_hours, body, params, employer_signed_name, employer_signed_at, employer_signature_image, employee_signed_name, employee_signed_at, employee_signature_image, created_by, created_at, updated_at) = ROW(n.contract_type, n.status, n.job_title, n.workplace, n.starts_on, n.ends_on, n.weekly_hours, n.schedule, n.wage_mode, n.wage_amount, n.joint_committee, n.trial_clause, n.notice_clause, n.extra_clauses, n.student_yearly_hours, n.body, n.params, n.employer_signed_name, n.employer_signed_at, n.employer_signature_image, n.employee_signed_name, n.employee_signed_at, n.employee_signature_image, n.created_by, n.created_at, n.updated_at) FROM public.tk_employment_contracts b, LATERAL jsonb_populate_record(b, p_set) n
      WHERE b.ctid = x.ctid AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employment_contracts', to_jsonb(x)) = p_key AND (p_expect IS NULL OR md5(to_jsonb(x)::text) = p_expect) RETURNING to_jsonb(x) INTO v;
  ELSIF p_table = 'tk_overtime_adjustments' THEN
    UPDATE public.tk_overtime_adjustments x SET (source_week, adjustment_type, minutes, effective_on, note, created_by, leave_request_id, created_at, updated_at) = ROW(n.source_week, n.adjustment_type, n.minutes, n.effective_on, n.note, n.created_by, n.leave_request_id, n.created_at, n.updated_at) FROM public.tk_overtime_adjustments b, LATERAL jsonb_populate_record(b, p_set) n
      WHERE b.ctid = x.ctid AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_overtime_adjustments', to_jsonb(x)) = p_key AND (p_expect IS NULL OR md5(to_jsonb(x)::text) = p_expect) RETURNING to_jsonb(x) INTO v;
  ELSIF p_table = 'tk_overtime_week_notes' THEN
    UPDATE public.tk_overtime_week_notes x SET (note, created_by, created_at) = ROW(n.note, n.created_by, n.created_at) FROM public.tk_overtime_week_notes b, LATERAL jsonb_populate_record(b, p_set) n
      WHERE b.ctid = x.ctid AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_overtime_week_notes', to_jsonb(x)) = p_key AND (p_expect IS NULL OR md5(to_jsonb(x)::text) = p_expect) RETURNING to_jsonb(x) INTO v;
  ELSIF p_table = 'tk_employee_hours_history' THEN
    UPDATE public.tk_employee_hours_history x SET (weekly_hours, daily_schedule, effective_from, created_by, created_at) = ROW(n.weekly_hours, n.daily_schedule, n.effective_from, n.created_by, n.created_at) FROM public.tk_employee_hours_history b, LATERAL jsonb_populate_record(b, p_set) n
      WHERE b.ctid = x.ctid AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_hours_history', to_jsonb(x)) = p_key AND (p_expect IS NULL OR md5(to_jsonb(x)::text) = p_expect) RETURNING to_jsonb(x) INTO v;
  ELSIF p_table = 'tk_calendar_events' THEN
    UPDATE public.tk_calendar_events x SET (title, body, event_date, notify_all, popup_enabled, created_by, created_at, recurrence_unit, recurrence_interval, recurrence_until) = ROW(n.title, n.body, n.event_date, n.notify_all, n.popup_enabled, n.created_by, n.created_at, n.recurrence_unit, n.recurrence_interval, n.recurrence_until) FROM public.tk_calendar_events b, LATERAL jsonb_populate_record(b, p_set) n
      WHERE b.ctid = x.ctid AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_calendar_events', to_jsonb(x)) = p_key AND (p_expect IS NULL OR md5(to_jsonb(x)::text) = p_expect) RETURNING to_jsonb(x) INTO v;
  ELSIF p_table = 'tk_calendar_notification_reads' THEN
    UPDATE public.tk_calendar_notification_reads x SET (read_at) = ROW(n.read_at) FROM public.tk_calendar_notification_reads b, LATERAL jsonb_populate_record(b, p_set) n
      WHERE b.ctid = x.ctid AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_calendar_notification_reads', to_jsonb(x)) = p_key AND (p_expect IS NULL OR md5(to_jsonb(x)::text) = p_expect) RETURNING to_jsonb(x) INTO v;
  ELSIF p_table = 'tk_employee_incidents' THEN
    UPDATE public.tk_employee_incidents x SET (incident_type, occurred_on, ends_on, late_minutes, observation, created_by, created_at, message_id, sent_at) = ROW(n.incident_type, n.occurred_on, n.ends_on, n.late_minutes, n.observation, n.created_by, n.created_at, n.message_id, n.sent_at) FROM public.tk_employee_incidents b, LATERAL jsonb_populate_record(b, p_set) n
      WHERE b.ctid = x.ctid AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_incidents', to_jsonb(x)) = p_key AND (p_expect IS NULL OR md5(to_jsonb(x)::text) = p_expect) RETURNING to_jsonb(x) INTO v;
  ELSIF p_table = 'tk_time_entry_requests' THEN
    UPDATE public.tk_time_entry_requests x SET (clock_in, clock_out, note, status, reviewed_by, reviewed_at, review_note, approved_entry_id, created_at, updated_at) = ROW(n.clock_in, n.clock_out, n.note, n.status, n.reviewed_by, n.reviewed_at, n.review_note, n.approved_entry_id, n.created_at, n.updated_at) FROM public.tk_time_entry_requests b, LATERAL jsonb_populate_record(b, p_set) n
      WHERE b.ctid = x.ctid AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_time_entry_requests', to_jsonb(x)) = p_key AND (p_expect IS NULL OR md5(to_jsonb(x)::text) = p_expect) RETURNING to_jsonb(x) INTO v;
  END IF;
  RETURN v;
END $$;
CREATE FUNCTION public.tk_import_delete_rows(p_table text, p_tenant uuid, p_run uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public SET timezone = 'UTC' AS $$
DECLARE v integer := 0;
BEGIN
  IF p_table = 'tk_time_entries' THEN DELETE FROM public.tk_time_entries x USING public.tk_import_run_rows rr WHERE rr.run_id = p_run AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_time_entries', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF p_table = 'tk_employee_profiles' THEN DELETE FROM public.tk_employee_profiles x USING public.tk_import_run_rows rr WHERE rr.run_id = p_run AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_profiles', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF p_table = 'tk_employee_absences' THEN DELETE FROM public.tk_employee_absences x USING public.tk_import_run_rows rr WHERE rr.run_id = p_run AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_absences', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF p_table = 'tk_employee_documents' THEN DELETE FROM public.tk_employee_documents x USING public.tk_import_run_rows rr WHERE rr.run_id = p_run AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_documents', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF p_table = 'tk_employee_notes' THEN DELETE FROM public.tk_employee_notes x USING public.tk_import_run_rows rr WHERE rr.run_id = p_run AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_notes', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF p_table = 'tk_payroll_profiles' THEN DELETE FROM public.tk_payroll_profiles x USING public.tk_import_run_rows rr WHERE rr.run_id = p_run AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_payroll_profiles', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF p_table = 'tk_payroll_runs' THEN DELETE FROM public.tk_payroll_runs x USING public.tk_import_run_rows rr WHERE rr.run_id = p_run AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_payroll_runs', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF p_table = 'tk_leave_requests' THEN DELETE FROM public.tk_leave_requests x USING public.tk_import_run_rows rr WHERE rr.run_id = p_run AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_leave_requests', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF p_table = 'tk_employee_messages' THEN DELETE FROM public.tk_employee_messages x USING public.tk_import_run_rows rr WHERE rr.run_id = p_run AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_messages', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF p_table = 'tk_employee_message_reads' THEN DELETE FROM public.tk_employee_message_reads x USING public.tk_import_run_rows rr WHERE rr.run_id = p_run AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_message_reads', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF p_table = 'tk_employment_contracts' THEN DELETE FROM public.tk_employment_contracts x USING public.tk_import_run_rows rr WHERE rr.run_id = p_run AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employment_contracts', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF p_table = 'tk_overtime_adjustments' THEN DELETE FROM public.tk_overtime_adjustments x USING public.tk_import_run_rows rr WHERE rr.run_id = p_run AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_overtime_adjustments', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF p_table = 'tk_overtime_week_notes' THEN DELETE FROM public.tk_overtime_week_notes x USING public.tk_import_run_rows rr WHERE rr.run_id = p_run AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_overtime_week_notes', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF p_table = 'tk_employee_hours_history' THEN DELETE FROM public.tk_employee_hours_history x USING public.tk_import_run_rows rr WHERE rr.run_id = p_run AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_hours_history', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF p_table = 'tk_calendar_events' THEN DELETE FROM public.tk_calendar_events x USING public.tk_import_run_rows rr WHERE rr.run_id = p_run AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_calendar_events', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF p_table = 'tk_calendar_notification_reads' THEN DELETE FROM public.tk_calendar_notification_reads x USING public.tk_import_run_rows rr WHERE rr.run_id = p_run AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_calendar_notification_reads', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF p_table = 'tk_employee_incidents' THEN DELETE FROM public.tk_employee_incidents x USING public.tk_import_run_rows rr WHERE rr.run_id = p_run AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_employee_incidents', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  ELSIF p_table = 'tk_time_entry_requests' THEN DELETE FROM public.tk_time_entry_requests x USING public.tk_import_run_rows rr WHERE rr.run_id = p_run AND x.tenant_id = p_tenant AND public.tk_import_row_key('tk_time_entry_requests', to_jsonb(x)) = rr.row_key AND md5(to_jsonb(x)::text) = rr.row_hash;
  END IF;
  GET DIAGNOSTICS v = ROW_COUNT;
  RETURN v;
END $$;
REVOKE ALL ON FUNCTION public.tk_import_patchable(text), public.tk_import_read_row(text, uuid, text), public.tk_import_patch_row(text, uuid, text, jsonb, text), public.tk_import_delete_rows(text, uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Beoordeelde verschillen: alleen de uitdrukkelijk gekozen velden van bestaande rijen.
CREATE FUNCTION public.tk_import_reconcile(p_actor uuid, p_category text, p_changes jsonb, p_source_hash text, p_plan_hash text) RETURNS jsonb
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
    IF p_category = 'tk_payroll_runs' AND v_before->>'status' = 'paid' THEN RAISE EXCEPTION 'TKI_PAID'; END IF;
    v_after := public.tk_import_patch_row(p_category, t, c->>'key', v_set, NULL);
    IF v_after IS NULL THEN RAISE EXCEPTION 'TKI_COUNT'; END IF;
    INSERT INTO public.tk_import_run_rows (run_id, tenant_id, table_name, row_key, row_hash, op, before_values)
      VALUES (v_run, t, p_category, c->>'key', md5(v_after::text), 'update', (SELECT jsonb_object_agg(k, v_before->k) FROM unnest(v_cols || CASE WHEN v_before ? 'updated_at' THEN ARRAY['updated_at'] ELSE '{}'::text[] END) k));
  END LOOP;
  IF p_category = 'tk_time_entries' THEN
    IF EXISTS (SELECT 1 FROM public.tk_time_entries e JOIN public.tk_import_run_rows rr ON rr.run_id = v_run AND rr.row_key = e.id::text WHERE e.clock_out IS NULL) THEN RAISE EXCEPTION 'TKI_OPEN'; END IF;
    IF EXISTS (SELECT 1 FROM public.tk_time_entries e JOIN public.tk_import_run_rows rr ON rr.run_id = v_run AND rr.row_key = e.id::text WHERE e.clock_out <= e.clock_in) THEN RAISE EXCEPTION 'TKI_INVALID'; END IF;
    IF EXISTS (SELECT 1 FROM public.tk_time_entries e JOIN public.tk_import_run_rows rr ON rr.run_id = v_run AND rr.row_key = e.id::text
      JOIN public.tk_time_entries o ON o.employee_id = e.employee_id AND o.id <> e.id AND e.clock_in < coalesce(o.clock_out, 'infinity'::timestamptz) AND o.clock_in < e.clock_out) THEN RAISE EXCEPTION 'TKI_OVERLAP'; END IF;
  END IF;
  RETURN jsonb_build_object('run', v_run, 'written', v_count, 'already', false);
END $$;
REVOKE ALL ON FUNCTION public.tk_import_reconcile(uuid, text, jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_import_reconcile(uuid, text, jsonb, text, text) TO service_role;
ALTER FUNCTION public.tk_import_apply(uuid, text, jsonb, text, text) SET timezone = 'UTC';

-- Terugdraaien: laatste schrijvende stap eerst, en alleen als elke rij nog exact is zoals ze geschreven werd.
CREATE OR REPLACE FUNCTION public.tk_import_rollback(p_run uuid, p_confirmation text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public SET timezone = 'UTC' AS $$
DECLARE t uuid := public.tk_import_guard(); v_run record; v_done integer := 0; v_new uuid; rr record;
BEGIN
  IF p_confirmation IS DISTINCT FROM 'OVERNAME TERUGDRAAIEN' THEN RAISE EXCEPTION 'TKI_CONFIRM_REQUIRED'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('tk_import:' || t::text));
  SELECT r.id, r.kind, r.category, r.rows_written, r.created_at, r.source_hash, r.plan_hash INTO v_run FROM public.tk_import_runs r WHERE r.id = p_run AND r.tenant_id = t AND r.kind IN ('apply', 'reconcile');
  IF NOT FOUND THEN RAISE EXCEPTION 'TKI_NOT_FOUND'; END IF;
  SELECT id INTO v_new FROM public.tk_import_runs WHERE kind = 'rollback' AND of_run = p_run;
  IF FOUND THEN RETURN jsonb_build_object('run', v_new, 'deleted', v_run.rows_written, 'already', true); END IF;
  IF EXISTS (SELECT 1 FROM public.tk_import_runs a WHERE a.tenant_id = t AND a.kind IN ('apply', 'reconcile') AND a.created_at > v_run.created_at
      AND NOT EXISTS (SELECT 1 FROM public.tk_import_runs b WHERE b.kind = 'rollback' AND b.of_run = a.id)) THEN RAISE EXCEPTION 'TKI_ORDER'; END IF;
  IF v_run.category = 'tk_time_entries'
     AND coalesce((SELECT clock_writer FROM public.tk_clock_settings WHERE tenant_id = t), 'standalone') <> 'standalone' THEN RAISE EXCEPTION 'TKI_WRITER'; END IF;
  IF NOT (v_run.category = ANY (public.tk_import_tables())) THEN RAISE EXCEPTION 'TKI_CATEGORY'; END IF;
  INSERT INTO public.tk_import_runs (tenant_id, kind, category, source_hash, plan_hash, rows_written, of_run, actor)
    VALUES (t, 'rollback', v_run.category, v_run.source_hash, v_run.plan_hash, v_run.rows_written, p_run, auth.uid()) RETURNING id INTO v_new;
  IF v_run.kind = 'apply' THEN
    v_done := public.tk_import_delete_rows(v_run.category, t, p_run);
  ELSE
    FOR rr IN SELECT row_key, row_hash, before_values FROM public.tk_import_run_rows WHERE run_id = p_run LOOP
      IF public.tk_import_patch_row(v_run.category, t, rr.row_key, rr.before_values, rr.row_hash) IS NOT NULL THEN v_done := v_done + 1; END IF;
    END LOOP;
  END IF;
  IF v_done <> v_run.rows_written THEN RAISE EXCEPTION 'TKI_CHANGED'; END IF;
  RETURN jsonb_build_object('run', v_new, 'deleted', v_done, 'already', false);
END $$;

-- Private bestanden: reserveren, dan opladen, dan pas vastleggen wat bewezen het eigen object is.
DROP FUNCTION public.tk_import_file_staged(uuid, uuid, uuid, text, text, bigint);
DROP FUNCTION public.tk_import_file_removed(uuid, text);
CREATE FUNCTION public.tk_import_file_reserve(p_actor uuid, p_run uuid, p_document uuid, p_path text, p_sha256 text, p_size bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid := public.tk_import_actor_guard(p_actor); v_doc jsonb; v_last record; v uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('tk_import:' || t::text));
  SELECT d INTO v_doc FROM public.tk_import_runs r, jsonb_array_elements(coalesce(r.summary->'documents', '[]'::jsonb)) d
    WHERE r.id = p_run AND r.tenant_id = t AND r.kind = 'dry_run' AND r.source_format = 'tikklok-cutover-export/1'
      AND r.created_at >= now() - interval '12 hours'
      AND d->>'id' = p_document::text AND d->>'path' = p_path AND d->>'sha256' = p_sha256 AND (d->>'size')::bigint = p_size
    LIMIT 1;
  IF v_doc IS NULL THEN RAISE EXCEPTION 'TKI_FILE_NOT_IN_EXPORT'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tk_employees e WHERE e.id = (v_doc->>'employee_id')::uuid AND e.tenant_id = t) THEN RAISE EXCEPTION 'TKI_FILE_EMPLOYEE'; END IF;
  IF EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'tikklok-documents' AND o.name = p_path) THEN RAISE EXCEPTION 'TKI_FILE_EXISTS'; END IF;
  SELECT f.kind, f.created_at INTO v_last FROM public.tk_import_files f WHERE f.tenant_id = t AND f.storage_path = p_path ORDER BY f.created_at DESC, f.id DESC LIMIT 1;
  IF FOUND AND v_last.kind = 'reserved' AND v_last.created_at > clock_timestamp() - interval '15 minutes' THEN RAISE EXCEPTION 'TKI_FILE_BUSY'; END IF;
  INSERT INTO public.tk_import_files (tenant_id, kind, run_id, document_id, employee_id, storage_path, sha256, byte_size, actor)
    VALUES (t, 'reserved', p_run, p_document, (v_doc->>'employee_id')::uuid, p_path, p_sha256, p_size, p_actor) RETURNING id INTO v;
  RETURN jsonb_build_object('reservation', v);
END $$;
-- p_object_id: het nummer dat de opslag zelf teruggaf op de eigen geslaagde upload. Zonder dat nummer: niets is van ons.
CREATE FUNCTION public.tk_import_file_settle(p_actor uuid, p_reservation uuid, p_object_id text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid := public.tk_import_actor_guard(p_actor); f record; o record; v_last uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('tk_import:' || t::text));
  SELECT * INTO f FROM public.tk_import_files x WHERE x.id = p_reservation AND x.tenant_id = t AND x.kind = 'reserved' AND x.actor = p_actor;
  IF NOT FOUND THEN RAISE EXCEPTION 'TKI_FILE_LOST'; END IF;
  SELECT x.id INTO v_last FROM public.tk_import_files x WHERE x.tenant_id = t AND x.storage_path = f.storage_path ORDER BY x.created_at DESC, x.id DESC LIMIT 1;
  IF v_last IS DISTINCT FROM p_reservation THEN RAISE EXCEPTION 'TKI_FILE_LOST'; END IF;
  IF p_object_id IS NULL THEN
    INSERT INTO public.tk_import_files (tenant_id, kind, run_id, document_id, employee_id, storage_path, sha256, byte_size, actor, reservation_id)
      VALUES (t, 'failed', f.run_id, f.document_id, f.employee_id, f.storage_path, f.sha256, f.byte_size, p_actor, f.id);
    RETURN jsonb_build_object('staged', false);
  END IF;
  SELECT x.id::text AS id, to_jsonb(x)->>'version' AS version INTO o FROM storage.objects x
    WHERE x.bucket_id = 'tikklok-documents' AND x.name = f.storage_path AND x.id::text = p_object_id
      AND (x.metadata->>'size')::bigint = f.byte_size AND x.created_at >= f.created_at;
  IF NOT FOUND THEN RAISE EXCEPTION 'TKI_FILE_LOST'; END IF;
  INSERT INTO public.tk_import_files (tenant_id, kind, run_id, document_id, employee_id, storage_path, sha256, byte_size, actor, reservation_id, object_id, object_version)
    VALUES (t, 'staged', f.run_id, f.document_id, f.employee_id, f.storage_path, f.sha256, f.byte_size, p_actor, f.id, o.id, o.version);
  RETURN jsonb_build_object('staged', true);
END $$;
REVOKE ALL ON FUNCTION public.tk_import_file_reserve(uuid, uuid, uuid, text, text, bigint), public.tk_import_file_settle(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_import_file_reserve(uuid, uuid, uuid, text, text, bigint), public.tk_import_file_settle(uuid, uuid, text) TO service_role;

-- De controle zelf, zonder aanmeldcheck: gedeeld door het scherm en de overschakeling.
CREATE FUNCTION public.tk_cutover_check(t uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_writer text; v_open integer; v_multi integer; v_overlaps integer; v_undecided integer; v_allowed integer; v_active integer; v_logins integer; v_foreign integer;
  d record; v_has boolean; v_fresh boolean := false; v_source_fresh boolean := false; v_frozen boolean := false; v_clean boolean := false; v_current boolean := false; v_ready boolean;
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
  -- Een rij zonder bedrijf, of van een ander bedrijf dan haar medewerker.
  SELECT count(*) INTO v_foreign FROM (
    SELECT x.tenant_id, NULL::uuid AS employee_id, true AS whole FROM public.tk_employees x
    UNION ALL SELECT x.tenant_id, NULL::uuid AS employee_id, true AS whole FROM public.tk_company_settings x
    UNION ALL SELECT x.tenant_id, NULL::uuid AS employee_id, true AS whole FROM public.tk_payroll_settings x
    UNION ALL SELECT x.tenant_id, NULL::uuid AS employee_id, true AS whole FROM public.tk_calendar_settings x
    UNION ALL SELECT x.tenant_id, x.employee_id, false FROM public.tk_time_entries x
    UNION ALL SELECT x.tenant_id, x.employee_id, false FROM public.tk_employee_profiles x
    UNION ALL SELECT x.tenant_id, x.employee_id, false FROM public.tk_employee_absences x
    UNION ALL SELECT x.tenant_id, x.employee_id, false FROM public.tk_employee_documents x
    UNION ALL SELECT x.tenant_id, x.employee_id, false FROM public.tk_employee_notes x
    UNION ALL SELECT x.tenant_id, x.employee_id, false FROM public.tk_payroll_profiles x
    UNION ALL SELECT x.tenant_id, x.employee_id, false FROM public.tk_payroll_runs x
    UNION ALL SELECT x.tenant_id, x.employee_id, false FROM public.tk_leave_requests x
    UNION ALL SELECT x.tenant_id, x.employee_id, false FROM public.tk_employee_messages x
    UNION ALL SELECT x.tenant_id, x.employee_id, false FROM public.tk_employee_message_reads x
    UNION ALL SELECT x.tenant_id, x.employee_id, false FROM public.tk_employment_contracts x
    UNION ALL SELECT x.tenant_id, x.employee_id, false FROM public.tk_overtime_adjustments x
    UNION ALL SELECT x.tenant_id, x.employee_id, false FROM public.tk_overtime_week_notes x
    UNION ALL SELECT x.tenant_id, x.employee_id, false FROM public.tk_employee_hours_history x
    UNION ALL SELECT x.tenant_id, x.employee_id, false FROM public.tk_calendar_events x
    UNION ALL SELECT x.tenant_id, x.employee_id, false FROM public.tk_calendar_notification_reads x
    UNION ALL SELECT x.tenant_id, x.employee_id, false FROM public.tk_employee_incidents x
    UNION ALL SELECT x.tenant_id, x.employee_id, false FROM public.tk_time_entry_requests x
  ) x LEFT JOIN public.tk_employees e ON e.id = x.employee_id
  WHERE x.tenant_id IS NULL OR (NOT x.whole AND x.employee_id IS NOT NULL AND (x.tenant_id = t OR e.tenant_id = t) AND x.tenant_id IS DISTINCT FROM e.tenant_id);
  SELECT r.* INTO d FROM public.tk_import_runs r WHERE r.tenant_id = t AND r.kind = 'dry_run' ORDER BY r.created_at DESC, r.id DESC LIMIT 1;
  v_has := FOUND;
  IF v_has THEN
    v_fresh := d.created_at >= clock_timestamp() - interval '6 hours';
    v_frozen := d.proof_final AND d.source_frozen_at IS NOT NULL AND d.source_exported_at > d.source_frozen_at;
    v_source_fresh := coalesce(d.source_exported_at >= clock_timestamp() - interval '12 hours' AND d.source_exported_at <= clock_timestamp(), false);
    v_clean := d.to_insert = 0 AND d.held = 0 AND d.blockers = 0;
    v_current := coalesce(d.target_fingerprint = public.tk_import_fingerprint_of(t), false);
  END IF;
  v_ready := v_has AND v_fresh AND v_source_fresh AND v_frozen AND v_clean AND v_current AND v_open = 0 AND v_multi = 0 AND v_overlaps = 0 AND v_foreign = 0 AND v_undecided = 0 AND v_allowed >= 1;
  RETURN jsonb_build_object(
    'writer', v_writer, 'open_shifts', v_open, 'multiple_open', v_multi, 'overlaps', v_overlaps, 'foreign_rows', v_foreign, 'undecided', v_undecided,
    'active_employees', v_active, 'logins', v_logins, 'allowed', v_allowed,
    'dry_run', CASE WHEN v_has THEN jsonb_build_object('id', d.id, 'created_at', d.created_at, 'to_insert', d.to_insert, 'held', d.held, 'blockers', d.blockers,
      'source_exported_at', d.source_exported_at, 'source_frozen_at', d.source_frozen_at, 'fresh', v_fresh, 'source_fresh', v_source_fresh, 'frozen', v_frozen, 'clean', v_clean, 'current', v_current,
      'source_format', d.source_format, 'source_kind', d.source_kind, 'source_commit', d.source_commit, 'source_confirmed', d.source_confirmed) ELSE NULL END,
    'ready', v_ready);
END $$;
REVOKE ALL ON FUNCTION public.tk_cutover_check(uuid) FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE FUNCTION public.tk_cutover_preflight() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN RETURN public.tk_cutover_check(public.tk_import_guard()); END $$;

-- Overschakelen: een transactie, alles vergrendeld. p_files zijn de zonet door de server herberekende vingerafdrukken.
CREATE FUNCTION public.tk_cutover_activate(p_actor uuid, p_run uuid, p_target_fingerprint text, p_files jsonb, p_confirmation text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public SET lock_timeout = '15s' AS $$
DECLARE t uuid := public.tk_import_actor_guard(p_actor); v_check jsonb; d record; v_run uuid;
BEGIN
  IF p_confirmation IS DISTINCT FROM 'OUDE TIKKLOK GESTOPT' THEN RAISE EXCEPTION 'TKC_CONFIRM_REQUIRED'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('tk_import:' || t::text));
  LOCK TABLE public.tk_employees, public.tk_company_settings, public.tk_payroll_settings, public.tk_calendar_settings, public.tk_time_entries, public.tk_employee_profiles, public.tk_employee_absences, public.tk_employee_documents, public.tk_employee_notes, public.tk_payroll_profiles, public.tk_payroll_runs, public.tk_leave_requests, public.tk_employee_messages, public.tk_employee_message_reads, public.tk_employment_contracts, public.tk_overtime_adjustments, public.tk_overtime_week_notes, public.tk_employee_hours_history, public.tk_calendar_events, public.tk_calendar_notification_reads, public.tk_employee_incidents, public.tk_time_entry_requests IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.tk_employee_clock_access, public.tk_clock_settings IN SHARE ROW EXCLUSIVE MODE;
  PERFORM 1 FROM storage.objects o WHERE o.bucket_id = 'tikklok-documents' FOR SHARE;
  INSERT INTO public.tk_clock_settings (tenant_id) VALUES (t) ON CONFLICT (tenant_id) DO NOTHING;
  IF (SELECT clock_writer FROM public.tk_clock_settings WHERE tenant_id = t) = 'integrated' THEN RETURN jsonb_build_object('already', true); END IF;
  v_check := public.tk_cutover_check(t);
  IF p_run IS NULL OR v_check->'dry_run'->>'id' IS DISTINCT FROM p_run::text THEN RAISE EXCEPTION 'TKC_PROOF_REPLACED'; END IF;
  IF NOT (v_check->'dry_run'->>'current')::boolean OR p_target_fingerprint IS DISTINCT FROM public.tk_import_fingerprint_of(t) THEN RAISE EXCEPTION 'TKC_TARGET_CHANGED'; END IF;
  IF NOT (v_check->'dry_run'->>'source_fresh')::boolean THEN RAISE EXCEPTION 'TKC_SOURCE_STALE'; END IF;
  IF NOT coalesce((v_check->>'ready')::boolean, false) THEN RAISE EXCEPTION 'TKC_PREFLIGHT'; END IF;
  SELECT r.* INTO d FROM public.tk_import_runs r WHERE r.id = p_run;
  -- Elk document van dit bedrijf: dezelfde inhoud als in het bewijs, zonet opnieuw gelezen.
  IF jsonb_typeof(p_files) IS DISTINCT FROM 'array' OR jsonb_typeof(d.summary->'files') IS DISTINCT FROM 'array'
     OR EXISTS ((SELECT f->>'path', f->>'sha256', (f->>'size')::bigint FROM jsonb_array_elements(p_files) f) EXCEPT (SELECT f->>'path', f->>'sha256', (f->>'size')::bigint FROM jsonb_array_elements(d.summary->'files') f))
     OR EXISTS ((SELECT f->>'path', f->>'sha256', (f->>'size')::bigint FROM jsonb_array_elements(d.summary->'files') f) EXCEPT (SELECT f->>'path', f->>'sha256', (f->>'size')::bigint FROM jsonb_array_elements(p_files) f))
     OR EXISTS (SELECT 1 FROM public.tk_employee_documents x WHERE x.tenant_id = t AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(p_files) f JOIN storage.objects o ON o.bucket_id = 'tikklok-documents' AND o.name = f->>'path'
           WHERE f->>'path' = x.storage_path AND f->>'sha256' ~ '^[0-9a-f]{64}$' AND (f->>'size')::bigint = x.file_size AND (o.metadata->>'size')::bigint = x.file_size))
  THEN RAISE EXCEPTION 'TKC_FILES_CHANGED'; END IF;
  UPDATE public.tk_clock_settings SET clock_writer = 'integrated', updated_by = p_actor, updated_at = now() WHERE tenant_id = t;
  INSERT INTO public.tk_clock_access_events (tenant_id, action, actor, detail) VALUES (t, 'writer_integrated', p_actor, 'Eindbewijs ' || p_run::text);
  INSERT INTO public.tk_import_runs (tenant_id, kind, source_hash, plan_hash, of_run, actor, target_fingerprint, source_manifest_hash, source_exported_at, source_frozen_at, source_format, source_kind, source_commit, source_confirmed, summary)
    VALUES (t, 'activate', d.source_hash, d.plan_hash, p_run, p_actor, p_target_fingerprint, d.source_manifest_hash, d.source_exported_at, d.source_frozen_at, d.source_format, d.source_kind, d.source_commit, d.source_confirmed, jsonb_build_object('check', v_check, 'files', jsonb_array_length(p_files)))
    RETURNING id INTO v_run;
  RETURN jsonb_build_object('already', false, 'run', v_run);
END $$;
REVOKE ALL ON FUNCTION public.tk_cutover_activate(uuid, uuid, text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_cutover_activate(uuid, uuid, text, jsonb, text) TO service_role;

-- Rechtstreeks overschakelen naar Werkbonnen kan niet meer; terug naar de oude tikklok blijft altijd mogelijk (noodrem).
CREATE OR REPLACE FUNCTION public.tk_set_clock_writer(p_writer text, p_confirmation text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'Alleen de beheerder' USING ERRCODE = '42501'; END IF;
  IF p_writer IS NULL OR p_writer NOT IN ('standalone', 'integrated') THEN RAISE EXCEPTION 'TKC_INVALID'; END IF;
  INSERT INTO public.tk_clock_settings (tenant_id) VALUES (public.current_tenant_id()) ON CONFLICT (tenant_id) DO NOTHING;
  IF p_writer = 'integrated' THEN
    IF (SELECT clock_writer FROM public.tk_clock_settings WHERE tenant_id = public.current_tenant_id()) = 'integrated' THEN RETURN; END IF;
    RAISE EXCEPTION 'TKC_USE_CUTOVER';
  END IF;
  UPDATE public.tk_clock_settings SET clock_writer = 'standalone', updated_by = auth.uid(), updated_at = now()
    WHERE tenant_id = public.current_tenant_id() AND clock_writer <> 'standalone';
  IF FOUND THEN INSERT INTO public.tk_clock_access_events (action, actor) VALUES ('writer_standalone', auth.uid()); END IF;
END $$;
