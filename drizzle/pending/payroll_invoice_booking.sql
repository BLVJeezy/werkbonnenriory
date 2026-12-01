-- Loonfactuurboeking (sociaal secretariaat) — NIET toegepast. Voorstel voor review; zie docs/payroll-invoice-booking.md.
-- Alles staat standaard uit. Schrijven kan alleen via de functies hieronder:
--   * eigenaar-beheerder van Riory BV (payroll_booking_post / _mark_review / _save_settings), of
--   * de onbewaakte verwerking (payroll_booking_service_*): alleen uitvoerbaar door service_role, alleen voor het ene bedrijf
--     waarvoor de eigenaar onbewaakt boeken heeft aangezet, en alleen voor facturen vanaf de ingestelde startdatum.

CREATE TABLE public.payroll_booking_settings (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  supplier_vat text NOT NULL DEFAULT 'BE0413278990' CHECK (supplier_vat = 'BE0413278990'),
  employer_vat text CHECK (employer_vat IS NULL OR employer_vat ~ '^BE[01][0-9]{9}$'),
  mapping jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(mapping) = 'array'),
  unattended_enabled boolean NOT NULL DEFAULT false,
  unattended_from date,
  confirmed_by uuid, confirmed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT unattended_enabled OR (enabled AND unattended_from IS NOT NULL))
);
GRANT SELECT ON public.payroll_booking_settings TO authenticated;
GRANT ALL ON public.payroll_booking_settings TO service_role;
ALTER TABLE public.payroll_booking_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY payroll_booking_settings_owner_read ON public.payroll_booking_settings FOR SELECT TO authenticated
  USING ((SELECT public.owns_company(company_id)));

-- Eén rij per Peppol-factuur. De bron ligt vast als inhoudshash van het bewaarde Peppol-document en van de PDF die erin zit.
CREATE TABLE public.payroll_invoice_bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  purchase_invoice_id uuid NOT NULL UNIQUE REFERENCES public.purchase_invoices(id),
  supplier_vat text NOT NULL CHECK (supplier_vat = 'BE0413278990'),
  invoice_number text, peppol_message_id text,
  payroll_period date CHECK (payroll_period IS NULL OR extract(day FROM payroll_period) = 1),
  ubl_sha256 text CHECK (ubl_sha256 IS NULL OR ubl_sha256 ~ '^[0-9a-f]{64}$'),
  annex_sha256 text CHECK (annex_sha256 IS NULL OR annex_sha256 ~ '^[0-9a-f]{64}$'),
  annex_pages integer,
  status text NOT NULL DEFAULT 'te_controleren' CHECK (status IN ('te_controleren', 'geboekt')),
  reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  divers_entry_id uuid REFERENCES public.fin_journal_entries(id),
  aankoop_entry_id uuid REFERENCES public.fin_journal_entries(id),
  posted_by uuid, posted_mode text CHECK (posted_mode IS NULL OR posted_mode IN ('eigenaar', 'automaat')), posted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'geboekt' OR (divers_entry_id IS NOT NULL AND aankoop_entry_id IS NOT NULL AND payroll_period IS NOT NULL
    AND annex_sha256 IS NOT NULL AND ubl_sha256 IS NOT NULL AND posted_mode IS NOT NULL))
);
-- Eén geboekte loonfactuur per leverancier en loonperiode, en elke originele PDF hoogstens één keer.
CREATE UNIQUE INDEX payroll_invoice_bookings_period ON public.payroll_invoice_bookings (company_id, supplier_vat, payroll_period) WHERE status = 'geboekt';
CREATE UNIQUE INDEX payroll_invoice_bookings_annex ON public.payroll_invoice_bookings (company_id, annex_sha256) WHERE status = 'geboekt';
CREATE INDEX payroll_invoice_bookings_company ON public.payroll_invoice_bookings (company_id, created_at DESC);
GRANT SELECT ON public.payroll_invoice_bookings TO authenticated;
GRANT ALL ON public.payroll_invoice_bookings TO service_role;
ALTER TABLE public.payroll_invoice_bookings ENABLE ROW LEVEL SECURITY;
CREATE POLICY payroll_invoice_bookings_owner_read ON public.payroll_invoice_bookings FOR SELECT TO authenticated
  USING ((SELECT public.owns_company(company_id)));

-- Alleen toevoegen: wat er wanneer door wie beslist is (eigenaar, of de onbewaakte verwerking zonder gebruiker).
CREATE TABLE public.payroll_invoice_booking_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  purchase_invoice_id uuid REFERENCES public.purchase_invoices(id),
  actor uuid, actor_kind text NOT NULL CHECK (actor_kind IN ('eigenaar', 'automaat')),
  action text NOT NULL, detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((actor_kind = 'eigenaar') = (actor IS NOT NULL))
);
CREATE INDEX payroll_invoice_booking_events_invoice ON public.payroll_invoice_booking_events (purchase_invoice_id, created_at);
GRANT SELECT ON public.payroll_invoice_booking_events TO authenticated;
GRANT ALL ON public.payroll_invoice_booking_events TO service_role;
ALTER TABLE public.payroll_invoice_booking_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY payroll_invoice_booking_events_owner_read ON public.payroll_invoice_booking_events FOR SELECT TO authenticated
  USING ((SELECT public.owns_company(company_id)));

