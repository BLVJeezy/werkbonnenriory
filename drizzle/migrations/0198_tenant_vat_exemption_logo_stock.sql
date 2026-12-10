ALTER TABLE public.settings ADD COLUMN vat_exempt boolean NOT NULL DEFAULT false, ADD COLUMN company_logo text;
ALTER TABLE public.settings ADD CONSTRAINT settings_company_logo_format CHECK (company_logo IS NULL OR (length(company_logo) <= 700000 AND company_logo ~ '^data:image/(png|jpeg);base64,[A-Za-z0-9+/=]+$'));

CREATE FUNCTION public.tg_home_keeps_brand() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $fn$
BEGIN
 IF (NEW.vat_exempt OR NEW.company_logo IS NOT NULL) AND EXISTS (SELECT 1 FROM public.tenants WHERE id = NEW.tenant_id AND is_home) THEN
  RAISE EXCEPTION 'Het eerste bedrijf behoudt zijn eigen btw-regels en logo' USING ERRCODE = '42501';
 END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER zz_home_keeps_brand BEFORE INSERT OR UPDATE ON public.settings FOR EACH ROW EXECUTE FUNCTION public.tg_home_keeps_brand();

CREATE FUNCTION public.tg_vat_exempt_work_order() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $fn$
BEGIN
 IF NEW.vat_rate IS DISTINCT FROM 0 AND EXISTS (SELECT 1 FROM public.settings WHERE tenant_id = NEW.tenant_id AND vat_exempt) THEN NEW.vat_rate := 0; END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER zz_vat_exempt BEFORE INSERT OR UPDATE ON public.work_orders FOR EACH ROW EXECUTE FUNCTION public.tg_vat_exempt_work_order();

CREATE FUNCTION public.tg_vat_exempt_document() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $fn$
BEGIN
 IF coalesce(NEW.vat, 0) <> 0 AND (TG_OP = 'INSERT' OR NEW.vat IS DISTINCT FROM OLD.vat)
    AND EXISTS (SELECT 1 FROM public.settings WHERE tenant_id = NEW.tenant_id AND vat_exempt) THEN
  RAISE EXCEPTION 'Dit bedrijf is vrijgesteld van btw (kleineondernemersregeling): een document mag geen btw bevatten.' USING ERRCODE = '23514';
 END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER zz_vat_exempt BEFORE INSERT OR UPDATE ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.tg_vat_exempt_document();
CREATE TRIGGER zz_vat_exempt BEFORE INSERT OR UPDATE ON public.quotes FOR EACH ROW EXECUTE FUNCTION public.tg_vat_exempt_document();
REVOKE ALL ON FUNCTION public.tg_home_keeps_brand(), public.tg_vat_exempt_work_order(), public.tg_vat_exempt_document() FROM PUBLIC, anon, authenticated;

CREATE TABLE public.stock_moves (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES public.tenants(id),
 product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
 delta numeric NOT NULL CHECK (delta <> 0),
 kind text NOT NULL DEFAULT 'telling' CHECK (kind IN ('telling','aankoop','verkoop','correctie')),
 description text NOT NULL DEFAULT '' CHECK (length(description) <= 300),
 doc_date date NOT NULL DEFAULT current_date,
 created_by uuid DEFAULT auth.uid(),
 created_at timestamptz NOT NULL DEFAULT now(),
 source_id text,
 UNIQUE (tenant_id, source_id)
);
CREATE INDEX stock_moves_product_idx ON public.stock_moves (tenant_id, product_id, created_at);
GRANT SELECT, INSERT ON public.stock_moves TO authenticated;
GRANT ALL ON public.stock_moves TO service_role;
ALTER TABLE public.stock_moves ENABLE ROW LEVEL SECURITY;
CREATE POLICY admin_read ON public.stock_moves FOR SELECT TO authenticated USING ((SELECT public.has_role((SELECT auth.uid()), 'admin')));
CREATE POLICY admin_insert ON public.stock_moves FOR INSERT TO authenticated WITH CHECK ((SELECT public.has_role((SELECT auth.uid()), 'admin')));
CREATE POLICY tenant_isolation ON public.stock_moves AS RESTRICTIVE FOR ALL TO authenticated USING (tenant_id = (SELECT public.current_tenant_id())) WITH CHECK (tenant_id = (SELECT public.current_tenant_id()));
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.stock_moves FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id();
CREATE FUNCTION public.tg_same_tenant_stock_moves() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $fn$
BEGIN
 IF NEW.tenant_id IS NULL OR (TG_OP = 'UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id) THEN RAISE EXCEPTION 'Gegevens kunnen niet naar een ander bedrijf verhuizen' USING ERRCODE = '42501'; END IF;
 IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = NEW.product_id AND tenant_id = NEW.tenant_id) THEN RAISE EXCEPTION 'Dit product hoort niet bij dit bedrijf' USING ERRCODE = '42501'; END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON public.stock_moves FOR EACH ROW EXECUTE FUNCTION public.tg_same_tenant_stock_moves();
