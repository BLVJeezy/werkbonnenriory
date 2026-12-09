ALTER TABLE public.platform_admins ADD COLUMN IF NOT EXISTS company_login boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.platform_admins.company_login IS 'true = bestaande login van een bedrijf die het portaal nog mag openen maar niet in andere bedrijven kan werken';
UPDATE public.platform_admins p SET company_login = true WHERE EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = p.user_id);

CREATE OR REPLACE FUNCTION public.is_global_admin(_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.platform_admins WHERE user_id = _user_id AND NOT company_login)
$fn$;
REVOKE EXECUTE ON FUNCTION public.is_global_admin(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.is_global_admin(uuid) TO authenticated, service_role;

-- Een globale beheerder krijgt alleen via platform_enter_tenant een rol in een bedrijf.
CREATE OR REPLACE FUNCTION public.guard_global_admin_role()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
BEGIN
  IF public.is_global_admin(NEW.user_id) AND coalesce(current_setting('app.platform_enter', true), '') <> '1' THEN
    RAISE EXCEPTION 'Een globale beheerder kan niet aan een bedrijf gekoppeld worden' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS ad_guard_global_admin_role ON public.user_roles;
CREATE TRIGGER ad_guard_global_admin_role BEFORE INSERT OR UPDATE ON public.user_roles
  FOR EACH ROW EXECUTE FUNCTION public.guard_global_admin_role();

CREATE OR REPLACE FUNCTION public.platform_enter_tenant(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'Alleen voor platformbeheer' USING ERRCODE = '42501'; END IF;
  IF NOT public.is_global_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Deze login hoort bij een bedrijf. Meld aan met een globale beheerlogin om in andere bedrijven te werken.' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE id = p_id AND status = 'open') THEN
    RAISE EXCEPTION 'Open dit bedrijf eerst';
  END IF;
  PERFORM set_config('app.platform_enter', '1', true);
  DELETE FROM public.user_roles WHERE user_id = auth.uid();
  INSERT INTO public.user_roles (user_id, role, tenant_id) VALUES (auth.uid(), 'admin', p_id);
  PERFORM set_config('app.platform_enter', '', true);
END $fn$;

CREATE OR REPLACE FUNCTION public.platform_leave_tenant()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
BEGIN
  IF NOT public.is_global_admin(auth.uid()) THEN RETURN; END IF;
  DELETE FROM public.user_roles WHERE user_id = auth.uid();
END $fn$;

CREATE OR REPLACE FUNCTION public.platform_me()
RETURNS TABLE(is_admin boolean, company_login boolean, tenant_id uuid, tenant_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $fn$
  SELECT true, p.company_login, t.id, t.name
  FROM public.platform_admins p
  LEFT JOIN LATERAL (SELECT r.tenant_id FROM public.user_roles r WHERE r.user_id = p.user_id ORDER BY r.tenant_id LIMIT 1) r ON true
  LEFT JOIN public.tenants t ON t.id = r.tenant_id
  WHERE p.user_id = auth.uid()
$fn$;

CREATE OR REPLACE FUNCTION public.platform_admin_list()
RETURNS TABLE(user_id uuid, company_login boolean, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $fn$
  SELECT p.user_id, p.company_login, p.created_at FROM public.platform_admins p WHERE public.is_platform_admin() ORDER BY p.created_at, p.user_id
$fn$;

-- Alleen een login zonder enige rol in een bedrijf kan globale beheerder worden.
CREATE OR REPLACE FUNCTION public.platform_add_admin(p_user uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'Alleen voor platformbeheer' USING ERRCODE = '42501'; END IF;
  IF EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = p_user) THEN
    RAISE EXCEPTION 'Een login van een bedrijf kan geen globale beheerder worden' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.platform_admins (user_id, company_login) VALUES (p_user, false);
END $fn$;

CREATE OR REPLACE FUNCTION public.platform_remove_admin(p_user uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'Alleen voor platformbeheer' USING ERRCODE = '42501'; END IF;
  IF p_user = auth.uid() THEN RAISE EXCEPTION 'Je kunt jezelf niet verwijderen'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.platform_admins WHERE user_id <> p_user AND NOT company_login) THEN
    RAISE EXCEPTION 'Er moet minstens één globale beheerder overblijven';
  END IF;
  -- De tijdelijke rol van een globale beheerder verdwijnt mee; de rol van een bedrijfslogin blijft bij zijn bedrijf.
  DELETE FROM public.user_roles r WHERE r.user_id = p_user AND public.is_global_admin(p_user);
  DELETE FROM public.platform_admins WHERE user_id = p_user;
  IF NOT FOUND THEN RAISE EXCEPTION 'Beheerder niet gevonden'; END IF;
END $fn$;

REVOKE EXECUTE ON FUNCTION public.platform_enter_tenant(uuid), public.platform_leave_tenant(), public.platform_me(), public.platform_admin_list(), public.platform_add_admin(uuid), public.platform_remove_admin(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.platform_enter_tenant(uuid), public.platform_leave_tenant(), public.platform_me(), public.platform_admin_list(), public.platform_add_admin(uuid), public.platform_remove_admin(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.platform_tenants()
 RETURNS TABLE(id uuid, name text, contact_email text, status text, is_home boolean, locked_modules text[], created_at timestamp with time zone, logins bigint)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $fn$
  SELECT t.id, t.name, t.contact_email, t.status, t.is_home, t.locked_modules, t.created_at,
         (SELECT count(DISTINCT r.user_id) FROM public.user_roles r WHERE r.tenant_id = t.id AND NOT public.is_global_admin(r.user_id))
  FROM public.tenants t WHERE public.is_platform_admin() ORDER BY t.created_at, t.id
$fn$;