CREATE FUNCTION public.payroll_booking_vat(_v text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE WHEN d ~ '^[01][0-9]{9}$' THEN 'BE' || d END
  FROM (SELECT regexp_replace(regexp_replace(upper(coalesce(_v, '')), '[^A-Z0-9]', '', 'g'), '^BE', '') AS d) x $$;

-- De rekeningfamilie die bij een soort hoort. Buiten deze families wordt nooit geboekt, wat er ook bevestigd is.
CREATE FUNCTION public.payroll_booking_role_pattern(_role text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE _role WHEN 'kost' THEN '^(618|620|621|623)' WHEN 'bv' THEN '^453' WHEN 'rsz' THEN '^454' WHEN 'netto' THEN '^455'
    WHEN 'beheerskost' THEN '^613' WHEN 'btw' THEN '^411' WHEN 'leverancier' THEN '^440' END $$;

-- Toegang eigenaar: beheerder, eigenaar van het bedrijf, en het bedrijf is Riory BV (aankoopfacturen in deze app horen bij Riory BV).
CREATE FUNCTION public.payroll_booking_guard(_company uuid) RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.owns_company(_company)
     OR NOT EXISTS (SELECT 1 FROM public.companies WHERE id = _company AND lower(trim(name)) = 'riory bv') THEN
    RAISE EXCEPTION 'Geen toegang tot dit bedrijf';
  END IF;
END $$;

-- Koppeling bevestigen. De functie maakt of wijzigt nooit een rekening; ze legt de naam van elke rekening vast zoals die nu is.
-- Onbewaakt boeken aanzetten kan alleen samen met inschakelen en met een startdatum in de toekomst; een bestaande startdatum mag blijven staan.
CREATE FUNCTION public.payroll_booking_save_settings(_company uuid, _enabled boolean, _employer_vat text, _mapping jsonb, _unattended boolean DEFAULT false, _unattended_from date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r jsonb; f jsonb; acc record; fixed jsonb := '[]'::jsonb; ctl text; vat text := public.payroll_booking_vat(_employer_vat); pat text;
  old public.payroll_booking_settings; today date := (now() AT TIME ZONE 'Europe/Brussels')::date; unattended boolean := coalesce(_unattended, false);
BEGIN
  PERFORM public.payroll_booking_guard(_company);
  IF jsonb_typeof(_mapping) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Ongeldige koppeling'; END IF;
  IF _employer_vat IS NOT NULL AND trim(_employer_vat) <> '' AND vat IS NULL THEN RAISE EXCEPTION 'Ongeldig btw-nummer van het eigen bedrijf'; END IF;
  FOR r IN SELECT * FROM jsonb_array_elements(_mapping) LOOP
    IF coalesce(r->>'code', '') !~ '^[0-9]{6}$' OR trim(coalesce(r->>'label', '')) = '' THEN RAISE EXCEPTION 'Elke koppeling heeft een code van zes cijfers en een omschrijving nodig'; END IF;
    FOR f IN SELECT * FROM jsonb_array_elements(fixed) LOOP
      IF f->>'code' = r->>'code' AND lower(f->>'label') = lower(trim(r->>'label')) THEN RAISE EXCEPTION 'Code % "%" staat twee keer in de koppeling', r->>'code', trim(r->>'label'); END IF;
      IF f->>'code' = r->>'code' AND (f->>'account' <> r->>'account' OR f->>'role' <> r->>'role') THEN RAISE EXCEPTION 'Code % is aan twee rekeningen of soorten gekoppeld', r->>'code'; END IF;
    END LOOP;
    pat := public.payroll_booking_role_pattern(r->>'role');
    IF pat IS NULL THEN RAISE EXCEPTION 'Onbekende soort voor code %', r->>'code'; END IF;
    SELECT number, name, active INTO acc FROM public.fin_accounts WHERE company_id = _company AND number = r->>'account';
    IF NOT FOUND THEN RAISE EXCEPTION 'Rekening % bestaat niet in het rekeningschema', r->>'account'; END IF;
    IF NOT acc.active THEN RAISE EXCEPTION 'Rekening % is niet actief', acc.number; END IF;
    IF acc.number !~ pat THEN RAISE EXCEPTION 'Rekening % past niet bij de soort van code %', acc.number, r->>'code'; END IF;
    IF r->>'role' = 'leverancier' THEN
      ctl := public.fin_active_control_account(_company, 'aankoop');
      IF acc.number <> ctl THEN RAISE EXCEPTION 'De leveranciersrekening moet de centralisatierekening % zijn', ctl; END IF;
    END IF;
    fixed := fixed || jsonb_build_object('code', r->>'code', 'label', trim(r->>'label'), 'role', r->>'role', 'account', acc.number, 'accountName', acc.name);
  END LOOP;
  IF _enabled AND (jsonb_array_length(fixed) = 0 OR vat IS NULL) THEN RAISE EXCEPTION 'Inschakelen kan pas met een bevestigde koppeling en het eigen btw-nummer'; END IF;
  SELECT * INTO old FROM public.payroll_booking_settings WHERE company_id = _company;
  IF unattended THEN
    IF NOT _enabled THEN RAISE EXCEPTION 'Onbewaakt boeken kan alleen samen met inschakelen'; END IF;
    IF _unattended_from IS NULL THEN RAISE EXCEPTION 'Onbewaakt boeken vraagt een startdatum'; END IF;
    IF _unattended_from <= today AND NOT (old.unattended_enabled IS TRUE AND old.unattended_from = _unattended_from) THEN
      RAISE EXCEPTION 'De startdatum van onbewaakt boeken moet in de toekomst liggen';
    END IF;
  END IF;
  INSERT INTO public.payroll_booking_settings (company_id, enabled, employer_vat, mapping, unattended_enabled, unattended_from, confirmed_by, confirmed_at, updated_at)
  VALUES (_company, _enabled, vat, fixed, unattended, CASE WHEN unattended THEN _unattended_from END, auth.uid(), now(), now())
  ON CONFLICT (company_id) DO UPDATE SET enabled = EXCLUDED.enabled, employer_vat = EXCLUDED.employer_vat, mapping = EXCLUDED.mapping,
    unattended_enabled = EXCLUDED.unattended_enabled, unattended_from = EXCLUDED.unattended_from,
    confirmed_by = EXCLUDED.confirmed_by, confirmed_at = EXCLUDED.confirmed_at, updated_at = now();
  INSERT INTO public.payroll_invoice_booking_events (company_id, actor, actor_kind, action, detail)
  VALUES (_company, auth.uid(), 'eigenaar', 'instellingen', jsonb_build_object('enabled', _enabled, 'onbewaakt', unattended, 'vanaf', CASE WHEN unattended THEN _unattended_from END, 'mapping', fixed));
  RETURN jsonb_build_object('enabled', _enabled, 'employerVat', vat, 'mapping', fixed, 'unattended', unattended, 'unattendedFrom', CASE WHEN unattended THEN _unattended_from END);
END $$;

-- De factuur waarop geboekt mag worden: vergrendeld, bestaand, van de vertrouwde afzender.
CREATE FUNCTION public.payroll_booking_invoice(_invoice uuid) RETURNS public.purchase_invoices LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p public.purchase_invoices;
BEGIN
  SELECT * INTO p FROM public.purchase_invoices WHERE id = _invoice FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Factuur niet gevonden'; END IF;
  IF public.payroll_booking_vat(p.supplier_vat) IS DISTINCT FROM 'BE0413278990' THEN RAISE EXCEPTION 'Deze factuur komt niet van het vertrouwde sociaal secretariaat'; END IF;
  RETURN p;
END $$;

CREATE FUNCTION public.payroll_booking_source_ok(_source jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT jsonb_typeof(_source) = 'object' AND coalesce(_source->>'ublSha256', '') ~ '^[0-9a-f]{64}$' AND coalesce(_source->>'annexSha256', '') ~ '^[0-9a-f]{64}$'
    AND coalesce(_source->>'period', '') ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND coalesce(_source->>'pages', '') ~ '^[0-9]{1,3}$' AND (_source->>'pages')::int >= 3 $$;

-- Naar controle zetten, met de redenen. Boekt niets. _actor NULL = onbewaakte verwerking.
CREATE FUNCTION public.payroll_booking_review_impl(_company uuid, _invoice uuid, _actor uuid, _source jsonb, _reasons jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p public.purchase_invoices; b public.payroll_invoice_bookings; ok boolean := coalesce(public.payroll_booking_source_ok(_source), false);
BEGIN
  p := public.payroll_booking_invoice(_invoice);
  IF jsonb_typeof(_reasons) IS DISTINCT FROM 'array' OR jsonb_array_length(_reasons) = 0 THEN RAISE EXCEPTION 'Een reden is verplicht'; END IF;
  SELECT * INTO b FROM public.payroll_invoice_bookings WHERE purchase_invoice_id = _invoice;
  IF FOUND AND b.status = 'geboekt' THEN RETURN jsonb_build_object('status', 'geboekt', 'replay', true); END IF;
  INSERT INTO public.payroll_invoice_bookings (company_id, purchase_invoice_id, supplier_vat, invoice_number, peppol_message_id, payroll_period, ubl_sha256, annex_sha256, annex_pages, reasons)
  VALUES (_company, _invoice, 'BE0413278990', p.invoice_number, p.peppyrus_message_id,
    CASE WHEN ok THEN ((_source->>'period') || '-01')::date END, CASE WHEN ok THEN _source->>'ublSha256' END, CASE WHEN ok THEN _source->>'annexSha256' END, CASE WHEN ok THEN (_source->>'pages')::int END, _reasons)
  ON CONFLICT (purchase_invoice_id) DO UPDATE SET reasons = EXCLUDED.reasons, updated_at = now(),
    payroll_period = coalesce(public.payroll_invoice_bookings.payroll_period, EXCLUDED.payroll_period),
    ubl_sha256 = coalesce(public.payroll_invoice_bookings.ubl_sha256, EXCLUDED.ubl_sha256),
    annex_sha256 = coalesce(public.payroll_invoice_bookings.annex_sha256, EXCLUDED.annex_sha256),
    annex_pages = coalesce(public.payroll_invoice_bookings.annex_pages, EXCLUDED.annex_pages);
  INSERT INTO public.payroll_invoice_booking_events (company_id, purchase_invoice_id, actor, actor_kind, action, detail)
  VALUES (_company, _invoice, _actor, CASE WHEN _actor IS NULL THEN 'automaat' ELSE 'eigenaar' END, 'controle', jsonb_build_object('redenen', _reasons));
  RETURN jsonb_build_object('status', 'te_controleren', 'reasons', _reasons);
END $$;

-- Boeking voor de onbewaakte verwerking: dezelfde controles als fin_post_entry (minstens twee lijnen, geen negatieve bedragen,
-- bestaande rekeningen, in evenwicht), op naam van de eigenaar van het bedrijf, altijd met bron 'loonfactuur'.
-- Niet rechtstreeks aanroepbaar: geen enkele rol krijgt uitvoerrecht; alleen payroll_booking_post_impl gebruikt ze.
-- Factuurnummer als referentie vergelijken: zonder spaties, zonder verschil tussen hoofd- en kleine letters. Geen deelovereenkomst.
CREATE FUNCTION public.payroll_booking_ref(_value text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT nullif(upper(regexp_replace(coalesce(_value, ''), '\s', '', 'g')), '') $$;
CREATE FUNCTION public.payroll_booking_write_entry(_company uuid, _owner uuid, _journal text, _date date, _description text, _reference text, _source_ref text, _lines jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _id uuid; _d numeric := 0; _c numeric := 0; l jsonb;
BEGIN
  IF _owner IS NULL OR _journal NOT IN ('divers', 'aankoop') THEN RAISE EXCEPTION 'Ongeldige boeking'; END IF;
  IF jsonb_typeof(_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(_lines) < 2 THEN RAISE EXCEPTION 'Een boeking heeft minstens twee lijnen nodig'; END IF;
  FOR l IN SELECT * FROM jsonb_array_elements(_lines) LOOP
    IF coalesce((l->>'debit')::numeric, 0) < 0 OR coalesce((l->>'credit')::numeric, 0) < 0 THEN RAISE EXCEPTION 'Negatieve bedragen niet toegelaten'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.fin_accounts WHERE company_id = _company AND number = l->>'account') THEN RAISE EXCEPTION 'Rekening % bestaat niet in het rekeningschema', l->>'account'; END IF;
    _d := _d + coalesce((l->>'debit')::numeric, 0); _c := _c + coalesce((l->>'credit')::numeric, 0);
  END LOOP;
  IF round(_d, 2) <> round(_c, 2) OR _d = 0 THEN RAISE EXCEPTION 'Boeking niet in evenwicht'; END IF;
  INSERT INTO public.fin_journal_entries (user_id, company_id, journal, entry_date, description, reference, source, source_ref)
  VALUES (_owner, _company, _journal, _date, _description, _reference, 'loonfactuur', _source_ref) RETURNING id INTO _id;
  INSERT INTO public.fin_journal_lines (user_id, company_id, entry_id, account, debit, credit, vat_grid, description)
  SELECT _owner, _company, _id, x->>'account', round(coalesce((x->>'debit')::numeric, 0), 2), round(coalesce((x->>'credit')::numeric, 0), 2), nullif(x->>'vat_grid', ''), x->>'description'
  FROM jsonb_array_elements(_lines) x;
  INSERT INTO public.fin_audit (user_id, company_id, entity, entity_id, action, detail)
  VALUES (_owner, _company, 'boeking', _id, 'geboekt', jsonb_build_object('dagboek', _journal, 'bron', 'loonfactuur', 'bedrag', round(_d, 2), 'onbewaakt', true));
  RETURN _id;
END $$;

-- Beide dagboeken in één transactie boeken, of niets. Herhalen levert dezelfde boeking terug. _actor NULL = onbewaakte verwerking.
-- De databank controleert zelf opnieuw: ingeschakeld, Peppol-factuur, ongewijzigde bron, bevestigde rekeningen met ongewijzigde naam,
-- bedragen tegen de factuur, 453 en 454 gelijk tussen beide dagboeken, afgesloten periodes, bestaande loonboekingen (ook in het
-- bankdagboek) en bankkoppelingen. Wat niet klopt gaat naar controle en wordt niet geboekt. Bank en betaling worden nooit gewijzigd.
CREATE FUNCTION public.payroll_booking_post_impl(_company uuid, _invoice uuid, _actor uuid, _source jsonb, _divers jsonb, _aankoop jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p public.purchase_invoices; b public.payroll_invoice_bookings; s public.payroll_booking_settings;
  why text[] := ARRAY[]::text[]; ctl text; l jsonb; m jsonb; rol text; period date; divers_date date; bank_until date; e1 uuid; e2 uuid; owner uuid;
  a_supplier numeric := 0; a_vat numeric := 0; a_cost numeric := 0; d_bv numeric := 0; d_rsz numeric := 0; a_bv numeric := 0; a_rsz numeric := 0; why_json jsonb;
  kind text := CASE WHEN _actor IS NULL THEN 'automaat' ELSE 'eigenaar' END;
BEGIN
  SELECT * INTO s FROM public.payroll_booking_settings WHERE company_id = _company;
  IF NOT FOUND OR NOT s.enabled THEN RAISE EXCEPTION 'Automatisch boeken van loonfacturen staat uit'; END IF;
  p := public.payroll_booking_invoice(_invoice);
  SELECT * INTO b FROM public.payroll_invoice_bookings WHERE purchase_invoice_id = _invoice FOR UPDATE;
  IF FOUND AND b.status = 'geboekt' THEN
    RETURN jsonb_build_object('status', 'geboekt', 'replay', true, 'divers', b.divers_entry_id, 'aankoop', b.aankoop_entry_id);
  END IF;
  IF NOT coalesce(public.payroll_booking_source_ok(_source), false) THEN RAISE EXCEPTION 'De bron van de boeking is niet vastgelegd'; END IF;
  IF jsonb_typeof(_divers) IS DISTINCT FROM 'array' OR jsonb_typeof(_aankoop) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Ongeldige boekingslijnen'; END IF;
  period := ((_source->>'period') || '-01')::date;
  -- Eén boeking per bedrijf, leverancier en loonperiode tegelijk.
  PERFORM pg_advisory_xact_lock(hashtextextended(_company::text || ':BE0413278990:' || period::text, 0));
  divers_date := (period + interval '1 month' - interval '1 day')::date;
  bank_until := greatest(divers_date, coalesce(p.invoice_date, divers_date));
  ctl := public.fin_active_control_account(_company, 'aankoop');
  SELECT user_id INTO owner FROM public.companies WHERE id = _company;

  IF p.source <> 'peppol' OR p.peppyrus_message_id IS NULL OR p.original_ubl_path IS NULL THEN why := array_append(why, 'De factuur is niet als Peppol-document ontvangen.'); END IF;
  IF p.kind <> 'factuur' THEN why := array_append(why, 'Het document is geen gewone factuur.'); END IF;
  IF p.invoice_date IS NULL OR p.invoice_number IS NULL THEN why := array_append(why, 'Factuurnummer of factuurdatum ontbreekt.'); END IF;
  IF b.id IS NOT NULL AND (p.invoice_number IS DISTINCT FROM b.invoice_number OR p.peppyrus_message_id IS DISTINCT FROM b.peppol_message_id) THEN
    why := array_append(why, 'Factuurnummer of Peppol-bericht is gewijzigd sinds de vorige controle.');
  END IF;
  IF b.id IS NOT NULL AND ((b.ubl_sha256 IS NOT NULL AND b.ubl_sha256 <> _source->>'ublSha256') OR (b.annex_sha256 IS NOT NULL AND b.annex_sha256 <> _source->>'annexSha256')) THEN
    why := array_append(why, 'Het bewaarde Peppol-document is niet meer hetzelfde bestand als bij de vorige controle.');
  END IF;
  IF p.invoice_date IS NOT NULL AND (period > date_trunc('month', p.invoice_date)::date OR period < (date_trunc('month', p.invoice_date) - interval '3 months')::date) THEN
    why := array_append(why, 'De loonperiode ligt na de factuurdatum of meer dan drie maanden ervoor.');
  END IF;

  -- Rekeningen: alleen bevestigde, nog actief, met dezelfde naam als bij de bevestiging en binnen de familie van hun soort.
  FOR m IN SELECT * FROM jsonb_array_elements(s.mapping) LOOP
    IF NOT EXISTS (SELECT 1 FROM public.fin_accounts WHERE company_id = _company AND number = m->>'account' AND active AND lower(trim(name)) = lower(trim(m->>'accountName')))
       OR (m->>'account') !~ coalesce(public.payroll_booking_role_pattern(m->>'role'), '^$')
       OR (m->>'role' = 'leverancier' AND m->>'account' IS DISTINCT FROM ctl) THEN
      why := array_append(why, format('Rekening %s is gewijzigd, niet meer actief of past niet meer bij haar soort sinds de bevestiging.', m->>'account'));
    END IF;
  END LOOP;
  FOR l IN SELECT * FROM jsonb_array_elements(_divers) LOOP
    SELECT x->>'role' INTO rol FROM jsonb_array_elements(s.mapping) x WHERE x->>'account' = l->>'account' AND x->>'role' IN ('kost', 'bv', 'rsz', 'netto') LIMIT 1;
    IF rol IS NULL THEN
      why := array_append(why, format('Rekening %s is niet bevestigd voor het Divers dagboek.', l->>'account'));
    ELSIF (coalesce((l->>'debit')::numeric, 0) > 0) IS DISTINCT FROM (rol = 'kost') OR (coalesce((l->>'credit')::numeric, 0) > 0) IS DISTINCT FROM (rol <> 'kost') THEN
      why := array_append(why, format('Rekening %s staat aan de verkeerde zijde in het Divers dagboek.', l->>'account'));
    END IF;
    IF rol = 'bv' THEN d_bv := d_bv + coalesce((l->>'credit')::numeric, 0); ELSIF rol = 'rsz' THEN d_rsz := d_rsz + coalesce((l->>'credit')::numeric, 0); END IF;
  END LOOP;
  FOR l IN SELECT * FROM jsonb_array_elements(_aankoop) LOOP
    SELECT x->>'role' INTO rol FROM jsonb_array_elements(s.mapping) x WHERE x->>'account' = l->>'account' AND x->>'role' IN ('rsz', 'bv', 'beheerskost', 'btw', 'leverancier') LIMIT 1;
    IF rol IS NULL THEN why := array_append(why, format('Rekening %s is niet bevestigd voor het Aankoopdagboek.', l->>'account')); END IF;
    IF l->>'account' = ctl THEN a_supplier := a_supplier + coalesce((l->>'credit')::numeric, 0) - coalesce((l->>'debit')::numeric, 0);
    ELSIF rol = 'btw' THEN a_vat := a_vat + coalesce((l->>'debit')::numeric, 0) - coalesce((l->>'credit')::numeric, 0);
    ELSE a_cost := a_cost + coalesce((l->>'debit')::numeric, 0) - coalesce((l->>'credit')::numeric, 0);
      IF coalesce((l->>'credit')::numeric, 0) > 0 THEN why := array_append(why, 'Het Aankoopdagboek bevat een creditlijn buiten de leverancier.'); END IF;
      IF rol = 'bv' THEN a_bv := a_bv + coalesce((l->>'debit')::numeric, 0); ELSIF rol = 'rsz' THEN a_rsz := a_rsz + coalesce((l->>'debit')::numeric, 0); END IF;
    END IF;
  END LOOP;
  IF round(a_supplier, 2) IS DISTINCT FROM p.total OR round(a_vat, 2) IS DISTINCT FROM p.vat OR round(a_cost, 2) IS DISTINCT FROM p.net OR coalesce(p.total, 0) <= 0 THEN
    why := array_append(why, 'De boeking stemt niet overeen met excl., btw en totaal van de factuur.');
  END IF;
  IF round(d_bv, 2) <> round(a_bv, 2) OR round(d_rsz, 2) <> round(a_rsz, 2) OR d_bv = 0 OR d_rsz = 0 THEN
    why := array_append(why, 'Bedrijfsvoorheffing (453) of sociale bijdragen (454) zijn niet gelijk tussen het Divers dagboek en het Aankoopdagboek.');
  END IF;

  -- Afgesloten periodes.
  IF EXISTS (SELECT 1 FROM public.fin_journal_entries WHERE company_id = _company AND source = 'jaarafsluiting'
             AND extract(year FROM entry_date) IN (extract(year FROM divers_date), extract(year FROM p.invoice_date)))
     OR EXISTS (SELECT 1 FROM public.fin_months WHERE company_id = _company AND costs_complete
             AND month IN (period, date_trunc('month', p.invoice_date)::date)) THEN
    why := array_append(why, 'De loonmaand of de factuurmaand is afgesloten.');
  END IF;
  -- Wat al geboekt is.
  IF EXISTS (SELECT 1 FROM public.payroll_invoice_bookings WHERE company_id = _company AND status = 'geboekt' AND purchase_invoice_id <> _invoice
             AND (payroll_period = period OR annex_sha256 = _source->>'annexSha256')) THEN
    why := array_append(why, 'Voor deze loonperiode of met deze PDF is al een loonfactuur geboekt.');
  END IF;
  IF EXISTS (SELECT 1 FROM public.fin_journal_entries WHERE company_id = _company AND journal = 'aankoop'
             AND (source_ref = _invoice::text OR (reference IS NOT NULL AND public.payroll_booking_ref(reference) = public.payroll_booking_ref(p.invoice_number)))) THEN
    why := array_append(why, 'Deze factuur staat al in het aankoopdagboek.');
  END IF;
  IF EXISTS (SELECT 1 FROM public.fin_journal_lines jl JOIN public.fin_journal_entries je ON je.id = jl.entry_id
             WHERE je.company_id = _company AND je.journal NOT IN ('bank', 'aankoop', 'verkoop') AND je.source <> 'loonfactuur'
               AND je.entry_date >= period AND je.entry_date <= divers_date
               AND ((jl.credit > 0 AND jl.account ~ '^45[345]') OR (jl.debit > 0 AND jl.account ~ '^(618|62)'))) THEN
    why := array_append(why, 'In deze loonmaand staan al loonboekingen uit een andere bron.');
  END IF;
  -- Lonen of voorschotten die in het bankdagboek al rechtstreeks als loonkost geboekt zijn. Alleen lezen; de bank wordt nooit gewijzigd.
  IF EXISTS (SELECT 1 FROM public.fin_journal_lines jl JOIN public.fin_journal_entries je ON je.id = jl.entry_id
             WHERE je.company_id = _company AND je.journal = 'bank' AND je.entry_date >= period AND je.entry_date <= bank_until
               AND jl.debit > 0 AND jl.account ~ '^(618|620|621|623)') THEN
    why := array_append(why, 'In het bankdagboek zijn in deze loonperiode al lonen of voorschotten rechtstreeks als loonkost geboekt.');
  END IF;
  -- Een bankboeking die al aan deze factuur hangt en iets anders raakt dan de leveranciersrekening.
  IF EXISTS (SELECT 1 FROM public.fin_journal_lines jl WHERE jl.debit > 0 AND jl.account IS DISTINCT FROM ctl AND jl.entry_id IN (
               SELECT entry_id FROM public.fin_bank_allocations WHERE purchase_invoice_id = _invoice AND entry_id IS NOT NULL
               UNION SELECT entry_id FROM public.fin_bank_tx WHERE matched_purchase_invoice_id = _invoice AND entry_id IS NOT NULL)) THEN
    why := array_append(why, 'Aan deze factuur hangt al een bankboeking die niet alleen de leveranciersrekening raakt.');
  END IF;

  IF array_length(why, 1) > 0 THEN
    SELECT jsonb_agg(jsonb_build_object('code', 'databank', 'message', w)) INTO why_json FROM unnest(why) w;
    RETURN public.payroll_booking_review_impl(_company, _invoice, _actor, _source, why_json);
  END IF;

  IF _actor IS NOT NULL THEN
    e1 := public.fin_post_entry(_company, 'divers', divers_date, format('Lonen %s (sociaal secretariaat)', to_char(period, 'MM/YYYY')),
      p.invoice_number, 'loonfactuur', _invoice::text || ':divers', _divers);
    e2 := public.fin_post_entry(_company, 'aankoop', p.invoice_date, format('Factuur %s lonen %s', p.supplier_name, to_char(period, 'MM/YYYY')),
      p.invoice_number, 'loonfactuur', _invoice::text, _aankoop);
  ELSE
    e1 := public.payroll_booking_write_entry(_company, owner, 'divers', divers_date, format('Lonen %s (sociaal secretariaat)', to_char(period, 'MM/YYYY')),
      p.invoice_number, _invoice::text || ':divers', _divers);
    e2 := public.payroll_booking_write_entry(_company, owner, 'aankoop', p.invoice_date, format('Factuur %s lonen %s', p.supplier_name, to_char(period, 'MM/YYYY')),
      p.invoice_number, _invoice::text, _aankoop);
  END IF;
  INSERT INTO public.payroll_invoice_bookings (company_id, purchase_invoice_id, supplier_vat, invoice_number, peppol_message_id, payroll_period, ubl_sha256, annex_sha256, annex_pages,
    status, reasons, divers_entry_id, aankoop_entry_id, posted_by, posted_mode, posted_at)
  VALUES (_company, _invoice, 'BE0413278990', p.invoice_number, p.peppyrus_message_id, period, _source->>'ublSha256', _source->>'annexSha256', (_source->>'pages')::int,
    'geboekt', '[]'::jsonb, e1, e2, _actor, kind, now())
  ON CONFLICT (purchase_invoice_id) DO UPDATE SET status = 'geboekt', reasons = '[]'::jsonb, payroll_period = EXCLUDED.payroll_period, ubl_sha256 = EXCLUDED.ubl_sha256,
    annex_sha256 = EXCLUDED.annex_sha256, annex_pages = EXCLUDED.annex_pages, divers_entry_id = EXCLUDED.divers_entry_id, aankoop_entry_id = EXCLUDED.aankoop_entry_id,
    posted_by = EXCLUDED.posted_by, posted_mode = EXCLUDED.posted_mode, posted_at = now(), updated_at = now();
  INSERT INTO public.payroll_invoice_booking_events (company_id, purchase_invoice_id, actor, actor_kind, action, detail)
  VALUES (_company, _invoice, _actor, kind, 'geboekt', jsonb_build_object('divers', e1, 'aankoop', e2, 'periode', period, 'bron', _source, 'peppol', p.peppyrus_message_id));
  RETURN jsonb_build_object('status', 'geboekt', 'replay', false, 'divers', e1, 'aankoop', e2);
END $$;

-- Eigenaar.
CREATE FUNCTION public.payroll_booking_mark_review(_company uuid, _invoice uuid, _source jsonb, _reasons jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.payroll_booking_guard(_company);
  RETURN public.payroll_booking_review_impl(_company, _invoice, auth.uid(), _source, _reasons);
END $$;
CREATE FUNCTION public.payroll_booking_post(_company uuid, _invoice uuid, _source jsonb, _divers jsonb, _aankoop jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.payroll_booking_guard(_company);
  RETURN public.payroll_booking_post_impl(_company, _invoice, auth.uid(), _source, _divers, _aankoop);
END $$;

-- Onbewaakte verwerking. Geen bedrijf als parameter: het is het ene bedrijf (Riory BV) waarvoor de eigenaar onbewaakt boeken aanzette
-- en waarvan de startdatum bereikt is. Alleen facturen die op of na die startdatum gedateerd én ontvangen zijn.
CREATE FUNCTION public.payroll_booking_service_scope(_invoice uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s public.payroll_booking_settings; p public.purchase_invoices; n integer; today date := (now() AT TIME ZONE 'Europe/Brussels')::date;
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'Alleen voor de onbewaakte verwerking'; END IF;
  SELECT count(*) INTO n FROM public.payroll_booking_settings x JOIN public.companies c ON c.id = x.company_id
    WHERE x.enabled AND x.unattended_enabled AND x.unattended_from IS NOT NULL AND x.unattended_from <= today AND lower(trim(c.name)) = 'riory bv';
  IF n <> 1 THEN RAISE EXCEPTION 'Onbewaakt boeken van loonfacturen staat uit'; END IF;
  SELECT x.* INTO s FROM public.payroll_booking_settings x JOIN public.companies c ON c.id = x.company_id
    WHERE x.enabled AND x.unattended_enabled AND x.unattended_from <= today AND lower(trim(c.name)) = 'riory bv';
  p := public.payroll_booking_invoice(_invoice);
  IF p.invoice_date IS NULL OR p.invoice_date < s.unattended_from OR (p.created_at AT TIME ZONE 'Europe/Brussels')::date < s.unattended_from THEN
    RAISE EXCEPTION 'Deze factuur valt buiten de onbewaakte verwerking (vóór de startdatum)';
  END IF;
  RETURN s.company_id;
END $$;
CREATE FUNCTION public.payroll_booking_service_review(_invoice uuid, _source jsonb, _reasons jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  RETURN public.payroll_booking_review_impl(public.payroll_booking_service_scope(_invoice), _invoice, NULL, _source, _reasons);
END $$;
CREATE FUNCTION public.payroll_booking_service_post(_invoice uuid, _source jsonb, _divers jsonb, _aankoop jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  RETURN public.payroll_booking_post_impl(public.payroll_booking_service_scope(_invoice), _invoice, NULL, _source, _divers, _aankoop);
END $$;

-- Een factuur die hier geboekt is, kan niet nog eens langs een andere weg in het aankoopdagboek komen:
--  * niet met haar factuur-id als bron (een latere algemene boekroute voor aankoopfacturen), en
--  * niet met alleen haar factuurnummer als referentie (handmatige boeking in Boekhouding, een ingevoerde factuur uit Finance).
-- Het nummer wordt vergeleken zonder spaties en hoofd-/kleine letters. Geldt bij toevoegen en bij het wijzigen van een bestaande boeking.
-- Draagt een factuur van een andere leverancier toevallig hetzelfde nummer, dan zet de eigenaar de leveranciersnaam vóór de referentie.
-- Bestaande boekingen worden niet nagekeken of gewijzigd (geen terugwerkende kracht): die vangt de controle vóór het boeken op.
CREATE FUNCTION public.payroll_booking_block_duplicate() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.journal = 'aankoop' AND NEW.source IS DISTINCT FROM 'loonfactuur' AND EXISTS (
       SELECT 1 FROM public.payroll_invoice_bookings b WHERE b.company_id = NEW.company_id AND b.status = 'geboekt'
         AND ((NEW.source_ref IS NOT NULL AND b.purchase_invoice_id::text = NEW.source_ref)
           OR (NEW.reference IS NOT NULL AND b.invoice_number IS NOT NULL AND public.payroll_booking_ref(NEW.reference) = public.payroll_booking_ref(b.invoice_number)))) THEN
    RAISE EXCEPTION 'Deze loonfactuur is al geboekt via Loonfacturen boeken (zelfde factuur of zelfde factuurnummer als referentie)';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payroll_booking_no_second_purchase BEFORE INSERT OR UPDATE OF journal, source, source_ref, reference ON public.fin_journal_entries
  FOR EACH ROW EXECUTE FUNCTION public.payroll_booking_block_duplicate();

-- Rechten. Standaard krijgt elke nieuwe functie uitvoerrecht voor iedereen; dat wordt hier overal ingetrokken.
REVOKE ALL ON FUNCTION public.payroll_booking_ref(text), public.payroll_booking_vat(text), public.payroll_booking_role_pattern(text), public.payroll_booking_guard(uuid),
  public.payroll_booking_save_settings(uuid, boolean, text, jsonb, boolean, date), public.payroll_booking_invoice(uuid), public.payroll_booking_source_ok(jsonb),
  public.payroll_booking_review_impl(uuid, uuid, uuid, jsonb, jsonb), public.payroll_booking_write_entry(uuid, uuid, text, date, text, text, text, jsonb),
  public.payroll_booking_post_impl(uuid, uuid, uuid, jsonb, jsonb, jsonb), public.payroll_booking_mark_review(uuid, uuid, jsonb, jsonb),
  public.payroll_booking_post(uuid, uuid, jsonb, jsonb, jsonb), public.payroll_booking_service_scope(uuid), public.payroll_booking_service_review(uuid, jsonb, jsonb),
  public.payroll_booking_service_post(uuid, jsonb, jsonb, jsonb), public.payroll_booking_block_duplicate()
  FROM PUBLIC, anon, authenticated, service_role;
-- Eigenaar-beheerder (de functies controleren zelf wie hij is).
GRANT EXECUTE ON FUNCTION public.payroll_booking_save_settings(uuid, boolean, text, jsonb, boolean, date), public.payroll_booking_mark_review(uuid, uuid, jsonb, jsonb),
  public.payroll_booking_post(uuid, uuid, jsonb, jsonb, jsonb) TO authenticated;
-- Onbewaakte verwerking: uitsluitend deze twee, uitsluitend voor service_role.
GRANT EXECUTE ON FUNCTION public.payroll_booking_service_review(uuid, jsonb, jsonb), public.payroll_booking_service_post(uuid, jsonb, jsonb, jsonb) TO service_role;
