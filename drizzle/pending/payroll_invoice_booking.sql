-- Loonfactuurboeking (sociaal secretariaat) — NIET toegepast. Voorstel voor review; zie docs/payroll-invoice-booking.md.
-- Alles staat standaard uit. Schrijven kan alleen via de functies hieronder, door de beheerder die eigenaar is van Riory BV.

CREATE TABLE public.payroll_booking_settings (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  supplier_vat text NOT NULL DEFAULT 'BE0413278990' CHECK (supplier_vat = 'BE0413278990'),
  employer_vat text CHECK (employer_vat IS NULL OR employer_vat ~ '^BE[01][0-9]{9}$'),
  mapping jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(mapping) = 'array'),
  confirmed_by uuid, confirmed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.payroll_booking_settings TO authenticated;
GRANT ALL ON public.payroll_booking_settings TO service_role;
ALTER TABLE public.payroll_booking_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY payroll_booking_settings_owner_read ON public.payroll_booking_settings FOR SELECT TO authenticated
  USING ((SELECT public.owns_company(company_id)));

CREATE TABLE public.payroll_invoice_bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  purchase_invoice_id uuid NOT NULL UNIQUE REFERENCES public.purchase_invoices(id),
  supplier_vat text NOT NULL CHECK (supplier_vat = 'BE0413278990'),
  invoice_number text,
  payroll_period date CHECK (payroll_period IS NULL OR extract(day FROM payroll_period) = 1),
  annex_document_id text, annex_sha256 text CHECK (annex_sha256 IS NULL OR annex_sha256 ~ '^[0-9a-f]{64}$'), annex_path text,
  status text NOT NULL DEFAULT 'te_controleren' CHECK (status IN ('te_controleren', 'geboekt')),
  reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  divers_entry_id uuid REFERENCES public.fin_journal_entries(id),
  aankoop_entry_id uuid REFERENCES public.fin_journal_entries(id),
  posted_by uuid, posted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'geboekt' OR (divers_entry_id IS NOT NULL AND aankoop_entry_id IS NOT NULL AND payroll_period IS NOT NULL AND annex_sha256 IS NOT NULL AND annex_document_id IS NOT NULL))
);
-- Eén geboekte loonfactuur per leverancier en loonperiode, en elke bijlage hoogstens één keer.
CREATE UNIQUE INDEX payroll_invoice_bookings_period ON public.payroll_invoice_bookings (company_id, supplier_vat, payroll_period) WHERE status = 'geboekt';
CREATE UNIQUE INDEX payroll_invoice_bookings_annex ON public.payroll_invoice_bookings (company_id, annex_document_id) WHERE status = 'geboekt';
CREATE INDEX payroll_invoice_bookings_company ON public.payroll_invoice_bookings (company_id, created_at DESC);
GRANT SELECT ON public.payroll_invoice_bookings TO authenticated;
GRANT ALL ON public.payroll_invoice_bookings TO service_role;
ALTER TABLE public.payroll_invoice_bookings ENABLE ROW LEVEL SECURITY;
CREATE POLICY payroll_invoice_bookings_owner_read ON public.payroll_invoice_bookings FOR SELECT TO authenticated
  USING ((SELECT public.owns_company(company_id)));

-- Alleen toevoegen: wat er wanneer door wie beslist is.
CREATE TABLE public.payroll_invoice_booking_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  purchase_invoice_id uuid REFERENCES public.purchase_invoices(id),
  actor uuid NOT NULL, action text NOT NULL, detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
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

-- Toegang: beheerder, eigenaar van het bedrijf, en het bedrijf is Riory BV (aankoopfacturen in deze app horen bij Riory BV).
CREATE FUNCTION public.payroll_booking_guard(_company uuid) RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.owns_company(_company)
     OR NOT EXISTS (SELECT 1 FROM public.companies WHERE id = _company AND lower(trim(name)) = 'riory bv') THEN
    RAISE EXCEPTION 'Geen toegang tot dit bedrijf';
  END IF;
