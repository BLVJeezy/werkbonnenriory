-- 1. Eerste bedrijf, vergrendelde onderdelen, instellingen per bedrijf
ALTER TABLE public.tenants ADD COLUMN is_home boolean NOT NULL DEFAULT false;
ALTER TABLE public.tenants ADD COLUMN locked_modules text[] NOT NULL DEFAULT '{}';
UPDATE public.tenants SET is_home = true WHERE id = (SELECT id FROM public.tenants WHERE status = 'open' ORDER BY created_at, id LIMIT 1);
CREATE UNIQUE INDEX tenants_single_home ON public.tenants ((true)) WHERE is_home;
ALTER TABLE public.settings ADD COLUMN profile_fallback boolean NOT NULL DEFAULT true;

DO $$ DECLARE c text; BEGIN
  IF (SELECT count(*) FROM public.tenants WHERE is_home) <> 1 THEN RAISE EXCEPTION 'tenant_hardening: geen eerste bedrijf'; END IF;
  SELECT conname INTO c FROM pg_constraint WHERE conrelid = 'public.settings'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) = 'CHECK ((id = 1))';
  IF c IS NOT NULL THEN EXECUTE format('ALTER TABLE public.settings DROP CONSTRAINT %I', c); END IF;
END $$;
CREATE SEQUENCE IF NOT EXISTS public.settings_id_seq START 2 OWNED BY public.settings.id;
ALTER TABLE public.settings ALTER COLUMN id SET DEFAULT nextval('public.settings_id_seq');

CREATE OR REPLACE FUNCTION public.home_tenant_id() RETURNS uuid
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$ SELECT id FROM public.tenants WHERE is_home $function$;
REVOKE EXECUTE ON FUNCTION public.home_tenant_id() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.home_tenant_id() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.current_tenant_id()
 RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE v uuid;
BEGIN
  SELECT r.tenant_id INTO v FROM public.user_roles r JOIN public.tenants t ON t.id = r.tenant_id AND t.status = 'open'
   WHERE r.user_id = auth.uid() ORDER BY r.tenant_id LIMIT 1;
  RETURN v;
END $function$;

CREATE OR REPLACE FUNCTION public.default_tenant_id()
 RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE v uuid; h text;
BEGIN
  v := public.current_tenant_id();
  IF v IS NOT NULL THEN RETURN v; END IF;
  -- Een aangemelde gebruiker zonder (open) bedrijf krijgt nooit het bedrijf van iemand anders.
  IF auth.uid() IS NOT NULL THEN RETURN NULL; END IF;
  IF coalesce(auth.role(), '') = 'service_role' THEN
    BEGIN
      h := nullif(current_setting('request.headers', true), '')::json ->> 'x-tenant-id';
    EXCEPTION WHEN others THEN h := NULL;
    END;
    IF h IS NOT NULL AND h <> '' THEN
      SELECT id INTO v FROM public.tenants WHERE id::text = lower(h);
      IF v IS NULL THEN RAISE EXCEPTION 'Onbekend bedrijf'; END IF;
      RETURN v;
    END IF;
  END IF;
  -- Werk zonder gebruiker en zonder opgegeven bedrijf is werk van het eerste bedrijf (tijdklok, geplande databasetaken).
  RETURN public.home_tenant_id();
END $function$;

