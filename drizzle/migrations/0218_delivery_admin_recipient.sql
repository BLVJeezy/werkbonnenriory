ALTER TABLE public.delivery_rounds ADD COLUMN admin_user_id uuid;
ALTER TABLE public.delivery_rounds ADD CONSTRAINT delivery_one_recipient CHECK (employee_id IS NULL OR admin_user_id IS NULL);
CREATE INDEX delivery_rounds_admin_user_idx ON public.delivery_rounds(admin_user_id);
CREATE FUNCTION public.delivery_recipient_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF NEW.admin_user_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM public.user_roles r WHERE r.user_id=NEW.admin_user_id AND r.tenant_id=NEW.tenant_id AND r.role='admin'
   AND NOT EXISTS(SELECT 1 FROM public.platform_admins p WHERE p.user_id=r.user_id AND NOT p.company_login)
 ) THEN RAISE EXCEPTION 'Kies een beheerder van dit bedrijf' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER ac_delivery_recipient BEFORE INSERT OR UPDATE ON public.delivery_rounds FOR EACH ROW EXECUTE FUNCTION public.delivery_recipient_guard();
REVOKE ALL ON FUNCTION public.delivery_recipient_guard() FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.delivery_recipients(_tenant uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'name',x.name,'kind',x.kind) ORDER BY x.name,x.id),'[]'::jsonb) FROM (
  SELECT e.id,e.name,'employee'::text AS kind FROM public.tk_employees e WHERE e.tenant_id=_tenant AND e.active
  UNION ALL
  SELECT r.user_id, 'Beheerder · ' || coalesce(u.email,'Bedrijfsbeheerder'),'admin'::text
  FROM public.user_roles r JOIN auth.users u ON u.id=r.user_id WHERE r.tenant_id=_tenant AND r.role='admin'
   AND NOT EXISTS(SELECT 1 FROM public.platform_admins p WHERE p.user_id=r.user_id AND NOT p.company_login)
 ) x
$$;
REVOKE ALL ON FUNCTION public.delivery_recipients(uuid) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.delivery_assignees() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(),'admin') THEN RETURN '[]'::jsonb; END IF;
 RETURN public.delivery_recipients(public.current_tenant_id());
END $$;
REVOKE ALL ON FUNCTION public.delivery_assignees() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.delivery_assignees() TO authenticated,service_role;
CREATE OR REPLACE FUNCTION public.delivery_round_save(_round uuid, _name text, _employee uuid, _customers uuid[])
 RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE v_tenant uuid := public.current_tenant_id(); v_round uuid; v_recipient jsonb;
BEGIN
  IF v_tenant IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Alleen de beheerder kan een rondbrenglijst samenstellen' USING ERRCODE = '42501';
  END IF;
  IF _round IS NULL THEN
    IF nullif(btrim(coalesce(_name, '')), '') IS NULL THEN
      RAISE EXCEPTION 'Geef de lijst een naam' USING ERRCODE = '23514';
    END IF;
    SELECT x INTO v_recipient FROM jsonb_array_elements(public.delivery_recipients(v_tenant)) x WHERE x->>'id'=_employee::text;
    IF v_recipient IS NULL THEN RAISE EXCEPTION 'Kies een medewerker of beheerder van dit bedrijf' USING ERRCODE='23514'; END IF;
    INSERT INTO public.delivery_rounds (tenant_id, name, employee_id, admin_user_id, created_by)
    VALUES (v_tenant, left(btrim(_name), 120), CASE WHEN v_recipient->>'kind'='employee' THEN _employee END,
      CASE WHEN v_recipient->>'kind'='admin' THEN _employee END, auth.uid()) RETURNING id INTO v_round;
  ELSE
    SELECT r.id INTO v_round FROM public.delivery_rounds r WHERE r.id = _round AND r.tenant_id = v_tenant;
    IF v_round IS NULL THEN RAISE EXCEPTION 'Deze lijst bestaat niet meer' USING ERRCODE = '42501'; END IF;
  END IF;
  INSERT INTO public.delivery_stops (tenant_id, round_id, customer_id, customer_name, street, house_number, postal_code, city)
  SELECT v_tenant, v_round, c.id, c.name, c.street, c.house_number, c.postal_code, c.city
    FROM public.customers c WHERE c.tenant_id = v_tenant AND c.id = ANY (coalesce(_customers, '{}'::uuid[]))
  ON CONFLICT (round_id, customer_id) DO NOTHING;
  RETURN v_round;
END $function$;
CREATE OR REPLACE FUNCTION public.delivery_copy_targets() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_global_admin(auth.uid()) THEN RETURN '[]'::jsonb; END IF;
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'employees',public.delivery_recipients(t.id)) ORDER BY t.name,t.id) FROM public.tenants t WHERE t.id <> public.current_tenant_id()),'[]'::jsonb);
END $$;
CREATE OR REPLACE FUNCTION public.delivery_round_copy(_source uuid, _target uuid, _employee uuid, _name text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_source uuid; v_round uuid; v_recipient jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_global_admin(auth.uid()) THEN RAISE EXCEPTION 'Alleen de globale beheerder kan tussen bedrijven kopiëren' USING ERRCODE='42501'; END IF;
 SELECT tenant_id INTO v_source FROM public.delivery_rounds WHERE id=_source AND tenant_id=public.current_tenant_id() FOR SHARE;
 IF v_source IS NULL THEN RAISE EXCEPTION 'Bronlijst niet gevonden' USING ERRCODE='42501'; END IF;
 IF _target IS NULL OR _target=v_source OR NOT EXISTS(SELECT 1 FROM public.tenants WHERE id=_target) THEN RAISE EXCEPTION 'Kies een ander bedrijf' USING ERRCODE='23514'; END IF;
 SELECT x INTO v_recipient FROM jsonb_array_elements(public.delivery_recipients(_target)) x WHERE x->>'id'=_employee::text;
 IF v_recipient IS NULL THEN RAISE EXCEPTION 'Kies een medewerker of beheerder van het ontvangende bedrijf' USING ERRCODE='23514'; END IF;
 IF nullif(btrim(_name),'') IS NULL THEN RAISE EXCEPTION 'Geef de lijst een naam' USING ERRCODE='23514'; END IF;
 INSERT INTO public.delivery_rounds(tenant_id,name,employee_id,admin_user_id,created_by) VALUES(_target,left(btrim(_name),120),CASE WHEN v_recipient->>'kind'='employee' THEN _employee END,CASE WHEN v_recipient->>'kind'='admin' THEN _employee END,auth.uid()) RETURNING id INTO v_round;
 INSERT INTO public.delivery_stops(tenant_id,round_id,customer_name,street,house_number,postal_code,city)
 SELECT _target,v_round,customer_name,street,house_number,postal_code,city FROM public.delivery_stops WHERE round_id=_source AND tenant_id=v_source;
 RETURN v_round;
END $$;
REVOKE ALL ON FUNCTION public.delivery_copy_targets(),public.delivery_round_copy(uuid,uuid,uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.delivery_copy_targets(),public.delivery_round_copy(uuid,uuid,uuid,text) TO authenticated,service_role;