-- TIKKLOK-CUTOVER-2027 (3/3) · draft "Tikklok volledige veilige overstap 01-01-2027".
-- REBASE-LABEL: hoort bij 0242/0243 van deze draft; alleen samen hernummeren. Raakt geen bestaande objecten.
-- Leest uitsluitend de structuur van de tikkloktabellen: welke velden verplicht zijn en welke een vaste
-- standaardwaarde hebben. De overname gebruikt dit om een leeg veld uit de oude tikklok zichtbaar aan te vullen met de
-- standaardwaarde van Werkbonnen, of de rij tegen te houden als er geen vaste standaardwaarde bestaat.
-- Geen gegevens, geen dynamische SQL. Alleen de server kan dit aanroepen.
CREATE FUNCTION public.tk_import_target_columns() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(jsonb_object_agg(t.table_name, jsonb_build_object('defaults', t.defaults, 'required', t.required)), '{}'::jsonb)
  FROM (
    SELECT c.table_name,
      coalesce(jsonb_object_agg(c.column_name, c.constant) FILTER (WHERE c.constant IS NOT NULL), '{}'::jsonb) AS defaults,
      coalesce(jsonb_agg(c.column_name ORDER BY c.column_name) FILTER (WHERE c.constant IS NULL), '[]'::jsonb) AS required
    FROM (
      SELECT a.table_name::text AS table_name, a.column_name::text AS column_name,
        CASE
          WHEN a.column_default ~ '^''.*''::text$' THEN to_jsonb(replace(substring(a.column_default from '^''(.*)''::text$'), '''''', ''''))
          WHEN a.column_default ~ '^''.*''::jsonb$' THEN (replace(substring(a.column_default from '^''(.*)''::jsonb$'), '''''', ''''))::jsonb
          WHEN a.column_default ~ '^-?[0-9]+(\.[0-9]+)?$' THEN to_jsonb(a.column_default::numeric)
          WHEN a.column_default IN ('true', 'false') THEN to_jsonb(a.column_default::boolean)
        END AS constant
      FROM information_schema.columns a
      WHERE a.table_schema = 'public' AND a.is_nullable = 'NO' AND a.column_name <> 'tenant_id'
        AND a.table_name IN ('tk_time_entries','tk_employee_profiles','tk_employee_absences','tk_employee_documents','tk_employee_notes','tk_payroll_profiles','tk_payroll_runs','tk_leave_requests','tk_employee_messages','tk_employee_message_reads','tk_employment_contracts','tk_overtime_adjustments','tk_overtime_week_notes','tk_employee_hours_history','tk_calendar_events','tk_calendar_notification_reads','tk_employee_incidents','tk_time_entry_requests')
    ) c GROUP BY c.table_name
  ) t
$$;
REVOKE ALL ON FUNCTION public.tk_import_target_columns() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_import_target_columns() TO service_role;