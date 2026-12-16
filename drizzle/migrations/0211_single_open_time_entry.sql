-- Eén lopende tijdregistratie per taak. Een tweede "Start" terwijl de klok al loopt
-- (dubbel tikken, traag netwerk, twee toestellen) werd een tweede lopende regel, en de
-- tijd telde dan dubbel of driedubbel op de werkbon.
-- De trigger slaat zo'n tweede start stil over, zodat ook een oudere versie van de app
-- geen foutmelding krijgt; de unieke index vangt twee gelijktijdige aanvragen op.
CREATE OR REPLACE FUNCTION public.tg_single_open_time_entry()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.ended_at IS NULL AND EXISTS (
    SELECT 1 FROM public.time_entries e
    WHERE e.work_order_id = NEW.work_order_id AND e.ended_at IS NULL
  ) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.tg_single_open_time_entry() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS a0_single_open_entry ON public.time_entries;
CREATE TRIGGER a0_single_open_entry
  BEFORE INSERT ON public.time_entries
  FOR EACH ROW EXECUTE FUNCTION public.tg_single_open_time_entry();

CREATE UNIQUE INDEX IF NOT EXISTS time_entries_one_open_per_work_order
  ON public.time_entries (work_order_id) WHERE ended_at IS NULL;
