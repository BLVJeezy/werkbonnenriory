-- Historische herfacturatie: creditnota expliciet koppelen aan de oorspronkelijke geïmporteerde verkoopfactuur,
-- en een reeds geboekte bankontvangst herverdelen zonder nieuwe bankboeking.

ALTER TABLE public.invoices ADD COLUMN credit_for_fin_invoice_id uuid REFERENCES public.fin_invoices(id);
ALTER TABLE public.invoices ADD COLUMN credit_origin_number text;
ALTER TABLE public.invoices ADD COLUMN credit_origin_date date;
CREATE INDEX invoices_credit_for_fin_invoice_idx ON public.invoices(credit_for_fin_invoice_id) WHERE credit_for_fin_invoice_id IS NOT NULL;
COMMENT ON COLUMN public.invoices.credit_for_fin_invoice_id IS 'Oorspronkelijke geïmporteerde verkoopfactuur van deze creditnota; alleen via link_credit_note_origin.';
COMMENT ON COLUMN public.invoices.credit_origin_number IS 'Nummer van de oorspronkelijke factuur zoals gecontroleerd bij het koppelen (voor PDF en UBL).';

-- De koppeling zelf mag alleen naar een eigen geïmporteerde verkoopfactuur wijzen, ook bij rechtstreeks schrijven.
CREATE FUNCTION public.tg_credit_origin_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE f public.fin_invoices;
BEGIN
  IF NEW.credit_for_fin_invoice_id IS NULL THEN
    IF NEW.credit_origin_number IS NOT NULL OR NEW.credit_origin_date IS NOT NULL THEN RAISE EXCEPTION 'Oorspronkelijke factuur ontbreekt'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.kind <> 'creditnota' OR NEW.credit_for IS NOT NULL THEN RAISE EXCEPTION 'Alleen een losse creditnota kan aan een geïmporteerde factuur gekoppeld worden'; END IF;
  SELECT * INTO f FROM public.fin_invoices WHERE id = NEW.credit_for_fin_invoice_id;
  IF NOT FOUND OR f.tenant_id IS DISTINCT FROM NEW.tenant_id OR f.source <> 'simpla' OR f.direction <> 'verkoop' OR f.doc_type <> 'factuur' THEN
    RAISE EXCEPTION 'Oorspronkelijke factuur niet gevonden' USING ERRCODE = '42501';
  END IF;
  IF NEW.credit_origin_number IS DISTINCT FROM f.number OR NEW.credit_origin_date IS DISTINCT FROM f.invoice_date THEN
    RAISE EXCEPTION 'Nummer en datum moeten die van de oorspronkelijke factuur zijn';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ad_credit_origin_guard BEFORE INSERT OR UPDATE OF credit_for_fin_invoice_id, credit_origin_number, credit_origin_date, credit_for, kind ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.tg_credit_origin_guard();

