-- Klantcommunicatie, verharding: vertrouwde contactkoppelingen met geldigheidsperiode, opnameverwijzing alleen voor de server,
-- Telavox pas na bewezen lijn, ontdubbelen van dezelfde mail over mappen en mailboxen.

CREATE TABLE public.customer_contact_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('email','phone')),
  value text NOT NULL,
  provenance text NOT NULL CHECK (provenance IN ('admin_confirmed','portal_login','paid_invoice_delivery')),
  evidence text CHECK (evidence IS NULL OR length(evidence) <= 200),
  valid_from timestamptz NOT NULL,
  valid_until timestamptz,
  ended_reason text CHECK (ended_reason IN ('contact_changed','revoked')),
  verified_at timestamptz NOT NULL DEFAULT now(),
  verified_by uuid NOT NULL,
  CONSTRAINT contact_mapping_value_fits CHECK ((kind='email' AND value = lower(btrim(value)) AND length(value) <= 320 AND value ~ '^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$') OR (kind='phone' AND value ~ '^\+[1-9][0-9]{7,14}$')),
  CONSTRAINT contact_mapping_interval CHECK (valid_until IS NULL OR valid_until >= valid_from),
  CONSTRAINT contact_mapping_end CHECK ((valid_until IS NULL) = (ended_reason IS NULL)),
  CONSTRAINT contact_mapping_not_future CHECK (valid_from <= verified_at)
);
-- Eén contactgegeven is op elk moment hoogstens aan één klant gekoppeld.
CREATE UNIQUE INDEX customer_contact_mappings_active_idx ON public.customer_contact_mappings(tenant_id, kind, value) WHERE valid_until IS NULL;
CREATE INDEX customer_contact_mappings_customer_idx ON public.customer_contact_mappings(customer_id);
CREATE INDEX customer_contact_mappings_value_idx ON public.customer_contact_mappings(tenant_id, kind, value, valid_from);
GRANT SELECT ON public.customer_contact_mappings TO authenticated;
GRANT ALL ON public.customer_contact_mappings TO service_role;
ALTER TABLE public.customer_contact_mappings ENABLE ROW LEVEL SECURITY;
CREATE POLICY admin_read ON public.customer_contact_mappings FOR SELECT TO authenticated USING ((select public.has_role((select auth.uid()),'admin')));
CREATE POLICY tenant_isolation ON public.customer_contact_mappings AS RESTRICTIVE FOR ALL TO authenticated USING (tenant_id=(select public.current_tenant_id())) WITH CHECK (tenant_id=(select public.current_tenant_id()));
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.customer_contact_mappings FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id();
CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON public.customer_contact_mappings FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('customers','customer_id');
CREATE TRIGGER a1_tenant_write_guard BEFORE UPDATE OR DELETE ON public.customer_contact_mappings FOR EACH ROW EXECUTE FUNCTION public.tg_tenant_write_guard();

-- Alleen voor de server: is deze gebruiker beheerder van dit bedrijf?
CREATE FUNCTION public.communication_actor_is_admin(p_actor uuid, p_tenant uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_actor IS NOT NULL AND p_tenant IS NOT NULL AND EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = p_actor AND r.tenant_id = p_tenant AND r.role::text = 'admin');
$$;

-- Staat dit contactgegeven nu op de klantfiche?
CREATE FUNCTION public.communication_customer_has_contact(p_customer uuid, p_kind text, p_value text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.customers c WHERE c.id = p_customer AND CASE p_kind
    WHEN 'email' THEN p_value = ANY (regexp_split_to_array(lower(coalesce(c.email,'') || ' ' || coalesce(c.billing_email,'')), '[;,\s]+'))
    WHEN 'phone' THEN length(p_value) >= 9 AND position(right(regexp_replace(p_value,'[^0-9]','','g'), 8) IN regexp_replace(regexp_replace(coalesce(c.phone,'') || '|' || coalesce(c.contacts::text,''), '[^0-9 ./()+-]+', '|', 'g'), '[^0-9|]', '', 'g')) > 0
    ELSE false END);
