ALTER TABLE public.tenants ADD COLUMN document_mode text NOT NULL DEFAULT 'werkbon' CHECK (document_mode IN ('werkbon','bestelbon','beide'));
CREATE FUNCTION public.my_document_mode() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$ SELECT document_mode FROM public.tenants WHERE id = public.current_tenant_id() $$;
CREATE FUNCTION public.platform_document_modes() RETURNS TABLE(id uuid, document_mode text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$ SELECT id, document_mode FROM public.tenants WHERE public.is_global_admin(auth.uid()) $$;
CREATE FUNCTION public.platform_set_document_mode(p_id uuid,p_mode text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
IF NOT public.is_global_admin(auth.uid()) THEN RAISE EXCEPTION 'Alleen voor globale beheerders' USING ERRCODE='42501'; END IF;
IF p_mode NOT IN ('werkbon','bestelbon','beide') OR p_mode IS NULL THEN RAISE EXCEPTION 'Kies werkbonnen, bestelbonnen of beide'; END IF;
UPDATE public.tenants SET document_mode=p_mode WHERE id=p_id; IF NOT FOUND THEN RAISE EXCEPTION 'Bedrijf niet gevonden'; END IF; END $$;
REVOKE ALL ON FUNCTION public.my_document_mode(), public.platform_document_modes(), public.platform_set_document_mode(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.my_document_mode(), public.platform_document_modes(), public.platform_set_document_mode(uuid,text) TO authenticated,service_role;
CREATE TABLE public.sales_orders (
id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES public.tenants(id), customer_id uuid NOT NULL REFERENCES public.customers(id),
number text NOT NULL, order_date date NOT NULL DEFAULT CURRENT_DATE, customer jsonb NOT NULL, lines jsonb NOT NULL DEFAULT '[]', net numeric NOT NULL DEFAULT 0, vat numeric NOT NULL DEFAULT 0,total numeric NOT NULL DEFAULT 0,
status text NOT NULL DEFAULT 'concept' CHECK(status IN ('concept','bevestigd','geleverd','geannuleerd')), note text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(tenant_id,number));
CREATE INDEX sales_orders_tenant_created_idx ON public.sales_orders(tenant_id,created_at DESC,id);
CREATE INDEX sales_orders_customer_idx ON public.sales_orders(customer_id);
GRANT SELECT ON public.sales_orders TO authenticated; GRANT ALL ON public.sales_orders TO service_role;
ALTER TABLE public.sales_orders ENABLE ROW LEVEL SECURITY;
CREATE POLICY admin_read ON public.sales_orders FOR SELECT TO authenticated USING ((select public.has_role((select auth.uid()),'admin')));
CREATE POLICY tenant_isolation ON public.sales_orders AS RESTRICTIVE FOR ALL TO authenticated USING (tenant_id=(select public.current_tenant_id())) WITH CHECK(tenant_id=(select public.current_tenant_id()));
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.sales_orders FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id();
CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON public.sales_orders FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('customers','customer_id');
CREATE FUNCTION public.save_sales_order(p_id uuid,p_customer_id uuid,p_lines jsonb,p_note text,p_status text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE t uuid; c public.customers; s public.sales_orders; l jsonb; q numeric; price numeric; rate numeric; amount numeric; n numeric:=0; v numeric:=0; canonical jsonb:='[]'; result uuid; mode text; exempt boolean;
BEGIN
IF NOT public.has_role(auth.uid(),'admin') THEN RAISE EXCEPTION 'Alleen voor de beheerder' USING ERRCODE='42501'; END IF;
t:=public.current_tenant_id(); SELECT document_mode INTO mode FROM public.tenants WHERE id=t;
IF mode NOT IN ('bestelbon','beide') OR mode IS NULL THEN RAISE EXCEPTION 'Bestelbonnen staan uit voor dit bedrijf'; END IF;
IF p_status IS NULL OR p_status NOT IN ('concept','bevestigd','geleverd','geannuleerd') THEN RAISE EXCEPTION 'Ongeldige status'; END IF;
IF p_lines IS NULL OR jsonb_typeof(p_lines)<>'array' THEN RAISE EXCEPTION 'Vul productlijnen in'; END IF;
IF jsonb_array_length(p_lines) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Vul 1 tot 100 productlijnen in'; END IF;
SELECT * INTO c FROM public.customers WHERE id=p_customer_id AND tenant_id=t; IF NOT FOUND THEN RAISE EXCEPTION 'Klant niet gevonden in dit bedrijf'; END IF;
SELECT coalesce(vat_exempt,false) INTO exempt FROM public.settings WHERE tenant_id=t;
FOR l IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
q:=(l->>'quantity')::numeric; price:=(l->>'unitPrice')::numeric; rate:=(l->>'vatRate')::numeric;
IF length(btrim(coalesce(l->>'description',''))) NOT BETWEEN 1 AND 2000 OR q IS NULL OR q<=0 OR q>1000000 OR price IS NULL OR price<0 OR price>1000000 OR rate IS NULL OR rate NOT IN(0,6,12,21) THEN RAISE EXCEPTION 'Ongeldige productlijn'; END IF;
IF exempt AND rate<>0 THEN RAISE EXCEPTION 'Dit bedrijf maakt documenten zonder btw'; END IF;
amount:=round(q*price,2); n:=n+amount; v:=v+round(amount*rate/100,2);
canonical:=canonical || jsonb_build_array(jsonb_build_object('description',btrim(l->>'description'),'quantity',q,'unit',left(coalesce(nullif(btrim(l->>'unit'),''),'st'),20),'unitPrice',price,'amount',amount,'vatRate',rate));
END LOOP;
IF p_id IS NOT NULL THEN SELECT * INTO s FROM public.sales_orders WHERE id=p_id AND tenant_id=t FOR UPDATE; IF NOT FOUND THEN RAISE EXCEPTION 'Bestelbon niet gevonden'; END IF;
UPDATE public.sales_orders SET customer_id=c.id,customer=jsonb_build_object('name',c.name,'street',c.street,'houseNumber',c.house_number,'postalCode',c.postal_code,'city',c.city,'vatNumber',c.vat_number,'email',coalesce(c.billing_email,c.email)),lines=canonical,net=n,vat=v,total=n+v,note=left(coalesce(p_note,''),4000),status=p_status,updated_at=now() WHERE id=s.id AND tenant_id=t RETURNING id INTO result;
ELSE INSERT INTO public.sales_orders(tenant_id,customer_id,number,customer,lines,net,vat,total,note,status) VALUES(t,c.id,'B-'||to_char(CURRENT_DATE,'YYYY')||'-'||lpad(public.next_tenant_number(t,'bestelbon-'||to_char(CURRENT_DATE,'YYYY'))::text,5,'0'),jsonb_build_object('name',c.name,'street',c.street,'houseNumber',c.house_number,'postalCode',c.postal_code,'city',c.city,'vatNumber',c.vat_number,'email',coalesce(c.billing_email,c.email)),canonical,n,v,n+v,left(coalesce(p_note,''),4000),p_status) RETURNING id INTO result; END IF;
RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.save_sales_order(uuid,uuid,jsonb,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.save_sales_order(uuid,uuid,jsonb,text,text) TO authenticated;