CREATE FUNCTION public.link_credit_note_origin(p_credit uuid, p_fin_invoice uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); t uuid := public.current_tenant_id(); c public.invoices; f public.fin_invoices; f_total numeric;
BEGIN
  IF uid IS NULL OR NOT public.has_role(uid, 'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
  IF t IS NULL THEN RAISE EXCEPTION 'Bedrijf onbekend'; END IF;
  SELECT * INTO c FROM public.invoices WHERE id = p_credit AND tenant_id = t FOR UPDATE;
  IF NOT FOUND OR c.kind <> 'creditnota' THEN RAISE EXCEPTION 'Creditnota niet gevonden'; END IF;
  IF c.credit_for IS NOT NULL THEN RAISE EXCEPTION 'Deze creditnota hoort al bij een factuur uit deze app'; END IF;
  IF c.credit_for_fin_invoice_id IS NOT DISTINCT FROM p_fin_invoice THEN
    RETURN jsonb_build_object('number', c.credit_origin_number, 'date', c.credit_origin_date, 'changed', false);
  END IF;
  IF c.status = 'verzonden' OR c.sent_at IS NOT NULL OR c.pdf_sent_at IS NOT NULL OR c.peppol_sent_at IS NOT NULL OR c.okioki_sent_at IS NOT NULL OR c.post_sent_at IS NOT NULL THEN
    RAISE EXCEPTION 'Deze creditnota is al verzonden; de oorspronkelijke factuur kan niet meer gewijzigd worden';
  END IF;
  IF EXISTS (SELECT 1 FROM public.credit_note_allocations a WHERE a.credit_note_id = c.id AND a.reversed_at IS NULL) THEN
    RAISE EXCEPTION 'Deze creditnota is al verrekend of terugbetaald';
  END IF;
  IF p_fin_invoice IS NULL THEN
    UPDATE public.invoices SET credit_for_fin_invoice_id = NULL, credit_origin_number = NULL, credit_origin_date = NULL WHERE id = c.id;
    INSERT INTO public.fin_audit(user_id, entity, entity_id, action, detail) VALUES (uid, 'creditnota', c.id, 'oorsprong_losgekoppeld', jsonb_build_object('creditnota', c.number, 'vorige', c.credit_origin_number));
    RETURN jsonb_build_object('number', NULL, 'date', NULL, 'changed', true);
  END IF;
  SELECT * INTO f FROM public.fin_invoices WHERE id = p_fin_invoice AND tenant_id = t AND public.owns_company(company_id);
  IF NOT FOUND OR f.source <> 'simpla' OR f.direction <> 'verkoop' OR f.doc_type <> 'factuur' THEN RAISE EXCEPTION 'Oorspronkelijke factuur niet gevonden'; END IF;
  IF coalesce(trim(f.number), '') = '' OR f.invoice_date IS NULL THEN RAISE EXCEPTION 'De oorspronkelijke factuur heeft geen nummer of datum'; END IF;
  IF NOT public.same_invoice_customer(c.customer, jsonb_build_object('name', f.counterparty)) THEN
    RAISE EXCEPTION 'De klant van de creditnota (%) is niet de klant van factuur % (%)', coalesce(c.customer->>'name', '?'), f.number, coalesce(f.counterparty, '?');
  END IF;
  SELECT round(coalesce(sum(ex_vat + vat), 0), 2) INTO f_total FROM public.fin_invoice_lines WHERE invoice_id = f.id;
  IF f_total <= 0 OR round(abs(c.total), 2) > f_total THEN
    RAISE EXCEPTION 'Het creditbedrag (%) is hoger dan factuur % (%)', round(abs(c.total), 2), f.number, f_total;
  END IF;
  UPDATE public.invoices SET credit_for_fin_invoice_id = f.id, credit_origin_number = f.number, credit_origin_date = f.invoice_date WHERE id = c.id;
  INSERT INTO public.fin_audit(user_id, company_id, entity, entity_id, action, detail)
    VALUES (uid, f.company_id, 'creditnota', c.id, 'oorsprong_gekoppeld', jsonb_build_object('creditnota', c.number, 'factuur', f.number, 'datum', f.invoice_date, 'fin_invoice_id', f.id));
  RETURN jsonb_build_object('number', f.number, 'date', f.invoice_date, 'changed', true);
END $$;
REVOKE ALL ON FUNCTION public.link_credit_note_origin(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.link_credit_note_origin(uuid, uuid) TO authenticated, service_role;

ALTER TABLE public.credit_note_allocations DROP CONSTRAINT credit_note_allocations_allocation_type_check;
ALTER TABLE public.credit_note_allocations ADD CONSTRAINT credit_note_allocations_allocation_type_check
  CHECK (allocation_type = ANY (ARRAY['auto_origin'::text, 'manual_offset'::text, 'bank_refund'::text, 'manual_refund'::text, 'historic_rebill'::text]));

CREATE TABLE public.sales_rebills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  bank_tx_id uuid NOT NULL UNIQUE REFERENCES public.fin_bank_tx(id),
  original_fin_invoice_id uuid NOT NULL UNIQUE REFERENCES public.fin_invoices(id),
  credit_note_id uuid NOT NULL UNIQUE REFERENCES public.invoices(id),
  replacement_invoice_id uuid NOT NULL UNIQUE REFERENCES public.invoices(id),
  surplus_invoice_id uuid REFERENCES public.invoices(id),
  credit_allocation_id uuid NOT NULL REFERENCES public.credit_note_allocations(id),
  bank_amount numeric(12,2) NOT NULL CHECK (bank_amount > 0),
  credited_amount numeric(12,2) NOT NULL CHECK (credited_amount > 0),
  replacement_amount numeric(12,2) NOT NULL CHECK (replacement_amount > 0),
  surplus_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK (surplus_amount >= 0),
  source_customer_id uuid NOT NULL REFERENCES public.customers(id),
  target_customer_id uuid NOT NULL REFERENCES public.customers(id),
  customer_switch_confirmed boolean NOT NULL DEFAULT false,
  idempotency_key text NOT NULL UNIQUE,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sales_rebills_amounts CHECK (bank_amount = replacement_amount + surplus_amount),
  CONSTRAINT sales_rebills_surplus CHECK ((surplus_amount > 0) = (surplus_invoice_id IS NOT NULL)),
  CONSTRAINT sales_rebills_distinct CHECK (credit_note_id <> replacement_invoice_id AND surplus_invoice_id IS DISTINCT FROM replacement_invoice_id AND surplus_invoice_id IS DISTINCT FROM credit_note_id)
);
CREATE INDEX sales_rebills_tenant_idx ON public.sales_rebills(tenant_id);
CREATE INDEX sales_rebills_surplus_idx ON public.sales_rebills(surplus_invoice_id) WHERE surplus_invoice_id IS NOT NULL;
CREATE INDEX sales_rebills_company_idx ON public.sales_rebills(company_id);
CREATE INDEX sales_rebills_source_customer_idx ON public.sales_rebills(source_customer_id);
CREATE INDEX sales_rebills_target_customer_idx ON public.sales_rebills(target_customer_id);
CREATE INDEX sales_rebills_allocation_idx ON public.sales_rebills(credit_allocation_id);
GRANT SELECT ON public.sales_rebills TO authenticated;
GRANT ALL ON public.sales_rebills TO service_role;
ALTER TABLE public.sales_rebills ENABLE ROW LEVEL SECURITY;
CREATE POLICY admin_read ON public.sales_rebills FOR SELECT TO authenticated USING ((select public.has_role((select auth.uid()), 'admin')));
CREATE POLICY tenant_isolation ON public.sales_rebills AS RESTRICTIVE FOR ALL TO authenticated USING (tenant_id = (select public.current_tenant_id())) WITH CHECK (tenant_id = (select public.current_tenant_id()));
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.sales_rebills FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id();
CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON public.sales_rebills FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('fin_bank_tx', 'bank_tx_id');
CREATE TRIGGER ac_same_tenant_original BEFORE INSERT OR UPDATE ON public.sales_rebills FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('fin_invoices', 'original_fin_invoice_id');
CREATE TRIGGER ad_same_tenant_credit BEFORE INSERT OR UPDATE ON public.sales_rebills FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('invoices', 'credit_note_id');
CREATE TRIGGER ae_same_tenant_replacement BEFORE INSERT OR UPDATE ON public.sales_rebills FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('invoices', 'replacement_invoice_id');
CREATE TRIGGER af_same_tenant_surplus BEFORE INSERT OR UPDATE ON public.sales_rebills FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('invoices', 'surplus_invoice_id');
CREATE TRIGGER ag_same_tenant_source BEFORE INSERT OR UPDATE ON public.sales_rebills FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('customers', 'source_customer_id');
CREATE TRIGGER ah_same_tenant_target BEFORE INSERT OR UPDATE ON public.sales_rebills FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('customers', 'target_customer_id');
CREATE TRIGGER a1_tenant_write_guard BEFORE UPDATE OR DELETE ON public.sales_rebills FOR EACH ROW EXECUTE FUNCTION public.tg_tenant_write_guard();

-- Een ontvangst die herverdeeld is, mag niet meer losgekoppeld, gewijzigd of gewist worden.
CREATE FUNCTION public.tg_rebill_bank_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.sales_rebills r WHERE r.bank_tx_id = OLD.id)
     AND (TG_OP = 'DELETE' OR NEW.entry_id IS DISTINCT FROM OLD.entry_id OR NEW.matched_invoice_id IS DISTINCT FROM OLD.matched_invoice_id OR NEW.amount IS DISTINCT FROM OLD.amount OR NEW.company_id IS DISTINCT FROM OLD.company_id) THEN
    RAISE EXCEPTION 'Deze ontvangst is gebruikt voor een historische herfacturatie en kan niet losgekoppeld of gewijzigd worden';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER a3_rebill_bank_guard BEFORE UPDATE OR DELETE ON public.fin_bank_tx FOR EACH ROW EXECUTE FUNCTION public.tg_rebill_bank_guard();

