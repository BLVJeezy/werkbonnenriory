-- Historische herfacturatie: ook een reeds geboekte ontvangst zonder factuurkoppeling (oude factuur nog open).
-- Geen nieuwe bankboeking, geen tijdelijk "betaald" zetten van de oude factuur: die wordt gesloten door de creditnota.

ALTER TABLE public.sales_rebills ADD COLUMN receipt_mode text NOT NULL DEFAULT 'gekoppeld';
ALTER TABLE public.sales_rebills ADD COLUMN evidence_reference text;
ALTER TABLE public.sales_rebills ADD COLUMN evidence_document text;
ALTER TABLE public.sales_rebills ADD COLUMN evidence_amount numeric(12,2);
ALTER TABLE public.sales_rebills ADD COLUMN receipt_confirmed boolean NOT NULL DEFAULT false;
ALTER TABLE public.sales_rebills ADD CONSTRAINT sales_rebills_receipt_mode CHECK (receipt_mode IN ('gekoppeld', 'ongekoppeld'));
ALTER TABLE public.sales_rebills ADD CONSTRAINT sales_rebills_receipt_evidence CHECK (
  (receipt_mode = 'gekoppeld' AND evidence_reference IS NULL AND evidence_document IS NULL AND evidence_amount IS NULL AND NOT receipt_confirmed)
  OR (receipt_mode = 'ongekoppeld' AND length(trim(evidence_reference)) >= 3 AND length(trim(evidence_document)) >= 3 AND evidence_amount = bank_amount AND receipt_confirmed));
COMMENT ON COLUMN public.sales_rebills.receipt_mode IS 'gekoppeld: ontvangst stond op de oude factuur; ongekoppeld: geboekte ontvangst zonder factuurkoppeling, met vastgelegd bewijs.';
COMMENT ON COLUMN public.sales_rebills.evidence_document IS 'Document waarop het ontvangen bedrag uitdrukkelijk vermeld staat (door de beheerder opgegeven).';

-- Laatste controle bij het vastleggen: de koppeling van de ontvangst past bij de gekozen wijze.
CREATE FUNCTION public.tg_rebill_receipt_mode() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE tx public.fin_bank_tx; f public.fin_invoices;
BEGIN
  SELECT * INTO tx FROM public.fin_bank_tx WHERE id = NEW.bank_tx_id AND tenant_id = NEW.tenant_id;
  SELECT * INTO f FROM public.fin_invoices WHERE id = NEW.original_fin_invoice_id AND tenant_id = NEW.tenant_id;
  IF tx.id IS NULL OR f.id IS NULL OR tx.company_id IS DISTINCT FROM NEW.company_id OR f.company_id IS DISTINCT FROM NEW.company_id OR tx.matched_purchase_invoice_id IS NOT NULL THEN
    RAISE EXCEPTION 'Ontvangst of oorspronkelijke factuur hoort niet bij deze boekhouding';
  END IF;
  IF NEW.receipt_mode = 'ongekoppeld' THEN
    IF tx.matched_invoice_id IS NOT NULL OR tx.amount <> NEW.bank_amount OR f.bank_ref IS NOT NULL OR f.status <> 'betaald' OR f.paid_amount <> NEW.credited_amount THEN
      RAISE EXCEPTION 'De ongekoppelde ontvangst of de oude factuur stemt niet overeen met het vastgelegde bewijs';
    END IF;
  ELSIF tx.matched_invoice_id IS DISTINCT FROM NEW.original_fin_invoice_id THEN
    RAISE EXCEPTION 'Deze ontvangst is niet aan de oorspronkelijke factuur gekoppeld';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ak_rebill_receipt_mode BEFORE INSERT ON public.sales_rebills FOR EACH ROW EXECUTE FUNCTION public.tg_rebill_receipt_mode();

