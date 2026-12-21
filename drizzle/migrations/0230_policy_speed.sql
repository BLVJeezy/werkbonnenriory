-- Snellere lijsten (kalender, facturen, boekhouding) zonder wijziging van wie wat mag zien of aanpassen.
-- 1) Vaste toegangsvragen ("ben ik beheerder?", "welke ploeg ben ik?") worden één keer per aanvraag
--    beantwoord in plaats van voor elke rij opnieuw: (select f()) i.p.v. f().
-- 2) Zoekindexen op de koppelkolommen, zodat per taak of factuur niet de hele tabel wordt doorlopen.

CREATE INDEX IF NOT EXISTS time_entries_work_order_idx ON public.time_entries (work_order_id);
CREATE INDEX IF NOT EXISTS materials_work_order_idx ON public.materials (work_order_id);
CREATE INDEX IF NOT EXISTS work_order_photos_work_order_idx ON public.work_order_photos (work_order_id);
CREATE INDEX IF NOT EXISTS fin_invoice_lines_invoice_idx ON public.fin_invoice_lines (invoice_id);

-- Zelfde regel als owns_company(company_id), maar als lijst die één keer per aanvraag wordt opgehaald.
CREATE OR REPLACE FUNCTION public.my_company_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id FROM public.companies c
   WHERE c.user_id = auth.uid() AND public.has_role(auth.uid(), 'admin')
$$;
REVOKE ALL ON FUNCTION public.my_company_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_company_ids() TO authenticated, service_role;

-- work_orders
ALTER POLICY "admin all" ON public.work_orders
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin')))
  WITH CHECK ((SELECT public.has_role((SELECT auth.uid()), 'admin')));
ALTER POLICY "tech read" ON public.work_orders
  USING (technician_id = (SELECT public.my_technician_id())
     AND (status <> 'afgetekend' OR (SELECT public.my_crew_sees_signed()))
     AND NOT (SELECT public.crew_is_restricted()));
ALTER POLICY "tech update" ON public.work_orders
  USING (technician_id = (SELECT public.my_technician_id())
     AND status <> 'afgetekend'
     AND NOT (SELECT public.crew_is_restricted()))
  WITH CHECK (technician_id = (SELECT public.my_technician_id()));

-- time_entries
ALTER POLICY "admin all" ON public.time_entries
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin')))
  WITH CHECK ((SELECT public.has_role((SELECT auth.uid()), 'admin')));
ALTER POLICY "restricted crew own" ON public.time_entries
  USING ((SELECT public.crew_is_restricted()) AND public.crew_owns_work_order(work_order_id, true))
  WITH CHECK ((SELECT public.crew_is_restricted()) AND public.crew_owns_work_order(work_order_id, true));
ALTER POLICY "restricted crew read" ON public.time_entries
  USING ((SELECT public.crew_is_restricted()) AND public.crew_owns_work_order(work_order_id, false));
ALTER POLICY "tech own" ON public.time_entries
  USING (EXISTS (SELECT 1 FROM public.work_orders w
    WHERE w.id = time_entries.work_order_id AND w.technician_id = (SELECT public.my_technician_id()) AND w.status <> 'afgetekend'))
  WITH CHECK (EXISTS (SELECT 1 FROM public.work_orders w
    WHERE w.id = time_entries.work_order_id AND w.technician_id = (SELECT public.my_technician_id()) AND w.status <> 'afgetekend'));
ALTER POLICY "tech read" ON public.time_entries
  USING (EXISTS (SELECT 1 FROM public.work_orders w
    WHERE w.id = time_entries.work_order_id AND w.technician_id = (SELECT public.my_technician_id())));

-- materials
ALTER POLICY "admin all" ON public.materials
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin')))
  WITH CHECK ((SELECT public.has_role((SELECT auth.uid()), 'admin')));
ALTER POLICY "restricted crew own" ON public.materials
  USING ((SELECT public.crew_is_restricted()) AND NOT (SELECT public.crew_hides_prices()) AND public.crew_owns_work_order(work_order_id, true))
  WITH CHECK ((SELECT public.crew_is_restricted()) AND NOT (SELECT public.crew_hides_prices()) AND public.crew_owns_work_order(work_order_id, true));
ALTER POLICY "restricted crew read" ON public.materials
  USING ((SELECT public.crew_is_restricted()) AND NOT (SELECT public.crew_hides_prices()) AND public.crew_owns_work_order(work_order_id, false));
