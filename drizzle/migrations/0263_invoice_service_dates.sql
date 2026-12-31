-- Prestatiedatum los van de factuurdatum. Bestaande documenten houden NULL: hun prestatiedatum is niet bewezen vastgelegd.
ALTER TABLE public.invoices
  ADD COLUMN service_start date,
  ADD COLUMN service_end date,
  ADD COLUMN service_dates jsonb,
  ADD CONSTRAINT invoices_service_period CHECK (
    (service_start IS NULL) = (service_end IS NULL)
    AND (service_start IS NULL OR service_start <= service_end)
    AND (service_dates IS NULL OR (service_start IS NOT NULL AND jsonb_typeof(service_dates) = 'array')));
COMMENT ON COLUMN public.invoices.service_start IS 'Eerste werkelijke prestatiedag (BT-72/BT-73). Staat los van issue_date; NULL = niet vastgelegd.';
COMMENT ON COLUMN public.invoices.service_end IS 'Laatste werkelijke prestatiedag (BT-72/BT-74).';
COMMENT ON COLUMN public.invoices.service_dates IS 'Per werkbon op deze factuur: [{workOrderId, number, start, end}].';

-- Eén bron voor "vandaag" bij facturatie: de kalenderdag in Brussel, nooit UTC en nooit het toestel.
CREATE FUNCTION public.brussels_today() RETURNS date LANGUAGE sql STABLE SET search_path = public
AS $$ SELECT (now() AT TIME ZONE 'Europe/Brussels')::date $$;
REVOKE ALL ON FUNCTION public.brussels_today() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brussels_today() TO authenticated, service_role;

-- Volgend documentnummer. Bevat de nummering een jaartal dat ouder is dan de factuurdatum, dan begint de reeks van het nieuwe jaar.
CREATE FUNCTION public.take_invoice_number(p_tenant uuid, p_issue date) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n integer; p text; y text := to_char(p_issue, 'YYYY'); old text;
BEGIN
  SELECT next_invoice_number, coalesce(invoice_prefix, '') INTO n, p FROM public.settings WHERE tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Geen instellingen voor dit bedrijf'; END IF;
  old := substring(p from '(?:^|[^0-9])(20[0-9]{2})(?:[^0-9]|$)');
  IF old IS NOT NULL THEN
    IF old < y THEN p := replace(p, old, y); n := 1; END IF;
  ELSIF p !~ '[0-9]$' AND n::text ~ '^20[0-9]{2}[0-9]{1,6}$' AND left(n::text, 4) < y THEN
    n := (y || lpad('1', length(n::text) - 4, '0'))::integer;
  END IF;
  UPDATE public.settings SET next_invoice_number = n + 1, invoice_prefix = p WHERE tenant_id = p_tenant;
  RETURN p || n::text;
END $$;
REVOKE ALL ON FUNCTION public.take_invoice_number(uuid, date) FROM PUBLIC, anon, authenticated;

-- Werkelijke uitvoering van een werkbon: gewerkte uren, anders aftekening; bij een automatisch afgesloten onderaannemer de opdrachtdag.
-- Zelfde regel als proposedService (src/lib/service-date.ts).
CREATE FUNCTION public.work_order_service_days(p_work_order uuid) RETURNS TABLE(day_from date, day_to date)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT coalesce(t.s, d.day), coalesce(t.e, d.day)
  FROM public.work_orders w
  LEFT JOIN LATERAL (
    SELECT min((x.started_at AT TIME ZONE 'Europe/Brussels')::date) AS s,
           max(((x.ended_at - interval '1 millisecond') AT TIME ZONE 'Europe/Brussels')::date) AS e
    FROM public.time_entries x WHERE x.work_order_id = w.id AND x.ended_at > x.started_at) t ON true
  CROSS JOIN LATERAL (
    SELECT CASE WHEN w.subcontract_auto AND w.scheduled_date <= public.brussels_today() THEN w.scheduled_date
                ELSE coalesce((w.signed_at AT TIME ZONE 'Europe/Brussels')::date, CASE WHEN w.scheduled_date <= public.brussels_today() THEN w.scheduled_date END) END AS day) d
  WHERE w.id = p_work_order AND coalesce(t.e, d.day) <= public.brussels_today();
