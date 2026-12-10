DO $fn$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname='customers_tenant_identity_key' AND indexdef LIKE '%(tenant_id, identity_key)%') THEN RAISE EXCEPTION 'Bedrijfsgebonden klantsleutel ontbreekt'; END IF;
END $fn$;
DROP INDEX IF EXISTS public.customers_identity_key_idx;