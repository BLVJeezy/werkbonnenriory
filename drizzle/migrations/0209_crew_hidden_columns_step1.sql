-- Wat een ploeg niet mag zien (prijzen, klantgegevens) wordt niet meer naar haar toestel gestuurd.
-- Stap 1 (alleen toevoegen): functies die een ploeg haar taken, tarieven, producten en materialen geven met de verborgen
-- kolommen leeg, en de regels waarmee zo'n ploeg tijd, foto's en plattegronden blijft bewaren.
-- Stap 2 (drizzle/pending/crew_hidden_columns_lock.sql) sluit het rechtstreeks lezen af, pas nadat de app gepubliceerd is.

CREATE OR REPLACE FUNCTION public.crew_hides_prices() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT NOT public.has_role(auth.uid(), 'admin')
     AND COALESCE((SELECT NOT t.show_prices FROM public.technicians t WHERE t.id = public.my_technician_id()), false)
$$;

CREATE OR REPLACE FUNCTION public.crew_hides_contact() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT NOT public.has_role(auth.uid(), 'admin')
     AND COALESCE((SELECT NOT t.show_contact FROM public.technicians t WHERE t.id = public.my_technician_id()), false)
$$;

CREATE OR REPLACE FUNCTION public.crew_is_restricted() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.crew_hides_prices() OR public.crew_hides_contact()
$$;

-- Zelfde grens als de bestaande regels: eigen ploeg, eigen bedrijf; afgetekend alleen om te lezen en alleen als de ploeg die mag zien.
CREATE OR REPLACE FUNCTION public.crew_owns_work_order(_id uuid, _open boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.work_orders w
     WHERE w.id = _id AND w.technician_id = public.my_technician_id() AND w.tenant_id = public.current_tenant_id()
       AND (w.status <> 'afgetekend' OR (NOT _open AND public.my_crew_sees_signed())))
$$;

CREATE OR REPLACE FUNCTION public.crew_serves_customer(_customer uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT _customer IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.work_orders w
     WHERE w.customer_id = _customer AND w.technician_id = public.my_technician_id() AND w.tenant_id = public.current_tenant_id()
       AND (w.status <> 'afgetekend' OR public.my_crew_sees_signed()))
$$;

-- Wat bij een taak hoort en geen verborgen kolommen heeft, blijft voor een afgeschermde ploeg rechtstreeks werken.
CREATE POLICY "restricted crew own" ON public.time_entries FOR ALL TO authenticated
  USING (public.crew_is_restricted() AND public.crew_owns_work_order(work_order_id, true))
  WITH CHECK (public.crew_is_restricted() AND public.crew_owns_work_order(work_order_id, true));
CREATE POLICY "restricted crew read" ON public.time_entries FOR SELECT TO authenticated
  USING (public.crew_is_restricted() AND public.crew_owns_work_order(work_order_id, false));

CREATE POLICY "restricted crew own" ON public.work_order_photos FOR ALL TO authenticated
  USING (public.crew_is_restricted() AND public.crew_owns_work_order(work_order_id, true))
  WITH CHECK (public.crew_is_restricted() AND public.crew_owns_work_order(work_order_id, true));
CREATE POLICY "restricted crew read" ON public.work_order_photos FOR SELECT TO authenticated
  USING (public.crew_is_restricted() AND public.crew_owns_work_order(work_order_id, false));

CREATE POLICY "restricted crew read" ON public.work_order_sms FOR SELECT TO authenticated
  USING (public.crew_is_restricted() AND public.crew_owns_work_order(work_order_id, false));

-- Materialen: alleen een ploeg die prijzen mag zien leest de regels zelf; de andere gebruikt crew_materials().
CREATE POLICY "restricted crew own" ON public.materials FOR ALL TO authenticated
  USING (public.crew_is_restricted() AND NOT public.crew_hides_prices() AND public.crew_owns_work_order(work_order_id, true))
  WITH CHECK (public.crew_is_restricted() AND NOT public.crew_hides_prices() AND public.crew_owns_work_order(work_order_id, true));
CREATE POLICY "restricted crew read" ON public.materials FOR SELECT TO authenticated
  USING (public.crew_is_restricted() AND NOT public.crew_hides_prices() AND public.crew_owns_work_order(work_order_id, false));

