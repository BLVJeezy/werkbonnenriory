-- Time Keeper Pro-pariteit (bron 59da15ae: migraties 0013 en 0014) — NOG NIET TOEGEPAST.
-- Staat bewust buiten drizzle/migrations en het journaal. Additief; onafhankelijk van de
-- andere bestanden in deze map. Pas ongewijzigd toe als één migratie.

-- 1. Bevestigde vervangingsdagen en feestdagloon per medewerker (bron 0013).
ALTER TABLE public.tk_payroll_profiles ADD COLUMN IF NOT EXISTS holiday_parameters jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.tk_payroll_profiles ADD CONSTRAINT tk_payroll_holiday_parameters_array CHECK (jsonb_typeof(holiday_parameters) = 'array');
COMMENT ON COLUMN public.tk_payroll_profiles.holiday_parameters IS 'Admin-confirmed statutory holiday replacement dates and pay overrides; payroll snapshots preserve historical calculations.';

-- 2. Weeklogboek: verklaring bij een afgesloten week met te weinig uren (bron 0014).
CREATE TABLE public.tk_overtime_week_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.tk_employees(id) ON DELETE CASCADE,
  week_start date NOT NULL,
  note text NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (employee_id, week_start)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tk_overtime_week_notes TO authenticated;
GRANT ALL ON public.tk_overtime_week_notes TO service_role;
ALTER TABLE public.tk_overtime_week_notes ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tk_admin_manage" ON public.tk_overtime_week_notes FOR ALL TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin')))
  WITH CHECK ((SELECT public.has_role((SELECT auth.uid()), 'admin')));

-- 3. Overuren per week als standaard voor NIEUWE dossiers (bron 0014).
ALTER TABLE public.tk_employee_profiles ALTER COLUMN overtime_calculation_mode SET DEFAULT 'weekly';

-- 4. BEWUST NIET IN DIT BESTAND: de bron zette ook alle bestaande dossiers op 'weekly'
--    (UPDATE employee_profiles SET overtime_calculation_mode = 'weekly'). Dat wijzigt saldi van
--    bestaande medewerkers en hoort bij de gecontroleerde overdracht: eerst de droge run van de
--    reconciliatie nakijken, dan per medewerker bevestigen (docs/time-keeper-integration.md).
