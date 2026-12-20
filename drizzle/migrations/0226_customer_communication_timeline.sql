CREATE TABLE public.communication_sync_settings (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id),
  sync_enabled boolean NOT NULL DEFAULT false,
  mail_allowlist text[] NOT NULL DEFAULT '{}',
  telavox_line_label text,
  telavox_line_e164 text CHECK (telavox_line_e164 IS NULL OR telavox_line_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  telavox_line_confirmed_at timestamptz,
  telavox_line_confirmed_by uuid,
  recording_policy_confirmed_at timestamptz,
  recording_policy_confirmed_by uuid,
  retention_days integer CHECK (retention_days IS NULL OR retention_days BETWEEN 30 AND 3650),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
GRANT SELECT ON public.communication_sync_settings TO authenticated;
GRANT ALL ON public.communication_sync_settings TO service_role;
ALTER TABLE public.communication_sync_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY admin_read ON public.communication_sync_settings FOR SELECT TO authenticated USING ((select public.has_role((select auth.uid()),'admin')));
CREATE POLICY tenant_isolation ON public.communication_sync_settings AS RESTRICTIVE FOR ALL TO authenticated USING (tenant_id=(select public.current_tenant_id())) WITH CHECK (tenant_id=(select public.current_tenant_id()));
CREATE TRIGGER a1_tenant_write_guard BEFORE UPDATE OR DELETE ON public.communication_sync_settings FOR EACH ROW EXECUTE FUNCTION public.tg_tenant_write_guard();

CREATE TABLE public.communication_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  provider text NOT NULL CHECK (provider IN ('outlook','telavox')),
  account text NOT NULL CHECK (account = lower(btrim(account)) AND length(account) BETWEEN 3 AND 320),
  folder text NOT NULL CHECK (folder IN ('inbox','sentitems','calls')),
  verified_at timestamptz,
  verified_by uuid,
  cursor text,
  last_attempt_at timestamptz,
  last_success_at timestamptz,
  last_error_code text,
  consecutive_failures integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz,
  alert_code text,
  alert_at timestamptz,
  alert_seen_at timestamptz,
  seen_count bigint NOT NULL DEFAULT 0,
  linked_count bigint NOT NULL DEFAULT 0,
  skipped_count bigint NOT NULL DEFAULT 0,
  duplicate_count bigint NOT NULL DEFAULT 0,
  backfill_from date,
  backfill_authorized_by uuid,
  backfill_authorized_at timestamptz,
  backfill_done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT communication_sources_folder_fits CHECK ((provider='outlook' AND folder IN ('inbox','sentitems')) OR (provider='telavox' AND folder='calls')),
  UNIQUE (tenant_id, provider, account, folder)
);
-- De cursor (voortgangsmarkering bij de aanbieder) is alleen voor de server.
GRANT SELECT (id, tenant_id, provider, account, folder, verified_at, last_attempt_at, last_success_at, last_error_code, consecutive_failures, next_attempt_at, alert_code, alert_at, alert_seen_at, seen_count, linked_count, skipped_count, duplicate_count, backfill_from, backfill_authorized_at, backfill_done_at, created_at) ON public.communication_sources TO authenticated;
GRANT ALL ON public.communication_sources TO service_role;
ALTER TABLE public.communication_sources ENABLE ROW LEVEL SECURITY;
CREATE POLICY admin_read ON public.communication_sources FOR SELECT TO authenticated USING ((select public.has_role((select auth.uid()),'admin')));
CREATE POLICY tenant_isolation ON public.communication_sources AS RESTRICTIVE FOR ALL TO authenticated USING (tenant_id=(select public.current_tenant_id())) WITH CHECK (tenant_id=(select public.current_tenant_id()));
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.communication_sources FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id();
CREATE TRIGGER a1_tenant_write_guard BEFORE UPDATE OR DELETE ON public.communication_sources FOR EACH ROW EXECUTE FUNCTION public.tg_tenant_write_guard();