-- Nummer, datum, btw en bedragen van de betrokken documenten liggen vast; de toegewezen betaling kan niet zakken.
CREATE FUNCTION public.tg_rebill_invoice_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.sales_rebills;
BEGIN
  SELECT * INTO r FROM public.sales_rebills WHERE credit_note_id = OLD.id OR replacement_invoice_id = OLD.id LIMIT 1;
  IF FOUND THEN
    IF NEW.number IS DISTINCT FROM OLD.number OR NEW.issue_date IS DISTINCT FROM OLD.issue_date OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.net IS DISTINCT FROM OLD.net
       OR NEW.vat IS DISTINCT FROM OLD.vat OR NEW.total IS DISTINCT FROM OLD.total OR NEW.vat_rate IS DISTINCT FROM OLD.vat_rate OR NEW.lines IS DISTINCT FROM OLD.lines
       OR NEW.paid_amount IS DISTINCT FROM OLD.paid_amount OR NEW.credit_for_fin_invoice_id IS DISTINCT FROM OLD.credit_for_fin_invoice_id THEN
      RAISE EXCEPTION 'Document % hoort bij een historische herfacturatie: nummer, datum, btw, bedragen en betaling liggen vast', OLD.number;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.paid_amount IS DISTINCT FROM OLD.paid_amount OR NEW.total IS DISTINCT FROM OLD.total THEN
    IF round(NEW.paid_amount, 2) < coalesce((SELECT sum(s.surplus_amount) FROM public.sales_rebills s WHERE s.surplus_invoice_id = OLD.id), 0)
       OR round(NEW.total, 2) < coalesce((SELECT sum(s.surplus_amount) FROM public.sales_rebills s WHERE s.surplus_invoice_id = OLD.id), 0) THEN
      RAISE EXCEPTION 'Op factuur % is een deel van een eerdere ontvangst afgeboekt; dat bedrag kan niet verwijderd worden', OLD.number;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER a4_rebill_invoice_guard BEFORE UPDATE OF number, issue_date, kind, net, vat, total, vat_rate, lines, paid_amount, credit_for_fin_invoice_id ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.tg_rebill_invoice_guard();

