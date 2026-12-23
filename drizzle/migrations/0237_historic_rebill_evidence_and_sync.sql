-- De pre-send allocatie blijft leidend zodra de bestaande verkoopsynchronisatie het document in Finance aanmaakt.
CREATE FUNCTION public.tg_rebill_finance_payment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE inv public.invoices; credited numeric; amount numeric;
BEGIN
 IF NEW.source='werkbonnen' AND NEW.source_ref LIKE 'wb-%' THEN
  SELECT i.* INTO inv FROM public.invoices i WHERE 'wb-'||i.id::text=NEW.source_ref AND i.tenant_id=NEW.tenant_id;
  IF FOUND AND EXISTS(SELECT 1 FROM public.sales_rebills r WHERE r.tenant_id=NEW.tenant_id AND (r.credit_note_id=inv.id OR r.replacement_invoice_id=inv.id OR r.surplus_invoice_id=inv.id)) THEN
   IF NOT EXISTS(SELECT 1 FROM public.companies c WHERE c.id=NEW.company_id AND c.tenant_id=NEW.tenant_id) THEN RAISE EXCEPTION 'Boekhouding van ander bedrijf'; END IF;
   NEW.paid_amount:=abs(inv.paid_amount);
   NEW.status:=CASE WHEN abs(inv.paid_amount)>=abs(inv.total) THEN 'betaald' ELSE 'open' END;
   NEW.paid_at:=CASE WHEN NEW.status='betaald' THEN inv.paid_at::date ELSE NULL END;
   IF inv.kind='creditnota' THEN NEW.original_invoice_id:=inv.credit_for_fin_invoice_id; END IF;
  END IF;
 END IF;
 SELECT r.credited_amount INTO credited FROM public.sales_rebills r WHERE r.original_fin_invoice_id=NEW.id AND r.tenant_id=NEW.tenant_id;
 IF FOUND AND (NEW.paid_amount IS DISTINCT FROM credited OR NEW.status<>'betaald') THEN RAISE EXCEPTION 'De oorspronkelijke factuur is met de historische creditnota verrekend'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER a5_rebill_finance_payment BEFORE INSERT OR UPDATE ON public.fin_invoices FOR EACH ROW EXECUTE FUNCTION public.tg_rebill_finance_payment();

-- Bewaar ook de koppeling en klant, en bescherm het saldo tegen het verwijderen van de allocatie.
CREATE FUNCTION public.tg_rebill_credit_allocation_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.sales_rebills r WHERE r.credit_allocation_id=OLD.id) THEN RAISE EXCEPTION 'Deze aflettering hoort bij een historische herfacturatie en kan niet afzonderlijk teruggedraaid worden'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE TRIGGER a3_rebill_credit_allocation_guard BEFORE UPDATE OR DELETE ON public.credit_note_allocations FOR EACH ROW EXECUTE FUNCTION public.tg_rebill_credit_allocation_guard();

CREATE FUNCTION public.tg_rebill_document_identity() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.sales_rebills r WHERE r.credit_note_id=OLD.id OR r.replacement_invoice_id=OLD.id OR r.surplus_invoice_id=OLD.id) AND
  (TG_OP='DELETE' OR NEW.customer IS DISTINCT FROM OLD.customer OR NEW.credit_origin_number IS DISTINCT FROM OLD.credit_origin_number OR NEW.credit_origin_date IS DISTINCT FROM OLD.credit_origin_date OR NEW.credit_for IS DISTINCT FROM OLD.credit_for) THEN
  RAISE EXCEPTION 'De klant en oorspronkelijke factuur van een historische herfacturatie liggen vast';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE TRIGGER a6_rebill_document_identity BEFORE UPDATE OR DELETE ON public.invoices FOR EACH ROW EXECUTE FUNCTION public.tg_rebill_document_identity();

-- Verifieer vóór de transactie ook de gehele oorspronkelijke ontvangst en exact de klantenrekening, zonder afgeronde deelregels.
CREATE FUNCTION public.tg_rebill_evidence() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE tx public.fin_bank_tx; f public.fin_invoices;
BEGIN
 SELECT * INTO tx FROM public.fin_bank_tx WHERE id=NEW.bank_tx_id AND tenant_id=NEW.tenant_id;
 SELECT * INTO f FROM public.fin_invoices WHERE id=NEW.original_fin_invoice_id AND tenant_id=NEW.tenant_id;
 IF NOT EXISTS(SELECT 1 FROM public.fin_journal_entries e WHERE e.id=tx.entry_id AND e.tenant_id=NEW.tenant_id AND e.company_id=NEW.company_id AND e.journal='bank') THEN
  RAISE EXCEPTION 'Bestaande bankboeking niet gevonden';
 END IF;
 IF EXISTS(SELECT 1 FROM public.fin_bank_tx t WHERE t.entry_id=tx.entry_id AND t.id<>tx.id) OR
    EXISTS(SELECT 1 FROM public.fin_bank_tx t WHERE t.matched_invoice_id=f.id AND t.id<>tx.id) OR
    EXISTS(SELECT 1 FROM public.fin_bank_allocations a WHERE a.invoice_id=f.id) THEN
  RAISE EXCEPTION 'De oorspronkelijke factuur of bankboeking heeft andere betalingen';
 END IF;
 IF EXISTS(SELECT 1 FROM public.fin_journal_lines l WHERE l.entry_id=tx.entry_id AND
  (l.tenant_id IS DISTINCT FROM NEW.tenant_id OR l.company_id IS DISTINCT FROM NEW.company_id OR l.debit<>round(l.debit,2) OR l.credit<>round(l.credit,2) OR
   (l.account=tx.bank_account AND l.credit<>0) OR (l.account LIKE '400%' AND l.debit<>0) OR (l.account<>tx.bank_account AND l.account NOT LIKE '400%'))) THEN
  RAISE EXCEPTION 'De bankboeking bevat andere bedragen of rekeningen';
 END IF;
 IF EXISTS(SELECT 1 FROM public.fin_invoices x WHERE x.tenant_id=NEW.tenant_id AND x.source='werkbonnen' AND x.source_ref IN ('wb-'||NEW.credit_note_id::text,'wb-'||NEW.replacement_invoice_id::text,'wb-'||NEW.surplus_invoice_id::text) AND x.company_id<>NEW.company_id) THEN
  RAISE EXCEPTION 'Een doelfactuur hoort bij een andere boekhouding';
 END IF;
 IF EXISTS(SELECT 1 FROM public.invoices i WHERE i.id IN (NEW.credit_note_id,NEW.replacement_invoice_id) AND
  (i.total<>round(i.total,2) OR i.net<>round(i.net,2) OR i.vat<>round(i.vat,2) OR round(i.net+i.vat,2)<>i.total OR i.okioki_sent_at IS NOT NULL OR i.post_sent_at IS NOT NULL)) THEN
  RAISE EXCEPTION 'Documentbedragen sluiten niet op de cent aan of het document is al verzonden';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER ai_rebill_evidence BEFORE INSERT ON public.sales_rebills FOR EACH ROW EXECUTE FUNCTION public.tg_rebill_evidence();
