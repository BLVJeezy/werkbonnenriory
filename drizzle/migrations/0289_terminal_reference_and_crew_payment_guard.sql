-- Optionele referentie van de terminalbon en bewaking van de betaalvelden op de werkbon.
ALTER TABLE public.work_orders ADD COLUMN IF NOT EXISTS paid_terminal_ref text;
COMMENT ON COLUMN public.work_orders.paid_terminal_ref IS 'Optionele referentie van de terminal- of kassabon bij het werkelijk ontvangen bedrag';
-- Wie al mag afrekenen, mag ook de optionele terminalbon noteren; niemand krijgt er toegang bij.
CREATE OR REPLACE FUNCTION public.crew_execute_work_order(_id uuid, _patch jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_old public.work_orders%ROWTYPE; v_next public.work_orders%ROWTYPE;
  v_allowed text[] := ARRAY['status','work_notes','warranty','no_intervention','no_answer_at','signature','signed_name','signed_at'];
BEGIN
  IF NOT public.crew_is_restricted() THEN RAISE EXCEPTION 'Alleen voor ploegen met afgeschermde gegevens' USING ERRCODE = '42501'; END IF;
  IF NOT public.crew_hides_prices() THEN v_allowed := v_allowed || ARRAY['paid_amount','paid_method','paid_at','distance_km','paid_terminal_ref']; END IF;
  IF _patch IS NULL OR jsonb_typeof(_patch) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(_patch) k WHERE NOT k = ANY (v_allowed)) THEN
    RAISE EXCEPTION 'Alleen uitvoeringsvelden toegestaan' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_old FROM public.work_orders
   WHERE id = _id AND technician_id = public.my_technician_id() AND tenant_id = public.current_tenant_id() FOR UPDATE;
  IF NOT FOUND OR v_old.status = 'afgetekend' THEN RAISE EXCEPTION 'Geen uitvoerbare taak voor deze ploeg' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_next FROM jsonb_populate_record(v_old, _patch);
  IF v_next.status IS DISTINCT FROM v_old.status AND v_next.status NOT IN ('toegewezen', 'bezig', 'afgetekend') THEN
    RAISE EXCEPTION 'Ongeldige uitvoeringsstatus' USING ERRCODE = '42501';
  END IF;
  UPDATE public.work_orders SET status = v_next.status, work_notes = v_next.work_notes, warranty = v_next.warranty,
    no_intervention = v_next.no_intervention, no_answer_at = v_next.no_answer_at,
    signature = v_next.signature, signed_name = v_next.signed_name, signed_at = v_next.signed_at,
    paid_amount = v_next.paid_amount, paid_method = v_next.paid_method, paid_at = v_next.paid_at, distance_km = v_next.distance_km,
    paid_terminal_ref = v_next.paid_terminal_ref
  WHERE id = v_old.id;
END $$;

CREATE OR REPLACE FUNCTION public.tk_my_execute_work_order(p_work_order_id uuid, p_patch jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_old public.work_orders%ROWTYPE; v_next public.work_orders%ROWTYPE;
  v_allowed text[] := ARRAY['status','work_notes','warranty','no_intervention','no_answer_at','signature','signed_name','signed_at','paid_amount','paid_method','paid_at','paid_terminal_ref'];
BEGIN
  IF public.tk_my_employee_id() IS NULL THEN RAISE EXCEPTION 'Geen actieve medewerker' USING ERRCODE='42501'; END IF;
  IF p_patch IS NULL OR jsonb_typeof(p_patch)<>'object' OR EXISTS (
    SELECT 1 FROM jsonb_object_keys(p_patch) k WHERE NOT k=ANY(v_allowed)
  ) THEN RAISE EXCEPTION 'Alleen uitvoeringsvelden toegestaan' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_old FROM public.work_orders WHERE id=p_work_order_id AND technician_id=public.my_technician_id()
     AND tenant_id=(SELECT e.tenant_id FROM public.tk_employees e WHERE e.id=public.tk_my_employee_id())
     AND tenant_id=coalesce(public.current_tenant_id(),tenant_id) FOR UPDATE;
  IF NOT FOUND OR v_old.status='afgetekend' OR v_old.not_needed OR v_old.status='offerte' THEN
    RAISE EXCEPTION 'Geen uitvoerbare taak voor deze ploeg' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_next FROM jsonb_populate_record(v_old,p_patch);
  UPDATE public.work_orders SET status=v_next.status,work_notes=v_next.work_notes,warranty=v_next.warranty,
    no_intervention=v_next.no_intervention,no_answer_at=v_next.no_answer_at,
    signature=v_next.signature,signed_name=v_next.signed_name,signed_at=v_next.signed_at,
    paid_amount=v_next.paid_amount,paid_method=v_next.paid_method,paid_at=v_next.paid_at,
    paid_terminal_ref=v_next.paid_terminal_ref
  WHERE id=v_old.id AND tenant_id=v_old.tenant_id;
END $function$;

CREATE OR REPLACE FUNCTION public.tk_guard_employee_work_order() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_crew uuid;
  v_payment boolean;
  v_allowed text[] := ARRAY[
    'status', 'work_notes', 'warranty', 'no_intervention', 'no_answer_at',
    'signature', 'signed_name', 'signed_at', 'paid_amount', 'paid_method', 'paid_at', 'paid_terminal_ref'
  ];
BEGIN
  -- Automatische gevolgen van een andere handeling (bv. werkbonnummer bij de eerste tijdregistratie) zijn geen invoer van de medewerker.
  IF pg_trigger_depth() > 1 THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF v_uid IS NOT NULL AND NOT public.has_role(v_uid, 'admin')
     AND EXISTS (SELECT 1 FROM public.tk_employees e WHERE e.user_id = v_uid)
     AND NOT EXISTS (SELECT 1 FROM public.technicians t WHERE t.user_id = v_uid) THEN
    IF TG_OP <> 'UPDATE' THEN
      RAISE EXCEPTION 'Alleen de beheerder kan taken aanmaken of verwijderen' USING ERRCODE = '42501';
    END IF;
    v_crew := public.my_technician_id();
    IF public.tk_my_employee_id() IS NULL OR v_crew IS NULL OR OLD.technician_id IS DISTINCT FROM v_crew THEN
      RAISE EXCEPTION 'Geen actieve goedgekeurde ploeg voor deze taak' USING ERRCODE = '42501';
    END IF;
    IF (to_jsonb(NEW) - v_allowed) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed) THEN
      RAISE EXCEPTION 'Medewerkers kunnen alleen de uitvoering van een taak bijwerken' USING ERRCODE = '42501';
    END IF;
    IF OLD.status = 'afgetekend' THEN
      IF NOT public.my_crew_sees_signed() OR OLD.paid_at IS NOT NULL
        OR EXISTS (SELECT 1 FROM public.invoices i WHERE i.work_order_id = OLD.id)
        OR NEW.status <> 'toegewezen' OR NEW.signature IS NOT NULL OR NEW.signed_name IS NOT NULL OR NEW.signed_at IS NOT NULL
        OR (to_jsonb(NEW) - ARRAY['status','signature','signed_name','signed_at'])
           IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','signature','signed_name','signed_at']) THEN
        RAISE EXCEPTION 'Afgetekende werkbon kan niet worden gewijzigd' USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.status IS DISTINCT FROM OLD.status AND NEW.status NOT IN ('bezig', 'afgetekend') THEN
      RAISE EXCEPTION 'Ongeldige uitvoeringsstatus' USING ERRCODE = '42501';
    END IF;
    SELECT can_payment INTO v_payment FROM public.technicians WHERE id = v_crew;
    IF (NEW.paid_amount IS DISTINCT FROM OLD.paid_amount OR NEW.paid_method IS DISTINCT FROM OLD.paid_method OR NEW.paid_at IS DISTINCT FROM OLD.paid_at
        OR NEW.paid_terminal_ref IS DISTINCT FROM OLD.paid_terminal_ref)
      AND NOT coalesce(v_payment, false) THEN
      RAISE EXCEPTION 'Deze ploeg mag niet afrekenen' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

