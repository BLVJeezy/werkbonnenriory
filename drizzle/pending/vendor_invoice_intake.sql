-- NIET TOEGEPAST. Lovable-facturen uit de mailbox yordi@riory.be → Aankoopfacturen als
-- concept 'te controleren'. Staat standaard UIT; er is geen geplande taak.
--
--  * Bouwt voort op de bestaande inname (public.ingest_purchase_document): zelfde opslag,
--    zelfde controlestatus, niets geboekt, niets betaald, geen betaalbestand.
--  * Extra dubbelcontrole vóór die inname: hetzelfde factuurnummer bij een leverancier met
--    'lovable' in de naam, in Aankoopfacturen (ook betaald) én in de boekhouding (ook oude
--    Simpla-invoer), ook als de naam anders gespeld is.
--  * Zelfde nummer met een ander bestand = conflict, ter controle; er komt geen tweede concept.
--  * Alleen de beheerder of de servertaak. Geen mailinhoud, bedragen of betaalgegevens in het logboek.

CREATE FUNCTION public.vendor_intake_can_run() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT (auth.uid() IS NOT NULL AND public.has_role(auth.uid(), 'admin'))
      OR (auth.uid() IS NULL AND current_setting('role', true) = 'service_role')
$$;
REVOKE ALL ON FUNCTION public.vendor_intake_can_run() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vendor_intake_can_run() TO authenticated, service_role;

CREATE TABLE public.vendor_invoice_intake_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  enabled boolean NOT NULL DEFAULT false,
  mailbox text NOT NULL DEFAULT 'yordi@riory.be',
  approved_senders text[] NOT NULL DEFAULT '{}',
  bill_to_name text NOT NULL DEFAULT '',
  bill_to_vat text NOT NULL DEFAULT '',
  backfill_from date,
  checkpoint timestamptz,
  last_run_at timestamptz,
  last_run_state text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
GRANT SELECT ON public.vendor_invoice_intake_settings TO authenticated;
GRANT ALL ON public.vendor_invoice_intake_settings TO service_role;
ALTER TABLE public.vendor_invoice_intake_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY vendor_intake_admin_read ON public.vendor_invoice_intake_settings FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));
INSERT INTO public.vendor_invoice_intake_settings (id) VALUES (true);

