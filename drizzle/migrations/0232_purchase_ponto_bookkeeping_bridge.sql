CREATE OR REPLACE FUNCTION public.fin_book_reconciled_purchase_tx(_tx uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE t public.fin_bank_tx; r public.ponto_reconciliations; p public.purchase_invoices; ctrl text; e uuid;
BEGIN
 SELECT * INTO t FROM public.fin_bank_tx WHERE id=_tx FOR UPDATE;
 IF NOT FOUND OR t.entry_id IS NOT NULL OR t.matched_invoice_id IS NOT NULL OR t.matched_purchase_invoice_id IS NOT NULL OR t.dedupe_key NOT LIKE 'ponto:%' OR t.amount=0 THEN RETURN NULL; END IF;
 IF auth.uid() IS NOT NULL AND (NOT public.has_role(auth.uid(),'admin') OR auth.uid() IS DISTINCT FROM t.user_id OR t.tenant_id IS DISTINCT FROM public.current_tenant_id()) THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.companies c WHERE c.id=t.company_id AND c.tenant_id=t.tenant_id AND c.user_id=t.user_id) THEN RETURN NULL; END IF;
 SELECT * INTO r FROM public.ponto_reconciliations WHERE transaction_key=substr(t.dedupe_key,7) AND tenant_id=t.tenant_id AND purchase_invoice_id IS NOT NULL;
 IF NOT FOUND OR round(r.amount,2) IS DISTINCT FROM round(t.amount,2) THEN RETURN NULL; END IF;
 SELECT * INTO p FROM public.purchase_invoices WHERE id=r.purchase_invoice_id AND tenant_id=t.tenant_id;
 IF NOT FOUND OR (p.kind='factuur' AND t.amount>=0) OR (p.kind='creditnota' AND t.amount<=0) OR p.kind NOT IN ('factuur','creditnota') THEN RETURN NULL; END IF;
 IF EXISTS(SELECT 1 FROM public.fin_bank_allocations WHERE transaction_id=t.id AND tenant_id=t.tenant_id) OR EXISTS(SELECT 1 FROM public.fin_journal_entries WHERE company_id=t.company_id AND tenant_id=t.tenant_id AND source='bank' AND source_ref=t.id::text) THEN RETURN NULL; END IF;
 SELECT number INTO ctrl FROM public.fin_accounts WHERE company_id=t.company_id AND tenant_id=t.tenant_id AND active AND number LIKE '440%' ORDER BY (number='440000') DESC,number LIMIT 1;
 IF ctrl IS NULL OR NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND tenant_id=t.tenant_id AND number=t.bank_account AND active) THEN RETURN NULL; END IF;
 INSERT INTO public.fin_journal_entries(user_id,company_id,tenant_id,journal,entry_date,description,reference,source,source_ref) VALUES(t.user_id,t.company_id,t.tenant_id,'bank',t.tx_date,CASE WHEN t.amount>0 THEN 'Terugbetaling aankoop ' ELSE 'Betaling aankoop ' END||coalesce(p.supplier_name,'')||' '||coalesce(p.invoice_number,''),p.invoice_number,'bank',t.id::text) RETURNING id INTO e;
 INSERT INTO public.fin_journal_lines(user_id,company_id,tenant_id,entry_id,account,debit,credit) VALUES(t.user_id,t.company_id,t.tenant_id,e,t.bank_account,greatest(t.amount,0),greatest(-t.amount,0)),(t.user_id,t.company_id,t.tenant_id,e,ctrl,greatest(-t.amount,0),greatest(t.amount,0));
 UPDATE public.fin_bank_tx SET entry_id=e,matched_purchase_invoice_id=p.id WHERE id=t.id AND tenant_id=t.tenant_id;
 RETURN e;
END $$;
REVOKE ALL ON FUNCTION public.fin_book_reconciled_purchase_tx(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION public.fin_bank_tx_book_purchase() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN PERFORM public.fin_book_reconciled_purchase_tx(NEW.id); RETURN NULL; END $$;
REVOKE ALL ON FUNCTION public.fin_bank_tx_book_purchase() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER fin_bank_tx_book_purchase AFTER INSERT OR UPDATE OF dedupe_key,amount,company_id,bank_account ON public.fin_bank_tx FOR EACH ROW EXECUTE FUNCTION public.fin_bank_tx_book_purchase();
CREATE OR REPLACE FUNCTION public.ponto_receipt_book_purchase() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ DECLARE tx uuid; BEGIN IF NEW.purchase_invoice_id IS NULL THEN RETURN NULL; END IF; FOR tx IN SELECT id FROM public.fin_bank_tx WHERE tenant_id=NEW.tenant_id AND dedupe_key='ponto:'||NEW.transaction_key AND entry_id IS NULL AND matched_invoice_id IS NULL AND matched_purchase_invoice_id IS NULL ORDER BY id LOOP PERFORM public.fin_book_reconciled_purchase_tx(tx); END LOOP; RETURN NULL; END $$;
REVOKE ALL ON FUNCTION public.ponto_receipt_book_purchase() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER ponto_receipt_book_purchase AFTER INSERT ON public.ponto_reconciliations FOR EACH ROW EXECUTE FUNCTION public.ponto_receipt_book_purchase();