-- 2. Unieke sleutels per bedrijf
DO $$ DECLARE r record; d text; BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('idx_customer_sectors_name_unique', 'customer_sectors_tenant_name_key', true),
    ('syndici_company_key', 'syndici_tenant_company_key', true),
    ('purchase_upload_hash_unique', 'purchase_tenant_upload_hash_unique', true),
    ('purchase_booking_rules_key', 'purchase_booking_rules_tenant_key', true),
    ('suppliers_match_key_key', 'suppliers_tenant_match_key', true),
    ('customer_projects_import_key_key', 'customer_projects_tenant_import_key', true),
    ('customers_identity_key_idx', 'customers_tenant_identity_key', false)
  ) v(old_name, new_name, drop_old) LOOP
    SELECT indexdef INTO d FROM pg_indexes WHERE schemaname = 'public' AND indexname = r.old_name;
    IF d IS NULL OR position('USING btree (' in d) = 0 OR position('INDEX ' || r.old_name || ' ON' in d) = 0 THEN
      RAISE EXCEPTION 'tenant_hardening: index % niet gevonden of onverwacht', r.old_name;
    END IF;
    d := replace(replace(d, 'INDEX ' || r.old_name || ' ON', 'INDEX ' || r.new_name || ' ON'), 'USING btree (', 'USING btree (tenant_id, ');
    EXECUTE d;
    IF r.drop_old THEN
      IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = r.old_name AND connamespace = 'public'::regnamespace) THEN
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', (SELECT conrelid::regclass FROM pg_constraint WHERE conname = r.old_name AND connamespace = 'public'::regnamespace), r.old_name);
      ELSE
        EXECUTE format('DROP INDEX public.%I', r.old_name);
      END IF;
    END IF;
  END LOOP;
END $$;
ALTER TABLE public.invoices DROP CONSTRAINT invoices_number_key;

-- 3. Databasefuncties met verhoogde rechten zoeken alleen binnen het eigen bedrijf
CREATE TEMP TABLE _tenant_patches (nr int, fn text, a text, b text) ON COMMIT DROP;
INSERT INTO _tenant_patches VALUES
    (1, 'apply_price_index', 'WHERE price > 0;', 'WHERE price > 0 AND tenant_id = public.current_tenant_id();'),
    (2, 'apply_price_index', 'WHERE hourly_rate > 0;', 'WHERE hourly_rate > 0 AND tenant_id = public.current_tenant_id();'),
    (3, 'backfill_credit_note_allocations', 'WHERE c.kind = ''creditnota''', 'WHERE c.tenant_id = public.current_tenant_id() AND c.kind = ''creditnota'''),
    (4, 'delete_unsent_invoice', 'IF NOT FOUND THEN RAISE EXCEPTION ''Factuur niet gevonden''; END IF;', 'IF NOT FOUND OR v_inv.tenant_id IS DISTINCT FROM public.current_tenant_id() THEN RAISE EXCEPTION ''Factuur niet gevonden''; END IF;'),
    (5, 'delete_unsent_invoice', 'FROM public.settings WHERE id = 1 FOR UPDATE;', 'FROM public.settings WHERE tenant_id = v_inv.tenant_id FOR UPDATE;'),
    (6, 'delete_unsent_invoice', 'SET next_invoice_number = v_num - 1 WHERE id = 1;', 'SET next_invoice_number = v_num - 1 WHERE tenant_id = v_inv.tenant_id;'),
    (7, 'ingest_purchase_document', 'FROM public.purchase_invoices x WHERE', 'FROM public.purchase_invoices x WHERE x.tenant_id = public.default_tenant_id() AND ('),
    (8, 'ingest_purchase_document', 'ORDER BY (x.source=''peppol'') DESC', ') ORDER BY (x.source=''peppol'') DESC'),
    (9, 'ingest_purchase_document', 'WHERE f.direction=''aankoop'' AND', 'WHERE f.tenant_id = public.default_tenant_id() AND f.direction=''aankoop'' AND'),
    (10, 'link_purchase_supplier', 'FROM public.suppliers WHERE match_key = k;', 'FROM public.suppliers WHERE tenant_id = NEW.tenant_id AND match_key = k;'),
    (11, 'link_purchase_supplier', 'FROM public.suppliers WHERE match_key = ''name:''', 'FROM public.suppliers WHERE tenant_id = NEW.tenant_id AND match_key = ''name:'''),
    (12, 'link_purchase_supplier', 'INSERT INTO public.suppliers(name,vat_number,iban,match_key) VALUES(NEW.supplier_name,NEW.supplier_vat,NEW.supplier_iban,k) ON CONFLICT(match_key)', 'INSERT INTO public.suppliers(tenant_id,name,vat_number,iban,match_key) VALUES(NEW.tenant_id,NEW.supplier_name,NEW.supplier_vat,NEW.supplier_iban,k) ON CONFLICT(tenant_id,match_key)'),
    (13, 'photo_overview', 'WHERE public.is_admin_or_marketing()', 'WHERE public.is_admin_or_marketing() AND w.tenant_id = public.current_tenant_id()'),
    (14, 'resolve_task_customer', 'SELECT id INTO cid FROM public.customers WHERE identity_key=', 'SELECT id INTO cid FROM public.customers WHERE tenant_id=NEW.tenant_id AND identity_key='),
    (15, 'resolve_task_customer', 'FROM public.customers WHERE id=NEW.customer_id AND', 'FROM public.customers WHERE tenant_id=NEW.tenant_id AND id=NEW.customer_id AND'),
    (16, 'resolve_task_customer', 'INSERT INTO public.customers(name,street', 'INSERT INTO public.customers(tenant_id,name,street'),
    (17, 'resolve_task_customer', 'VALUES(NEW.customer_name,NEW.street,NEW.house_number', 'VALUES(NEW.tenant_id,NEW.customer_name,NEW.street,NEW.house_number'),
    (18, 'resolve_task_customer', 'ON CONFLICT(identity_key)', 'ON CONFLICT(tenant_id,identity_key)'),
    (19, 'resolve_task_customer', 'INSERT INTO public.customer_projects(customer_id,name,', 'INSERT INTO public.customer_projects(tenant_id,customer_id,name,'),
    (20, 'resolve_task_customer', 'VALUES (cid, trim(NEW.project_name)', 'VALUES (NEW.tenant_id, cid, trim(NEW.project_name)'),
    (21, 'resolve_task_customer', 'ON CONFLICT (import_key)', 'ON CONFLICT (tenant_id, import_key)'),
    (22, 'link_bank_transaction', 'FROM public.invoices WHERE id=p_invoice_id FOR UPDATE;', 'FROM public.invoices WHERE id=p_invoice_id AND tenant_id = public.current_tenant_id() FOR UPDATE;');

