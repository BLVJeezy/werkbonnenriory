CREATE OR REPLACE FUNCTION public.communication_source_blockers(p_source uuid) RETURNS text[] LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE s public.communication_sources; c public.communication_sync_settings; b text[] := ARRAY[]::text[];
BEGIN
  SELECT * INTO s FROM public.communication_sources WHERE id = p_source;
  IF NOT FOUND THEN RETURN ARRAY['source_unknown']; END IF;
  SELECT * INTO c FROM public.communication_sync_settings WHERE tenant_id = s.tenant_id;
  IF NOT FOUND THEN RETURN ARRAY['settings_missing']; END IF;
  IF NOT c.sync_enabled THEN b := array_append(b, 'sync_disabled'); END IF;
  IF c.retention_days IS NULL THEN b := array_append(b, 'retention_missing'); END IF;
  IF s.verified_at IS NULL THEN b := array_append(b, 'source_unverified'); END IF;
  IF s.provider = 'outlook' AND NOT (s.account = ANY (c.mail_allowlist)) THEN b := array_append(b, 'mailbox_not_allowlisted'); END IF;
  IF s.provider = 'telavox' AND (c.telavox_line_confirmed_at IS NULL OR c.telavox_line_e164 IS DISTINCT FROM s.account) THEN b := array_append(b, 'telavox_line_unconfirmed'); END IF;
  RETURN b;
END $$;
REVOKE ALL ON FUNCTION public.communication_source_blockers(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.communication_source_blockers(uuid) TO service_role;