-- Approval applies the owner's collection-cost rule; the document remains unchanged.
CREATE OR REPLACE FUNCTION public.purchase_third_party_settle() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE amt numeric; doc_total numeric; expected numeric;
BEGIN
 IF NEW.kind <> 'factuur' THEN RETURN NEW; END IF;
 IF NEW.status='te_controleren' AND OLD.status<>'te_controleren' AND OLD.third_party_paid>0 THEN
  NEW.bank_paid_base:=greatest(NEW.bank_paid_base-OLD.third_party_paid,0); NEW.third_party_paid:=0; RETURN NEW;
 END IF;
 IF NOT(OLD.status='te_controleren' AND NEW.status='goedgekeurd' AND NEW.third_party_paid=0) THEN RETURN NEW; END IF;
 IF NOT EXISTS(SELECT 1 FROM suppliers s WHERE s.id=NEW.supplier_id AND s.tenant_id=NEW.tenant_id AND s.collection_agency) THEN RETURN NEW; END IF;
 doc_total:=round(NEW.net+NEW.vat,2);
 IF NEW.total<doc_total-0.005 AND abs(NEW.total+NEW.document_prepaid-doc_total)<0.015 THEN NEW.total:=doc_total; END IF;
 -- An explicit prepaid amount wins. Otherwise the owner confirmed that the debtor pays the net cost.
 expected:=CASE WHEN NEW.document_prepaid>0 THEN NEW.document_prepaid ELSE greatest(NEW.net,0) END;
 amt:=round(least(expected,greatest(abs(NEW.total)-public.purchase_paid_amount(NEW),0)),2);
 IF amt<=0 THEN RETURN NEW; END IF;
 NEW.third_party_paid:=amt; NEW.bank_paid_base:=NEW.bank_paid_base+amt;
 IF abs(NEW.total)-public.purchase_paid_amount(NEW)<0.005 THEN NEW.status:='betaald'; NEW.paid_at:=coalesce(NEW.paid_at,NEW.invoice_date::timestamptz,now()); END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.purchase_third_party_settle() FROM PUBLIC,anon,authenticated;

