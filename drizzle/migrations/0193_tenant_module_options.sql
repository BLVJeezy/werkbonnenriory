ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS options_off text[] NOT NULL DEFAULT '{}';

CREATE OR REPLACE FUNCTION public.platform_set_tenant_options(p_id uuid, p_options_off text[]) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION 'Alleen voor platformbeheer' USING ERRCODE = '42501'; END IF;
  UPDATE public.tenants SET options_off = coalesce(p_options_off, '{}') WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Bedrijf niet gevonden'; END IF;
END $function$;

CREATE OR REPLACE FUNCTION public.platform_tenant_options()
 RETURNS TABLE(id uuid, options_off text[])
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT t.id, t.options_off FROM public.tenants t WHERE public.is_platform_admin()
$function$;

CREATE OR REPLACE FUNCTION public.my_tenant_options() RETURNS text[]
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT coalesce((SELECT t.options_off FROM public.tenants t WHERE t.id = public.current_tenant_id()), '{}')
$function$;

REVOKE EXECUTE ON FUNCTION public.platform_set_tenant_options(uuid, text[]) FROM public, anon;
REVOKE EXECUTE ON FUNCTION public.platform_tenant_options() FROM public, anon;
REVOKE EXECUTE ON FUNCTION public.my_tenant_options() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.platform_set_tenant_options(uuid, text[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.platform_tenant_options() TO authenticated;
GRANT EXECUTE ON FUNCTION public.my_tenant_options() TO authenticated, service_role;