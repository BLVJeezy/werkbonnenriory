SET LOCAL lock_timeout = '8s';

CREATE TABLE public.tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  contact_email text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'voorbereiding' CHECK (status IN ('open', 'voorbereiding')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX tenants_name_key ON public.tenants (lower(btrim(name)));
-- Until backend code and database functions are tenant-aware, only one tenant may be open.
CREATE UNIQUE INDEX tenants_single_open ON public.tenants ((true)) WHERE status = 'open';

CREATE TABLE public.platform_admins (
  user_id uuid PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Read-only for signed-in users for now: creating or opening other companies comes in a later step.
GRANT SELECT ON public.tenants TO authenticated;
GRANT ALL ON public.tenants TO service_role;
GRANT SELECT ON public.platform_admins TO authenticated;
GRANT ALL ON public.platform_admins TO service_role;

ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION public.is_platform_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.platform_admins WHERE user_id = auth.uid())
$$;

-- The tenant of the signed-in user; null when the caller has no role.
CREATE FUNCTION public.current_tenant_id() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v uuid;
BEGIN
  SELECT tenant_id INTO v FROM public.user_roles
   WHERE user_id = auth.uid() AND tenant_id IS NOT NULL ORDER BY tenant_id LIMIT 1;
  RETURN v;
END $$;

-- Tenant for a new row: the caller's own, else (backend work without a user) the single open tenant.
CREATE FUNCTION public.default_tenant_id() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v uuid;
BEGIN
  v := public.current_tenant_id();
  IF v IS NOT NULL THEN RETURN v; END IF;
  SELECT CASE WHEN count(*) = 1 THEN (array_agg(id))[1] END INTO v FROM public.tenants WHERE status = 'open';
  RETURN v;
END $$;

CREATE FUNCTION public.set_tenant_id() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.tenant_id IS NULL THEN NEW.tenant_id := public.default_tenant_id(); END IF;
  RETURN NEW;
END $$;

REVOKE EXECUTE ON FUNCTION public.is_platform_admin(), public.current_tenant_id(), public.default_tenant_id(), public.set_tenant_id() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.is_platform_admin(), public.current_tenant_id(), public.default_tenant_id() TO authenticated, service_role;

CREATE POLICY "Platform admins read their own row" ON public.platform_admins
  FOR SELECT TO authenticated USING (user_id = auth.uid());

INSERT INTO public.tenants (name, contact_email, status)
SELECT coalesce(nullif(btrim((SELECT company_name FROM public.settings ORDER BY id LIMIT 1)), ''), 'Riory bv'), 'info@riory.be', 'open';

INSERT INTO public.platform_admins (user_id)
SELECT id FROM auth.users WHERE email = 'info@riory.be';

DO $$
DECLARE t record; first_tenant uuid;
BEGIN
  SELECT id INTO first_tenant FROM public.tenants ORDER BY created_at LIMIT 1;
  IF first_tenant IS NULL THEN RAISE EXCEPTION 'tenants_foundation: geen eerste bedrijf'; END IF;
  FOR t IN
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname NOT IN ('tenants', 'platform_admins')
     ORDER BY c.relname
  LOOP
    -- A constant default labels existing rows without firing row triggers; it is dropped again right after.
    EXECUTE format('ALTER TABLE public.%I ADD COLUMN tenant_id uuid DEFAULT %L REFERENCES public.tenants(id)', t.relname, first_tenant);
    EXECUTE format('ALTER TABLE public.%I ALTER COLUMN tenant_id DROP DEFAULT', t.relname);
    EXECUTE format('CREATE INDEX %I ON public.%I (tenant_id)', left(t.relname, 48) || '_tenant_idx', t.relname);
    EXECUTE format('CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id()', t.relname);
  END LOOP;
END $$;

-- No tenant_isolation policy yet: existing access rules stay exactly as they are until every path is verified.
CREATE POLICY "Platform admins and members read tenants" ON public.tenants
  FOR SELECT TO authenticated USING (public.is_platform_admin() OR id = (SELECT public.current_tenant_id()));

COMMENT ON TABLE public.tenants IS 'Bedrijven in deze app. Riory is het eerste; tot alle code per bedrijf werkt mag er maar één open zijn (tenants_single_open).';