CREATE POLICY "restricted crew select" ON public.customer_ground_plans FOR SELECT TO authenticated
  USING (public.crew_is_restricted() AND (public.crew_owns_work_order(work_order_id, false) OR public.crew_serves_customer(customer_id)));
CREATE POLICY "restricted crew insert" ON public.customer_ground_plans FOR INSERT TO authenticated
  WITH CHECK (public.crew_is_restricted() AND work_order_id IS NOT NULL AND public.crew_owns_work_order(work_order_id, true));
CREATE POLICY "restricted crew update" ON public.customer_ground_plans FOR UPDATE TO authenticated
  USING (public.crew_is_restricted() AND work_order_id IS NOT NULL AND public.crew_owns_work_order(work_order_id, true))
  WITH CHECK (public.crew_is_restricted() AND work_order_id IS NOT NULL AND public.crew_owns_work_order(work_order_id, true));
CREATE POLICY "restricted crew delete" ON public.customer_ground_plans FOR DELETE TO authenticated
  USING (public.crew_is_restricted() AND work_order_id IS NOT NULL AND public.crew_owns_work_order(work_order_id, true));

-- Foto's en plattegronden in de opslag.
CREATE OR REPLACE FUNCTION public.crew_file_work_order(_name text) RETURNS uuid
LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE v text := split_part(public.storage_rel_name(_name), '/', 1);
BEGIN
  IF v ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN v::uuid; END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.crew_reads_ground_plan_file(_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.customer_ground_plans gp
     WHERE (gp.rendered_path = _name OR gp.background_path = _name) AND gp.tenant_id = public.current_tenant_id()
       AND (public.crew_owns_work_order(gp.work_order_id, false) OR public.crew_serves_customer(gp.customer_id)))
$$;

CREATE POLICY "werkbon fotos restricted crew read" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'werkbon-fotos' AND public.crew_is_restricted()
    AND (public.crew_owns_work_order(public.crew_file_work_order(name), false) OR public.crew_reads_ground_plan_file(name)));
CREATE POLICY "werkbon fotos restricted crew write" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'werkbon-fotos' AND public.crew_is_restricted() AND public.crew_owns_work_order(public.crew_file_work_order(name), true));
CREATE POLICY "werkbon fotos restricted crew delete" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'werkbon-fotos' AND public.crew_is_restricted() AND public.crew_owns_work_order(public.crew_file_work_order(name), true));

-- Lezen voor een ploeg: dezelfde rijen als voorheen, met de verborgen kolommen leeg.
CREATE OR REPLACE FUNCTION public.crew_work_orders() RETURNS SETOF public.work_orders
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.work_orders%ROWTYPE;
  v_crew uuid := public.my_technician_id(); v_tenant uuid := public.current_tenant_id();
  v_prices boolean := public.crew_hides_prices(); v_contact boolean := public.crew_hides_contact(); v_signed boolean := public.my_crew_sees_signed();
BEGIN
  IF v_crew IS NULL OR v_tenant IS NULL THEN RETURN; END IF;
  FOR r IN SELECT * FROM public.work_orders w
            WHERE w.technician_id = v_crew AND w.tenant_id = v_tenant AND (w.status <> 'afgetekend' OR v_signed) LOOP
    IF v_prices THEN r.paid_amount := NULL; END IF;
    IF v_contact THEN r.phone := NULL; r.email := NULL; r.billing_email := NULL; r.vat_number := NULL; END IF;
    RETURN NEXT r;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.crew_materials(_work_order uuid) RETURNS SETOF public.materials
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.materials%ROWTYPE; v_prices boolean := public.crew_hides_prices();
BEGIN
  IF NOT public.crew_owns_work_order(_work_order, false) THEN RETURN; END IF;
  FOR r IN SELECT * FROM public.materials m WHERE m.work_order_id = _work_order ORDER BY m.created_at LOOP
    IF v_prices THEN r.unit_price := 0; END IF;
    RETURN NEXT r;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.crew_activities() RETURNS SETOF public.activities
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.activities%ROWTYPE; v_prices boolean := public.crew_hides_prices();
BEGIN
  IF public.my_technician_id() IS NULL THEN RETURN; END IF;
  FOR r IN SELECT * FROM public.activities a WHERE a.tenant_id = public.current_tenant_id() ORDER BY a.name LOOP
    IF v_prices THEN r.hourly_rate := NULL; r.no_intervention_fee := 0; END IF;
    RETURN NEXT r;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.crew_products() RETURNS SETOF public.products
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.products%ROWTYPE; v_prices boolean := public.crew_hides_prices();
BEGIN
  IF public.my_technician_id() IS NULL THEN RETURN; END IF;
  FOR r IN SELECT * FROM public.products p WHERE p.tenant_id = public.current_tenant_id() AND public.crew_product_allowed(p.id) ORDER BY p.name LOOP
    IF v_prices THEN r.price := 0; END IF;
    RETURN NEXT r;
  END LOOP;
