-- Rondbrenglijsten: de beheerder wijst een lijst klanten toe aan één medewerker, die per adres afvinkt of meldt dat de aflevering niet lukte.
CREATE TABLE public.delivery_rounds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  name text NOT NULL,
  employee_id uuid REFERENCES public.tk_employees(id) ON DELETE SET NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX delivery_rounds_tenant_idx ON public.delivery_rounds (tenant_id, created_at DESC);
CREATE INDEX delivery_rounds_employee_idx ON public.delivery_rounds (employee_id);

-- Naam en adres worden vastgelegd bij het samenstellen: de medewerker leest de klantenfiche zelf niet.
CREATE TABLE public.delivery_stops (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  round_id uuid NOT NULL REFERENCES public.delivery_rounds(id) ON DELETE CASCADE,
  customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL,
  customer_name text NOT NULL,
  street text,
  house_number text,
  postal_code text,
  city text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'geleverd', 'mislukt')),
  note text,
  done_at timestamptz,
  done_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (round_id, customer_id)
);
CREATE INDEX delivery_stops_tenant_idx ON public.delivery_stops (tenant_id);
CREATE INDEX delivery_stops_customer_idx ON public.delivery_stops (customer_id);

-- Schrijven gebeurt via de functies hieronder; rechtstreeks kan de beheerder alleen hernoemen, anders toewijzen en verwijderen.
GRANT SELECT, UPDATE, DELETE ON public.delivery_rounds TO authenticated;
GRANT SELECT, DELETE ON public.delivery_stops TO authenticated;
GRANT ALL ON public.delivery_rounds, public.delivery_stops TO service_role;
ALTER TABLE public.delivery_rounds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_stops ENABLE ROW LEVEL SECURITY;

CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.delivery_rounds FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id();
CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON public.delivery_rounds FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('tk_employees', 'employee_id');
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.delivery_stops FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('delivery_rounds', 'round_id');
CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON public.delivery_stops FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('delivery_rounds', 'round_id');

CREATE POLICY tenant_isolation ON public.delivery_rounds AS RESTRICTIVE FOR ALL TO authenticated
  USING (tenant_id = (SELECT public.current_tenant_id())) WITH CHECK (tenant_id = (SELECT public.current_tenant_id()));
CREATE POLICY tenant_isolation ON public.delivery_stops AS RESTRICTIVE FOR ALL TO authenticated
  USING (tenant_id = (SELECT public.current_tenant_id())) WITH CHECK (tenant_id = (SELECT public.current_tenant_id()));

CREATE POLICY "read own or admin" ON public.delivery_rounds FOR SELECT TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin')) OR employee_id = (SELECT public.tk_my_employee_id()));
CREATE POLICY "admin update" ON public.delivery_rounds FOR UPDATE TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'))) WITH CHECK ((SELECT public.has_role((SELECT auth.uid()), 'admin')));
CREATE POLICY "admin delete" ON public.delivery_rounds FOR DELETE TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin')));
CREATE POLICY "read own or admin" ON public.delivery_stops FOR SELECT TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'))
      OR round_id IN (SELECT r.id FROM public.delivery_rounds r WHERE r.employee_id = (SELECT public.tk_my_employee_id())));
CREATE POLICY "admin delete" ON public.delivery_stops FOR DELETE TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin')));

-- Nieuwe lijst (zonder _round) of klanten toevoegen aan een bestaande lijst; een klant komt nooit twee keer op dezelfde lijst.
CREATE FUNCTION public.delivery_round_save(_round uuid, _name text, _employee uuid, _customers uuid[])
 RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE v_tenant uuid := public.current_tenant_id(); v_round uuid;
BEGIN
  IF v_tenant IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Alleen de beheerder kan een rondbrenglijst samenstellen' USING ERRCODE = '42501';
  END IF;
  IF _round IS NULL THEN
    IF nullif(btrim(coalesce(_name, '')), '') IS NULL THEN
      RAISE EXCEPTION 'Geef de lijst een naam' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.tk_employees e WHERE e.id = _employee AND e.tenant_id = v_tenant AND e.active) THEN
      RAISE EXCEPTION 'Kies een actieve medewerker' USING ERRCODE = '23514';
    END IF;
    INSERT INTO public.delivery_rounds (tenant_id, name, employee_id, created_by)
    VALUES (v_tenant, left(btrim(_name), 120), _employee, auth.uid()) RETURNING id INTO v_round;
  ELSE
    SELECT r.id INTO v_round FROM public.delivery_rounds r WHERE r.id = _round AND r.tenant_id = v_tenant;
    IF v_round IS NULL THEN RAISE EXCEPTION 'Deze lijst bestaat niet meer' USING ERRCODE = '42501'; END IF;
  END IF;
  INSERT INTO public.delivery_stops (tenant_id, round_id, customer_id, customer_name, street, house_number, postal_code, city)
  SELECT v_tenant, v_round, c.id, c.name, c.street, c.house_number, c.postal_code, c.city
    FROM public.customers c WHERE c.tenant_id = v_tenant AND c.id = ANY (coalesce(_customers, '{}'::uuid[]))
  ON CONFLICT (round_id, customer_id) DO NOTHING;
  RETURN v_round;
END $function$;

-- Afvinken, "niet gelukt" melden of terugzetten: de toegewezen medewerker op de eigen lijst, of de beheerder.
CREATE FUNCTION public.delivery_stop_report(_stop uuid, _status text, _note text)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE v_note text := nullif(left(btrim(coalesce(_note, '')), 1000), '');
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.delivery_stops s JOIN public.delivery_rounds r ON r.id = s.round_id
     WHERE s.id = _stop AND s.tenant_id = public.current_tenant_id()
       AND (public.has_role(auth.uid(), 'admin') OR r.employee_id = public.tk_my_employee_id())
  ) THEN
    RAISE EXCEPTION 'Deze klant staat niet op jouw lijst' USING ERRCODE = '42501';
  END IF;
  IF _status IS NULL OR _status NOT IN ('open', 'geleverd', 'mislukt') THEN
    RAISE EXCEPTION 'Ongeldige keuze' USING ERRCODE = '23514';
  END IF;
  IF _status = 'mislukt' AND v_note IS NULL THEN
    RAISE EXCEPTION 'Geef een opmerking waarom de aflevering niet gelukt is' USING ERRCODE = '23514';
  END IF;
  UPDATE public.delivery_stops
     SET status = _status,
         note = CASE WHEN _status = 'open' THEN NULL ELSE v_note END,
         done_at = CASE WHEN _status = 'open' THEN NULL ELSE now() END,
         done_by = CASE WHEN _status = 'open' THEN NULL ELSE auth.uid() END
   WHERE id = _stop;
END $function$;

REVOKE ALL ON FUNCTION public.delivery_round_save(uuid, text, uuid, uuid[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.delivery_stop_report(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delivery_round_save(uuid, text, uuid, uuid[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delivery_stop_report(uuid, text, text) TO authenticated, service_role;