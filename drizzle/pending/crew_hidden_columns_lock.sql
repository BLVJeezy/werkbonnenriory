-- Stap 2: een ploeg waarvoor prijzen of klantgegevens verborgen zijn, leest de tabellen niet meer rechtstreeks.
-- Pas toepassen nadat de app met de nieuwe leesweg gepubliceerd is: de oude versie toont zo'n ploeg anders geen taken meer.
ALTER POLICY "tech read" ON public.work_orders
  USING (technician_id = public.my_technician_id() AND (status <> 'afgetekend' OR public.my_crew_sees_signed()) AND NOT public.crew_is_restricted());
ALTER POLICY "tech update" ON public.work_orders
  USING (technician_id = public.my_technician_id() AND status <> 'afgetekend' AND NOT public.crew_is_restricted())
  WITH CHECK (technician_id = public.my_technician_id());
ALTER POLICY "activities read" ON public.activities
  USING (public.has_any_app_role() AND NOT public.crew_hides_prices());
ALTER POLICY "products read" ON public.products
  USING ((public.has_role(auth.uid(), 'admin') OR public.crew_product_allowed(id)) AND NOT public.crew_hides_prices());