-- Een herverdeelde ontvangst is volledig verbruikt: geen verdeling, bankclaim of creditnota kan ze nog eens gebruiken.
CREATE OR REPLACE FUNCTION public.tg_rebill_bank_allocation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.sales_rebills r WHERE r.bank_tx_id = NEW.transaction_id) THEN
  RAISE EXCEPTION 'Deze ontvangst is volledig gebruikt voor een historische herfacturatie';
 END IF;
 IF NEW.invoice_id IS NOT NULL AND EXISTS(
  SELECT 1 FROM public.sales_rebills r JOIN public.fin_invoices f ON f.id=NEW.invoice_id AND f.tenant_id=r.tenant_id
  WHERE r.original_fin_invoice_id=f.id OR f.source_ref IN ('wb-'||r.replacement_invoice_id::text,'wb-'||r.credit_note_id::text)) THEN
  RAISE EXCEPTION 'Deze factuur is al voldaan door een historische herfacturatie';
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION public.tg_rebill_bank_claim() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_TABLE_NAME = 'ponto_reconciliations' THEN
    IF EXISTS (SELECT 1 FROM public.sales_rebills r JOIN public.fin_bank_tx b ON b.id = r.bank_tx_id
               WHERE NEW.transaction_key IN ('finance:' || b.id::text, b.dedupe_key, CASE WHEN b.dedupe_key LIKE 'ponto:%' THEN substr(b.dedupe_key, 7) END)) THEN
      RAISE EXCEPTION 'Deze ontvangst is volledig gebruikt voor een historische herfacturatie';
    END IF;
  ELSIF NEW.bank_tx_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.sales_rebills r WHERE r.bank_tx_id = NEW.bank_tx_id) THEN
    RAISE EXCEPTION 'Deze ontvangst is volledig gebruikt voor een historische herfacturatie';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER a7_rebill_bank_claim BEFORE INSERT OR UPDATE ON public.ponto_reconciliations FOR EACH ROW EXECUTE FUNCTION public.tg_rebill_bank_claim();
CREATE TRIGGER a7_rebill_bank_claim BEFORE INSERT ON public.credit_note_allocations FOR EACH ROW EXECUTE FUNCTION public.tg_rebill_bank_claim();