DO $$ DECLARE f record; p record; d text; BEGIN
  FOR f IN SELECT DISTINCT fn FROM _tenant_patches ORDER BY fn LOOP
    SELECT pg_get_functiondef(oid) INTO STRICT d FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = f.fn;
    FOR p IN SELECT * FROM _tenant_patches WHERE fn = f.fn ORDER BY nr LOOP
      IF position(p.a in d) = 0 THEN RAISE EXCEPTION 'tenant_hardening: aanpassing % in % niet gevonden', p.nr, p.fn; END IF;
      d := replace(d, p.a, p.b);
    END LOOP;
    EXECUTE d;
  END LOOP;
END $$;

-- 4. Een rij wisselt nooit van bedrijf en verwijst nooit naar een ander bedrijf
DO $$ DECLARE t record; fk record; body text; fname text; BEGIN
  FOR t IN SELECT c.oid, c.relname FROM pg_class c
            JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
           WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' ORDER BY c.relname LOOP
    body := 'DECLARE t uuid; BEGIN '
      || 'IF NEW.tenant_id IS NULL THEN RAISE EXCEPTION ''Bedrijf onbekend'' USING ERRCODE = ''42501''; END IF; '
      || 'IF TG_OP = ''UPDATE'' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN RAISE EXCEPTION ''Gegevens kunnen niet naar een ander bedrijf verhuizen'' USING ERRCODE = ''42501''; END IF; ';
    FOR fk IN SELECT a.attname AS col, rc.relname AS ref, ra.attname AS refcol
                FROM pg_constraint k
                JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
                JOIN pg_class rc ON rc.oid = k.confrelid
                JOIN pg_attribute ra ON ra.attrelid = k.confrelid AND ra.attnum = k.confkey[1]
               WHERE k.conrelid = t.oid AND k.contype = 'f' AND array_length(k.conkey, 1) = 1
                 AND rc.relnamespace = 'public'::regnamespace AND rc.relname <> 'tenants' AND a.attname <> 'tenant_id'
                 AND EXISTS (SELECT 1 FROM pg_attribute x WHERE x.attrelid = rc.oid AND x.attname = 'tenant_id' AND NOT x.attisdropped)
               ORDER BY a.attname LOOP
      body := body
        || 'IF NEW.' || quote_ident(fk.col) || ' IS NOT NULL AND (TG_OP = ''INSERT'' OR NEW.' || quote_ident(fk.col) || ' IS DISTINCT FROM OLD.' || quote_ident(fk.col) || ') THEN '
        || 'SELECT x.tenant_id INTO t FROM public.' || quote_ident(fk.ref) || ' x WHERE x.' || quote_ident(fk.refcol) || ' = NEW.' || quote_ident(fk.col) || '; '
        || 'IF FOUND AND t IS DISTINCT FROM NEW.tenant_id THEN RAISE EXCEPTION ''Verwijzing naar gegevens van een ander bedrijf geweigerd'' USING ERRCODE = ''42501''; END IF; '
        || 'END IF; ';
    END LOOP;
    body := body || 'RETURN NEW; END';
    fname := 'tg_same_tenant_' || t.relname;
    EXECUTE 'CREATE OR REPLACE FUNCTION public.' || quote_ident(fname) || '() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''public'' AS ' || quote_literal(body);
    EXECUTE 'DROP TRIGGER IF EXISTS ab_same_tenant ON public.' || quote_ident(t.relname);
    EXECUTE 'CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON public.' || quote_ident(t.relname) || ' FOR EACH ROW EXECUTE FUNCTION public.' || quote_ident(fname) || '()';
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.user_single_tenant() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = NEW.user_id AND r.tenant_id IS DISTINCT FROM NEW.tenant_id) THEN
    RAISE EXCEPTION 'Deze login hoort al bij een ander bedrijf' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $function$;
