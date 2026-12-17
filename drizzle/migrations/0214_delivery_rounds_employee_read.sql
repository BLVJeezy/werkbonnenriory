-- De hulpfunctie tk_my_employee_id() is niet uitvoerbaar voor aangemelde gebruikers; de leesregels zoeken de eigen medewerker daarom rechtstreeks op
-- (tk_employees laat elke login alleen de eigen rij lezen).
DROP POLICY "read own or admin" ON public.delivery_rounds;
DROP POLICY "read own or admin" ON public.delivery_stops;
CREATE POLICY "read own or admin" ON public.delivery_rounds FOR SELECT TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'))
      OR employee_id IN (SELECT e.id FROM public.tk_employees e WHERE e.user_id = (SELECT auth.uid()) AND e.active));
CREATE POLICY "read own or admin" ON public.delivery_stops FOR SELECT TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'))
      OR round_id IN (SELECT r.id FROM public.delivery_rounds r
                       WHERE r.employee_id IN (SELECT e.id FROM public.tk_employees e WHERE e.user_id = (SELECT auth.uid()) AND e.active)));