$$;

-- Alleen voor de server: de beheerder bevestigt één contactgegeven van één klant. Geldig vanaf nu, nooit met terugwerkende kracht.
CREATE FUNCTION public.communication_contact_map(p_tenant uuid, p_customer uuid, p_kind text, p_value text, p_by uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE result uuid;
BEGIN
  IF NOT public.communication_actor_is_admin(p_by, p_tenant) THEN RAISE EXCEPTION 'Alleen voor de beheerder' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.id = p_customer AND c.tenant_id = p_tenant) THEN RAISE EXCEPTION 'Klant hoort niet bij dit bedrijf' USING ERRCODE='42501'; END IF;
  IF NOT public.communication_customer_has_contact(p_customer, p_kind, p_value) THEN RAISE EXCEPTION 'CONTACT_NOT_ON_RECORD'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text || '|' || p_kind || '|' || p_value, 0));
  SELECT id INTO result FROM public.customer_contact_mappings WHERE tenant_id = p_tenant AND kind = p_kind AND value = p_value AND customer_id = p_customer AND valid_until IS NULL;
  IF FOUND THEN RETURN result; END IF;
  IF EXISTS (SELECT 1 FROM public.customer_contact_mappings m WHERE m.tenant_id = p_tenant AND m.kind = p_kind AND m.value = p_value AND m.customer_id <> p_customer AND (m.valid_until IS NULL OR m.valid_until > now()))
    THEN RAISE EXCEPTION 'CONTACT_CONFLICT'; END IF;
  IF p_kind = 'email' AND EXISTS (SELECT 1 FROM public.customers k WHERE k.tenant_id = p_tenant AND k.id <> p_customer AND public.communication_customer_has_contact(k.id, 'email', p_value))
    THEN RAISE EXCEPTION 'CONTACT_CONFLICT'; END IF;
  INSERT INTO public.customer_contact_mappings(tenant_id, customer_id, kind, value, provenance, valid_from, verified_at, verified_by)
  VALUES (p_tenant, p_customer, p_kind, p_value, 'admin_confirmed', now(), now(), p_by) RETURNING id INTO result;
  RETURN result;
END $$;

