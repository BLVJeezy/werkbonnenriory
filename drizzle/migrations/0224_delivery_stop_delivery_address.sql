-- Optioneel leveradres op de stop zelf: altijd volledig of helemaal leeg. De oorspronkelijke adreskolommen blijven de terugvaloptie
-- (ze zijn bij het samenstellen vastgelegd en kunnen van een klant of een project komen); klanten en projecten worden nooit aangeraakt.
ALTER TABLE public.delivery_stops ADD COLUMN delivery_street text;
ALTER TABLE public.delivery_stops ADD COLUMN delivery_house_number text;
ALTER TABLE public.delivery_stops ADD COLUMN delivery_postal_code text;
ALTER TABLE public.delivery_stops ADD COLUMN delivery_city text;
-- Het adres is gewijzigd nadat de volgorde bewaard werd: de volgorde blijft staan, de beheerder krijgt de hint om opnieuw te laten voorstellen.
ALTER TABLE public.delivery_stops ADD COLUMN reorder_hint boolean NOT NULL DEFAULT false;
ALTER TABLE public.delivery_stops ADD CONSTRAINT delivery_stops_delivery_address_check CHECK (
  (delivery_street IS NULL AND delivery_house_number IS NULL AND delivery_postal_code IS NULL AND delivery_city IS NULL)
  OR (delivery_street IS NOT NULL AND delivery_house_number IS NOT NULL AND delivery_postal_code IS NOT NULL AND delivery_city IS NOT NULL
      AND delivery_street = btrim(delivery_street) AND char_length(delivery_street) BETWEEN 1 AND 120
      AND delivery_house_number = btrim(delivery_house_number) AND char_length(delivery_house_number) BETWEEN 1 AND 20
      AND delivery_city = btrim(delivery_city) AND char_length(delivery_city) BETWEEN 1 AND 80
      AND delivery_postal_code ~ '^[A-Z0-9][A-Z0-9 -]{2,9}$' AND delivery_postal_code ~ '[0-9]' AND delivery_postal_code = btrim(delivery_postal_code)
      AND (delivery_street || delivery_house_number || delivery_city) !~ '[[:cntrl:]]')
);

-- Leveradres invullen, wijzigen of wissen (alle vier leeg): alleen de beheerder van het eigen bedrijf, in één bewerking.
-- delivery_round_copy noemt zijn kolommen expliciet en neemt het leveradres dus niet mee naar een ander bedrijf.
CREATE FUNCTION public.delivery_stop_address(_stop uuid, _street text, _house_number text, _postal_code text, _city text)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE v_tenant uuid := public.current_tenant_id();
  v_street text := nullif(btrim(coalesce(_street, '')), '');
  v_nr text := nullif(btrim(coalesce(_house_number, '')), '');
  v_pc text := nullif(upper(regexp_replace(btrim(coalesce(_postal_code, '')), '\s+', ' ', 'g')), '');
  v_city text := nullif(btrim(coalesce(_city, '')), '');
  v_given integer := (v_street IS NOT NULL)::int + (v_nr IS NOT NULL)::int + (v_pc IS NOT NULL)::int + (v_city IS NOT NULL)::int;
  s public.delivery_stops%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR v_tenant IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Alleen de beheerder kan het leveradres aanpassen' USING ERRCODE = '42501';
  END IF;
  IF v_given NOT IN (0, 4) THEN
    RAISE EXCEPTION 'Vul straat, nummer, postcode en plaats alle vier in, of laat ze alle vier leeg om het leveradres te wissen' USING ERRCODE = '23514';
  END IF;
  IF v_given = 4 AND (char_length(v_street) > 120 OR char_length(v_nr) > 20 OR char_length(v_city) > 80
      OR (v_street || v_nr || v_city) ~ '[[:cntrl:]]' OR v_pc !~ '^[A-Z0-9][A-Z0-9 -]{2,9}$' OR v_pc !~ '[0-9]') THEN
    RAISE EXCEPTION 'Ongeldig leveradres: controleer straat, nummer, postcode en plaats' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO s FROM public.delivery_stops WHERE id = _stop AND tenant_id = v_tenant FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Deze klant staat niet op een lijst van dit bedrijf' USING ERRCODE = '42501';
  END IF;
  UPDATE public.delivery_stops
     SET delivery_street = v_street, delivery_house_number = v_nr, delivery_postal_code = v_pc, delivery_city = v_city,
         reorder_hint = reorder_hint OR (position IS NOT NULL AND
           (coalesce(v_street, s.street), coalesce(v_nr, s.house_number), coalesce(v_pc, s.postal_code), coalesce(v_city, s.city))
           IS DISTINCT FROM
           (CASE WHEN s.delivery_street IS NULL THEN s.street ELSE s.delivery_street END,
            CASE WHEN s.delivery_street IS NULL THEN s.house_number ELSE s.delivery_house_number END,
            CASE WHEN s.delivery_street IS NULL THEN s.postal_code ELSE s.delivery_postal_code END,
            CASE WHEN s.delivery_street IS NULL THEN s.city ELSE s.delivery_city END))
   WHERE id = _stop AND tenant_id = v_tenant;
END $function$;

REVOKE ALL ON FUNCTION public.delivery_stop_address(uuid, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delivery_stop_address(uuid, text, text, text, text) TO authenticated, service_role;

-- Volgorde bewaren zoals voorheen; een opnieuw bewaarde volgorde wist de hint dat een adres intussen gewijzigd is.
CREATE OR REPLACE FUNCTION public.delivery_round_order(_round uuid, _stops uuid[])
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE v_tenant uuid := public.current_tenant_id(); v_given integer := coalesce(cardinality(_stops), 0); v_have integer; v_match integer;
BEGIN
  IF auth.uid() IS NULL OR v_tenant IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Alleen de beheerder kan de volgorde van een rondbrenglijst bewaren' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.delivery_rounds r WHERE r.id = _round AND r.tenant_id = v_tenant FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Deze lijst bestaat niet meer' USING ERRCODE = '42501';
  END IF;
  IF v_given = 0 OR v_given > 5000 OR array_position(_stops, NULL) IS NOT NULL
     OR (SELECT count(DISTINCT x) FROM unnest(_stops) AS x) <> v_given THEN
    RAISE EXCEPTION 'Ongeldige volgorde: elk adres van de lijst moet precies één keer voorkomen' USING ERRCODE = '23514';
  END IF;
  PERFORM 1 FROM public.delivery_stops s WHERE s.round_id = _round AND s.tenant_id = v_tenant ORDER BY s.id FOR UPDATE;
  SELECT count(*), count(*) FILTER (WHERE s.id = ANY (_stops)) INTO v_have, v_match
    FROM public.delivery_stops s WHERE s.round_id = _round AND s.tenant_id = v_tenant;
  IF v_have <> v_given OR v_match <> v_given THEN
    RAISE EXCEPTION 'De lijst is intussen gewijzigd. Laad de lijst opnieuw en bewaar de volgorde nog eens.' USING ERRCODE = '23514';
  END IF;
  UPDATE public.delivery_stops s SET position = o.ord::integer, reorder_hint = false
    FROM unnest(_stops) WITH ORDINALITY AS o(id, ord)
   WHERE s.id = o.id AND s.round_id = _round AND s.tenant_id = v_tenant;
  RETURN v_given;
END $function$;