REVOKE ALL ON FUNCTION public.tg_same_tenant_stock_moves() FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.stock_balances() RETURNS TABLE(product_id uuid, quantity numeric) LANGUAGE sql STABLE SET search_path TO public AS $fn$
 SELECT m.product_id, sum(m.delta) FROM public.stock_moves m GROUP BY m.product_id
$fn$;
REVOKE ALL ON FUNCTION public.stock_balances() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stock_balances() TO authenticated, service_role;

CREATE FUNCTION public.apply_trial_extras(p_tenant uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $fn$
DECLARE rows jsonb; prod uuid; logo text; r jsonb;
BEGIN
 SELECT payload->'rows' INTO rows FROM public.tenant_trial_imports WHERE tenant_id = p_tenant;
 IF rows IS NULL OR EXISTS (SELECT 1 FROM public.tenants WHERE id = p_tenant AND is_home) THEN RETURN; END IF;
 logo := rows->'company_profile'->0->>'logo_data';
 IF logo IS NOT NULL AND length(logo) <= 700000 AND logo ~ '^data:image/(png|jpeg);base64,[A-Za-z0-9+/=]+$' THEN
  UPDATE public.settings SET company_logo = logo WHERE tenant_id = p_tenant AND company_logo IS NULL;
 END IF;
 SELECT id INTO prod FROM public.products WHERE tenant_id = p_tenant AND name = rows->'products'->0->>'name' ORDER BY created_at LIMIT 1;
 IF prod IS NULL THEN RETURN; END IF;
 FOR r IN SELECT value FROM jsonb_array_elements(coalesce(rows->'stock_moves', '[]'::jsonb)) LOOP
  INSERT INTO public.stock_moves (tenant_id, product_id, delta, kind, description, doc_date, created_at, source_id)
  VALUES (p_tenant, prod, (r->>'delta')::numeric, 'telling', left(coalesce(nullif(r->>'description', ''), 'Telling'), 300),
          coalesce(nullif(r->>'doc_date', '')::date, current_date), coalesce(nullif(r->>'created_at', '')::timestamptz, now()), r->>'id')
  ON CONFLICT (tenant_id, source_id) DO NOTHING;
 END LOOP;
END $fn$;
REVOKE ALL ON FUNCTION public.apply_trial_extras(uuid) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.tg_trial_extras() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $fn$
BEGIN
 PERFORM public.apply_trial_extras(NEW.tenant_id);
 RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION public.tg_trial_extras() FROM PUBLIC, anon, authenticated;
CREATE CONSTRAINT TRIGGER zz_trial_extras AFTER INSERT ON public.tenant_trial_imports DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.tg_trial_extras();

DO $do$
DECLARE t uuid;
BEGIN
 FOR t IN SELECT tenant_id FROM public.tenant_trial_imports LOOP PERFORM public.apply_trial_extras(t); END LOOP;
END $do$;

UPDATE public.tenants SET options_off = array_append(options_off, 'voorraad') WHERE is_home AND NOT ('voorraad' = ANY (options_off));