CREATE FUNCTION public.communication_contact_revoke(p_mapping uuid, p_by uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE m public.customer_contact_mappings;
BEGIN
  SELECT * INTO m FROM public.customer_contact_mappings WHERE id = p_mapping FOR UPDATE;
  IF NOT FOUND OR NOT public.communication_actor_is_admin(p_by, m.tenant_id) THEN RAISE EXCEPTION 'Alleen voor de beheerder' USING ERRCODE='42501'; END IF;
  IF m.valid_until IS NULL THEN UPDATE public.customer_contact_mappings SET valid_until = greatest(now(), valid_from), ended_reason = 'revoked' WHERE id = m.id; END IF;
END $$;

-- Bestaande adressen met aantoonbare herkomst: de klant meldde zich met dat adres aan in het klantportaal, of een betaalde
-- factuur van die klant werd naar dat adres verstuurd. Een adres dat bij meer dan één klant hoort, bij een syndicus staat,
-- niet meer op de fiche staat of al gekoppeld is (geweest), valt af. Telefoonnummers hebben geen zulke herkomst.
CREATE FUNCTION public.communication_contact_bulk_candidates(p_tenant uuid) RETURNS TABLE(customer_id uuid, value text, provenance text, evidence text, valid_from timestamptz) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH proof AS (
    SELECT a.customer_id, lower(btrim(a.email)) AS value, 'portal_login'::text AS provenance, 'Klantportaal'::text AS evidence, a.created_at AS valid_from, 1 AS rank
      FROM public.customer_portal_accounts a
     WHERE a.tenant_id = p_tenant AND a.active AND a.revoked_at IS NULL AND a.last_login_at IS NOT NULL
    UNION ALL
    SELECT w.customer_id, lower(btrim(i.sent_to)), 'paid_invoice_delivery', 'Factuur ' || i.number, i.sent_at, 2
      FROM public.invoices i JOIN public.work_orders w ON w.id = i.work_order_id AND w.tenant_id = i.tenant_id
     WHERE i.tenant_id = p_tenant AND i.paid_at IS NOT NULL AND i.sent_at IS NOT NULL AND i.sent_to IS NOT NULL AND w.customer_id IS NOT NULL
  ), usable AS (
    SELECT p.* FROM proof p JOIN public.customers c ON c.id = p.customer_id AND c.tenant_id = p_tenant
     WHERE p.valid_from <= now() AND length(p.value) <= 320 AND p.value ~ '^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$'
       AND public.communication_customer_has_contact(p.customer_id, 'email', p.value)
  ), best AS (
    SELECT DISTINCT ON (u.customer_id, u.value) u.customer_id, u.value, u.provenance, u.evidence, u.valid_from FROM usable u ORDER BY u.customer_id, u.value, u.valid_from, u.rank
  )
  SELECT b.customer_id, b.value, b.provenance, b.evidence, b.valid_from FROM best b
   WHERE (SELECT count(DISTINCT u.customer_id) FROM usable u WHERE u.value = b.value) = 1
     AND NOT EXISTS (SELECT 1 FROM public.customers k WHERE k.tenant_id = p_tenant AND k.id <> b.customer_id AND public.communication_customer_has_contact(k.id, 'email', b.value))
     AND NOT EXISTS (SELECT 1 FROM public.customers k WHERE k.tenant_id = p_tenant AND position(b.value IN lower(coalesce(k.syndicus_email,'') || ' ' || coalesce(k.syndicus_billing_email,''))) > 0)
     AND NOT EXISTS (SELECT 1 FROM public.syndici s WHERE s.tenant_id = p_tenant AND position(b.value IN lower(coalesce(s.email,'') || ' ' || coalesce(s.billing_email,''))) > 0)
     AND NOT EXISTS (SELECT 1 FROM public.customer_contact_mappings m WHERE m.tenant_id = p_tenant AND m.kind = 'email' AND m.value = b.value);
$$;

-- Alleen voor de server: eenmalig alle adressen met aantoonbare herkomst bevestigen. Opnieuw uitvoeren voegt alleen nieuwe toe.
CREATE FUNCTION public.communication_contact_bulk_confirm(p_tenant uuid, p_by uuid) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n integer;
BEGIN
  IF NOT public.communication_actor_is_admin(p_by, p_tenant) THEN RAISE EXCEPTION 'Alleen voor de beheerder' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('communication-bulk|' || p_tenant::text, 0));
  INSERT INTO public.customer_contact_mappings(tenant_id, customer_id, kind, value, provenance, evidence, valid_from, verified_at, verified_by)
  SELECT p_tenant, c.customer_id, 'email', c.value, c.provenance, left(c.evidence, 200), c.valid_from, now(), p_by FROM public.communication_contact_bulk_candidates(p_tenant) c
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; RETURN n;
END $$;

-- Een gewijzigd contactgegeven sluit zijn koppeling af: wat daarna binnenkomt wordt niet meer gekoppeld.
CREATE FUNCTION public.tg_contact_mapping_close() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.customer_contact_mappings m SET valid_until = greatest(now(), m.valid_from), ended_reason = 'contact_changed'
   WHERE m.customer_id = NEW.id AND m.valid_until IS NULL AND NOT public.communication_customer_has_contact(NEW.id, m.kind, m.value);
  RETURN NULL;
END $$;
CREATE TRIGGER zz_contact_mapping_close AFTER UPDATE OF email, billing_email, phone, contacts ON public.customers FOR EACH ROW EXECUTE FUNCTION public.tg_contact_mapping_close();