CREATE FUNCTION public.historic_rebill_with_evidence(
  p_original uuid, p_credit uuid, p_replacement uuid, p_bank_tx uuid, p_surplus_invoice uuid, p_surplus_amount numeric,
  p_source_customer uuid, p_target_customer uuid, p_confirm_switch boolean, p_idempotency_key text,
  p_receipt_mode text, p_evidence_reference text, p_evidence_document text, p_evidence_amount numeric, p_confirm_receipt boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid uuid := auth.uid(); t uuid := public.current_tenant_id();
  tx public.fin_bank_tx; f public.fin_invoices; c public.invoices; n public.invoices; s public.invoices; ex public.sales_rebills;
  src public.customers; tgt public.customers;
  f_total numeric; bank numeric; credited numeric; repl numeric; surplus numeric; s_open numeric; s_paid numeric;
  key_value text; k text := nullif(trim(coalesce(p_idempotency_key, '')), ''); alloc uuid; rebill uuid; switch boolean; paid_on timestamptz;
  m text := coalesce(p_receipt_mode, ''); unmatched boolean;
  ev_ref text := nullif(trim(coalesce(p_evidence_reference, '')), ''); ev_doc text := nullif(trim(coalesce(p_evidence_document, '')), ''); ev_amount numeric;
  je public.fin_journal_entries; f_before_status text; f_before_paid numeric;
BEGIN
  IF uid IS NULL OR NOT public.has_role(uid, 'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
  IF t IS NULL THEN RAISE EXCEPTION 'Bedrijf onbekend'; END IF;
  IF k IS NULL THEN RAISE EXCEPTION 'Controlesleutel ontbreekt'; END IF;
  IF m NOT IN ('gekoppeld', 'ongekoppeld') THEN RAISE EXCEPTION 'Kies of de ontvangst al aan de oorspronkelijke factuur gekoppeld is'; END IF;
  unmatched := m = 'ongekoppeld';
  IF NOT unmatched THEN ev_ref := NULL; ev_doc := NULL; END IF;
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
       AND ex.source_customer_id = p_source_customer AND ex.target_customer_id = p_target_customer
       AND ex.receipt_mode = m AND ex.evidence_reference IS NOT DISTINCT FROM ev_ref AND ex.evidence_document IS NOT DISTINCT FROM ev_doc THEN
      RETURN jsonb_build_object('id', ex.id, 'repeated', true, 'receiptMode', ex.receipt_mode, 'bankAmount', ex.bank_amount, 'credited', ex.credited_amount, 'replacementPaid', ex.replacement_amount, 'surplus', ex.surplus_amount);
    END IF;
    RAISE EXCEPTION 'Deze ontvangst of een van deze documenten is al gebruikt in een andere historische herfacturatie';
  END IF;

  IF tx.amount <= 0 THEN RAISE EXCEPTION 'Kies een ontvangst, geen uitgave'; END IF;
  IF tx.entry_id IS NULL THEN RAISE EXCEPTION 'Deze ontvangst is nog niet geboekt in de boekhouding'; END IF;
  IF tx.matched_purchase_invoice_id IS NOT NULL THEN RAISE EXCEPTION 'Deze ontvangst is niet aan de oorspronkelijke factuur gekoppeld'; END IF;
  IF unmatched THEN
    -- Reeds geboekte ontvangst zonder factuurkoppeling: alleen met uitdrukkelijke keuze en vastgelegd bewijs.
    IF tx.matched_invoice_id IS NOT NULL THEN RAISE EXCEPTION 'Deze ontvangst is al aan een factuur gekoppeld; kies de ontvangst zonder koppeling of gebruik de gewone weg'; END IF;
    IF p_confirm_receipt IS NOT TRUE THEN RAISE EXCEPTION 'Bevestig uitdrukkelijk dat deze geboekte ontvangst de oorspronkelijke factuur betaalde'; END IF;
    IF ev_ref IS NULL OR length(ev_ref) < 3 OR ev_doc IS NULL OR length(ev_doc) < 3 THEN RAISE EXCEPTION 'Vermeld de bewijsreferentie en het bewijsdocument van de ontvangst'; END IF;
    ev_amount := round(p_evidence_amount, 2);
    IF p_evidence_amount IS NULL OR p_evidence_amount <> ev_amount OR ev_amount <> tx.amount THEN
      RAISE EXCEPTION 'Het bedrag op het bewijsdocument (%) is niet het bedrag van de gekozen ontvangst', coalesce(p_evidence_amount::text, 'leeg');
    END IF;
  ELSIF tx.matched_invoice_id IS DISTINCT FROM p_original THEN
    RAISE EXCEPTION 'Deze ontvangst is niet aan de oorspronkelijke factuur gekoppeld';
  END IF;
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
  IF EXISTS (SELECT 1 FROM public.fin_invoices o WHERE o.company_id = tx.company_id AND (unmatched OR o.id <> p_original) AND o.bank_ref IN (key_value, tx.id::text, tx.dedupe_key)) THEN
    RAISE EXCEPTION 'Deze ontvangst betaalde ook een andere factuur';
  END IF;
  IF unmatched THEN
    IF EXISTS (SELECT 1 FROM public.ponto_reconciliations r WHERE r.transaction_key IN (key_value, tx.dedupe_key, 'finance:' || tx.id::text)) THEN
      RAISE EXCEPTION 'Deze ontvangst is al aan een andere factuur toegewezen';
    END IF;
    SELECT * INTO je FROM public.fin_journal_entries WHERE id = tx.entry_id AND tenant_id = t AND company_id = tx.company_id AND journal = 'bank' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'De bestaande bankboeking van deze ontvangst is niet gevonden'; END IF;
    IF EXISTS (SELECT 1 FROM public.fin_bank_tx b WHERE b.entry_id = tx.entry_id AND b.id <> tx.id)
       OR EXISTS (SELECT 1 FROM public.fin_journal_entries e WHERE e.company_id = tx.company_id AND e.id <> tx.entry_id AND e.source = 'bank' AND e.source_ref = tx.id::text)
       OR EXISTS (SELECT 1 FROM public.fin_bank_allocations a WHERE a.entry_id = tx.entry_id) THEN
      RAISE EXCEPTION 'Deze ontvangst is niet eenduidig geboekt: de bankboeking hoort bij meerdere verrichtingen of is dubbel';
    END IF;
    -- Een boekingsreferentie met andere factuurnummers betekent dat de ontvangst al elders is toegewezen.
    IF EXISTS (SELECT 1 FROM unnest(string_to_array(coalesce(je.reference, ''), ',')) AS ref(n)
               JOIN public.fin_invoices o ON o.company_id = tx.company_id AND o.number = trim(ref.n) AND o.id <> p_original WHERE trim(ref.n) <> '') THEN
      RAISE EXCEPTION 'De bankboeking verwijst naar een andere factuur; deze ontvangst is niet eenduidig';
    END IF;
    -- Twee identieke ongekoppelde ontvangsten: niet te bepalen welke de oude factuur betaalde.
    IF EXISTS (SELECT 1 FROM public.fin_bank_tx b WHERE b.company_id = tx.company_id AND b.id <> tx.id AND b.amount = tx.amount AND b.tx_date = tx.tx_date
               AND b.matched_invoice_id IS NULL AND b.matched_purchase_invoice_id IS NULL
               AND coalesce(b.counterparty_account, b.counterparty, '') = coalesce(tx.counterparty_account, tx.counterparty, '')) THEN
      RAISE EXCEPTION 'Er zijn meerdere identieke ongekoppelde ontvangsten; deze ontvangst is niet eenduidig';
    END IF;
  END IF;

  SELECT * INTO f FROM public.fin_invoices WHERE id = p_original AND tenant_id = t AND company_id = tx.company_id FOR UPDATE;
  IF NOT FOUND OR f.source <> 'simpla' OR f.direction <> 'verkoop' OR f.doc_type <> 'factuur' THEN RAISE EXCEPTION 'Oorspronkelijke geïmporteerde verkoopfactuur niet gevonden'; END IF;
  SELECT round(coalesce(sum(ex_vat + vat), 0), 2) INTO f_total FROM public.fin_invoice_lines WHERE invoice_id = f.id;
  IF f_total <= 0 THEN RAISE EXCEPTION 'De oorspronkelijke factuur heeft geen bedrag'; END IF;
  f_before_status := f.status; f_before_paid := coalesce(f.paid_amount, 0);
  IF unmatched THEN
    -- De oude factuur moet volledig open staan: geen gedeeltelijke betaling, geen bankkenmerk, geen andere bankkoppeling.
    IF f.status <> 'open' OR round(coalesce(f.paid_amount, 0), 2) <> 0 OR f.paid_at IS NOT NULL OR f.bank_ref IS NOT NULL THEN
      RAISE EXCEPTION 'De oorspronkelijke factuur % heeft al een (gedeeltelijke) betaling; deze weg vraagt een volledig openstaande factuur', f.number;
    END IF;
    IF EXISTS (SELECT 1 FROM public.fin_bank_tx b WHERE b.matched_invoice_id = f.id) OR EXISTS (SELECT 1 FROM public.fin_bank_allocations a WHERE a.invoice_id = f.id) THEN
      RAISE EXCEPTION 'De oorspronkelijke factuur % heeft al een andere bankkoppeling', f.number;
    END IF;
  ELSIF f.status <> 'betaald' OR round(coalesce(f.paid_amount, 0), 2) <> f_total THEN
    RAISE EXCEPTION 'De oorspronkelijke factuur % staat niet volledig betaald door deze ontvangst', f.number;
  END IF;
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

  -- Locks and evidence for existing Finance rows precede every change; a conflict rolls back the whole operation.
  PERFORM 1 FROM public.fin_invoices x WHERE x.tenant_id=t AND x.source='werkbonnen' AND x.source_ref IN ('wb-'||c.id::text,'wb-'||n.id::text,'wb-'||s.id::text) ORDER BY x.id FOR UPDATE;
  IF EXISTS(SELECT 1 FROM public.fin_invoices x JOIN public.invoices i ON x.source_ref='wb-'||i.id::text
    WHERE i.id IN (c.id,n.id,s.id) AND x.source='werkbonnen' AND (x.tenant_id IS DISTINCT FROM t OR x.company_id IS DISTINCT FROM tx.company_id OR x.direction<>'verkoop'
      OR x.paid_amount IS DISTINCT FROM abs(i.paid_amount) OR x.number IS DISTINCT FROM i.number OR x.invoice_date IS DISTINCT FROM i.issue_date
      OR x.doc_type IS DISTINCT FROM i.kind OR round(abs((SELECT coalesce(sum(ex_vat+vat),0) FROM public.fin_invoice_lines l WHERE l.invoice_id=x.id)),2)<>abs(i.total))) THEN
    RAISE EXCEPTION 'Finance en Verkoop stemmen niet overeen voor een doelfactuur; herstel eerst het verschil';
  END IF;
  IF c.total>=0 OR c.total<>round(c.total,2) OR c.paid_amount IS NULL OR n.paid_amount IS NULL THEN RAISE EXCEPTION 'De documenten hebben ongeldige bedragen'; END IF;
  paid_on := tx.tx_date::timestamp AT TIME ZONE 'Europe/Brussels';

  -- 1. Creditnota verrekend met de oorspronkelijke factuur (die betaald blijft, nu door de creditnota).
  UPDATE public.invoices SET paid_amount = -credited, paid_at = paid_on WHERE id = c.id;
  UPDATE public.fin_invoices SET paid_amount = credited, status = 'betaald', paid_at = coalesce(paid_at, tx.tx_date), original_invoice_id = coalesce(original_invoice_id, f.id)
    WHERE tenant_id = t AND source = 'werkbonnen' AND source_ref = 'wb-' || c.id::text;
  INSERT INTO public.credit_note_allocations(credit_note_id, fin_invoice_id, allocation_type, amount, allocated_date, bank_tx_id, idempotency_key, note, created_by)
    VALUES (c.id, f.id, 'historic_rebill', credited, tx.tx_date, tx.id, 'rebill:' || k, 'Verrekend met oorspronkelijke factuur ' || f.number || ' (historische herfacturatie)', uid)
    RETURNING id INTO alloc;
  -- Ongekoppelde ontvangst: de oude factuur was open en wordt nu gesloten door de creditnota, niet door de bank.
  IF unmatched THEN
    UPDATE public.fin_invoices SET paid_amount = f_total, status = 'betaald', paid_at = c.issue_date WHERE id = f.id;
  END IF;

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
      bank_amount, credited_amount, replacement_amount, surplus_amount, source_customer_id, target_customer_id, customer_switch_confirmed, idempotency_key, created_by,
      receipt_mode, evidence_reference, evidence_document, evidence_amount, receipt_confirmed)
    VALUES (t, tx.company_id, tx.id, f.id, c.id, n.id, CASE WHEN surplus > 0 THEN s.id END, alloc, bank, credited, repl, surplus, src.id, tgt.id, switch, k, uid,
      m, ev_ref, ev_doc, ev_amount, unmatched)
    RETURNING id INTO rebill;

  -- Geen journaalpost: de ontvangst blijft dezelfde boeking Dr bank / Cr klanten; alleen de toewijzing binnen klanten verandert.
  INSERT INTO public.fin_audit(user_id, company_id, entity, entity_id, action, detail)
    VALUES (uid, tx.company_id, 'historische_herfacturatie', rebill, 'herverdeeld', jsonb_build_object(
      'bankverrichting', tx.id, 'boeking', tx.entry_id, 'bankbedrag', bank,
      'oorspronkelijke_factuur', f.number, 'oorspronkelijk_bedrag', f_total,
      'creditnota', c.number, 'gecrediteerd', credited,
      'vervangfactuur', n.number, 'vervangfactuur_betaald', repl,
      'saldo_factuur', CASE WHEN surplus > 0 THEN s.number END, 'saldo', surplus, 'saldo_factuur_betaald_voor', CASE WHEN surplus > 0 THEN s.paid_amount END,
      'klant_van', src.name, 'klant_naar', tgt.name, 'klantwissel_bevestigd', switch,
      'klant_van_id', src.id, 'klant_naar_id', tgt.id, 'klant_van_btw', src.vat_number, 'klant_naar_btw', tgt.vat_number,
      'ontvangst_wijze', m, 'ontvangst_bevestigd', unmatched, 'bewijs_referentie', ev_ref, 'bewijs_document', ev_doc, 'bewijs_bedrag', ev_amount,
      'oorspronkelijke_status_voor', f_before_status, 'oorspronkelijk_betaald_voor', f_before_paid,
      'oorspronkelijke_factuur_gesloten_door', CASE WHEN unmatched THEN 'creditnota' ELSE 'creditnota (ontvangst was eraan gekoppeld)' END));

  RETURN jsonb_build_object('id', rebill, 'repeated', false, 'receiptMode', m, 'bankAmount', bank, 'credited', credited, 'replacementPaid', repl, 'surplus', surplus,
    'surplusOpen', CASE WHEN surplus > 0 THEN round(s.total - s_paid, 2) END);
END $$;

REVOKE ALL ON FUNCTION public.historic_rebill_with_evidence(uuid, uuid, uuid, uuid, uuid, numeric, uuid, uuid, boolean, text, text, text, text, numeric, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.historic_rebill_with_evidence(uuid, uuid, uuid, uuid, uuid, numeric, uuid, uuid, boolean, text, text, text, text, numeric, boolean) TO authenticated, service_role;

-- De bestaande aanroep blijft werken en betekent altijd: ontvangst stond al op de oorspronkelijke factuur.
CREATE OR REPLACE FUNCTION public.historic_rebill(
  p_original uuid, p_credit uuid, p_replacement uuid, p_bank_tx uuid, p_surplus_invoice uuid, p_surplus_amount numeric,
  p_source_customer uuid, p_target_customer uuid, p_confirm_switch boolean, p_idempotency_key text
) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT public.historic_rebill_with_evidence(p_original, p_credit, p_replacement, p_bank_tx, p_surplus_invoice, p_surplus_amount,
    p_source_customer, p_target_customer, p_confirm_switch, p_idempotency_key, 'gekoppeld', NULL, NULL, NULL, false);
$$;