CREATE TABLE public.customer_communication_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  source_id uuid NOT NULL REFERENCES public.communication_sources(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('mail','call')),
  direction text NOT NULL CHECK (direction IN ('inbound','outbound')),
  status text NOT NULL CHECK (status IN ('received','sent','answered','missed')),
  occurred_at timestamptz NOT NULL,
  provider_id text NOT NULL CHECK (length(provider_id) BETWEEN 1 AND 500),
  subject text CHECK (subject IS NULL OR length(subject) <= 300),
  web_link text CHECK (web_link IS NULL OR web_link ~ '^https://outlook\.(office365|office|live)\.com/'),
  has_attachments boolean NOT NULL DEFAULT false,
  counterpart text NOT NULL,
  match_source text NOT NULL,
  duration_seconds integer CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  recording_ref text,
  recording_state text NOT NULL DEFAULT 'none' CHECK (recording_state IN ('none','available','unavailable')),
  provider_removed_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT communication_event_kind_fits CHECK ((kind='mail' AND status IN ('received','sent') AND recording_ref IS NULL) OR (kind='call' AND status IN ('answered','missed') AND web_link IS NULL)),
  CONSTRAINT communication_event_recording_fits CHECK ((recording_state='none') = (recording_ref IS NULL)),
  UNIQUE (source_id, provider_id)
);
CREATE INDEX customer_communication_events_customer_idx ON public.customer_communication_events(customer_id, occurred_at DESC, id);
CREATE INDEX customer_communication_events_tenant_idx ON public.customer_communication_events(tenant_id, expires_at);
-- De opnameverwijzing bij de aanbieder is alleen voor de server; het scherm ziet alleen of er een opname is.
GRANT SELECT (id, tenant_id, customer_id, source_id, kind, direction, status, occurred_at, subject, web_link, has_attachments, counterpart, match_source, duration_seconds, recording_state, provider_removed_at, expires_at, created_at) ON public.customer_communication_events TO authenticated;
GRANT ALL ON public.customer_communication_events TO service_role;
ALTER TABLE public.customer_communication_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY admin_read ON public.customer_communication_events FOR SELECT TO authenticated USING ((select public.has_role((select auth.uid()),'admin')));
CREATE POLICY tenant_isolation ON public.customer_communication_events AS RESTRICTIVE FOR ALL TO authenticated USING (tenant_id=(select public.current_tenant_id())) WITH CHECK (tenant_id=(select public.current_tenant_id()));
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.customer_communication_events FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id();
CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON public.customer_communication_events FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('customers','customer_id');
CREATE TRIGGER a1_tenant_write_guard BEFORE UPDATE OR DELETE ON public.customer_communication_events FOR EACH ROW EXECUTE FUNCTION public.tg_tenant_write_guard();

CREATE TABLE public.communication_event_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  event_id uuid REFERENCES public.customer_communication_events(id) ON DELETE SET NULL,
  customer_id uuid,
  action text NOT NULL CHECK (action IN ('recording_play','recording_denied')),
  detail text,
  actor_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX communication_event_audit_event_idx ON public.communication_event_audit(event_id, created_at DESC);
CREATE INDEX communication_event_audit_tenant_idx ON public.communication_event_audit(tenant_id, created_at DESC);
GRANT SELECT ON public.communication_event_audit TO authenticated;
GRANT ALL ON public.communication_event_audit TO service_role;
ALTER TABLE public.communication_event_audit ENABLE ROW LEVEL SECURITY;
CREATE POLICY admin_read ON public.communication_event_audit FOR SELECT TO authenticated USING ((select public.has_role((select auth.uid()),'admin')));
CREATE POLICY tenant_isolation ON public.communication_event_audit AS RESTRICTIVE FOR ALL TO authenticated USING (tenant_id=(select public.current_tenant_id())) WITH CHECK (tenant_id=(select public.current_tenant_id()));
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.communication_event_audit FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id();
CREATE TRIGGER a1_tenant_write_guard BEFORE UPDATE OR DELETE ON public.communication_event_audit FOR EACH ROW EXECUTE FUNCTION public.tg_tenant_write_guard();