$$;
REVOKE ALL ON FUNCTION public.work_order_service_days(uuid) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.tg_invoice_dates_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE changed boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN changed := NEW.service_start IS NOT NULL OR NEW.service_end IS NOT NULL;
  ELSE changed := (NEW.service_start, NEW.service_end, NEW.service_dates) IS DISTINCT FROM (OLD.service_start, OLD.service_end, OLD.service_dates); END IF;
  IF changed THEN
    IF NEW.service_start > NEW.service_end THEN RAISE EXCEPTION 'De prestatieperiode eindigt vóór ze begint'; END IF;
    IF NEW.service_end > public.brussels_today() THEN RAISE EXCEPTION 'De prestatiedatum mag niet in de toekomst liggen'; END IF;
    IF NEW.service_start < DATE '2000-01-01' THEN RAISE EXCEPTION 'Ongeldige prestatiedatum'; END IF;
    IF TG_OP = 'UPDATE' AND (OLD.status = 'verzonden' OR coalesce(OLD.sent_at, OLD.pdf_sent_at, OLD.okioki_sent_at, OLD.peppol_sent_at, OLD.post_sent_at) IS NOT NULL) THEN
      RAISE EXCEPTION 'De prestatiedatum van een uitgereikt document kan niet meer wijzigen';
    END IF;
  END IF;
  -- Rechtstreeks vanuit de app kan niemand een factuurdatum kiezen of verschuiven; imports en databasefuncties hebben hun eigen controle.
  IF current_user = 'authenticated' THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.issue_date IS DISTINCT FROM public.brussels_today() THEN RAISE EXCEPTION 'De factuurdatum is altijd de werkelijke datum van vandaag'; END IF;
    ELSIF NEW.issue_date IS DISTINCT FROM OLD.issue_date THEN RAISE EXCEPTION 'De factuurdatum kan niet gewijzigd worden';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ae_invoice_dates_guard BEFORE INSERT OR UPDATE OF issue_date, service_start, service_end, service_dates ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.tg_invoice_dates_guard();

-- Nieuwe facturen: nummer, factuurdatum, vervaldag, alle werkbonnen en prestatiedata in één transactie.
CREATE FUNCTION public.create_service_invoice(p_work_order_ids uuid[], p_payment_days integer, p_customer jsonb, p_lines jsonb, p_vat_rate numeric, p_net numeric, p_vat numeric, p_total numeric, p_paid_amount numeric, p_contract_reference text DEFAULT NULL, p_note text DEFAULT NULL, p_service jsonb DEFAULT NULL)
RETURNS public.invoices LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid := public.default_tenant_id(); issue date := public.brussels_today(); ids uuid[] := coalesce(p_work_order_ids, '{}'::uuid[]);
  svc jsonb := CASE WHEN jsonb_typeof(p_service) = 'array' THEN p_service ELSE '[]'::jsonb END;
  item jsonb; wid uuid; wnum integer; a date; b date; s_from date; s_to date; days jsonb := '[]'::jsonb; num text; r public.invoices;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
  IF p_payment_days IS NULL OR p_payment_days NOT BETWEEN 0 AND 365 THEN RAISE EXCEPTION 'Ongeldige betalingstermijn'; END IF;
  IF (SELECT count(DISTINCT x) FROM unnest(ids) x) <> cardinality(ids) THEN RAISE EXCEPTION 'Dezelfde werkbon staat dubbel in de aanvraag'; END IF;
  IF (SELECT count(*) FROM public.work_orders w WHERE w.id = ANY(ids) AND w.tenant_id = t) <> cardinality(ids) THEN
    RAISE EXCEPTION 'Werkbon niet gevonden' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(svc) e WHERE coalesce(e->>'start', '') !~ '^\d{4}-\d{2}-\d{2}$' OR coalesce(e->>'end', '') !~ '^\d{4}-\d{2}-\d{2}$') THEN
    RAISE EXCEPTION 'Ongeldige prestatiedatum';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(svc) e WHERE cardinality(ids) > 0 AND NOT coalesce((e->>'workOrderId')::uuid = ANY(ids), false)) THEN
    RAISE EXCEPTION 'Prestatiedatum hoort niet bij een gekozen werkbon';
  END IF;
  -- Vergrendelt de nummering van dit bedrijf; een gelijktijdige tweede aanvraag ziet daarna de eerste factuur.
  num := public.take_invoice_number(t, issue);
  IF EXISTS (SELECT 1 FROM public.invoices i WHERE i.tenant_id = t AND i.kind = 'factuur' AND (i.work_order_id = ANY(ids) OR i.extra_work_order_ids && ids)) THEN
    RAISE EXCEPTION 'Deze werkbon is al gefactureerd' USING ERRCODE = '23505';
  END IF;
  IF cardinality(ids) = 0 THEN
    IF jsonb_array_length(svc) > 1 THEN RAISE EXCEPTION 'Een losse factuur heeft één prestatiedatum of periode'; END IF;
    s_from := (svc->0->>'start')::date; s_to := (svc->0->>'end')::date; days := NULL;
  ELSE
    FOREACH wid IN ARRAY ids LOOP
      SELECT number INTO wnum FROM public.work_orders WHERE id = wid;
      SELECT e INTO item FROM jsonb_array_elements(svc) e WHERE (e->>'workOrderId')::uuid = wid LIMIT 1;
      IF item IS NOT NULL THEN a := (item->>'start')::date; b := (item->>'end')::date;
      ELSE SELECT day_from, day_to INTO a, b FROM public.work_order_service_days(wid); END IF;
      IF a IS NULL OR b IS NULL THEN RAISE EXCEPTION 'Kies de prestatiedatum van werkbon %', coalesce(wnum::text, 'zonder nummer'); END IF;
      IF a > b THEN RAISE EXCEPTION 'De prestatieperiode eindigt vóór ze begint'; END IF;
      s_from := least(s_from, a); s_to := greatest(s_to, b);
      days := days || jsonb_build_object('workOrderId', wid, 'number', wnum, 'start', a, 'end', b);
    END LOOP;
  END IF;
  INSERT INTO public.invoices(tenant_id, number, work_order_id, extra_work_order_ids, issue_date, due_date, customer, lines, vat_rate, net, vat, total, paid_amount, kind, contract_reference, note, service_start, service_end, service_dates)
  VALUES (t, num, ids[1], coalesce(ids[2:], '{}'::uuid[]), issue, issue + p_payment_days, p_customer, p_lines, p_vat_rate, p_net, p_vat, p_total, p_paid_amount, 'factuur', p_contract_reference, nullif(btrim(p_note), ''), s_from, s_to, days)
  RETURNING * INTO r;
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.create_service_invoice(uuid[], integer, jsonb, jsonb, numeric, numeric, numeric, numeric, numeric, text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_service_invoice(uuid[], integer, jsonb, jsonb, numeric, numeric, numeric, numeric, numeric, text, text, jsonb) TO authenticated;

-- Bestaande weg (creditnota's, bestelbonnen, de al gepubliceerde app): zelfde handtekening; de datum van de aanvraag telt alleen nog voor het aantal dagen tot de vervaldag.
CREATE OR REPLACE FUNCTION public.create_numbered_invoice(p_work_order_id uuid, p_issue_date date, p_due_date date, p_customer jsonb, p_lines jsonb, p_vat_rate numeric, p_net numeric, p_vat numeric, p_total numeric, p_paid_amount numeric, p_kind text DEFAULT 'factuur'::text, p_credit_for uuid DEFAULT NULL::uuid, p_contract_reference text DEFAULT NULL::text)
RETURNS public.invoices LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE num text; r public.invoices; t uuid := public.default_tenant_id(); issue date := public.brussels_today();
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_work_order_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.work_orders w WHERE w.id = p_work_order_id AND w.tenant_id = t) THEN
    RAISE EXCEPTION 'Werkbon niet gevonden' USING ERRCODE = '42501';
  END IF;
  IF p_credit_for IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = p_credit_for AND i.tenant_id = t) THEN
    RAISE EXCEPTION 'Factuur niet gevonden' USING ERRCODE = '42501';
  END IF;
  num := public.take_invoice_number(t, issue);
  INSERT INTO public.invoices(tenant_id, number, work_order_id, issue_date, due_date, customer, lines, vat_rate, net, vat, total, paid_amount, kind, credit_for, contract_reference)
  VALUES (t, num, p_work_order_id, issue, issue + greatest(0, coalesce(p_due_date - p_issue_date, 0)), p_customer, p_lines, p_vat_rate, p_net, p_vat, p_total, p_paid_amount, p_kind, p_credit_for, p_contract_reference)
  RETURNING * INTO r;
  RETURN r;
