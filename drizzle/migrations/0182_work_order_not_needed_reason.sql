ALTER TABLE public.work_orders
  ADD COLUMN IF NOT EXISTS not_needed_reason text,
  ADD COLUMN IF NOT EXISTS not_needed_at timestamptz,
  ADD COLUMN IF NOT EXISTS not_needed_by uuid;

COMMENT ON COLUMN public.work_orders.not_needed_reason IS 'Interne reden waarom de taak als niet meer nodig is weggezet; nooit naar klant, portaal, sms of mail.';
COMMENT ON COLUMN public.work_orders.not_needed_at IS 'Moment waarop de taak als niet meer nodig is weggezet; leeg bij oude markeringen.';

-- Bewaakt nieuwe markeringen: reden verplicht, reden + moment atomair met not_needed.
CREATE OR REPLACE FUNCTION public.guard_work_order_not_needed()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  was boolean := CASE WHEN TG_OP = 'UPDATE' THEN COALESCE(OLD.not_needed, false) ELSE false END;
BEGIN
  IF COALESCE(NEW.not_needed, false) AND NOT was THEN
    NEW.not_needed_reason := NULLIF(left(btrim(COALESCE(NEW.not_needed_reason, ''), E' \t\n\r\u00a0'), 1000), '');
    IF NEW.not_needed_reason IS NULL THEN
      RAISE EXCEPTION 'Geef een reden op waarom deze taak niet meer nodig is.' USING ERRCODE = '23514';
    END IF;
    NEW.not_needed_at := now();
    NEW.not_needed_by := auth.uid();
  ELSIF NOT COALESCE(NEW.not_needed, false) THEN
    NEW.not_needed_reason := NULL;
    NEW.not_needed_at := NULL;
    NEW.not_needed_by := NULL;
  ELSE
    NEW.not_needed_reason := OLD.not_needed_reason;
    NEW.not_needed_at := OLD.not_needed_at;
    NEW.not_needed_by := OLD.not_needed_by;
  END IF;
  RETURN NEW;
END $$;

REVOKE EXECUTE ON FUNCTION public.guard_work_order_not_needed() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS guard_work_order_not_needed ON public.work_orders;
CREATE TRIGGER guard_work_order_not_needed
  BEFORE INSERT OR UPDATE ON public.work_orders
  FOR EACH ROW EXECUTE FUNCTION public.guard_work_order_not_needed();

CREATE INDEX IF NOT EXISTS work_orders_not_needed_idx ON public.work_orders (not_needed_at DESC NULLS LAST) WHERE not_needed;