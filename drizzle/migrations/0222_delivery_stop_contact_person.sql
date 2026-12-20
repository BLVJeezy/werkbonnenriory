-- Optionele contactpersoon per klant op een rondbrenglijst; bewaard op de stop zelf, niet op de klantenfiche.
ALTER TABLE public.delivery_stops ADD COLUMN contact_person text;
ALTER TABLE public.delivery_stops ADD CONSTRAINT delivery_stops_contact_person_check
  CHECK (contact_person IS NULL OR (char_length(contact_person) BETWEEN 1 AND 120 AND contact_person = btrim(contact_person) AND contact_person !~ '[[:cntrl:]]'));

-- Alleen de beheerder van het eigen bedrijf vult de contactpersoon in of wist hem; de rondbrenger leest hem via de bestaande leesregels.
-- delivery_round_copy noemt zijn kolommen expliciet en neemt de contactpersoon dus niet mee naar een ander bedrijf.
CREATE FUNCTION public.delivery_stop_contact(_stop uuid, _contact text)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE v_tenant uuid := public.current_tenant_id(); v_contact text := nullif(btrim(coalesce(_contact, '')), '');
BEGIN
  IF auth.uid() IS NULL OR v_tenant IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Alleen de beheerder kan de contactpersoon aanpassen' USING ERRCODE = '42501';
  END IF;
  IF v_contact IS NOT NULL AND (char_length(v_contact) > 120 OR v_contact ~ '[[:cntrl:]]') THEN
    RAISE EXCEPTION 'De naam van de contactpersoon mag maximaal 120 tekens op één regel zijn' USING ERRCODE = '23514';
  END IF;
  UPDATE public.delivery_stops SET contact_person = v_contact WHERE id = _stop AND tenant_id = v_tenant;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Deze klant staat niet op een lijst van dit bedrijf' USING ERRCODE = '42501';
  END IF;
END $function$;

REVOKE ALL ON FUNCTION public.delivery_stop_contact(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delivery_stop_contact(uuid, text) TO authenticated, service_role;