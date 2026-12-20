-- Zelf bewaarde volgorde van de adressen op een rondbrenglijst. NULL = nog geen bewaarde volgorde: de lijst blijft dan in de bestaande volgorde (postcode, straat).
ALTER TABLE public.delivery_stops ADD COLUMN position integer;
ALTER TABLE public.delivery_stops ADD CONSTRAINT delivery_stops_position_check CHECK (position IS NULL OR position >= 1);
CREATE INDEX delivery_stops_round_position_idx ON public.delivery_stops (round_id, position);

-- Alleen de beheerder van het eigen bedrijf bewaart de volgorde, voor de hele lijst in één keer. De meegegeven adressen moeten precies
-- de adressen van die lijst zijn; anders is de lijst intussen gewijzigd en wordt niets bewaard. Status, opmerking en contactpersoon blijven ongemoeid.
CREATE FUNCTION public.delivery_round_order(_round uuid, _stops uuid[])
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE v_tenant uuid := public.current_tenant_id(); v_given integer := coalesce(cardinality(_stops), 0); v_have integer; v_match integer;
BEGIN
  IF auth.uid() IS NULL OR v_tenant IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Alleen de beheerder kan de volgorde van een rondbrenglijst bewaren' USING ERRCODE = '42501';
  END IF;
  -- De lijst vergrendelen: een adres dat tegelijk wordt toegevoegd wacht en komt daarna achteraan.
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
  UPDATE public.delivery_stops s SET position = o.ord::integer
    FROM unnest(_stops) WITH ORDINALITY AS o(id, ord)
   WHERE s.id = o.id AND s.round_id = _round AND s.tenant_id = v_tenant;
  RETURN v_given;
END $function$;

REVOKE ALL ON FUNCTION public.delivery_round_order(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delivery_round_order(uuid, uuid[]) TO authenticated, service_role;