CREATE FUNCTION public.historic_rebill(
  p_original uuid, p_credit uuid, p_replacement uuid, p_bank_tx uuid, p_surplus_invoice uuid, p_surplus_amount numeric,
  p_source_customer uuid, p_target_customer uuid, p_confirm_switch boolean, p_idempotency_key text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid uuid := auth.uid(); t uuid := public.current_tenant_id();
  tx public.fin_bank_tx; f public.fin_invoices; c public.invoices; n public.invoices; s public.invoices; ex public.sales_rebills;
  src public.customers; tgt public.customers;
  f_total numeric; bank numeric; credited numeric; repl numeric; surplus numeric; s_open numeric; s_paid numeric;
  key_value text; k text := nullif(trim(coalesce(p_idempotency_key, '')), ''); alloc uuid; rebill uuid; switch boolean; paid_on timestamptz;
BEGIN
  IF uid IS NULL OR NOT public.has_role(uid, 'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
  IF t IS NULL THEN RAISE EXCEPTION 'Bedrijf onbekend'; END IF;
  IF k IS NULL THEN RAISE EXCEPTION 'Controlesleutel ontbreekt'; END IF;
  IF p_original IS NULL OR p_credit IS NULL OR p_replacement IS NULL OR p_bank_tx IS NULL OR p_source_customer IS NULL OR p_target_customer IS NULL THEN
    RAISE EXCEPTION 'Kies de oorspronkelijke factuur, de creditnota, de vervangfactuur, de ontvangst en beide klantfiches';
  END IF;
  IF p_credit = p_replacement OR p_surplus_invoice IN (p_credit, p_replacement) THEN RAISE EXCEPTION 'Kies drie verschillende documenten'; END IF;
  surplus := round(coalesce(p_surplus_amount, 0), 2);
  IF p_surplus_amount IS DISTINCT FROM surplus OR surplus < 0 THEN RAISE EXCEPTION 'Vul een bedrag met maximaal twee decimalen in'; END IF;

  -- De bankverrichting is het slot: twee gelijktijdige pogingen wachten hier op elkaar.
  SELECT * INTO tx FROM public.fin_bank_tx WHERE id = p_bank_tx AND tenant_id = t AND public.owns_company(company_id) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Bankverrichting niet gevonden'; END IF;

  SELECT * INTO ex FROM public.sales_rebills WHERE bank_tx_id = tx.id OR idempotency_key = k OR original_fin_invoice_id = p_original OR credit_note_id = p_credit OR replacement_invoice_id = p_replacement LIMIT 1;
  IF FOUND THEN
    IF ex.tenant_id = t AND ex.bank_tx_id = tx.id AND ex.original_fin_invoice_id = p_original AND ex.credit_note_id = p_credit AND ex.replacement_invoice_id = p_replacement
       AND ex.surplus_invoice_id IS NOT DISTINCT FROM p_surplus_invoice AND ex.surplus_amount = surplus
       AND ex.source_customer_id = p_source_customer AND ex.target_customer_id = p_target_customer THEN
      RETURN jsonb_build_object('id', ex.id, 'repeated', true, 'bankAmount', ex.bank_amount, 'credited', ex.credited_amount, 'replacementPaid', ex.replacement_amount, 'surplus', ex.surplus_amount);
    END IF;
    RAISE EXCEPTION 'Deze ontvangst of een van deze documenten is al gebruikt in een andere historische herfacturatie';
  END IF;

  IF tx.amount <= 0 THEN RAISE EXCEPTION 'Kies een ontvangst, geen uitgave'; END IF;
  IF tx.entry_id IS NULL THEN RAISE EXCEPTION 'Deze ontvangst is nog niet geboekt in de boekhouding'; END IF;
  IF tx.matched_purchase_invoice_id IS NOT NULL OR tx.matched_invoice_id IS DISTINCT FROM p_original THEN RAISE EXCEPTION 'Deze ontvangst is niet aan de oorspronkelijke factuur gekoppeld'; END IF;
  IF EXISTS (SELECT 1 FROM public.fin_bank_allocations a WHERE a.transaction_id = tx.id) THEN RAISE EXCEPTION 'Deze ontvangst is al over andere facturen verdeeld'; END IF;
  IF EXISTS (SELECT 1 FROM public.credit_note_allocations a WHERE a.bank_tx_id = tx.id AND a.reversed_at IS NULL) THEN RAISE EXCEPTION 'Deze ontvangst is al gebruikt voor een creditnota'; END IF;
  bank := round(tx.amount, 2);
  IF bank <> tx.amount THEN RAISE EXCEPTION 'Het bankbedrag is niet op de cent bepaald'; END IF;
  -- De bestaande boeking moet exact Dr bank / Cr klanten zijn voor het volledige bedrag.
  IF (SELECT round(coalesce(sum(debit), 0), 2) FROM public.fin_journal_lines WHERE entry_id = tx.entry_id AND company_id = tx.company_id AND account = tx.bank_account) <> bank
     OR (SELECT round(coalesce(sum(credit), 0), 2) FROM public.fin_journal_lines WHERE entry_id = tx.entry_id AND company_id = tx.company_id AND account LIKE '400%') <> bank
     OR (SELECT round(coalesce(sum(debit), 0) - coalesce(sum(credit), 0), 2) FROM public.fin_journal_lines WHERE entry_id = tx.entry_id) <> 0
     OR (SELECT round(coalesce(sum(debit), 0), 2) FROM public.fin_journal_lines WHERE entry_id = tx.entry_id) <> bank THEN
    RAISE EXCEPTION 'De bestaande bankboeking is niet exact bank tegen klanten voor het volledige bedrag';
  END IF;
  key_value := CASE WHEN tx.dedupe_key LIKE 'ponto:%' THEN substr(tx.dedupe_key, 7) ELSE 'finance:' || tx.id::text END;
  IF EXISTS (SELECT 1 FROM public.ponto_reconciliations r WHERE r.transaction_key = key_value AND (r.invoice_id IS NOT NULL OR r.purchase_invoice_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'Deze ontvangst is al aan een andere factuur toegewezen';
  END IF;
  IF EXISTS (SELECT 1 FROM public.fin_invoices o WHERE o.company_id = tx.company_id AND o.id <> p_original AND o.bank_ref IN (key_value, tx.id::text)) THEN
    RAISE EXCEPTION 'Deze ontvangst betaalde ook een andere factuur';
  END IF;

  SELECT * INTO f FROM public.fin_invoices WHERE id = p_original AND tenant_id = t AND company_id = tx.company_id FOR UPDATE;
  IF NOT FOUND OR f.source <> 'simpla' OR f.direction <> 'verkoop' OR f.doc_type <> 'factuur' THEN RAISE EXCEPTION 'Oorspronkelijke geïmporteerde verkoopfactuur niet gevonden'; END IF;
  SELECT round(coalesce(sum(ex_vat + vat), 0), 2) INTO f_total FROM public.fin_invoice_lines WHERE invoice_id = f.id;
  IF f_total <= 0 THEN RAISE EXCEPTION 'De oorspronkelijke factuur heeft geen bedrag'; END IF;
  IF f.status <> 'betaald' OR round(coalesce(f.paid_amount, 0), 2) <> f_total THEN RAISE EXCEPTION 'De oorspronkelijke factuur % staat niet volledig betaald door deze ontvangst', f.number; END IF;
  IF bank < f_total THEN RAISE EXCEPTION 'De ontvangst (%) is lager dan de oorspronkelijke factuur (%)', bank, f_total; END IF;
  IF EXISTS (SELECT 1 FROM public.credit_note_allocations a WHERE a.fin_invoice_id = f.id AND a.reversed_at IS NULL) THEN RAISE EXCEPTION 'Op de oorspronkelijke factuur is al een creditnota verrekend'; END IF;

  PERFORM 1 FROM public.invoices WHERE id IN (p_credit, p_replacement, p_surplus_invoice) AND tenant_id = t ORDER BY id FOR UPDATE;
  SELECT * INTO c FROM public.invoices WHERE id = p_credit AND tenant_id = t;
  IF NOT FOUND OR c.kind <> 'creditnota' THEN RAISE EXCEPTION 'Creditnota niet gevonden'; END IF;
  SELECT * INTO n FROM public.invoices WHERE id = p_replacement AND tenant_id = t;
  IF NOT FOUND OR n.kind <> 'factuur' THEN RAISE EXCEPTION 'Vervangfactuur niet gevonden'; END IF;

  IF c.credit_for_fin_invoice_id IS DISTINCT FROM f.id THEN RAISE EXCEPTION 'Koppel de creditnota eerst uitdrukkelijk aan de oorspronkelijke factuur %', f.number; END IF;
  IF c.status = 'verzonden' OR c.sent_at IS NOT NULL OR c.pdf_sent_at IS NOT NULL OR c.peppol_sent_at IS NOT NULL THEN RAISE EXCEPTION 'De creditnota is al verzonden'; END IF;
  IF round(c.paid_amount, 2) <> 0 OR EXISTS (SELECT 1 FROM public.credit_note_allocations a WHERE a.credit_note_id = c.id AND a.reversed_at IS NULL) THEN RAISE EXCEPTION 'De creditnota is al verrekend of terugbetaald'; END IF;
  credited := round(abs(c.total), 2);
  IF credited <> f_total THEN RAISE EXCEPTION 'De creditnota (%) crediteert de oorspronkelijke factuur (%) niet volledig', credited, f_total; END IF;

  IF n.status = 'verzonden' OR n.sent_at IS NOT NULL OR n.pdf_sent_at IS NOT NULL OR n.peppol_sent_at IS NOT NULL THEN RAISE EXCEPTION 'De vervangfactuur is al verzonden'; END IF;
  repl := round(n.total, 2);
  IF repl <= 0 OR repl <> n.total THEN RAISE EXCEPTION 'De vervangfactuur heeft geen geldig bedrag'; END IF;
  IF round(n.paid_amount, 2) <> 0 OR EXISTS (SELECT 1 FROM public.ponto_reconciliations r WHERE r.invoice_id = n.id)
     OR EXISTS (SELECT 1 FROM public.credit_note_allocations a WHERE a.invoice_id = n.id AND a.reversed_at IS NULL) THEN
    RAISE EXCEPTION 'Op de vervangfactuur staat al een betaling of verrekening';
  END IF;
  IF bank < repl THEN RAISE EXCEPTION 'De ontvangst (%) dekt de vervangfactuur (%) niet', bank, repl; END IF;
  IF surplus <> round(bank - repl, 2) THEN RAISE EXCEPTION 'Bedragen sluiten niet aan: ontvangst % - vervangfactuur % = %, niet %', bank, repl, round(bank - repl, 2), surplus; END IF;

  IF surplus > 0 THEN
    IF p_surplus_invoice IS NULL THEN RAISE EXCEPTION 'Kies de openstaande factuur waarop het saldo van % wordt afgeboekt', surplus; END IF;
    SELECT * INTO s FROM public.invoices WHERE id = p_surplus_invoice AND tenant_id = t;
    IF NOT FOUND OR s.kind <> 'factuur' THEN RAISE EXCEPTION 'Factuur voor het saldo niet gevonden'; END IF;
    IF NOT public.same_invoice_customer(n.customer, s.customer) THEN RAISE EXCEPTION 'Het saldo kan alleen naar een factuur van dezelfde klant als de vervangfactuur'; END IF;
    s_open := round(s.total - s.paid_amount, 2);
    IF surplus > s_open THEN RAISE EXCEPTION 'Het saldo (%) is hoger dan het openstaande bedrag van factuur % (%)', surplus, s.number, s_open; END IF;
  ELSIF p_surplus_invoice IS NOT NULL THEN
    RAISE EXCEPTION 'Er is geen saldo om op een andere factuur af te boeken';
  END IF;

  -- Beide klantfiches moeten bestaan in dit bedrijf en bij de documenten horen.
  SELECT * INTO src FROM public.customers WHERE id = p_source_customer AND tenant_id = t;
  IF NOT FOUND OR NOT public.same_invoice_customer(jsonb_build_object('name', src.name), jsonb_build_object('name', f.counterparty))
     OR NOT public.same_invoice_customer(jsonb_build_object('name', src.name, 'vatNumber', src.vat_number), c.customer) THEN
    RAISE EXCEPTION 'De klantfiche van de oorspronkelijke factuur past niet bij factuur % en de creditnota', f.number;
  END IF;
  SELECT * INTO tgt FROM public.customers WHERE id = p_target_customer AND tenant_id = t;
  IF NOT FOUND OR NOT public.same_invoice_customer(jsonb_build_object('name', tgt.name, 'vatNumber', tgt.vat_number), n.customer) THEN
    RAISE EXCEPTION 'De klantfiche van de vervangfactuur past niet bij factuur %', n.number;
  END IF;
  switch := src.id <> tgt.id OR NOT public.same_invoice_customer(c.customer, n.customer);
  IF switch AND p_confirm_switch IS NOT TRUE THEN
    RAISE EXCEPTION 'Bevestig uitdrukkelijk dat de ontvangst van % naar % verhuist', src.name, tgt.name;
  END IF;

  paid_on := tx.tx_date::timestamp AT TIME ZONE 'Europe/Brussels';

  -- 1. Creditnota verrekend met de oorspronkelijke factuur (die betaald blijft, nu door de creditnota).
  UPDATE public.invoices SET paid_amount = -credited, paid_at = paid_on WHERE id = c.id;
  UPDATE public.fin_invoices SET paid_amount = credited, status = 'betaald', paid_at = coalesce(paid_at, tx.tx_date), original_invoice_id = coalesce(original_invoice_id, f.id)
    WHERE tenant_id = t AND source = 'werkbonnen' AND source_ref = 'wb-' || c.id::text;
  INSERT INTO public.credit_note_allocations(credit_note_id, fin_invoice_id, allocation_type, amount, allocated_date, bank_tx_id, idempotency_key, note, created_by)
    VALUES (c.id, f.id, 'historic_rebill', credited, tx.tx_date, tx.id, 'rebill:' || k, 'Verrekend met oorspronkelijke factuur ' || f.number || ' (historische herfacturatie)', uid)
    RETURNING id INTO alloc;

  -- 2. De vrijgekomen ontvangst betaalt de vervangfactuur.
  UPDATE public.invoices SET paid_amount = repl, paid_at = paid_on WHERE id = n.id;
  UPDATE public.fin_invoices SET paid_amount = repl, status = 'betaald', paid_at = tx.tx_date, bank_ref = key_value
    WHERE tenant_id = t AND source = 'werkbonnen' AND source_ref = 'wb-' || n.id::text;

  -- 3. Het saldo gaat naar de gekozen openstaande factuur van dezelfde klant.
  IF surplus > 0 THEN
    s_paid := round(s.paid_amount + surplus, 2);
    UPDATE public.invoices SET paid_amount = s_paid, paid_at = CASE WHEN s_paid >= round(s.total, 2) THEN paid_on ELSE paid_at END WHERE id = s.id;
    UPDATE public.fin_invoices SET paid_amount = s_paid, status = CASE WHEN s_paid >= round(s.total, 2) THEN 'betaald' ELSE 'open' END,
      paid_at = CASE WHEN s_paid >= round(s.total, 2) THEN tx.tx_date ELSE NULL END
      WHERE tenant_id = t AND source = 'werkbonnen' AND source_ref = 'wb-' || s.id::text;
  END IF;

  INSERT INTO public.sales_rebills(tenant_id, company_id, bank_tx_id, original_fin_invoice_id, credit_note_id, replacement_invoice_id, surplus_invoice_id, credit_allocation_id,
      bank_amount, credited_amount, replacement_amount, surplus_amount, source_customer_id, target_customer_id, customer_switch_confirmed, idempotency_key, created_by)
    VALUES (t, tx.company_id, tx.id, f.id, c.id, n.id, CASE WHEN surplus > 0 THEN s.id END, alloc, bank, credited, repl, surplus, src.id, tgt.id, switch, k, uid)
    RETURNING id INTO rebill;

  -- Geen journaalpost: de ontvangst blijft dezelfde boeking Dr bank / Cr klanten; alleen de toewijzing binnen klanten verandert.
  INSERT INTO public.fin_audit(user_id, company_id, entity, entity_id, action, detail)
    VALUES (uid, tx.company_id, 'historische_herfacturatie', rebill, 'herverdeeld', jsonb_build_object(
      'bankverrichting', tx.id, 'boeking', tx.entry_id, 'bankbedrag', bank,
      'oorspronkelijke_factuur', f.number, 'oorspronkelijk_bedrag', f_total,
      'creditnota', c.number, 'gecrediteerd', credited,
      'vervangfactuur', n.number, 'vervangfactuur_betaald', repl,
      'saldo_factuur', CASE WHEN surplus > 0 THEN s.number END, 'saldo', surplus, 'saldo_factuur_betaald_voor', CASE WHEN surplus > 0 THEN s.paid_amount END,
      'klant_van', src.name, 'klant_naar', tgt.name, 'klantwissel_bevestigd', switch));

  RETURN jsonb_build_object('id', rebill, 'repeated', false, 'bankAmount', bank, 'credited', credited, 'replacementPaid', repl, 'surplus', surplus,
    'surplusOpen', CASE WHEN surplus > 0 THEN round(s.total - s_paid, 2) END);
END $$;
REVOKE ALL ON FUNCTION public.historic_rebill(uuid, uuid, uuid, uuid, uuid, numeric, uuid, uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.historic_rebill(uuid, uuid, uuid, uuid, uuid, numeric, uuid, uuid, boolean, text) TO authenticated, service_role;
