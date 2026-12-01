-- NIET TOEGEPAST. Apart en bewust los van timekeeper_parity.sql.
--
-- Time Keeper Pro (commit 59da15ae, migratie 0014) zette in één beweging ALLE bestaande
-- personeelsfiches op wekelijkse overurenberekening. Dat verandert het overurensaldo van elke
-- medewerker die nu nog 'daily' heeft. Daarom staat die stap hier apart: pas uitvoeren nadat de
-- eigenaar per medewerker het saldo vóór en na heeft nagekeken (scherm Overuren), en nadat
-- timekeeper_parity.sql is toegepast.
--
-- Terugdraaien: de oude waarde per fiche wordt eerst bewaard in tk_overtime_mode_backup.
CREATE TABLE IF NOT EXISTS public.tk_overtime_mode_backup (
  employee_id uuid PRIMARY KEY REFERENCES public.tk_employees(id) ON DELETE CASCADE,
  previous_mode text NOT NULL,
  switched_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.tk_overtime_mode_backup ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tk_overtime_mode_backup FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.tk_overtime_mode_backup TO service_role;

INSERT INTO public.tk_overtime_mode_backup (employee_id, previous_mode)
  SELECT employee_id, overtime_calculation_mode FROM public.tk_employee_profiles
  WHERE overtime_calculation_mode <> 'weekly'
  ON CONFLICT (employee_id) DO NOTHING;

UPDATE public.tk_employee_profiles SET overtime_calculation_mode = 'weekly'
  WHERE overtime_calculation_mode <> 'weekly';
