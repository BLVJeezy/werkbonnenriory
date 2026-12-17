CREATE FUNCTION public.delivery_copy_targets() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_global_admin(auth.uid()) THEN RETURN '[]'::jsonb; END IF;
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'employees',coalesce((SELECT jsonb_agg(jsonb_build_object('id',e.id,'name',e.name) ORDER BY e.name,e.id) FROM public.tk_employees e WHERE e.tenant_id=t.id AND e.active),'[]'::jsonb)) ORDER BY t.name,t.id) FROM public.tenants t WHERE t.id <> public.current_tenant_id()),'[]'::jsonb);
END $$;
CREATE FUNCTION public.delivery_round_copy(_source uuid, _target uuid, _employee uuid, _name text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_source uuid; v_round uuid;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_global_admin(auth.uid()) THEN RAISE EXCEPTION 'Alleen de globale beheerder kan tussen bedrijven kopiëren' USING ERRCODE='42501'; END IF;
 SELECT tenant_id INTO v_source FROM public.delivery_rounds WHERE id=_source AND tenant_id=public.current_tenant_id() FOR SHARE;
 IF v_source IS NULL THEN RAISE EXCEPTION 'Bronlijst niet gevonden' USING ERRCODE='42501'; END IF;
 IF _target IS NULL OR _target=v_source OR NOT EXISTS(SELECT 1 FROM public.tenants WHERE id=_target) THEN RAISE EXCEPTION 'Kies een ander bedrijf' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.tk_employees WHERE id=_employee AND tenant_id=_target AND active) THEN RAISE EXCEPTION 'Kies een actieve medewerker van het ontvangende bedrijf' USING ERRCODE='23514'; END IF;
 IF nullif(btrim(_name),'') IS NULL THEN RAISE EXCEPTION 'Geef de lijst een naam' USING ERRCODE='23514'; END IF;
 INSERT INTO public.delivery_rounds(tenant_id,name,employee_id,created_by) VALUES(_target,left(btrim(_name),120),_employee,auth.uid()) RETURNING id INTO v_round;
 INSERT INTO public.delivery_stops(tenant_id,round_id,customer_name,street,house_number,postal_code,city)
 SELECT _target,v_round,customer_name,street,house_number,postal_code,city FROM public.delivery_stops WHERE round_id=_source AND tenant_id=v_source;
 RETURN v_round;
END $$;
REVOKE ALL ON FUNCTION public.delivery_copy_targets(),public.delivery_round_copy(uuid,uuid,uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.delivery_copy_targets(),public.delivery_round_copy(uuid,uuid,uuid,text) TO authenticated,service_role;