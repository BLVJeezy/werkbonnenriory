CREATE TABLE public.tenant_trial_imports (
 tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id), archive_hash text NOT NULL UNIQUE, payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.tenant_trial_imports TO authenticated;
GRANT ALL ON public.tenant_trial_imports TO service_role;
ALTER TABLE public.tenant_trial_imports ENABLE ROW LEVEL SECURITY;
CREATE POLICY admin_read ON public.tenant_trial_imports FOR SELECT TO authenticated USING ((SELECT public.has_role((SELECT auth.uid()), 'admin')));
CREATE POLICY tenant_isolation ON public.tenant_trial_imports AS RESTRICTIVE FOR ALL TO authenticated USING (tenant_id = (SELECT public.current_tenant_id())) WITH CHECK (tenant_id = (SELECT public.current_tenant_id()));
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.tenant_trial_imports FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id();
CREATE FUNCTION public.tg_same_tenant_trial_imports() RETURNS trigger LANGUAGE plpgsql SET search_path TO public AS $fn$
BEGIN
 IF NEW.tenant_id IS NULL OR (TG_OP = 'UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id) THEN RAISE EXCEPTION 'Gegevens kunnen niet naar een ander bedrijf verhuizen' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON public.tenant_trial_imports FOR EACH ROW EXECUTE FUNCTION public.tg_same_tenant_trial_imports();
CREATE FUNCTION public.platform_import_trial(p_payload jsonb, p_hash text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $fn$
DECLARE t uuid; r jsonb; c jsonb; p jsonb; s jsonb; profile jsonb; rows jsonb; source_tenant text; k text;
BEGIN
 IF NOT public.is_global_admin(auth.uid()) THEN RAISE EXCEPTION 'Alleen voor globale beheerders' USING ERRCODE='42501'; END IF;
 IF p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$' OR p_payload IS NULL OR octet_length(p_payload::text) > 2000000 THEN RAISE EXCEPTION 'Ongeldige proefexport'; END IF;
 PERFORM pg_advisory_xact_lock(hashtext(p_hash));
 SELECT tenant_id INTO t FROM public.tenant_trial_imports WHERE archive_hash=p_hash;
 IF FOUND THEN RETURN t; END IF;
 rows := p_payload->'rows';
 IF jsonb_typeof(rows) IS DISTINCT FROM 'object' OR nullif(btrim(p_payload->>'name'),'') IS NULL OR nullif(btrim(p_payload->>'contactEmail'),'') IS NULL THEN RAISE EXCEPTION 'Bedrijfsgegevens ontbreken'; END IF;
 FOR k,r IN SELECT key,value FROM jsonb_each(rows) LOOP
  IF jsonb_typeof(r) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Ongeldige tabel'; END IF;
  IF jsonb_array_length(r)>0 AND k NOT IN ('tenant','customers','products','suppliers','stock_moves','settings','company_profile','tenant_counters','user_roles') THEN RAISE EXCEPTION 'Niet-ondersteunde gegevens: %',k; END IF;
 END LOOP;
 FOREACH k IN ARRAY ARRAY['tenant','customers','products','suppliers','settings','company_profile'] LOOP
  IF coalesce(jsonb_array_length(rows->k),0) <> 1 THEN RAISE EXCEPTION 'Proefexport verwacht één rij in %',k; END IF;
 END LOOP;
 source_tenant := rows->'tenant'->0->>'id';
 FOR r IN SELECT a.value FROM jsonb_each(rows) e CROSS JOIN LATERAL jsonb_array_elements(e.value) a(value) LOOP
  IF nullif(r->>'tenant_id','') IS NOT NULL AND r->>'tenant_id' IS DISTINCT FROM source_tenant THEN RAISE EXCEPTION 'Meer dan één bronbedrijf'; END IF;
 END LOOP;
 c:=rows->'customers'->0; p:=rows->'products'->0; s:=rows->'settings'->0; profile:=rows->'company_profile'->0;
 FOR r IN SELECT value FROM jsonb_array_elements(coalesce(rows->'stock_moves','[]'::jsonb)) LOOP
  IF r->>'product_id' IS DISTINCT FROM p->>'id' OR nullif(r->>'delta','') IS NULL THEN RAISE EXCEPTION 'Onbekend voorraadproduct'; END IF;
  PERFORM (r->>'delta')::numeric;
 END LOOP;
 INSERT INTO public.tenants(name,contact_email,status,locked_modules,note)
 VALUES (btrim(p_payload->>'name'),lower(btrim(p_payload->>'contactEmail')),'voorbereiding',ARRAY['loon','boekhouding','medewerkers','interventiekaart','contracten','nieuwsbrieven','facturen','offertes','fotos'], 'Proefimport: voorraad en oorspronkelijke huisstijl bewaard in de exportkopie; bediening en btw-vrijstelling nog niet volledig aangesloten. Geen koppelingen geactiveerd.') RETURNING id INTO t;
 INSERT INTO public.settings(tenant_id,company_name,company_vat,company_iban,company_bic,base_address,km_rate,next_invoice_number,invoice_prefix,payment_days,terms_text,next_quote_number,accountant_email,peppol_active,profile_fallback,company_street,company_house_number,company_postal_code,company_city,company_email,company_website,company_phone)
 VALUES(t,coalesce(nullif(s->>'company_name',''),p_payload->>'name'),coalesce(s->>'company_vat',''),nullif(s->>'company_iban',''),nullif(s->>'company_bic',''),coalesce(s->>'base_address',''),coalesce(nullif(s->>'km_rate','')::numeric,0),coalesce(nullif(s->>'next_invoice_number','')::int,1),coalesce(s->>'invoice_prefix',''),coalesce(nullif(s->>'payment_days','')::int,14),nullif(s->>'terms_text',''),coalesce(nullif(s->>'next_quote_number','')::int,1),coalesce(s->>'accountant_email',''),false,false,nullif(profile->>'street',''),nullif(profile->>'house_number',''),nullif(profile->>'postal_code',''),nullif(profile->>'city',''),nullif(profile->>'email',''),nullif(profile->>'website',''),nullif(profile->>'phone',''));
 INSERT INTO public.customers(tenant_id,name,street,house_number,postal_code,city,phone,email,vat_number,billing_email,match_key,identity_key,customer_number,customer_numbers,customer_category,created_at)
 VALUES(t,c->>'name',nullif(c->>'street',''),nullif(c->>'house_number',''),nullif(c->>'postal_code',''),nullif(c->>'city',''),nullif(c->>'phone',''),nullif(c->>'email',''),nullif(c->>'vat_number',''),nullif(c->>'billing_email',''),nullif(c->>'match_key',''),nullif(c->>'identity_key',''),nullif(c->>'customer_number',''),coalesce(nullif(c->>'customer_numbers','')::text[],'{}'),nullif(c->>'customer_category',''),coalesce(nullif(c->>'created_at','')::timestamptz,now()));
 INSERT INTO public.products(tenant_id,name,unit,price,admin_only,description,alias,created_at)
 VALUES(t,p->>'name',coalesce(nullif(p->>'unit',''),'st'),(p->>'price')::numeric,coalesce(nullif(p->>'admin_only','')::boolean,false),coalesce(p->>'description',''),nullif(p->>'alias',''),coalesce(nullif(p->>'created_at','')::timestamptz,now()));
 r:=rows->'suppliers'->0;
 INSERT INTO public.suppliers(tenant_id,name,vat_number,iban,bic,match_key,payment_method,vat_rule,vat_deductible_percent,created_at)
 VALUES(t,r->>'name',nullif(r->>'vat_number',''),nullif(r->>'iban',''),nullif(r->>'bic',''),r->>'match_key',coalesce(nullif(r->>'payment_method',''),'overschrijving'),coalesce(nullif(r->>'vat_rule',''),'document'),coalesce(nullif(r->>'vat_deductible_percent','')::numeric,100),coalesce(nullif(r->>'created_at','')::timestamptz,now()));
 FOR r IN SELECT value FROM jsonb_array_elements(coalesce(rows->'tenant_counters','[]')) LOOP
  IF r->>'key' NOT IN ('customer','work_order') OR (r->>'next_value')::bigint<1 THEN RAISE EXCEPTION 'Ongeldige nummering'; END IF;
  INSERT INTO public.tenant_counters(tenant_id,key,next_value) VALUES(t,r->>'key',(r->>'next_value')::bigint) ON CONFLICT(tenant_id,key) DO UPDATE SET next_value=excluded.next_value;
 END LOOP;
 INSERT INTO public.tenant_trial_imports(tenant_id,archive_hash,payload) VALUES(t,p_hash,p_payload);
 RETURN t;
END $fn$;
REVOKE EXECUTE ON FUNCTION public.platform_import_trial(jsonb,text) FROM public,anon;
GRANT EXECUTE ON FUNCTION public.platform_import_trial(jsonb,text) TO authenticated;
CREATE FUNCTION public.platform_trial_imports() RETURNS TABLE(tenant_id uuid,customers int,products int,suppliers int,stock_moves int,stock_balance numeric) LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $fn$
 SELECT i.tenant_id,jsonb_array_length(i.payload->'rows'->'customers'),jsonb_array_length(i.payload->'rows'->'products'),jsonb_array_length(i.payload->'rows'->'suppliers'),jsonb_array_length(i.payload->'rows'->'stock_moves'),coalesce((SELECT sum((m->>'delta')::numeric) FROM jsonb_array_elements(i.payload->'rows'->'stock_moves') m),0)
 FROM public.tenant_trial_imports i WHERE public.is_global_admin(auth.uid())
$fn$;
REVOKE EXECUTE ON FUNCTION public.platform_trial_imports() FROM public,anon;
GRANT EXECUTE ON FUNCTION public.platform_trial_imports() TO authenticated;