END $$;

-- Schrijven voor een afgeschermde ploeg: alleen de uitvoering van een eigen, nog niet afgetekende taak.
CREATE OR REPLACE FUNCTION public.crew_execute_work_order(_id uuid, _patch jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_old public.work_orders%ROWTYPE; v_next public.work_orders%ROWTYPE;
  v_allowed text[] := ARRAY['status','work_notes','warranty','no_intervention','no_answer_at','signature','signed_name','signed_at'];
BEGIN
  IF NOT public.crew_is_restricted() THEN RAISE EXCEPTION 'Alleen voor ploegen met afgeschermde gegevens' USING ERRCODE = '42501'; END IF;
  IF NOT public.crew_hides_prices() THEN v_allowed := v_allowed || ARRAY['paid_amount','paid_method','paid_at','distance_km']; END IF;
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
    paid_amount = v_next.paid_amount, paid_method = v_next.paid_method, paid_at = v_next.paid_at, distance_km = v_next.distance_km
  WHERE id = v_old.id;
END $$;

-- Materiaal toevoegen zonder de prijs te kennen: naam, eenheid en prijs komen uit het product.
CREATE OR REPLACE FUNCTION public.crew_add_material(_work_order uuid, _product uuid, _quantity numeric) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p public.products%ROWTYPE; v_id uuid;
BEGIN
  IF NOT public.crew_is_restricted() OR NOT public.crew_owns_work_order(_work_order, true) THEN
    RAISE EXCEPTION 'Geen uitvoerbare taak voor deze ploeg' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO p FROM public.products WHERE id = _product AND tenant_id = public.current_tenant_id();
  IF NOT FOUND OR NOT public.crew_product_allowed(_product) THEN RAISE EXCEPTION 'Dit product is niet toegewezen aan deze ploeg' USING ERRCODE = '42501'; END IF;
  IF _quantity IS NULL OR _quantity <= 0 THEN RAISE EXCEPTION 'Vul een aantal in'; END IF;
  INSERT INTO public.materials (work_order_id, product_id, name, quantity, unit, unit_price, tenant_id)
  VALUES (_work_order, p.id, p.name, _quantity, p.unit, p.price, p.tenant_id) RETURNING id INTO v_id;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION public.crew_remove_material(_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.crew_is_restricted() THEN RAISE EXCEPTION 'Geen uitvoerbare taak voor deze ploeg' USING ERRCODE = '42501'; END IF;
  DELETE FROM public.materials m WHERE m.id = _id AND public.crew_owns_work_order(m.work_order_id, true);
  IF NOT FOUND THEN RAISE EXCEPTION 'Geen uitvoerbare taak voor deze ploeg' USING ERRCODE = '42501'; END IF;
END $$;

REVOKE ALL ON FUNCTION public.crew_hides_prices(), public.crew_hides_contact(), public.crew_is_restricted(),
  public.crew_owns_work_order(uuid, boolean), public.crew_serves_customer(uuid), public.crew_reads_ground_plan_file(text),
  public.crew_work_orders(), public.crew_materials(uuid), public.crew_activities(), public.crew_products(),
  public.crew_execute_work_order(uuid, jsonb), public.crew_add_material(uuid, uuid, numeric), public.crew_remove_material(uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crew_hides_prices(), public.crew_hides_contact(), public.crew_is_restricted(),
  public.crew_owns_work_order(uuid, boolean), public.crew_serves_customer(uuid), public.crew_reads_ground_plan_file(text),
  public.crew_work_orders(), public.crew_materials(uuid), public.crew_activities(), public.crew_products(),
  public.crew_execute_work_order(uuid, jsonb), public.crew_add_material(uuid, uuid, numeric), public.crew_remove_material(uuid)
  TO authenticated, service_role;
