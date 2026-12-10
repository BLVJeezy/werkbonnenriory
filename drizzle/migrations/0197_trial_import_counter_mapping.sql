DO $fn$
DECLARE d text; old text := 'INSERT INTO public.tenant_counters(tenant_id,key,next_value) VALUES(t,r->>''key'',(r->>''next_value'')::bigint) ON CONFLICT(tenant_id,key) DO UPDATE SET next_value=excluded.next_value;';
BEGIN
 SELECT pg_get_functiondef('public.platform_import_trial(jsonb,text)'::regprocedure) INTO d;
 IF position(old in d)=0 THEN RAISE EXCEPTION 'Onverwachte tellerinvoer'; END IF;
 d:=replace(d,old,'INSERT INTO public.tenant_counters(tenant_id,name,value) VALUES(t,r->>''key'',(r->>''next_value'')::bigint-1) ON CONFLICT(tenant_id,name) DO UPDATE SET value=excluded.value;');
 EXECUTE d;
END $fn$;