END $$;

-- Koppeling bevestigen. De functie maakt of wijzigt nooit een rekening; ze legt de naam van elke rekening vast zoals die nu is.
CREATE FUNCTION public.payroll_booking_save_settings(_company uuid, _enabled boolean, _employer_vat text, _mapping jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r jsonb; acc record; fixed jsonb := '[]'::jsonb; ctl text; vat text := public.payroll_booking_vat(_employer_vat); pat text;
BEGIN
  PERFORM public.payroll_booking_guard(_company);
  IF jsonb_typeof(_mapping) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Ongeldige koppeling'; END IF;
  IF _employer_vat IS NOT NULL AND trim(_employer_vat) <> '' AND vat IS NULL THEN RAISE EXCEPTION 'Ongeldig btw-nummer van het eigen bedrijf'; END IF;
  FOR r IN SELECT * FROM jsonb_array_elements(_mapping) LOOP
    IF coalesce(r->>'code', '') !~ '^[0-9]{6}$' OR trim(coalesce(r->>'label', '')) = '' THEN RAISE EXCEPTION 'Elke koppeling heeft een code van zes cijfers en een omschrijving nodig'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(fixed) f WHERE f->>'code' = r->>'code') THEN RAISE EXCEPTION 'Code % staat twee keer in de koppeling', r->>'code'; END IF;
    pat := CASE r->>'role' WHEN 'kost' THEN '^(618|620|621|623)' WHEN 'bv' THEN '^453' WHEN 'rsz' THEN '^454' WHEN 'netto' THEN '^455'
      WHEN 'beheerskost' THEN '^61[0-79]' WHEN 'btw' THEN '^411' WHEN 'leverancier' THEN '^440' END;
    IF pat IS NULL THEN RAISE EXCEPTION 'Onbekende rol voor code %', r->>'code'; END IF;
    SELECT number, name, active INTO acc FROM public.fin_accounts WHERE company_id = _company AND number = r->>'account';
    IF NOT FOUND THEN RAISE EXCEPTION 'Rekening % bestaat niet in het rekeningschema', r->>'account'; END IF;
    IF NOT acc.active THEN RAISE EXCEPTION 'Rekening % is niet actief', acc.number; END IF;
    IF acc.number !~ pat THEN RAISE EXCEPTION 'Rekening % past niet bij de rol van code %', acc.number, r->>'code'; END IF;
    IF r->>'role' = 'leverancier' THEN
      ctl := public.fin_active_control_account(_company, 'aankoop');
      IF acc.number <> ctl THEN RAISE EXCEPTION 'De leveranciersrekening moet de centralisatierekening % zijn', ctl; END IF;
    END IF;
    fixed := fixed || jsonb_build_object('code', r->>'code', 'label', trim(r->>'label'), 'role', r->>'role', 'account', acc.number, 'accountName', acc.name);
  END LOOP;
  IF _enabled AND (jsonb_array_length(fixed) = 0 OR vat IS NULL) THEN RAISE EXCEPTION 'Inschakelen kan pas met een bevestigde koppeling en het eigen btw-nummer'; END IF;
  INSERT INTO public.payroll_booking_settings (company_id, enabled, employer_vat, mapping, confirmed_by, confirmed_at, updated_at)
  VALUES (_company, _enabled, vat, fixed, auth.uid(), now(), now())
  ON CONFLICT (company_id) DO UPDATE SET enabled = EXCLUDED.enabled, employer_vat = EXCLUDED.employer_vat, mapping = EXCLUDED.mapping,
    confirmed_by = EXCLUDED.confirmed_by, confirmed_at = EXCLUDED.confirmed_at, updated_at = now();
  INSERT INTO public.payroll_invoice_booking_events (company_id, actor, action, detail)
  VALUES (_company, auth.uid(), 'instellingen', jsonb_build_object('enabled', _enabled, 'mapping', fixed));
  RETURN jsonb_build_object('enabled', _enabled, 'employerVat', vat, 'mapping', fixed);