ALTER TABLE public.purchase_invoices ADD COLUMN collection_purchase_entry uuid;
ALTER TABLE public.purchase_invoices ADD COLUMN collection_booked_cost numeric NOT NULL DEFAULT 0;
ALTER TABLE public.purchase_invoices ADD COLUMN collection_booked_withheld_vat numeric NOT NULL DEFAULT 0;
COMMENT ON COLUMN public.purchase_invoices.collection_purchase_entry IS 'Original collection purchase journal, or an exact existing purchase journal. Never posted twice.';
COMMENT ON COLUMN public.purchase_invoices.collection_booked_cost IS 'Net collection cost offset already in the journal; changes post only a balanced delta.';
COMMENT ON COLUMN public.purchase_invoices.collection_booked_withheld_vat IS 'Explicitly prepaid VAT booked to waiting account pending identification of the withheld principal/sales invoice.';
CREATE OR REPLACE FUNCTION public.purchase_collection_book() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE co public.companies; candidates integer; supplier_account text; vat_account text; expense_account text; entry uuid; original_entry uuid; cost numeric; withheld numeric; dc numeric; dv numeric; old_cost numeric; old_vat numeric; original_net numeric; original_vat numeric;
BEGIN
 IF pg_trigger_depth()>1 THEN RETURN NULL; END IF;
 IF NEW.kind<>'factuur' OR NOT EXISTS(SELECT 1 FROM suppliers s WHERE s.id=NEW.supplier_id AND s.tenant_id=NEW.tenant_id AND s.collection_agency) THEN RETURN NULL; END IF;
 IF NEW.booked_at IS NULL OR NEW.status NOT IN ('goedgekeurd','betaald','betaling_klaargezet','te_controleren') THEN RETURN NULL; END IF;
 old_cost:=NEW.collection_booked_cost; old_vat:=NEW.collection_booked_withheld_vat;
 cost:=CASE WHEN NEW.status='te_controleren' THEN 0 ELSE round(least(greatest(NEW.net,0),NEW.third_party_paid),2) END;
 withheld:=CASE WHEN NEW.status='te_controleren' THEN 0 ELSE round(greatest(NEW.third_party_paid-cost,0),2) END;
 dc:=cost-old_cost; dv:=withheld-old_vat;
 IF dc=0 AND dv=0 THEN RETURN NULL; END IF;
 -- No guessed expense or administration: require one account on all cost lines and one eligible owned company.
 SELECT count(DISTINCT x->>'account'),min(x->>'account') INTO candidates,expense_account FROM jsonb_array_elements(NEW.lines) x WHERE coalesce((x->>'amount')::numeric,0)<>0;
 IF candidates<>1 OR expense_account IS NULL OR expense_account NOT LIKE '6%' OR EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.lines) x WHERE nullif(x->>'account','') IS NULL) THEN RAISE EXCEPTION 'Kies voor de incassokosten één kostenrekening voor automatisch boeken'; END IF;
 SELECT count(*) INTO candidates FROM companies c WHERE c.tenant_id=NEW.tenant_id
 AND (auth.uid() IS NULL OR (public.has_role(auth.uid(),'admin') AND public.owns_company(c.id)))
 AND EXISTS(SELECT 1 FROM fin_accounts a WHERE a.company_id=c.id AND a.tenant_id=c.tenant_id AND a.user_id=c.user_id AND a.active AND a.number=expense_account)
 AND EXISTS(SELECT 1 FROM fin_accounts a WHERE a.company_id=c.id AND a.tenant_id=c.tenant_id AND a.user_id=c.user_id AND a.active AND a.number LIKE '440%')
 AND EXISTS(SELECT 1 FROM fin_accounts a WHERE a.company_id=c.id AND a.tenant_id=c.tenant_id AND a.user_id=c.user_id AND a.active AND a.number='411000');
 IF candidates<>1 THEN RAISE EXCEPTION 'Geen eenduidige eigen boekhouding met de incassorekeningen'; END IF;
 SELECT c.* INTO co FROM companies c WHERE c.tenant_id=NEW.tenant_id
 AND (auth.uid() IS NULL OR (public.has_role(auth.uid(),'admin') AND public.owns_company(c.id)))
 AND EXISTS(SELECT 1 FROM fin_accounts a WHERE a.company_id=c.id AND a.tenant_id=c.tenant_id AND a.user_id=c.user_id AND a.active AND a.number=expense_account)
 AND EXISTS(SELECT 1 FROM fin_accounts a WHERE a.company_id=c.id AND a.tenant_id=c.tenant_id AND a.user_id=c.user_id AND a.active AND a.number LIKE '440%')
 AND EXISTS(SELECT 1 FROM fin_accounts a WHERE a.company_id=c.id AND a.tenant_id=c.tenant_id AND a.user_id=c.user_id AND a.active AND a.number='411000');
 SELECT number INTO supplier_account FROM fin_accounts WHERE company_id=co.id AND tenant_id=NEW.tenant_id AND user_id=co.user_id AND active AND number LIKE '440%' ORDER BY number LIMIT 1;
 vat_account:='411000';
 IF dv<>0 AND NOT EXISTS(SELECT 1 FROM fin_accounts WHERE company_id=co.id AND tenant_id=NEW.tenant_id AND user_id=co.user_id AND active AND number='499000') THEN RAISE EXCEPTION 'Wachtrekening voor ingehouden btw ontbreekt'; END IF;
 original_entry:=NEW.collection_purchase_entry;
 IF original_entry IS NULL THEN
  SELECT count(*),(array_agg(e.id))[1] INTO candidates,original_entry FROM fin_journal_entries e WHERE e.company_id=co.id AND e.tenant_id=NEW.tenant_id AND e.journal='aankoop' AND e.source_ref=NEW.id::text;
  IF candidates>1 THEN RAISE EXCEPTION 'Meerdere aankoopboekingen: controleer deze incassofactuur'; END IF;
  IF original_entry IS NULL AND EXISTS(SELECT 1 FROM fin_journal_entries e WHERE e.company_id=co.id AND e.tenant_id=NEW.tenant_id AND e.journal='aankoop' AND e.reference=NEW.invoice_number) THEN RAISE EXCEPTION 'Bestaande boeking met hetzelfde factuurnummer: controleer de koppeling'; END IF;
  IF original_entry IS NULL THEN
   IF abs(round(NEW.net+NEW.vat,2)-NEW.total)>0.005 OR NEW.net<0 OR NEW.vat<0 THEN RAISE EXCEPTION 'Incassofactuurbedragen niet in evenwicht'; END IF;
   INSERT INTO fin_journal_entries(tenant_id,user_id,company_id,journal,entry_date,description,reference,source,source_ref) VALUES(NEW.tenant_id,co.user_id,co.id,'aankoop',NEW.invoice_date,'Incassofactuur '||NEW.supplier_name,NEW.invoice_number,'incasso-aankoop',NEW.id::text) RETURNING id INTO original_entry;
   INSERT INTO fin_journal_lines(tenant_id,user_id,company_id,entry_id,account,debit,credit) VALUES(NEW.tenant_id,co.user_id,co.id,original_entry,expense_account,NEW.net,0),(NEW.tenant_id,co.user_id,co.id,original_entry,vat_account,NEW.vat,0),(NEW.tenant_id,co.user_id,co.id,original_entry,supplier_account,0,NEW.total);
  END IF;
 END IF;
 SELECT coalesce(sum(debit-credit) FILTER(WHERE account=expense_account),0),coalesce(sum(debit-credit) FILTER(WHERE account=vat_account),0) INTO original_net,original_vat FROM fin_journal_lines WHERE entry_id=original_entry AND tenant_id=NEW.tenant_id AND company_id=co.id;
 IF abs(original_net-NEW.net)>0.005 OR abs(original_vat-NEW.vat)>0.005 THEN RAISE EXCEPTION 'Bedragen verschillen van de oorspronkelijke incassoboeking'; END IF;
 INSERT INTO fin_journal_entries(tenant_id,user_id,company_id,journal,entry_date,description,reference,source,source_ref) VALUES(NEW.tenant_id,co.user_id,co.id,'divers',NEW.invoice_date,'Incassokosten voldaan door schuldenaar; ingehouden btw ter controle',NEW.invoice_number,'incasso-verrekening',NEW.id::text) RETURNING id INTO entry;
 INSERT INTO fin_journal_lines(tenant_id,user_id,company_id,entry_id,account,debit,credit)
 SELECT NEW.tenant_id,co.user_id,co.id,entry,supplier_account,greatest(dc+dv,0),greatest(-dc-dv,0)
 UNION ALL SELECT NEW.tenant_id,co.user_id,co.id,entry,expense_account,greatest(-dc,0),greatest(dc,0) WHERE dc<>0
 UNION ALL SELECT NEW.tenant_id,co.user_id,co.id,entry,'499000',greatest(-dv,0),greatest(dv,0) WHERE dv<>0;
 UPDATE purchase_invoices SET collection_purchase_entry=original_entry,collection_booked_cost=cost,collection_booked_withheld_vat=withheld WHERE id=NEW.id AND tenant_id=NEW.tenant_id;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.purchase_collection_book() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER purchase_collection_book AFTER UPDATE OF status,third_party_paid,booked_at,lines,net,vat,total ON public.purchase_invoices FOR EACH ROW EXECUTE FUNCTION public.purchase_collection_book();