ALTER POLICY "tech own" ON public.materials
  USING (EXISTS (SELECT 1 FROM public.work_orders w
    WHERE w.id = materials.work_order_id AND w.technician_id = (SELECT public.my_technician_id()) AND w.status <> 'afgetekend'))
  WITH CHECK (EXISTS (SELECT 1 FROM public.work_orders w
    WHERE w.id = materials.work_order_id AND w.technician_id = (SELECT public.my_technician_id()) AND w.status <> 'afgetekend'));
ALTER POLICY "tech read" ON public.materials
  USING (EXISTS (SELECT 1 FROM public.work_orders w
    WHERE w.id = materials.work_order_id AND w.technician_id = (SELECT public.my_technician_id())));

-- work_order_photos
ALTER POLICY "admin all" ON public.work_order_photos
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin')))
  WITH CHECK ((SELECT public.has_role((SELECT auth.uid()), 'admin')));
ALTER POLICY "marketing photos read" ON public.work_order_photos
  USING ((SELECT public.has_role((SELECT auth.uid()), 'marketing')));
ALTER POLICY "restricted crew own" ON public.work_order_photos
  USING ((SELECT public.crew_is_restricted()) AND public.crew_owns_work_order(work_order_id, true))
  WITH CHECK ((SELECT public.crew_is_restricted()) AND public.crew_owns_work_order(work_order_id, true));
ALTER POLICY "restricted crew read" ON public.work_order_photos
  USING ((SELECT public.crew_is_restricted()) AND public.crew_owns_work_order(work_order_id, false));
ALTER POLICY "tech own" ON public.work_order_photos
  USING (EXISTS (SELECT 1 FROM public.work_orders w
    WHERE w.id = work_order_photos.work_order_id AND w.technician_id = (SELECT public.my_technician_id()) AND w.status <> 'afgetekend'))
  WITH CHECK (EXISTS (SELECT 1 FROM public.work_orders w
    WHERE w.id = work_order_photos.work_order_id AND w.technician_id = (SELECT public.my_technician_id()) AND w.status <> 'afgetekend'));
ALTER POLICY "tech read" ON public.work_order_photos
  USING (EXISTS (SELECT 1 FROM public.work_orders w
    WHERE w.id = work_order_photos.work_order_id AND w.technician_id = (SELECT public.my_technician_id())));

-- technicians
ALTER POLICY "admin all" ON public.technicians
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin')))
  WITH CHECK ((SELECT public.has_role((SELECT auth.uid()), 'admin')));
ALTER POLICY "employee read assigned technician" ON public.technicians
  USING (id = (SELECT public.my_technician_id()));
ALTER POLICY "tech own" ON public.technicians
  USING (user_id = (SELECT auth.uid()));
ALTER POLICY "employee read allowed technicians" ON public.technicians
  USING (EXISTS (SELECT 1 FROM public.tk_employee_crews ec JOIN public.tk_employees e ON e.id = ec.employee_id
    WHERE ec.technician_id = technicians.id AND e.user_id = (SELECT auth.uid()) AND e.active = true));

-- boekhouding
ALTER POLICY finance_owner ON public.fin_invoices
  USING (user_id = (SELECT auth.uid()) AND company_id IN (SELECT public.my_company_ids()))
  WITH CHECK (user_id = (SELECT auth.uid()) AND company_id IN (SELECT public.my_company_ids()));
ALTER POLICY finance_owner ON public.fin_bank_tx
  USING (user_id = (SELECT auth.uid()) AND company_id IN (SELECT public.my_company_ids()))
  WITH CHECK (user_id = (SELECT auth.uid()) AND company_id IN (SELECT public.my_company_ids()));
ALTER POLICY finance_journal_read ON public.fin_journal_entries
  USING (user_id = (SELECT auth.uid()) AND company_id IN (SELECT public.my_company_ids()));
ALTER POLICY finance_journal_delete ON public.fin_journal_entries
  USING (user_id = (SELECT auth.uid()) AND company_id IN (SELECT public.my_company_ids()));
ALTER POLICY finance_posted_read ON public.fin_journal_lines
  USING (user_id = (SELECT auth.uid()) AND company_id IN (SELECT public.my_company_ids()));
ALTER POLICY finance_lines_owner ON public.fin_invoice_lines
  USING (user_id = (SELECT auth.uid()) AND public.owns_fin_invoice(invoice_id))
  WITH CHECK (user_id = (SELECT auth.uid()) AND public.owns_fin_invoice(invoice_id));