REVOKE ALL ON FUNCTION public.communication_actor_is_admin(uuid,uuid), public.communication_customer_has_contact(uuid,text,text), public.communication_contact_map(uuid,uuid,text,text,uuid), public.communication_contact_revoke(uuid,uuid), public.communication_contact_bulk_candidates(uuid), public.communication_contact_bulk_confirm(uuid,uuid), public.tg_contact_mapping_close() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.communication_actor_is_admin(uuid,uuid), public.communication_customer_has_contact(uuid,text,text), public.communication_contact_map(uuid,uuid,text,text,uuid), public.communication_contact_revoke(uuid,uuid), public.communication_contact_bulk_candidates(uuid), public.communication_contact_bulk_confirm(uuid,uuid) TO service_role;

-- Tijdlijn: via welke koppeling, en een sleutel waarmee dezelfde mail in een andere map of mailbox niet dubbel komt.
ALTER TABLE public.customer_communication_events ADD COLUMN mapping_id uuid REFERENCES public.customer_contact_mappings(id) ON DELETE SET NULL, ADD COLUMN dedupe_key text CHECK (dedupe_key IS NULL OR length(dedupe_key) BETWEEN 1 AND 600);
CREATE UNIQUE INDEX customer_communication_events_dedupe_idx ON public.customer_communication_events(tenant_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX customer_communication_events_mapping_idx ON public.customer_communication_events(mapping_id);

-- Telavox: de lijn moet door de aanbieder zelf bewezen zijn, met de sleutel die op dat moment gold.
ALTER TABLE public.communication_sources ADD COLUMN identity_e164 text, ADD COLUMN identity_method text, ADD COLUMN identity_verified_at timestamptz, ADD COLUMN credential_fingerprint text;
GRANT SELECT (identity_verified_at) ON public.communication_sources TO authenticated;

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
  IF s.provider = 'telavox' AND (s.identity_verified_at IS NULL OR s.identity_method IS NULL OR s.credential_fingerprint IS NULL OR s.identity_e164 IS DISTINCT FROM s.account) THEN b := array_append(b, 'telavox_identity_unproven'); END IF;
  RETURN b;
END $$;
REVOKE ALL ON FUNCTION public.communication_source_blockers(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.communication_source_blockers(uuid) TO service_role;

DROP FUNCTION public.communication_source_verify(uuid,text,text,text,uuid);
CREATE FUNCTION public.communication_source_verify(p_tenant uuid, p_provider text, p_account text, p_folder text, p_by uuid, p_identity_e164 text DEFAULT NULL, p_identity_method text DEFAULT NULL, p_fingerprint text DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c public.communication_sync_settings; acc text := lower(btrim(p_account)); result uuid; tel boolean := p_provider = 'telavox';
BEGIN
  IF NOT public.communication_actor_is_admin(p_by, p_tenant) THEN RAISE EXCEPTION 'Alleen voor de beheerder' USING ERRCODE='42501'; END IF;
  SELECT * INTO c FROM public.communication_sync_settings WHERE tenant_id = p_tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'SYNC_BLOCKED: settings_missing'; END IF;
  IF p_provider = 'outlook' AND NOT (acc = ANY (c.mail_allowlist)) THEN RAISE EXCEPTION 'SYNC_BLOCKED: mailbox_not_allowlisted'; END IF;
  IF tel AND (c.telavox_line_confirmed_at IS NULL OR c.telavox_line_e164 IS DISTINCT FROM acc) THEN RAISE EXCEPTION 'SYNC_BLOCKED: telavox_line_unconfirmed'; END IF;
  IF tel AND (nullif(btrim(coalesce(p_identity_method,'')),'') IS NULL OR coalesce(p_fingerprint,'') !~ '^[0-9a-f]{64}$' OR p_identity_e164 IS DISTINCT FROM acc) THEN RAISE EXCEPTION 'SYNC_BLOCKED: telavox_identity_unproven'; END IF;
  INSERT INTO public.communication_sources(tenant_id, provider, account, folder, verified_at, verified_by, identity_e164, identity_method, identity_verified_at, credential_fingerprint)
  VALUES (p_tenant, p_provider, acc, p_folder, now(), p_by, CASE WHEN tel THEN p_identity_e164 END, CASE WHEN tel THEN left(btrim(p_identity_method),80) END, CASE WHEN tel THEN now() END, CASE WHEN tel THEN p_fingerprint END)
  ON CONFLICT (tenant_id, provider, account, folder) DO UPDATE SET verified_at = now(), verified_by = p_by, identity_e164 = EXCLUDED.identity_e164, identity_method = EXCLUDED.identity_method, identity_verified_at = EXCLUDED.identity_verified_at, credential_fingerprint = EXCLUDED.credential_fingerprint
  RETURNING id INTO result;
  RETURN result;
END $$;

-- Alleen voor de server: de controle van een bron intrekken (lijn niet meer bewezen, sleutel gewijzigd). De tijdlijn blijft staan.
CREATE FUNCTION public.communication_source_unverify(p_source uuid, p_code text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE code text := left(coalesce(nullif(btrim(p_code),''),'unknown'),60);
BEGIN
  UPDATE public.communication_sources SET verified_at = NULL, verified_by = NULL, identity_e164 = NULL, identity_method = NULL, identity_verified_at = NULL, credential_fingerprint = NULL,
    last_attempt_at = now(), last_error_code = code,
    alert_at = CASE WHEN alert_code IS DISTINCT FROM code THEN now() ELSE alert_at END,
    alert_seen_at = CASE WHEN alert_code IS DISTINCT FROM code THEN NULL ELSE alert_seen_at END,
    alert_code = code
   WHERE id = p_source;
END $$;

-- Bewaren: elke gebeurtenis moet steunen op een vertrouwde koppeling van precies die klant die op dat tijdstip geldig was.
DROP FUNCTION public.communication_sync_commit(uuid,jsonb,text[],text,integer,integer,boolean);
CREATE FUNCTION public.communication_sync_commit(p_source uuid, p_events jsonb, p_removed text[], p_cursor text, p_seen integer, p_skipped integer, p_backfill_done boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s public.communication_sources; c public.communication_sync_settings; b text[]; e jsonb; inserted integer := 0; total integer := 0; rejected integer := 0; got integer; ref text; kind_expected text; map_kind text; at timestamptz; key text;
BEGIN
  SELECT * INTO s FROM public.communication_sources WHERE id = p_source FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SYNC_BLOCKED: source_unknown'; END IF;
  b := public.communication_source_blockers(p_source);
  IF cardinality(b) > 0 THEN RAISE EXCEPTION 'SYNC_BLOCKED: %', array_to_string(b, ','); END IF;
  SELECT * INTO c FROM public.communication_sync_settings WHERE tenant_id = s.tenant_id;
  kind_expected := CASE s.provider WHEN 'outlook' THEN 'mail' ELSE 'call' END;
  map_kind := CASE s.provider WHEN 'outlook' THEN 'email' ELSE 'phone' END;
  IF p_events IS NOT NULL AND jsonb_typeof(p_events) <> 'array' THEN RAISE EXCEPTION 'Ongeldige gebeurtenissen'; END IF;
  FOR e IN SELECT value FROM jsonb_array_elements(coalesce(p_events,'[]'::jsonb)) LOOP
    total := total + 1;
    IF e->>'kind' IS DISTINCT FROM kind_expected THEN RAISE EXCEPTION 'Gebeurtenis past niet bij de bron'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.customers k WHERE k.id = (e->>'customer_id')::uuid AND k.tenant_id = s.tenant_id) THEN RAISE EXCEPTION 'Klant hoort niet bij dit bedrijf' USING ERRCODE='42501'; END IF;
    at := (e->>'occurred_at')::timestamptz;
    -- De koppeling wordt hier opnieuw getoetst: ingetrokken of gewijzigd tussen lezen en bewaren telt als overgeslagen.
    IF NOT EXISTS (SELECT 1 FROM public.customer_contact_mappings m WHERE m.id = (e->>'mapping_id')::uuid AND m.tenant_id = s.tenant_id AND m.customer_id = (e->>'customer_id')::uuid
        AND m.kind = map_kind AND m.value = e->>'counterpart' AND m.valid_from <= at AND (m.valid_until IS NULL OR at < m.valid_until))
       OR EXISTS (SELECT 1 FROM public.customer_contact_mappings o WHERE o.tenant_id = s.tenant_id AND o.kind = map_kind AND o.value = e->>'counterpart' AND o.customer_id <> (e->>'customer_id')::uuid)
    THEN rejected := rejected + 1; CONTINUE; END IF;
    -- Dezelfde mail in een andere map van dezelfde mailbox houdt zijn vaste id.
    IF EXISTS (SELECT 1 FROM public.customer_communication_events x JOIN public.communication_sources o ON o.id = x.source_id
                WHERE o.tenant_id = s.tenant_id AND o.provider = s.provider AND o.account = s.account AND x.provider_id = e->>'provider_id') THEN CONTINUE; END IF;
    key := nullif(left(e->>'dedupe_key', 600), '');
    ref := CASE WHEN kind_expected = 'call' AND c.recording_policy_confirmed_at IS NOT NULL THEN nullif(e->>'recording_ref','') END;
    INSERT INTO public.customer_communication_events(tenant_id, customer_id, source_id, kind, direction, status, occurred_at, provider_id, subject, web_link, has_attachments, counterpart, match_source, duration_seconds, recording_ref, recording_state, expires_at, mapping_id, dedupe_key)
    VALUES (s.tenant_id, (e->>'customer_id')::uuid, s.id, e->>'kind', e->>'direction', e->>'status', at, e->>'provider_id',
      nullif(left(e->>'subject',300),''), nullif(e->>'web_link',''), coalesce((e->>'has_attachments')::boolean,false), e->>'counterpart', e->>'match_source',
      (e->>'duration_seconds')::integer, ref, CASE WHEN ref IS NULL THEN 'none' ELSE 'available' END,
      at + make_interval(days => c.retention_days), (e->>'mapping_id')::uuid, key)
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS got = ROW_COUNT; inserted := inserted + got;
  END LOOP;
  IF p_removed IS NOT NULL AND cardinality(p_removed) > 0 THEN
    UPDATE public.customer_communication_events SET provider_removed_at = now(), recording_state = CASE WHEN recording_state='available' THEN 'unavailable' ELSE recording_state END
     WHERE source_id = s.id AND provider_id = ANY (p_removed) AND provider_removed_at IS NULL;
  END IF;
  UPDATE public.communication_sources SET cursor = p_cursor, last_attempt_at = now(), last_success_at = now(), last_error_code = NULL, consecutive_failures = 0, next_attempt_at = NULL,
    alert_code = NULL, alert_at = NULL, alert_seen_at = NULL,
    seen_count = seen_count + greatest(coalesce(p_seen,0),0), skipped_count = skipped_count + greatest(coalesce(p_skipped,0),0) + rejected, linked_count = linked_count + inserted, duplicate_count = duplicate_count + (total - rejected - inserted),
    backfill_done_at = CASE WHEN p_backfill_done AND backfill_from IS NOT NULL AND backfill_done_at IS NULL THEN now() ELSE backfill_done_at END
   WHERE id = s.id;
  RETURN jsonb_build_object('inserted', inserted, 'duplicates', total - rejected - inserted, 'rejected', rejected);
END $$;

REVOKE ALL ON FUNCTION public.communication_source_verify(uuid,text,text,text,uuid,text,text,text), public.communication_source_unverify(uuid,text), public.communication_sync_commit(uuid,jsonb,text[],text,integer,integer,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.communication_source_verify(uuid,text,text,text,uuid,text,text,text), public.communication_source_unverify(uuid,text), public.communication_sync_commit(uuid,jsonb,text[],text,integer,integer,boolean) TO service_role;

-- Opnames: de verwijzing verlaat de database alleen nog via de server. De oude, rechtstreeks aanroepbare functie verdwijnt.
DROP FUNCTION public.communication_recording_open(uuid);
ALTER TABLE public.communication_event_audit DROP CONSTRAINT communication_event_audit_action_check;
ALTER TABLE public.communication_event_audit ADD CONSTRAINT communication_event_audit_action_check CHECK (action IN ('recording_play','recording_denied','recording_unavailable','recording_failed'));

CREATE FUNCTION public.communication_recording_access(p_event uuid, p_actor uuid) RETURNS TABLE(allowed boolean, reason text, recording_ref text, line text, source_id uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid; e public.customer_communication_events; s public.communication_sources; c public.communication_sync_settings; why text; b text[];
BEGIN
  IF p_actor IS NULL THEN RAISE EXCEPTION 'Niet aangemeld' USING ERRCODE='42501'; END IF;
  -- Het bedrijf van de aanvrager, niet dat van het gesprek: een gesprek van een ander bedrijf bestaat voor hem niet.
  SELECT r.tenant_id INTO t FROM public.user_roles r JOIN public.tenants x ON x.id = r.tenant_id WHERE r.user_id = p_actor ORDER BY (r.role::text = 'admin') DESC, r.tenant_id LIMIT 1;
  IF t IS NULL THEN RAISE EXCEPTION 'Bedrijf onbekend' USING ERRCODE='42501'; END IF;
  SELECT * INTO e FROM public.customer_communication_events WHERE id = p_event AND tenant_id = t;
  IF e.id IS NOT NULL THEN
    SELECT * INTO s FROM public.communication_sources WHERE id = e.source_id AND tenant_id = t;
    b := array_remove(public.communication_source_blockers(e.source_id), 'sync_disabled');
  END IF;
  SELECT * INTO c FROM public.communication_sync_settings WHERE tenant_id = t;
  why := CASE
    WHEN NOT public.communication_actor_is_admin(p_actor, t) THEN 'not_admin'
    WHEN e.id IS NULL THEN 'not_found'
    WHEN e.kind <> 'call' OR e.recording_ref IS NULL THEN 'no_recording'
    WHEN e.recording_state <> 'available' OR e.provider_removed_at IS NOT NULL THEN 'unavailable'
    WHEN e.expires_at <= now() THEN 'expired'
    WHEN c.recording_policy_confirmed_at IS NULL THEN 'policy_unconfirmed'
    WHEN s.id IS NULL OR s.provider <> 'telavox' OR cardinality(b) > 0 THEN 'source_blocked'
  END;
  INSERT INTO public.communication_event_audit(tenant_id, event_id, customer_id, action, detail, actor_user_id)
  VALUES (t, e.id, e.customer_id, CASE WHEN why IS NULL THEN 'recording_play' ELSE 'recording_denied' END, why, p_actor);
  RETURN QUERY SELECT why IS NULL, why, CASE WHEN why IS NULL THEN e.recording_ref END, CASE WHEN why IS NULL THEN s.account END, CASE WHEN why IS NULL THEN s.id END;
END $$;

-- Alleen voor de server: wat er na de toestemming bij de aanbieder gebeurde.
CREATE FUNCTION public.communication_recording_outcome(p_event uuid, p_actor uuid, p_outcome text, p_detail text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e public.customer_communication_events;
BEGIN
  IF p_outcome NOT IN ('recording_unavailable','recording_failed','recording_denied') THEN RAISE EXCEPTION 'Ongeldige uitkomst'; END IF;
  SELECT * INTO e FROM public.customer_communication_events WHERE id = p_event;
  IF NOT FOUND OR NOT public.communication_actor_is_admin(p_actor, e.tenant_id) THEN RAISE EXCEPTION 'Alleen voor de beheerder' USING ERRCODE='42501'; END IF;
  IF p_outcome = 'recording_unavailable' THEN UPDATE public.customer_communication_events SET recording_state = 'unavailable' WHERE id = e.id AND recording_state = 'available'; END IF;
  INSERT INTO public.communication_event_audit(tenant_id, event_id, customer_id, action, detail, actor_user_id) VALUES (e.tenant_id, e.id, e.customer_id, p_outcome, left(coalesce(p_detail,''),60), p_actor);
END $$;
REVOKE ALL ON FUNCTION public.communication_recording_access(uuid,uuid), public.communication_recording_outcome(uuid,uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.communication_recording_access(uuid,uuid), public.communication_recording_outcome(uuid,uuid,text,text) TO service_role;

-- Ouder ophalen blijft klein: hoogstens 90 dagen mail en 120 dagen gesprekken, en alleen binnen de geldigheid van een koppeling.
CREATE OR REPLACE FUNCTION public.communication_backfill_authorize(p_source uuid, p_from date) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid; u uuid := auth.uid(); s public.communication_sources; max_days integer;
BEGIN
  IF u IS NULL OR NOT public.has_role(u,'admin') THEN RAISE EXCEPTION 'Alleen voor de beheerder' USING ERRCODE='42501'; END IF;
  t := public.current_tenant_id();
  SELECT * INTO s FROM public.communication_sources WHERE id = p_source AND tenant_id = t FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Bron niet gevonden'; END IF;
  IF s.verified_at IS NULL OR cardinality(array_remove(public.communication_source_blockers(s.id), 'sync_disabled')) > 0 THEN RAISE EXCEPTION 'Deze bron is nog niet gecontroleerd'; END IF;
  max_days := CASE s.provider WHEN 'telavox' THEN 120 ELSE 90 END;
  IF p_from IS NULL OR p_from > CURRENT_DATE OR p_from < CURRENT_DATE - max_days THEN RAISE EXCEPTION 'Kies een begindatum binnen de laatste % dagen', max_days; END IF;
  UPDATE public.communication_sources SET backfill_from = p_from, backfill_authorized_by = u, backfill_authorized_at = now(), backfill_done_at = NULL, cursor = NULL WHERE id = s.id;
END $$;

-- Aanzetten kan alleen met een bron die echt mag lopen (voor Telavox dus ook een bewezen lijn).
CREATE OR REPLACE FUNCTION public.communication_sync_set(p_enabled boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid; u uuid := auth.uid(); c public.communication_sync_settings;
BEGIN
  IF u IS NULL OR NOT public.has_role(u,'admin') THEN RAISE EXCEPTION 'Alleen voor de beheerder' USING ERRCODE='42501'; END IF;
  t := public.current_tenant_id(); IF t IS NULL THEN RAISE EXCEPTION 'Bedrijf onbekend' USING ERRCODE='42501'; END IF;
  SELECT * INTO c FROM public.communication_sync_settings WHERE tenant_id = t;
  IF coalesce(p_enabled,false) THEN
    IF NOT FOUND OR c.retention_days IS NULL THEN RAISE EXCEPTION 'Leg eerst een bewaartermijn vast'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.communication_sources s WHERE s.tenant_id = t AND cardinality(array_remove(public.communication_source_blockers(s.id), 'sync_disabled')) = 0)
      THEN RAISE EXCEPTION 'Er is nog geen gecontroleerde en toegelaten bron'; END IF;
  ELSIF NOT FOUND THEN RETURN;
  END IF;
  UPDATE public.communication_sync_settings SET sync_enabled = coalesce(p_enabled,false), updated_at = now(), updated_by = u WHERE tenant_id = t;
END $$;