-- Wat een bron tegenhoudt. Leeg = mag synchroniseren. Eén plaats, zodat inschakelen en synchroniseren dezelfde regels volgen.
CREATE FUNCTION public.communication_source_blockers(p_source uuid) RETURNS text[] LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE s public.communication_sources; c public.communication_sync_settings; b text[] := '{}';
BEGIN
  SELECT * INTO s FROM public.communication_sources WHERE id = p_source;
  IF NOT FOUND THEN RETURN ARRAY['source_unknown']; END IF;
  SELECT * INTO c FROM public.communication_sync_settings WHERE tenant_id = s.tenant_id;
  IF NOT FOUND THEN RETURN ARRAY['settings_missing']; END IF;
  IF NOT c.sync_enabled THEN b := b || 'sync_disabled'; END IF;
  IF c.retention_days IS NULL THEN b := b || 'retention_missing'; END IF;
  IF s.verified_at IS NULL THEN b := b || 'source_unverified'; END IF;
  IF s.provider = 'outlook' AND NOT (s.account = ANY (c.mail_allowlist)) THEN b := b || 'mailbox_not_allowlisted'; END IF;
  IF s.provider = 'telavox' AND (c.telavox_line_confirmed_at IS NULL OR c.telavox_line_e164 IS DISTINCT FROM s.account) THEN b := b || 'telavox_line_unconfirmed'; END IF;
  RETURN b;
