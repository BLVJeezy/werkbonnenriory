-- Klantcommunicatie: rechten uitdrukkelijk afsluiten. Waar de database nieuwe tabellen standaard volledig openzet voor
-- aangemelde gebruikers, maakte dat de kolomafscherming (opnameverwijzing, cursor, vingerafdruk) ongedaan. Eerst alles
-- intrekken, dan alleen teruggeven wat het scherm mag lezen. Schrijven kan alleen via de serverfuncties.
REVOKE ALL ON public.communication_sync_settings, public.communication_sources, public.customer_communication_events, public.communication_event_audit, public.customer_contact_mappings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.communication_sync_settings, public.communication_event_audit, public.customer_contact_mappings TO authenticated;
GRANT SELECT (id, tenant_id, provider, account, folder, verified_at, identity_verified_at, last_attempt_at, last_success_at, last_error_code, consecutive_failures, next_attempt_at, alert_code, alert_at, alert_seen_at, seen_count, linked_count, skipped_count, duplicate_count, backfill_from, backfill_authorized_at, backfill_done_at, created_at) ON public.communication_sources TO authenticated;
GRANT SELECT (id, tenant_id, customer_id, source_id, kind, direction, status, occurred_at, subject, web_link, has_attachments, counterpart, match_source, duration_seconds, recording_state, provider_removed_at, expires_at, created_at) ON public.customer_communication_events TO authenticated;
GRANT ALL ON public.communication_sync_settings, public.communication_sources, public.customer_communication_events, public.communication_event_audit, public.customer_contact_mappings TO service_role;
