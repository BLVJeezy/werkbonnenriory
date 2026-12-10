UPDATE public.tenants t SET locked_modules = (
  SELECT coalesce(array_agg(DISTINCT m), '{}') FROM unnest(t.locked_modules || s.disabled_modules) m
) FROM public.settings s WHERE s.tenant_id = t.id AND cardinality(s.disabled_modules) > 0;
UPDATE public.settings SET disabled_modules = '{}' WHERE cardinality(disabled_modules) > 0;
COMMENT ON COLUMN public.settings.disabled_modules IS 'DEPRECATED: replaced by tenants.locked_modules (onderdelen worden alleen in het Beheerportaal gekozen)';