-- Het scherm toont afrekenen alleen aan ploegen die mogen afrekenen en prijzen zien; de gegevenslaag bewaakt nu hetzelfde,
-- voor elke aanmelding die geen beheerder is (ploeglogin, afgeschermde ploeg, persoonlijke medewerkerlogin).
CREATE OR REPLACE FUNCTION public.guard_work_order_payment_fields() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := auth.uid(); v_crew uuid; v_ok boolean;
BEGIN
  IF pg_trigger_depth() > 1 OR v_uid IS NULL OR public.has_role(v_uid, 'admin') THEN RETURN NEW; END IF;
  IF NEW.paid_amount IS NOT DISTINCT FROM OLD.paid_amount AND NEW.paid_method IS NOT DISTINCT FROM OLD.paid_method
     AND NEW.paid_at IS NOT DISTINCT FROM OLD.paid_at AND NEW.paid_terminal_ref IS NOT DISTINCT FROM OLD.paid_terminal_ref THEN
    RETURN NEW;
  END IF;
  v_crew := public.my_technician_id();
  SELECT t.can_payment AND t.show_prices INTO v_ok FROM public.technicians t WHERE t.id = v_crew;
  IF v_crew IS NULL OR OLD.technician_id IS DISTINCT FROM v_crew OR NOT coalesce(v_ok, false) THEN
    RAISE EXCEPTION 'Deze ploeg mag niet afrekenen' USING ERRCODE = '42501';
  END IF;
  IF OLD.paid_at IS NOT NULL THEN
    RAISE EXCEPTION 'Deze werkbon is al afgerekend; alleen de beheerder kan de betaling aanpassen' USING ERRCODE = '42501';
  END IF;
  IF NEW.paid_at IS NULL OR NEW.paid_amount IS NULL OR NEW.paid_amount <= 0 OR NEW.paid_amount <> round(NEW.paid_amount, 2) THEN
    RAISE EXCEPTION 'Vul het werkelijk ontvangen bedrag in, groter dan nul en op de cent' USING ERRCODE = '22023';
  END IF;
  IF NEW.paid_method IS NULL OR NEW.paid_method NOT IN ('cash', 'Bancontact', 'overschrijving') THEN
    RAISE EXCEPTION 'Ongeldige betaalwijze' USING ERRCODE = '22023';
  END IF;
  IF NEW.paid_terminal_ref IS NOT NULL AND (NEW.paid_method <> 'Bancontact' OR char_length(NEW.paid_terminal_ref) > 60 OR btrim(NEW.paid_terminal_ref) = '') THEN
    RAISE EXCEPTION 'Een referentie van de terminalbon kan alleen bij Bancontact, met hoogstens 60 tekens' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_work_order_payment_fields() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS a1_crew_payment_guard ON public.work_orders;
CREATE TRIGGER a1_crew_payment_guard BEFORE UPDATE ON public.work_orders
  FOR EACH ROW EXECUTE FUNCTION public.guard_work_order_payment_fields();