END $$;

-- Contractbeurt: zelfde werking, met de werkelijke uitvoeringsdag en het nummer van het juiste jaar.
CREATE OR REPLACE FUNCTION public.create_contract_completion_invoice(p_work_order uuid, p_customer jsonb, p_lines jsonb, p_net numeric, p_vat numeric, p_total numeric, p_vat_rate numeric, p_reference text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE q public.contract_billing_queue; result uuid; issue date := public.brussels_today(); num text; days integer; t uuid; wnum integer; a date; b date;
BEGIN
  SELECT * INTO q FROM public.contract_billing_queue WHERE work_order_id = p_work_order FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No queued completion'; END IF;
  SELECT id INTO result FROM public.invoices WHERE work_order_id = p_work_order AND contract_id IS NOT NULL AND kind = 'factuur';
  IF result IS NULL THEN
    SELECT tenant_id, number INTO t, wnum FROM public.work_orders WHERE id = p_work_order;
    num := public.take_invoice_number(t, issue);
    SELECT payment_days INTO days FROM public.settings WHERE tenant_id = t;
    SELECT day_from, day_to INTO a, b FROM public.work_order_service_days(p_work_order);
    INSERT INTO public.invoices(tenant_id, number, work_order_id, contract_id, contract_reference, issue_date, due_date, customer, lines, vat_rate, net, vat, total, paid_amount, service_start, service_end, service_dates)
    VALUES (t, num, p_work_order, q.contract_id, p_reference, issue, issue + days, p_customer, p_lines, p_vat_rate, p_net, p_vat, p_total, 0, a, b,
      CASE WHEN a IS NOT NULL THEN jsonb_build_array(jsonb_build_object('workOrderId', p_work_order, 'number', wnum, 'start', a, 'end', b)) END)
    RETURNING id INTO result;
  END IF;
  UPDATE public.contract_billing_queue SET invoice_id = result, status = 'created', updated_at = now() WHERE work_order_id = p_work_order;
  RETURN result;
END $$;