CREATE TRIGGER ac_user_single_tenant BEFORE INSERT ON public.user_roles FOR EACH ROW EXECUTE FUNCTION public.user_single_tenant();

-- 5. Tijdklok en personeel: uitsluitend het eerste bedrijf
DO $$ DECLARE t record; BEGIN
  FOR t IN SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname LIKE 'tk\_%' ORDER BY 1 LOOP
    EXECUTE 'CREATE POLICY home_only ON public.' || quote_ident(t.relname) || ' AS RESTRICTIVE FOR ALL TO authenticated USING (tenant_id = (SELECT public.home_tenant_id())) WITH CHECK (tenant_id = (SELECT public.home_tenant_id()))';
  END LOOP;
END $$;

-- 6. Bestanden: bestaande paden zijn van het eerste bedrijf, andere bedrijven werken onder t/<bedrijf>/
CREATE OR REPLACE FUNCTION public.storage_rel_name(p_name text) RETURNS text
 LANGUAGE sql IMMUTABLE SET search_path TO 'public'
AS $function$ SELECT regexp_replace(p_name, '^t/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/', '') $function$;
GRANT EXECUTE ON FUNCTION public.storage_rel_name(text) TO authenticated, service_role;

CREATE POLICY tenant_isolation ON storage.objects AS RESTRICTIVE FOR ALL TO authenticated
USING (CASE WHEN name ~ '^t/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
            THEN substr(name, 3, 36) = (SELECT public.current_tenant_id())::text
            ELSE (SELECT public.current_tenant_id()) = (SELECT public.home_tenant_id()) END)
WITH CHECK (CASE WHEN name ~ '^t/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
            THEN substr(name, 3, 36) = (SELECT public.current_tenant_id())::text
            ELSE (SELECT public.current_tenant_id()) = (SELECT public.home_tenant_id()) END);