-- Eén regel per bekeken bijlage: wat ermee gebeurde en waarom. Geen bedragen.
CREATE TABLE public.vendor_invoice_intake_items (
  attachment_key text PRIMARY KEY,
  message_id text NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  invoice_number text,
  status text NOT NULL CHECK (status IN ('imported', 'duplicate', 'conflict', 'rejected')),
  reason text,
  purchase_invoice_id uuid REFERENCES public.purchase_invoices(id) ON DELETE SET NULL,
  hints jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.vendor_invoice_intake_items TO authenticated;
GRANT ALL ON public.vendor_invoice_intake_items TO service_role;
ALTER TABLE public.vendor_invoice_intake_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY vendor_intake_admin_read ON public.vendor_invoice_intake_items FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

CREATE FUNCTION public.vendor_intake_save_settings(p jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_old public.vendor_invoice_intake_settings; v_enabled boolean; v_senders text[]; v_vat text; v_name text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'VND_FORBIDDEN'; END IF;
  SELECT * INTO v_old FROM public.vendor_invoice_intake_settings WHERE id FOR UPDATE;
  v_enabled := COALESCE((p ->> 'enabled')::boolean, v_old.enabled);
  v_senders := CASE WHEN p ? 'approved_senders' THEN ARRAY(SELECT lower(trim(x)) FROM jsonb_array_elements_text(p -> 'approved_senders') x WHERE trim(x) <> '') ELSE v_old.approved_senders END;
  v_vat := COALESCE(upper(regexp_replace(p ->> 'bill_to_vat', '[^A-Za-z0-9]', '', 'g')), v_old.bill_to_vat);
  v_name := COALESCE(trim(p ->> 'bill_to_name'), v_old.bill_to_name);
  IF EXISTS (SELECT 1 FROM unnest(v_senders) s WHERE s !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') THEN RAISE EXCEPTION 'VND_SENDER_INVALID'; END IF;
  IF v_enabled AND (cardinality(v_senders) = 0 OR length(v_vat) < 8 OR v_name = '') THEN RAISE EXCEPTION 'VND_NOT_CONFIGURED'; END IF;
  UPDATE public.vendor_invoice_intake_settings SET enabled = v_enabled, approved_senders = v_senders, bill_to_vat = v_vat, bill_to_name = v_name,
    backfill_from = CASE WHEN p ? 'backfill_from' THEN (p ->> 'backfill_from')::date ELSE backfill_from END, updated_at = now(), updated_by = auth.uid() WHERE id;
END $$;
REVOKE ALL ON FUNCTION public.vendor_intake_save_settings(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vendor_intake_save_settings(jsonb) TO authenticated, service_role;

CREATE FUNCTION public.vendor_intake_state() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.vendor_intake_can_run() THEN RAISE EXCEPTION 'VND_FORBIDDEN'; END IF;
  RETURN jsonb_build_object(
    'settings', (SELECT jsonb_build_object('enabled', s.enabled, 'mailbox', s.mailbox, 'approvedSenders', to_jsonb(s.approved_senders), 'billToName', s.bill_to_name, 'billToVat', s.bill_to_vat,
                   'backfillFrom', s.backfill_from, 'checkpoint', s.checkpoint, 'lastRunAt', s.last_run_at, 'lastRunState', s.last_run_state) FROM public.vendor_invoice_intake_settings s WHERE s.id),
    'items', COALESCE((SELECT jsonb_agg(i ORDER BY i.created_at DESC) FROM (SELECT attachment_key, invoice_number, status, reason, purchase_invoice_id, hints, created_at
                         FROM public.vendor_invoice_intake_items ORDER BY created_at DESC LIMIT 40) i), '[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.vendor_intake_state() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vendor_intake_state() TO authenticated, service_role;

-- Was deze bijlage al bekeken? Zo wordt een bestand niet opnieuw gedownload.
CREATE FUNCTION public.vendor_intake_seen(p_attachment_key text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.vendor_intake_can_run() THEN RAISE EXCEPTION 'VND_FORBIDDEN'; END IF;
  RETURN EXISTS (SELECT 1 FROM public.vendor_invoice_intake_items WHERE attachment_key = p_attachment_key);
END $$;
REVOKE ALL ON FUNCTION public.vendor_intake_seen(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vendor_intake_seen(text) TO authenticated, service_role;

-- Eén bijlage vastleggen. p_document NULL = geweigerd (alleen de reden wordt bewaard).
CREATE FUNCTION public.vendor_intake_record(p_item jsonb, p_document jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_key text := p_item ->> 'attachment_key'; v_sha text := p_item ->> 'sha256'; v_number text := p_item ->> 'invoice_number';
        v_n text := regexp_replace(lower(COALESCE(p_item ->> 'invoice_number', '')), '[^a-z0-9]', '', 'g');
        v_existing public.purchase_invoices; v_status text; v_reason text := p_item ->> 'reason'; v_id uuid; v_result jsonb; v_done public.vendor_invoice_intake_items;
BEGIN
  IF NOT public.vendor_intake_can_run() THEN RAISE EXCEPTION 'VND_FORBIDDEN'; END IF;
  IF NOT (SELECT enabled FROM public.vendor_invoice_intake_settings WHERE id) THEN RAISE EXCEPTION 'VND_DISABLED'; END IF;
  -- Eén bijlage of één factuurnummer tegelijk: gelijktijdige kopieën wachten op elkaar.
  PERFORM pg_advisory_xact_lock(hashtext('vendor-intake'));
  SELECT * INTO v_done FROM public.vendor_invoice_intake_items WHERE attachment_key = v_key;
  IF FOUND THEN RETURN jsonb_build_object('action', 'seen', 'status', v_done.status, 'id', v_done.purchase_invoice_id); END IF;

  IF p_document IS NULL THEN
    v_status := 'rejected';
  ELSE
    IF v_n = '' OR p_document ->> 'source' <> 'mail' OR COALESCE(p_document ->> 'upload_hash', '') <> v_sha OR lower(p_document ->> 'supplier_name') NOT LIKE '%lovable%' THEN RAISE EXCEPTION 'VND_DOCUMENT_INVALID'; END IF;
    -- Bestaat al in Aankoopfacturen (elke status, ook betaald), onder welke schrijfwijze van de leverancier ook?
    SELECT * INTO v_existing FROM public.purchase_invoices x
      WHERE x.upload_hash = v_sha
         OR (regexp_replace(lower(COALESCE(x.invoice_number, '')), '[^a-z0-9]', '', 'g') = v_n AND lower(x.supplier_name) LIKE '%lovable%')
      ORDER BY (x.upload_hash = v_sha) DESC, x.created_at LIMIT 1;
    IF FOUND THEN
      v_id := v_existing.id;
      IF v_existing.upload_hash IS NOT NULL AND v_existing.upload_hash <> v_sha THEN v_status := 'conflict'; v_reason := 'version_conflict';
      ELSE v_status := 'duplicate'; v_reason := 'already_present'; END IF;
    ELSIF EXISTS (SELECT 1 FROM public.fin_invoices f WHERE f.direction = 'aankoop'
                    AND regexp_replace(lower(COALESCE(f.number, '')), '[^a-z0-9]', '', 'g') = v_n AND lower(COALESCE(f.counterparty, '')) LIKE '%lovable%') THEN
      v_status := 'duplicate'; v_reason := 'already_present';
    ELSE
      v_result := public.ingest_purchase_document(p_document, 'yordi:' || v_key);
      v_id := (v_result ->> 'id')::uuid;
      IF v_result ->> 'action' = 'imported' THEN v_status := 'imported'; v_reason := NULL;
      ELSE v_status := 'duplicate'; v_reason := 'already_present'; END IF;
    END IF;
  END IF;
  INSERT INTO public.vendor_invoice_intake_items (attachment_key, message_id, sha256, invoice_number, status, reason, purchase_invoice_id, hints)
    VALUES (v_key, p_item ->> 'message_id', v_sha, v_number, v_status, v_reason, v_id, COALESCE(p_item -> 'hints', '{}'::jsonb));
  RETURN jsonb_build_object('action', 'recorded', 'status', v_status, 'reason', v_reason, 'id', v_id);
END $$;
REVOKE ALL ON FUNCTION public.vendor_intake_record(jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vendor_intake_record(jsonb, jsonb) TO authenticated, service_role;

CREATE FUNCTION public.vendor_intake_finish_run(p_state text, p_checkpoint timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.vendor_intake_can_run() THEN RAISE EXCEPTION 'VND_FORBIDDEN'; END IF;
  IF p_state !~ '^[a-z_]{1,40}(:[0-9]{1,6}){0,4}$' THEN RAISE EXCEPTION 'VND_STATE_INVALID'; END IF;
  UPDATE public.vendor_invoice_intake_settings SET last_run_at = now(), last_run_state = p_state,
    checkpoint = GREATEST(COALESCE(checkpoint, p_checkpoint), COALESCE(p_checkpoint, checkpoint)) WHERE id;
END $$;
REVOKE ALL ON FUNCTION public.vendor_intake_finish_run(text, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vendor_intake_finish_run(text, timestamptz) TO authenticated, service_role;