END $$;

-- De factuur waarop geboekt mag worden: vergrendeld, bestaand, Peppol, gewone factuur, vertrouwde afzender.
CREATE FUNCTION public.payroll_booking_invoice(_invoice uuid) RETURNS public.purchase_invoices LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p public.purchase_invoices;
BEGIN
  SELECT * INTO p FROM public.purchase_invoices WHERE id = _invoice FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Factuur niet gevonden'; END IF;
  IF public.payroll_booking_vat(p.supplier_vat) IS DISTINCT FROM 'BE0413278990' THEN RAISE EXCEPTION 'Deze factuur komt niet van het vertrouwde sociaal secretariaat'; END IF;
  RETURN p;
END $$;
REVOKE ALL ON FUNCTION public.payroll_booking_invoice(uuid) FROM PUBLIC, anon, authenticated;

-- De originele bijlage vastleggen (inhoudshash, pad, documentnummer, loonperiode). Na boeking ligt ze vast.
CREATE FUNCTION public.payroll_booking_attach_annex(_company uuid, _invoice uuid, _sha256 text, _path text, _document_id text, _period date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p public.purchase_invoices; b public.payroll_invoice_bookings;
BEGIN
  PERFORM public.payroll_booking_guard(_company);
  p := public.payroll_booking_invoice(_invoice);
  IF _sha256 !~ '^[0-9a-f]{64}$' OR _path IS DISTINCT FROM 'loonbijlage/' || _sha256 || '.pdf' OR trim(coalesce(_document_id, '')) = '' OR _period IS NULL OR extract(day FROM _period) <> 1 THEN
    RAISE EXCEPTION 'Onvolledige bijlagegegevens';
  END IF;
  SELECT * INTO b FROM public.payroll_invoice_bookings WHERE purchase_invoice_id = _invoice;
  IF FOUND AND b.status = 'geboekt' THEN RAISE EXCEPTION 'Deze factuur is al geboekt; de bijlage ligt vast'; END IF;
  INSERT INTO public.payroll_invoice_bookings (company_id, purchase_invoice_id, supplier_vat, invoice_number, payroll_period, annex_document_id, annex_sha256, annex_path)
  VALUES (_company, _invoice, 'BE0413278990', p.invoice_number, _period, trim(_document_id), _sha256, _path)
  ON CONFLICT (purchase_invoice_id) DO UPDATE SET payroll_period = EXCLUDED.payroll_period, annex_document_id = EXCLUDED.annex_document_id,
    annex_sha256 = EXCLUDED.annex_sha256, annex_path = EXCLUDED.annex_path, updated_at = now();
  INSERT INTO public.payroll_invoice_booking_events (company_id, purchase_invoice_id, actor, action, detail)
  VALUES (_company, _invoice, auth.uid(), 'bijlage', jsonb_build_object('sha256', _sha256, 'vorige', b.annex_sha256, 'document', trim(_document_id), 'periode', _period));
  RETURN jsonb_build_object('ok', true);
END $$;

-- Naar controle zetten, met de redenen. Boekt niets.
CREATE FUNCTION public.payroll_booking_mark_review(_company uuid, _invoice uuid, _reasons jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p public.purchase_invoices; b public.payroll_invoice_bookings;
BEGIN
  PERFORM public.payroll_booking_guard(_company);
  p := public.payroll_booking_invoice(_invoice);
  IF jsonb_typeof(_reasons) IS DISTINCT FROM 'array' OR jsonb_array_length(_reasons) = 0 THEN RAISE EXCEPTION 'Een reden is verplicht'; END IF;
  SELECT * INTO b FROM public.payroll_invoice_bookings WHERE purchase_invoice_id = _invoice;
  IF FOUND AND b.status = 'geboekt' THEN RETURN jsonb_build_object('status', 'geboekt', 'replay', true); END IF;
  INSERT INTO public.payroll_invoice_bookings (company_id, purchase_invoice_id, supplier_vat, invoice_number, reasons)
  VALUES (_company, _invoice, 'BE0413278990', p.invoice_number, _reasons)
  ON CONFLICT (purchase_invoice_id) DO UPDATE SET reasons = EXCLUDED.reasons, updated_at = now();
  INSERT INTO public.payroll_invoice_booking_events (company_id, purchase_invoice_id, actor, action, detail)
  VALUES (_company, _invoice, auth.uid(), 'controle', jsonb_build_object('redenen', _reasons));
  RETURN jsonb_build_object('status', 'te_controleren', 'reasons', _reasons);
END $$;

-- Beide dagboeken in één transactie boeken via de bestaande fin_post_entry, of niets. Herhalen levert dezelfde boeking terug.
-- De databank controleert zelf opnieuw: ingeschakeld, Peppol-factuur, vastgelegde bijlage, bevestigde rekeningen met ongewijzigde naam,
-- bedragen tegen de factuur, afgesloten periodes en bestaande boekingen. Wat niet klopt gaat naar controle en wordt niet geboekt.
CREATE FUNCTION public.payroll_booking_post(_company uuid, _invoice uuid, _divers jsonb, _aankoop jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p public.purchase_invoices; b public.payroll_invoice_bookings; s public.payroll_booking_settings;
  why text[] := ARRAY[]::text[]; ctl text; l jsonb; m jsonb; divers_date date; e1 uuid; e2 uuid;
  a_supplier numeric := 0; a_vat numeric := 0; a_cost numeric := 0; why_json jsonb;
BEGIN
  PERFORM public.payroll_booking_guard(_company);
  SELECT * INTO s FROM public.payroll_booking_settings WHERE company_id = _company;
  IF NOT FOUND OR NOT s.enabled THEN RAISE EXCEPTION 'Automatisch boeken van loonfacturen staat uit'; END IF;
  p := public.payroll_booking_invoice(_invoice);
  SELECT * INTO b FROM public.payroll_invoice_bookings WHERE purchase_invoice_id = _invoice FOR UPDATE;
  IF FOUND AND b.status = 'geboekt' THEN
    RETURN jsonb_build_object('status', 'geboekt', 'replay', true, 'divers', b.divers_entry_id, 'aankoop', b.aankoop_entry_id);
  END IF;
  IF NOT FOUND OR b.annex_sha256 IS NULL OR b.payroll_period IS NULL OR b.annex_document_id IS NULL THEN RAISE EXCEPTION 'De boekhoudbijlage is niet vastgelegd'; END IF;
  -- Eén boeking per bedrijf, leverancier en loonperiode tegelijk.
  PERFORM pg_advisory_xact_lock(hashtextextended(_company::text || ':BE0413278990:' || b.payroll_period::text, 0));
  divers_date := (b.payroll_period + interval '1 month' - interval '1 day')::date;
  ctl := public.fin_active_control_account(_company, 'aankoop');

  IF p.source <> 'peppol' OR p.peppyrus_message_id IS NULL OR p.original_ubl_path IS NULL THEN why := array_append(why, 'De factuur is niet als Peppol-document ontvangen.'); END IF;
  IF p.kind <> 'factuur' THEN why := array_append(why, 'Het document is geen gewone factuur.'); END IF;
  IF p.invoice_date IS NULL OR p.invoice_number IS NULL THEN why := array_append(why, 'Factuurnummer of factuurdatum ontbreekt.'); END IF;
  IF p.invoice_number IS DISTINCT FROM b.invoice_number THEN why := array_append(why, 'Het factuurnummer is gewijzigd sinds de bijlage werd vastgelegd.'); END IF;
  IF jsonb_typeof(_divers) IS DISTINCT FROM 'array' OR jsonb_typeof(_aankoop) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Ongeldige boekingslijnen'; END IF;

  -- Rekeningen: alleen bevestigde, nog actief en met dezelfde naam als bij de bevestiging.
  FOR m IN SELECT * FROM jsonb_array_elements(s.mapping) LOOP
    IF NOT EXISTS (SELECT 1 FROM public.fin_accounts WHERE company_id = _company AND number = m->>'account' AND active AND lower(trim(name)) = lower(trim(m->>'accountName'))) THEN
      why := array_append(why, format('Rekening %s is gewijzigd of niet meer actief sinds de bevestiging.', m->>'account'));
    END IF;
  END LOOP;
  FOR l IN SELECT * FROM jsonb_array_elements(_divers) LOOP
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(s.mapping) x WHERE x->>'account' = l->>'account' AND x->>'role' IN ('kost', 'bv', 'rsz', 'netto')) THEN
      why := array_append(why, format('Rekening %s is niet bevestigd voor het Divers dagboek.', l->>'account'));
    ELSIF (coalesce((l->>'debit')::numeric, 0) > 0) IS DISTINCT FROM ((l->>'account') ~ '^6')
       OR (coalesce((l->>'credit')::numeric, 0) > 0) IS DISTINCT FROM ((l->>'account') ~ '^45[345]') THEN
      why := array_append(why, format('Rekening %s staat aan de verkeerde zijde in het Divers dagboek.', l->>'account'));
    END IF;
  END LOOP;
  FOR l IN SELECT * FROM jsonb_array_elements(_aankoop) LOOP
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(s.mapping) x WHERE x->>'account' = l->>'account' AND x->>'role' IN ('rsz', 'bv', 'beheerskost', 'btw', 'leverancier')) THEN
      why := array_append(why, format('Rekening %s is niet bevestigd voor het Aankoopdagboek.', l->>'account'));
    END IF;
    IF l->>'account' = ctl THEN a_supplier := a_supplier + coalesce((l->>'credit')::numeric, 0) - coalesce((l->>'debit')::numeric, 0);
    ELSIF (l->>'account') ~ '^411' THEN a_vat := a_vat + coalesce((l->>'debit')::numeric, 0) - coalesce((l->>'credit')::numeric, 0);
    ELSE a_cost := a_cost + coalesce((l->>'debit')::numeric, 0) - coalesce((l->>'credit')::numeric, 0);
      IF coalesce((l->>'credit')::numeric, 0) > 0 THEN why := array_append(why, 'Het Aankoopdagboek bevat een creditlijn buiten de leverancier.'); END IF;
    END IF;
  END LOOP;
  IF round(a_supplier, 2) <> p.total OR round(a_vat, 2) <> p.vat OR round(a_cost, 2) <> p.net OR p.total <= 0 THEN
    why := array_append(why, 'De boeking stemt niet overeen met excl., btw en totaal van de factuur.');
  END IF;

  -- Afgesloten periodes.
  IF EXISTS (SELECT 1 FROM public.fin_journal_entries WHERE company_id = _company AND source = 'jaarafsluiting'
             AND extract(year FROM entry_date) IN (extract(year FROM divers_date), extract(year FROM p.invoice_date)))
     OR EXISTS (SELECT 1 FROM public.fin_months WHERE company_id = _company AND costs_complete
             AND month IN (b.payroll_period, date_trunc('month', p.invoice_date)::date)) THEN
    why := array_append(why, 'De loonmaand of de factuurmaand is afgesloten.');
  END IF;
  -- Wat al geboekt is.
  IF EXISTS (SELECT 1 FROM public.payroll_invoice_bookings WHERE company_id = _company AND status = 'geboekt' AND purchase_invoice_id <> _invoice
             AND (payroll_period = b.payroll_period OR annex_document_id = b.annex_document_id)) THEN
    why := array_append(why, 'Voor deze loonperiode of met deze bijlage is al een loonfactuur geboekt.');
  END IF;
  IF EXISTS (SELECT 1 FROM public.fin_journal_entries WHERE company_id = _company AND journal = 'aankoop'
             AND (source_ref = _invoice::text OR (reference IS NOT NULL AND reference = p.invoice_number))) THEN
    why := array_append(why, 'Deze factuur staat al in het aankoopdagboek.');
  END IF;
  IF EXISTS (SELECT 1 FROM public.fin_journal_lines jl JOIN public.fin_journal_entries je ON je.id = jl.entry_id
             WHERE je.company_id = _company AND je.journal NOT IN ('bank', 'aankoop', 'verkoop') AND je.source <> 'loonfactuur'
               AND je.entry_date >= b.payroll_period AND je.entry_date <= divers_date
               AND ((jl.credit > 0 AND jl.account ~ '^45[345]') OR (jl.debit > 0 AND jl.account ~ '^(618|62)'))) THEN
    why := array_append(why, 'In deze loonmaand staan al loonboekingen uit een andere bron.');
  END IF;

  IF array_length(why, 1) > 0 THEN
    SELECT jsonb_agg(jsonb_build_object('code', 'databank', 'message', w)) INTO why_json FROM unnest(why) w;
    UPDATE public.payroll_invoice_bookings SET reasons = why_json, updated_at = now() WHERE purchase_invoice_id = _invoice;
    INSERT INTO public.payroll_invoice_booking_events (company_id, purchase_invoice_id, actor, action, detail)
    VALUES (_company, _invoice, auth.uid(), 'controle', jsonb_build_object('redenen', why_json));
    RETURN jsonb_build_object('status', 'te_controleren', 'reasons', why_json);
  END IF;

  e1 := public.fin_post_entry(_company, 'divers', divers_date, format('Lonen %s (sociaal secretariaat)', to_char(b.payroll_period, 'MM/YYYY')),
    b.annex_document_id, 'loonfactuur', _invoice::text || ':divers', _divers);
  e2 := public.fin_post_entry(_company, 'aankoop', p.invoice_date, format('Factuur %s lonen %s', p.supplier_name, to_char(b.payroll_period, 'MM/YYYY')),
    p.invoice_number, 'loonfactuur', _invoice::text, _aankoop);
  UPDATE public.payroll_invoice_bookings SET status = 'geboekt', reasons = '[]'::jsonb, divers_entry_id = e1, aankoop_entry_id = e2,
    posted_by = auth.uid(), posted_at = now(), updated_at = now() WHERE purchase_invoice_id = _invoice;
  INSERT INTO public.payroll_invoice_booking_events (company_id, purchase_invoice_id, actor, action, detail)
  VALUES (_company, _invoice, auth.uid(), 'geboekt', jsonb_build_object('divers', e1, 'aankoop', e2, 'periode', b.payroll_period, 'bijlage', b.annex_sha256));
  RETURN jsonb_build_object('status', 'geboekt', 'replay', false, 'divers', e1, 'aankoop', e2);
END $$;

REVOKE ALL ON FUNCTION public.payroll_booking_vat(text), public.payroll_booking_guard(uuid),
  public.payroll_booking_save_settings(uuid, boolean, text, jsonb), public.payroll_booking_attach_annex(uuid, uuid, text, text, text, date),
  public.payroll_booking_mark_review(uuid, uuid, jsonb), public.payroll_booking_post(uuid, uuid, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_booking_vat(text), public.payroll_booking_save_settings(uuid, boolean, text, jsonb),
  public.payroll_booking_attach_annex(uuid, uuid, text, text, text, date), public.payroll_booking_mark_review(uuid, uuid, jsonb),
  public.payroll_booking_post(uuid, uuid, jsonb, jsonb) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.payroll_booking_guard(uuid) FROM authenticated;
