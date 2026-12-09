SET LOCAL lock_timeout = '8s';

-- Restrictive tenant isolation on top of every existing policy. Self-verifying: for every existing login the
-- visible row count per table must be identical before and after, otherwise the whole migration rolls back.
DO $$
DECLARE
  orig text := current_user;
  users uuid[];
  tabs text[];
  u uuid; t text; n bigint; k text;
  before jsonb := '{}'::jsonb;
  after jsonb := '{}'::jsonb;
  diffs text := '';
  visible bigint := 0;
BEGIN
  SELECT array_agg(DISTINCT user_id) INTO users FROM public.user_roles;
  SELECT array_agg(c.relname ORDER BY c.relname) INTO tabs
    FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
   WHERE ns.nspname = 'public' AND c.relkind = 'r' AND c.relname NOT IN ('tenants', 'platform_admins');

  IF EXISTS (SELECT 1 FROM public.user_roles WHERE tenant_id IS NULL) THEN
    RAISE EXCEPTION 'tenant_isolation: login zonder bedrijf';
  END IF;

  FOREACH u IN ARRAY users LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', u::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    SET LOCAL ROLE authenticated;
    FOREACH t IN ARRAY tabs LOOP
      BEGIN
        EXECUTE format('SELECT count(*) FROM public.%I', t) INTO n;
      EXCEPTION WHEN insufficient_privilege THEN n := -1;
      END;
      before := before || jsonb_build_object(u::text || '/' || t, n);
      IF n > 0 THEN visible := visible + n; END IF;
    END LOOP;
    EXECUTE format('SET LOCAL ROLE %I', orig);
  END LOOP;

  IF visible = 0 THEN RAISE EXCEPTION 'tenant_isolation: de controle ziet geen enkele rij, simulatie werkt niet'; END IF;

  FOREACH t IN ARRAY tabs LOOP
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON public.%I AS RESTRICTIVE FOR ALL TO authenticated '
      'USING (tenant_id = (SELECT public.current_tenant_id())) '
      'WITH CHECK (tenant_id = (SELECT public.current_tenant_id()))', t);
  END LOOP;

  FOREACH u IN ARRAY users LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', u::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    SET LOCAL ROLE authenticated;
    FOREACH t IN ARRAY tabs LOOP
      BEGIN
        EXECUTE format('SELECT count(*) FROM public.%I', t) INTO n;
      EXCEPTION WHEN insufficient_privilege THEN n := -1;
      END;
      after := after || jsonb_build_object(u::text || '/' || t, n);
    END LOOP;
    EXECUTE format('SET LOCAL ROLE %I', orig);
  END LOOP;

  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);

  FOR k IN SELECT jsonb_object_keys(before) LOOP
    IF (before -> k) IS DISTINCT FROM (after -> k) THEN
      diffs := diffs || k || ' ' || (before ->> k) || '->' || coalesce(after ->> k, 'null') || '; ';
    END IF;
  END LOOP;
  IF diffs <> '' THEN
    RAISE EXCEPTION 'tenant_isolation: zichtbaarheid veranderd, alles teruggedraaid: %', left(diffs, 1500);
  END IF;
  RAISE NOTICE 'tenant_isolation: % logins x % tabellen identiek, % zichtbare rijen', array_length(users, 1), array_length(tabs, 1), visible;
END $$;