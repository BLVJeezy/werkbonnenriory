ALTER TABLE public.sales_orders ADD COLUMN invoice_id uuid REFERENCES public.invoices(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX sales_orders_invoice_idx ON public.sales_orders(invoice_id) WHERE invoice_id IS NOT NULL;
CREATE TRIGGER ac_sales_order_invoice_tenant BEFORE INSERT OR UPDATE ON public.sales_orders FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('invoices','invoice_id');
CREATE FUNCTION public.invoice_sales_order(p_id uuid) RETURNS TABLE(id uuid, number text) LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE t uuid:=public.current_tenant_id(); o public.sales_orders; inv public.invoices; issue date:=(now() AT TIME ZONE 'Europe/Brussels')::date; days integer; customer_days integer; exempt boolean; rate numeric;
BEGIN
IF NOT public.has_role(auth.uid(),'admin') THEN RAISE EXCEPTION 'Alleen voor de beheerder' USING ERRCODE='42501'; END IF;
SELECT * INTO o FROM public.sales_orders s WHERE s.id=p_id AND s.tenant_id=t FOR UPDATE;
IF NOT FOUND THEN RAISE EXCEPTION 'Bestelbon niet gevonden'; END IF;
IF o.invoice_id IS NOT NULL THEN
 SELECT * INTO inv FROM public.invoices i WHERE i.id=o.invoice_id AND i.tenant_id=t;
 IF NOT FOUND THEN RAISE EXCEPTION 'Factuur niet gevonden'; END IF;
 RETURN QUERY SELECT inv.id,inv.number; RETURN;
END IF;
IF o.status='geannuleerd' THEN RAISE EXCEPTION 'Een geannuleerde bestelbon kan niet gefactureerd worden'; END IF;
IF NOT EXISTS(SELECT 1 FROM public.tenants WHERE tenants.id=t AND document_mode IN ('bestelbon','beide')) THEN RAISE EXCEPTION 'Bestelbonnen staan uit voor dit bedrijf'; END IF;
SELECT payment_days,coalesce(vat_exempt,false) INTO days,exempt FROM public.settings WHERE tenant_id=t;
IF NOT FOUND THEN RAISE EXCEPTION 'Geen instellingen voor dit bedrijf'; END IF;
SELECT payment_term_days INTO customer_days FROM public.customers WHERE customers.id=o.customer_id AND tenant_id=t;
IF NOT FOUND THEN RAISE EXCEPTION 'Klant niet gevonden in dit bedrijf'; END IF;
IF customer_days BETWEEN 0 AND 60 THEN days:=customer_days; END IF;
IF days IS NULL OR days<0 THEN days:=14; END IF;
IF exempt AND EXISTS(SELECT 1 FROM jsonb_array_elements(o.lines) l WHERE (l->>'vatRate')::numeric<>0) THEN RAISE EXCEPTION 'Dit bedrijf maakt documenten zonder btw; pas eerst de bestelbon aan'; END IF;
SELECT CASE WHEN count(DISTINCT (l->>'vatRate')::numeric)=1 THEN min((l->>'vatRate')::numeric) ELSE 0 END INTO rate FROM jsonb_array_elements(o.lines) l;
SELECT * INTO inv FROM public.create_numbered_invoice(NULL,issue,issue+days,o.customer||jsonb_build_object('address',NULL,'siteAddress',NULL),o.lines,rate,o.net,o.vat,o.total,0,'factuur',NULL,o.number);
IF inv.tenant_id IS DISTINCT FROM t THEN RAISE EXCEPTION 'Factuur hoort bij een ander bedrijf'; END IF;
UPDATE public.invoices SET note=o.note WHERE invoices.id=inv.id AND tenant_id=t;
UPDATE public.sales_orders SET invoice_id=inv.id,updated_at=now() WHERE sales_orders.id=o.id AND tenant_id=t;
RETURN QUERY SELECT inv.id,inv.number;
END $$;
REVOKE ALL ON FUNCTION public.invoice_sales_order(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.invoice_sales_order(uuid) TO authenticated;