END $$;
REVOKE ALL ON FUNCTION public.communication_source_blockers(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.communication_source_blockers(uuid) TO service_role;

-- Beheerder legt het beleid vast. Een wijziging die een bron niet meer dekt, zet automatisch koppelen weer uit.
CREATE FUNCTION public.communication_policy_save(p_mail_allowlist text[], p_retention_days integer, p_recording_policy boolean, p_telavox_label text, p_telavox_e164 text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid; u uuid := auth.uid(); list text[]; old public.communication_sync_settings; line text := nullif(btrim(coalesce(p_telavox_e164,'')),'');
BEGIN
  IF u IS NULL OR NOT public.has_role(u,'admin') THEN RAISE EXCEPTION 'Alleen voor de beheerder' USING ERRCODE='42501'; END IF;
  t := public.current_tenant_id(); IF t IS NULL THEN RAISE EXCEPTION 'Bedrijf onbekend' USING ERRCODE='42501'; END IF;
  SELECT coalesce(array_agg(DISTINCT lower(btrim(a))), '{}') INTO list FROM unnest(coalesce(p_mail_allowlist,'{}')) a WHERE btrim(a) <> '';
  IF EXISTS (SELECT 1 FROM unnest(list) a WHERE a !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$') THEN RAISE EXCEPTION 'Ongeldig mailboxadres in de lijst'; END IF;
  IF cardinality(list) > 10 THEN RAISE EXCEPTION 'Maximaal 10 mailboxen'; END IF;
  IF p_retention_days IS NOT NULL AND p_retention_days NOT BETWEEN 30 AND 3650 THEN RAISE EXCEPTION 'Bewaartermijn moet tussen 30 en 3650 dagen liggen'; END IF;
  IF line IS NOT NULL AND line !~ '^\+[1-9][0-9]{7,14}$' THEN RAISE EXCEPTION 'Geef de zakelijke lijn in internationaal formaat, bv. +3289123456'; END IF;
  SELECT * INTO old FROM public.communication_sync_settings WHERE tenant_id = t;
  INSERT INTO public.communication_sync_settings AS c (tenant_id, mail_allowlist, retention_days, telavox_line_label, telavox_line_e164, telavox_line_confirmed_at, telavox_line_confirmed_by, recording_policy_confirmed_at, recording_policy_confirmed_by, updated_at, updated_by)
  VALUES (t, list, p_retention_days, nullif(left(btrim(coalesce(p_telavox_label,'')),80),''), line,
    CASE WHEN line IS NOT NULL THEN now() END, CASE WHEN line IS NOT NULL THEN u END,
    CASE WHEN p_recording_policy THEN now() END, CASE WHEN p_recording_policy THEN u END, now(), u)
  ON CONFLICT (tenant_id) DO UPDATE SET mail_allowlist = EXCLUDED.mail_allowlist, retention_days = EXCLUDED.retention_days,
    telavox_line_label = EXCLUDED.telavox_line_label, telavox_line_e164 = EXCLUDED.telavox_line_e164,
    telavox_line_confirmed_at = CASE WHEN EXCLUDED.telavox_line_e164 IS NULL THEN NULL WHEN EXCLUDED.telavox_line_e164 IS NOT DISTINCT FROM c.telavox_line_e164 THEN coalesce(c.telavox_line_confirmed_at, now()) ELSE now() END,
    telavox_line_confirmed_by = CASE WHEN EXCLUDED.telavox_line_e164 IS NULL THEN NULL WHEN EXCLUDED.telavox_line_e164 IS NOT DISTINCT FROM c.telavox_line_e164 THEN coalesce(c.telavox_line_confirmed_by, u) ELSE u END,
    recording_policy_confirmed_at = CASE WHEN p_recording_policy THEN coalesce(c.recording_policy_confirmed_at, now()) END,
    recording_policy_confirmed_by = CASE WHEN p_recording_policy THEN coalesce(c.recording_policy_confirmed_by, u) END,
    updated_at = now(), updated_by = u;
  -- Een bron die niet meer gedekt is, moet opnieuw gecontroleerd worden.
  UPDATE public.communication_sources s SET verified_at = NULL, verified_by = NULL
   WHERE s.tenant_id = t AND s.verified_at IS NOT NULL AND ((s.provider='outlook' AND NOT (s.account = ANY (list))) OR (s.provider='telavox' AND s.account IS DISTINCT FROM line));
  IF p_retention_days IS NULL OR NOT EXISTS (SELECT 1 FROM public.communication_sources s WHERE s.tenant_id = t AND s.verified_at IS NOT NULL) THEN
    UPDATE public.communication_sync_settings SET sync_enabled = false WHERE tenant_id = t;
  END IF;
END $$;

CREATE FUNCTION public.communication_sync_set(p_enabled boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid; u uuid := auth.uid(); c public.communication_sync_settings;
BEGIN
  IF u IS NULL OR NOT public.has_role(u,'admin') THEN RAISE EXCEPTION 'Alleen voor de beheerder' USING ERRCODE='42501'; END IF;
  t := public.current_tenant_id(); IF t IS NULL THEN RAISE EXCEPTION 'Bedrijf onbekend' USING ERRCODE='42501'; END IF;
  SELECT * INTO c FROM public.communication_sync_settings WHERE tenant_id = t;
  IF coalesce(p_enabled,false) THEN
    IF NOT FOUND OR c.retention_days IS NULL THEN RAISE EXCEPTION 'Leg eerst een bewaartermijn vast'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.communication_sources s WHERE s.tenant_id = t AND s.verified_at IS NOT NULL
        AND ((s.provider='outlook' AND s.account = ANY (c.mail_allowlist)) OR (s.provider='telavox' AND c.telavox_line_confirmed_at IS NOT NULL AND s.account = c.telavox_line_e164)))
      THEN RAISE EXCEPTION 'Er is nog geen gecontroleerde en toegelaten bron'; END IF;
  ELSIF NOT FOUND THEN RETURN;
  END IF;
  UPDATE public.communication_sync_settings SET sync_enabled = coalesce(p_enabled,false), updated_at = now(), updated_by = u WHERE tenant_id = t;
END $$;

-- Uitdrukkelijke, begrensde toestemming om oudere berichten of gesprekken op te halen.
CREATE FUNCTION public.communication_backfill_authorize(p_source uuid, p_from date) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid; u uuid := auth.uid(); s public.communication_sources; max_days integer;
BEGIN
  IF u IS NULL OR NOT public.has_role(u,'admin') THEN RAISE EXCEPTION 'Alleen voor de beheerder' USING ERRCODE='42501'; END IF;
  t := public.current_tenant_id();
  SELECT * INTO s FROM public.communication_sources WHERE id = p_source AND tenant_id = t FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Bron niet gevonden'; END IF;
  IF s.verified_at IS NULL THEN RAISE EXCEPTION 'Deze bron is nog niet gecontroleerd'; END IF;
  max_days := CASE s.provider WHEN 'telavox' THEN 120 ELSE 365 END;
  IF p_from IS NULL OR p_from > CURRENT_DATE OR p_from < CURRENT_DATE - max_days THEN RAISE EXCEPTION 'Kies een begindatum binnen de laatste % dagen', max_days; END IF;
  UPDATE public.communication_sources SET backfill_from = p_from, backfill_authorized_by = u, backfill_authorized_at = now(), backfill_done_at = NULL, cursor = NULL WHERE id = s.id;
END $$;

CREATE FUNCTION public.communication_alert_ack(p_source uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(),'admin') THEN RAISE EXCEPTION 'Alleen voor de beheerder' USING ERRCODE='42501'; END IF;
  UPDATE public.communication_sources SET alert_seen_at = now() WHERE id = p_source AND tenant_id = public.current_tenant_id() AND alert_code IS NOT NULL;
END $$;

-- Opname openen: beslist, schrijft altijd een logregel en geeft de verwijzing alleen bij toestemming terug.
CREATE FUNCTION public.communication_recording_open(p_event uuid) RETURNS TABLE(allowed boolean, reason text, recording_ref text) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid; u uuid := auth.uid(); e public.customer_communication_events; c public.communication_sync_settings; why text;
BEGIN
  IF u IS NULL THEN RAISE EXCEPTION 'Niet aangemeld' USING ERRCODE='42501'; END IF;
  t := public.current_tenant_id(); IF t IS NULL THEN RAISE EXCEPTION 'Bedrijf onbekend' USING ERRCODE='42501'; END IF;
  SELECT * INTO e FROM public.customer_communication_events WHERE id = p_event AND tenant_id = t;
  SELECT * INTO c FROM public.communication_sync_settings WHERE tenant_id = t;
  why := CASE
    WHEN NOT public.has_role(u,'admin') THEN 'not_admin'
    WHEN e.id IS NULL THEN 'not_found'
    WHEN e.kind <> 'call' OR e.recording_ref IS NULL THEN 'no_recording'
    WHEN e.recording_state <> 'available' OR e.provider_removed_at IS NOT NULL THEN 'unavailable'
    WHEN c.recording_policy_confirmed_at IS NULL THEN 'policy_unconfirmed'
  END;
  INSERT INTO public.communication_event_audit(tenant_id, event_id, customer_id, action, detail, actor_user_id)
  VALUES (t, e.id, e.customer_id, CASE WHEN why IS NULL THEN 'recording_play' ELSE 'recording_denied' END, why, u);
  RETURN QUERY SELECT why IS NULL, why, CASE WHEN why IS NULL THEN e.recording_ref END;
END $$;

REVOKE ALL ON FUNCTION public.communication_policy_save(text[],integer,boolean,text,text), public.communication_sync_set(boolean), public.communication_backfill_authorize(uuid,date), public.communication_alert_ack(uuid), public.communication_recording_open(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.communication_policy_save(text[],integer,boolean,text,text), public.communication_sync_set(boolean), public.communication_backfill_authorize(uuid,date), public.communication_alert_ack(uuid), public.communication_recording_open(uuid) TO authenticated;

-- Alleen voor de server: een bron als gecontroleerd vastleggen nadat de verbinding echt getest is.
CREATE FUNCTION public.communication_source_verify(p_tenant uuid, p_provider text, p_account text, p_folder text, p_by uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c public.communication_sync_settings; acc text := lower(btrim(p_account)); result uuid;
BEGIN
  SELECT * INTO c FROM public.communication_sync_settings WHERE tenant_id = p_tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'SYNC_BLOCKED: settings_missing'; END IF;
  IF p_provider = 'outlook' AND NOT (acc = ANY (c.mail_allowlist)) THEN RAISE EXCEPTION 'SYNC_BLOCKED: mailbox_not_allowlisted'; END IF;
  IF p_provider = 'telavox' AND (c.telavox_line_confirmed_at IS NULL OR c.telavox_line_e164 IS DISTINCT FROM acc) THEN RAISE EXCEPTION 'SYNC_BLOCKED: telavox_line_unconfirmed'; END IF;
  INSERT INTO public.communication_sources(tenant_id, provider, account, folder, verified_at, verified_by) VALUES (p_tenant, p_provider, acc, p_folder, now(), p_by)
  ON CONFLICT (tenant_id, provider, account, folder) DO UPDATE SET verified_at = now(), verified_by = p_by RETURNING id INTO result;
  RETURN result;
END $$;

-- Alleen voor de server: gekoppelde gebeurtenissen en de nieuwe cursor in één transactie. Dubbels worden overgeslagen, niets wordt gewist.
CREATE FUNCTION public.communication_sync_commit(p_source uuid, p_events jsonb, p_removed text[], p_cursor text, p_seen integer, p_skipped integer, p_backfill_done boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s public.communication_sources; c public.communication_sync_settings; b text[]; e jsonb; inserted integer := 0; total integer := 0; got integer; ref text; kind_expected text;
BEGIN
  SELECT * INTO s FROM public.communication_sources WHERE id = p_source FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SYNC_BLOCKED: source_unknown'; END IF;
  b := public.communication_source_blockers(p_source);
  IF cardinality(b) > 0 THEN RAISE EXCEPTION 'SYNC_BLOCKED: %', array_to_string(b, ','); END IF;
  SELECT * INTO c FROM public.communication_sync_settings WHERE tenant_id = s.tenant_id;
  kind_expected := CASE s.provider WHEN 'outlook' THEN 'mail' ELSE 'call' END;
  IF p_events IS NOT NULL AND jsonb_typeof(p_events) <> 'array' THEN RAISE EXCEPTION 'Ongeldige gebeurtenissen'; END IF;
  FOR e IN SELECT value FROM jsonb_array_elements(coalesce(p_events,'[]'::jsonb)) LOOP
    total := total + 1;
    IF e->>'kind' IS DISTINCT FROM kind_expected THEN RAISE EXCEPTION 'Gebeurtenis past niet bij de bron'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.customers k WHERE k.id = (e->>'customer_id')::uuid AND k.tenant_id = s.tenant_id) THEN RAISE EXCEPTION 'Klant hoort niet bij dit bedrijf' USING ERRCODE='42501'; END IF;
    ref := CASE WHEN kind_expected = 'call' AND c.recording_policy_confirmed_at IS NOT NULL THEN nullif(e->>'recording_ref','') END;
    INSERT INTO public.customer_communication_events(tenant_id, customer_id, source_id, kind, direction, status, occurred_at, provider_id, subject, web_link, has_attachments, counterpart, match_source, duration_seconds, recording_ref, recording_state, expires_at)
    VALUES (s.tenant_id, (e->>'customer_id')::uuid, s.id, e->>'kind', e->>'direction', e->>'status', (e->>'occurred_at')::timestamptz, e->>'provider_id',
      nullif(left(e->>'subject',300),''), nullif(e->>'web_link',''), coalesce((e->>'has_attachments')::boolean,false), e->>'counterpart', e->>'match_source',
      (e->>'duration_seconds')::integer, ref, CASE WHEN ref IS NULL THEN 'none' ELSE 'available' END,
      (e->>'occurred_at')::timestamptz + make_interval(days => c.retention_days))
    ON CONFLICT (source_id, provider_id) DO NOTHING;
    GET DIAGNOSTICS got = ROW_COUNT; inserted := inserted + got;
  END LOOP;
  IF p_removed IS NOT NULL AND cardinality(p_removed) > 0 THEN
    UPDATE public.customer_communication_events SET provider_removed_at = now(), recording_state = CASE WHEN recording_state='available' THEN 'unavailable' ELSE recording_state END
     WHERE source_id = s.id AND provider_id = ANY (p_removed) AND provider_removed_at IS NULL;
  END IF;
  UPDATE public.communication_sources SET cursor = p_cursor, last_attempt_at = now(), last_success_at = now(), last_error_code = NULL, consecutive_failures = 0, next_attempt_at = NULL,
    alert_code = NULL, alert_at = NULL, alert_seen_at = NULL,
    seen_count = seen_count + greatest(coalesce(p_seen,0),0), skipped_count = skipped_count + greatest(coalesce(p_skipped,0),0), linked_count = linked_count + inserted, duplicate_count = duplicate_count + (total - inserted),
    backfill_done_at = CASE WHEN p_backfill_done AND backfill_from IS NOT NULL AND backfill_done_at IS NULL THEN now() ELSE backfill_done_at END
   WHERE id = s.id;
  RETURN jsonb_build_object('inserted', inserted, 'duplicates', total - inserted);
END $$;

-- Alleen voor de server: een mislukte poging. De cursor en de tijdlijn blijven staan; dezelfde fout meldt zich maar één keer.
CREATE FUNCTION public.communication_sync_fail(p_source uuid, p_code text, p_reset_cursor boolean DEFAULT false) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE code text := left(coalesce(nullif(btrim(p_code),''),'unknown'),60);
BEGIN
  UPDATE public.communication_sources SET last_attempt_at = now(), last_error_code = code, consecutive_failures = consecutive_failures + 1,
    next_attempt_at = now() + least(interval '6 hours', interval '5 minutes' * power(2, least(consecutive_failures, 10))),
    alert_at = CASE WHEN alert_code IS DISTINCT FROM code THEN now() ELSE alert_at END,
    alert_seen_at = CASE WHEN alert_code IS DISTINCT FROM code THEN NULL ELSE alert_seen_at END,
    alert_code = code,
    cursor = CASE WHEN p_reset_cursor THEN NULL ELSE cursor END
   WHERE id = p_source;
END $$;

-- Alleen voor de server: verlopen tijdlijnregels volgens de vastgelegde bewaartermijn wissen.
CREATE FUNCTION public.communication_retention_purge(p_tenant uuid) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.communication_sync_settings WHERE tenant_id = p_tenant AND retention_days IS NOT NULL) THEN RETURN 0; END IF;
  DELETE FROM public.customer_communication_events WHERE tenant_id = p_tenant AND expires_at < now();
  GET DIAGNOSTICS n = ROW_COUNT; RETURN n;
END $$;

REVOKE ALL ON FUNCTION public.communication_source_verify(uuid,text,text,text,uuid), public.communication_sync_commit(uuid,jsonb,text[],text,integer,integer,boolean), public.communication_sync_fail(uuid,text,boolean), public.communication_retention_purge(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.communication_source_verify(uuid,text,text,text,uuid), public.communication_sync_commit(uuid,jsonb,text[],text,integer,integer,boolean), public.communication_sync_fail(uuid,text,boolean), public.communication_retention_purge(uuid) TO service_role;