DO $$ DECLARE p record; q text; w text; n int := 0; BEGIN
  FOR p IN SELECT policyname, qual, with_check FROM pg_policies
            WHERE schemaname = 'storage' AND tablename = 'objects'
              AND (coalesce(qual, '') || coalesce(with_check, '')) LIKE '%storage.foldername(objects.name)%' LOOP
    q := replace(p.qual, 'storage.foldername(objects.name)', 'storage.foldername(public.storage_rel_name(objects.name))');
    w := replace(p.with_check, 'storage.foldername(objects.name)', 'storage.foldername(public.storage_rel_name(objects.name))');
    EXECUTE 'ALTER POLICY ' || quote_ident(p.policyname) || ' ON storage.objects '
      || CASE WHEN q IS NOT NULL THEN 'USING (' || q || ') ' ELSE '' END
      || CASE WHEN w IS NOT NULL THEN 'WITH CHECK (' || w || ')' ELSE '' END;
    n := n + 1;
  END LOOP;
  IF n <> 3 THEN RAISE EXCEPTION 'tenant_hardening: % ploegregels voor fotos aangepast, verwacht 3', n; END IF;
END $$;

-- 7. Platformbeheer: bedrijven aanmaken en beheren, zonder inzage in hun gegevens
CREATE OR REPLACE FUNCTION public.platform_create_tenant(p_name text, p_contact_email text) RETURNS uuid
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE v uuid;
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'Alleen voor platformbeheer' USING ERRCODE = '42501'; END IF;
  INSERT INTO public.tenants (name, contact_email, status, locked_modules)
  VALUES (btrim(p_name), lower(btrim(coalesce(p_contact_email, ''))), 'open', ARRAY['loon', 'boekhouding', 'medewerkers', 'interventiekaart'])
  RETURNING id INTO v;
  INSERT INTO public.settings (tenant_id, company_name, company_vat, base_address, accountant_email, profile_fallback)
  VALUES (v, btrim(p_name), '', '', '', false);
  RETURN v;
END $function$;

CREATE OR REPLACE FUNCTION public.platform_update_tenant(p_id uuid, p_status text, p_locked_modules text[]) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'Alleen voor platformbeheer' USING ERRCODE = '42501'; END IF;
  IF p_status NOT IN ('open', 'voorbereiding') THEN RAISE EXCEPTION 'Ongeldige status'; END IF;
  IF EXISTS (SELECT 1 FROM public.tenants WHERE id = p_id AND is_home) AND p_status <> 'open' THEN
    RAISE EXCEPTION 'Het eerste bedrijf kan niet gesloten worden';
  END IF;
  UPDATE public.tenants SET status = p_status, locked_modules = coalesce(p_locked_modules, '{}') WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Bedrijf niet gevonden'; END IF;
END $function$;

CREATE OR REPLACE FUNCTION public.platform_tenants()
 RETURNS TABLE(id uuid, name text, contact_email text, status text, is_home boolean, locked_modules text[], created_at timestamptz, logins bigint)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT t.id, t.name, t.contact_email, t.status, t.is_home, t.locked_modules, t.created_at,
         (SELECT count(DISTINCT r.user_id) FROM public.user_roles r WHERE r.tenant_id = t.id)
  FROM public.tenants t WHERE public.is_platform_admin() ORDER BY t.created_at, t.id
$function$;

CREATE OR REPLACE FUNCTION public.my_tenant()
 RETURNS TABLE(id uuid, name text, is_home boolean, locked_modules text[])
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT t.id, t.name, t.is_home, t.locked_modules FROM public.tenants t WHERE t.id = public.current_tenant_id()
$function$;

REVOKE EXECUTE ON FUNCTION public.platform_create_tenant(text, text) FROM public, anon;
REVOKE EXECUTE ON FUNCTION public.platform_update_tenant(uuid, text, text[]) FROM public, anon;
REVOKE EXECUTE ON FUNCTION public.platform_tenants() FROM public, anon;
REVOKE EXECUTE ON FUNCTION public.my_tenant() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.platform_create_tenant(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.platform_update_tenant(uuid, text, text[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.platform_tenants() TO authenticated;
GRANT EXECUTE ON FUNCTION public.my_tenant() TO authenticated, service_role;

-- 8. Meer dan één open bedrijf is nu toegelaten
DROP INDEX public.tenants_single_open;