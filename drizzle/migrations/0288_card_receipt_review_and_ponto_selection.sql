-- Te veel ontvangen op een kaartbetaling: een schuld aan de klant om na te kijken, geen betalingsverschil, kost of automatische terugbetaling.
CREATE TABLE public.fin_customer_overpayments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES public.tenants(id),
 company_id uuid NOT NULL REFERENCES public.companies(id),
 user_id uuid NOT NULL,
 invoice_id uuid NOT NULL REFERENCES public.fin_invoices(id),
 transaction_id uuid NOT NULL UNIQUE REFERENCES public.fin_bank_tx(id),
 entry_id uuid NOT NULL UNIQUE REFERENCES public.fin_journal_entries(id),
 account text NOT NULL,
 gross numeric(12,2) NOT NULL CHECK (gross>0),
 fee numeric(12,2) NOT NULL CHECK (fee>=0),
 amount numeric(12,2) NOT NULL CHECK (amount>0),
 created_at timestamptz NOT NULL DEFAULT now(),
 reviewed_at timestamptz,
 reviewed_by uuid,
 review_note text,
 CHECK (reviewed_at IS NULL OR btrim(coalesce(review_note,''))<>'')
);
CREATE INDEX fin_customer_overpayments_invoice_idx ON public.fin_customer_overpayments(invoice_id);
CREATE INDEX fin_customer_overpayments_tenant_idx ON public.fin_customer_overpayments(tenant_id);
CREATE INDEX fin_customer_overpayments_company_idx ON public.fin_customer_overpayments(company_id);
GRANT SELECT ON public.fin_customer_overpayments TO authenticated;
GRANT ALL ON public.fin_customer_overpayments TO service_role;
ALTER TABLE public.fin_customer_overpayments ENABLE ROW LEVEL SECURITY;
CREATE POLICY admin_read ON public.fin_customer_overpayments FOR SELECT TO authenticated USING ((SELECT public.has_role((SELECT auth.uid()),'admin')) AND public.owns_company(company_id));
CREATE POLICY tenant_isolation ON public.fin_customer_overpayments AS RESTRICTIVE TO authenticated USING (tenant_id=(SELECT public.current_tenant_id())) WITH CHECK (tenant_id=(SELECT public.current_tenant_id()));
CREATE TRIGGER a1_tenant_write_guard BEFORE DELETE OR UPDATE ON public.fin_customer_overpayments FOR EACH ROW EXECUTE FUNCTION public.tg_tenant_write_guard();
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.fin_customer_overpayments FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id();
CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON public.fin_customer_overpayments FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('fin_invoices','invoice_id');

-- Dr bank (netto) + Dr 653000 (commissie) / Cr klanten (alleen het factuurdeel) + Cr gekozen schuldrekening (het teveel).
-- Alleen wanneer de werkbon van deze factuur exact hetzelfde bruto kaartbedrag toont, zodat een uitbetaling voor meerdere klanten
-- nooit als teveel van één klant geboekt wordt. Staat het bruto niet in de mededeling, dan bevestigt de gebruiker de commissie zelf.
CREATE FUNCTION public.fin_settle_paid_with_overpayment(_transaction uuid, _invoice uuid, _gross numeric, _excess numeric, _account text, _fee_confirmed boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE t public.fin_bank_tx; f public.fin_invoices; st record; uid uuid:=auth.uid(); fee numeric; card numeric; counter text; key_value text; entry uuid; lines jsonb; new_id uuid; proven boolean;
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 SELECT * INTO t FROM public.fin_bank_tx WHERE id=_transaction AND user_id=uid AND public.owns_company(company_id) AND tenant_id=public.current_tenant_id() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verrichting niet gevonden'; END IF;
 IF t.amount<=0 OR t.entry_id IS NOT NULL OR t.matched_invoice_id IS NOT NULL OR t.matched_purchase_invoice_id IS NOT NULL
  OR EXISTS(SELECT 1 FROM public.fin_bank_allocations WHERE transaction_id=t.id) THEN RAISE EXCEPTION 'Deze verrichting is al verwerkt of is geen ontvangst'; END IF;
 SELECT * INTO f FROM public.fin_invoices WHERE id=_invoice AND company_id=t.company_id AND user_id=uid FOR UPDATE;
 IF NOT FOUND OR f.doc_type<>'factuur' OR f.direction<>'verkoop' OR f.status<>'betaald' THEN RAISE EXCEPTION 'Kies een betaald gemarkeerde verkoopfactuur'; END IF;
 IF _gross IS NULL OR _gross<>round(_gross,2) OR _excess IS NULL OR _excess<=0 OR _excess<>round(_excess,2) THEN RAISE EXCEPTION 'Bruto bedrag of te veel ontvangen bedrag ontbreekt'; END IF;
 SELECT * INTO st FROM public.fin_bank_link_status(t.company_id,f.id);
 IF st.invoice_id IS NULL OR st.historic THEN RAISE EXCEPTION 'Factuur % is al voldaan door een historische herfacturatie',f.number; END IF;
 IF st.uncertain THEN RAISE EXCEPTION 'De bestaande bankkoppeling van factuur % is niet eenduidig; controleer eerst die boeking',f.number; END IF;
 IF st.bank_rest<=0 THEN RAISE EXCEPTION 'Deze factuur heeft al een betaling'; END IF;
 SELECT sum(w.paid_amount) INTO card FROM public.invoices li JOIN public.work_orders w ON (w.id=li.work_order_id OR w.id=ANY(coalesce(li.extra_work_order_ids,'{}'::uuid[])))
  WHERE li.id=st.local_invoice_id AND li.tenant_id=t.tenant_id AND w.tenant_id=t.tenant_id AND w.paid_at IS NOT NULL AND w.paid_method ~* '(bancontact|kaart|card|visa|master|maestro|payconiq)';
 IF card IS DISTINCT FROM _gross THEN RAISE EXCEPTION 'Het bruto bedrag (%) is niet het kaartbedrag op de werkbon van deze factuur (%)',_gross,coalesce(card,0); END IF;
 fee:=round(_gross-t.amount,2);
 IF fee<0 OR fee>round(_gross*0.1,2) THEN RAISE EXCEPTION 'Bruto bedrag past niet bij deze verrichting'; END IF;
 proven:=public.fin_gross_in_description(t.description,_gross);
 IF fee>0 AND NOT proven AND NOT coalesce(_fee_confirmed,false) THEN RAISE EXCEPTION 'Het bruto bedrag staat niet in de mededeling: bevestig de commissie (%) met de terminal- of CCV-afrekening',fee; END IF;
 IF round(_gross-st.bank_rest,2)<>_excess THEN RAISE EXCEPTION 'Te veel ontvangen (%) moet exact het bruto bedrag (%) min het nog af te letteren bedrag (%) zijn',_excess,_gross,st.bank_rest; END IF;
 IF coalesce(_account,'') !~ '^(46|48|499)' OR NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=_account AND active) THEN RAISE EXCEPTION 'Kies een actieve schuld- of wachtrekening (46…, 48… of 499…) voor het te veel ontvangen bedrag'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=t.bank_account AND active) THEN RAISE EXCEPTION 'Actieve bankrekening ontbreekt'; END IF;
 IF fee>0 AND NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number='653000' AND active) THEN RAISE EXCEPTION 'Rekening 653000 (bankkosten) ontbreekt'; END IF;
 counter:=public.fin_active_control_account(t.company_id,'verkoop');
 key_value:=CASE WHEN t.dedupe_key LIKE 'ponto:%' THEN substr(t.dedupe_key,7) ELSE 'finance:'||t.id::text END;
 INSERT INTO public.ponto_reconciliations(tenant_id,transaction_key,amount,payment_ref,paid_at) VALUES(t.tenant_id,key_value,t.amount,t.description,t.tx_date::timestamp AT TIME ZONE 'Europe/Brussels') ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RAISE EXCEPTION 'Deze verrichting is al gebruikt'; END IF;
 lines:=jsonb_build_array(
  jsonb_build_object('account',t.bank_account,'debit',t.amount,'credit',0,'description','Netto uitbetaling '||coalesce(t.counterparty,'')),
  jsonb_build_object('account',counter,'debit',0,'credit',st.bank_rest,'description','Factuur '||coalesce(f.number,'')),
  jsonb_build_object('account',_account,'debit',0,'credit',_excess,'description','Te veel ontvangen '||coalesce(f.counterparty,'')||' – factuur '||coalesce(f.number,'')||' (bruto '||to_char(_gross,'FM999999990.00')||')'));
 IF fee>0 THEN lines:=lines||jsonb_build_array(jsonb_build_object('account','653000','debit',fee,'credit',0,'description','Commissie kaartbetaling '||coalesce(t.counterparty,'')||' · factuur '||coalesce(f.number,'')||' · bruto '||to_char(_gross,'FM999999990.00')||' · netto '||to_char(t.amount,'FM999999990.00'))); END IF;
 INSERT INTO public.fin_bank_allocations(transaction_id,company_id,user_id,invoice_id,amount,mode) VALUES(t.id,t.company_id,uid,f.id,st.bank_rest,'paid');
 entry:=public.fin_post_entry(t.company_id,'bank',t.tx_date,'Betaling '||coalesce(f.counterparty,'')||' '||coalesce(f.number,''),f.number,'bank-part',public.fin_bank_part_reference(t.id,0,st.bank_rest),lines);
 UPDATE public.fin_bank_allocations SET entry_id=entry WHERE transaction_id=t.id;
 UPDATE public.fin_bank_tx SET entry_id=entry WHERE id=t.id;
 UPDATE public.fin_invoices SET bank_ref=coalesce(bank_ref,key_value) WHERE id=f.id;
 INSERT INTO public.fin_customer_overpayments(tenant_id,company_id,user_id,invoice_id,transaction_id,entry_id,account,gross,fee,amount) VALUES(t.tenant_id,t.company_id,uid,f.id,t.id,entry,_account,_gross,fee,_excess) RETURNING id INTO new_id;
 INSERT INTO public.fin_audit(company_id,user_id,entity,entity_id,action,detail) VALUES(t.company_id,uid,'bankverrichting',t.id,'betaalde_factuur_bank_gekoppeld',jsonb_build_object('factuur',f.id,'nummer',f.number,'bedrag',st.bank_rest,'bruto',_gross,'commissie',fee,'commissie_bewijs',CASE WHEN fee=0 THEN NULL WHEN proven THEN 'mededeling' ELSE 'bevestigd door beheerder' END,'te_veel_ontvangen',_excess,'rekening',_account));
 RETURN jsonb_build_object('entryId',entry,'overpaymentId',new_id,'linked',st.bank_rest,'fee',fee,'excess',_excess);
END $fn$;
REVOKE ALL ON FUNCTION public.fin_settle_paid_with_overpayment(uuid,uuid,numeric,numeric,text,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fin_settle_paid_with_overpayment(uuid,uuid,numeric,numeric,text,boolean) TO authenticated, service_role;

-- De bankkoppeling ongedaan maken (fin_undo_bank_allocations) neemt het vastgelegde teveel mee terug, vóór de boeking verdwijnt.
CREATE FUNCTION public.fin_drop_overpayment_with_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
BEGIN
 DELETE FROM public.fin_customer_overpayments WHERE transaction_id=OLD.transaction_id AND invoice_id=OLD.invoice_id;
 RETURN OLD;
END $fn$;
CREATE TRIGGER a1_drop_overpayment AFTER DELETE ON public.fin_bank_allocations FOR EACH ROW WHEN (OLD.invoice_id IS NOT NULL) EXECUTE FUNCTION public.fin_drop_overpayment_with_link();
REVOKE ALL ON FUNCTION public.fin_drop_overpayment_with_link() FROM PUBLIC, anon, authenticated;

-- Nagekeken met verplichte toelichting; boekt niets en betaalt niets terug.
CREATE FUNCTION public.fin_review_overpayment(_id uuid, _note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE o public.fin_customer_overpayments; uid uuid:=auth.uid();
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 SELECT * INTO o FROM public.fin_customer_overpayments WHERE id=_id AND public.owns_company(company_id) AND tenant_id=public.current_tenant_id() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Te veel ontvangen bedrag niet gevonden'; END IF;
 IF btrim(coalesce(_note,''))='' OR char_length(_note)>500 THEN RAISE EXCEPTION 'Noteer kort wat er met het bedrag gebeurt'; END IF;
 UPDATE public.fin_customer_overpayments SET reviewed_at=now(), reviewed_by=uid, review_note=btrim(_note) WHERE id=o.id;
 INSERT INTO public.fin_audit(company_id,user_id,entity,entity_id,action,detail) VALUES(o.company_id,uid,'factuur',o.invoice_id,'te_veel_ontvangen_nagekeken',jsonb_build_object('bedrag',o.amount,'toelichting',btrim(_note)));
END $fn$;
REVOKE ALL ON FUNCTION public.fin_review_overpayment(uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fin_review_overpayment(uuid,text) TO authenticated, service_role;

-- Betwist kaartbedrag: alleen het zekere factuurdeel wordt gekoppeld. De rest van de ontvangst blijft ongeboekt en geblokkeerd tot de
-- beheerder de betwisting zelf opheft: geen verschil, opbrengst, klanttegoed of terugbetaling.
CREATE TABLE public.fin_receipt_reviews (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES public.tenants(id),
 company_id uuid NOT NULL REFERENCES public.companies(id),
 user_id uuid NOT NULL,
 transaction_id uuid NOT NULL REFERENCES public.fin_bank_tx(id),
 invoice_id uuid NOT NULL REFERENCES public.fin_invoices(id),
 gross numeric(12,2) NOT NULL CHECK (gross>0),
 fee numeric(12,2) NOT NULL CHECK (fee>=0),
 linked numeric(12,2) NOT NULL CHECK (linked>0),
 disputed numeric(12,2) NOT NULL CHECK (disputed>0),
 bank_open numeric(12,2) NOT NULL CHECK (bank_open>0),
 note text NOT NULL CHECK (btrim(note)<>''),
 created_at timestamptz NOT NULL DEFAULT now(),
 released_at timestamptz,
 released_by uuid,
 release_note text,
 CHECK (disputed=gross-linked AND bank_open=disputed-fee),
 CHECK (released_at IS NULL OR btrim(coalesce(release_note,''))<>'')
);
CREATE UNIQUE INDEX fin_receipt_reviews_open_idx ON public.fin_receipt_reviews(transaction_id) WHERE released_at IS NULL;
CREATE INDEX fin_receipt_reviews_invoice_idx ON public.fin_receipt_reviews(invoice_id);
CREATE INDEX fin_receipt_reviews_tenant_idx ON public.fin_receipt_reviews(tenant_id);
CREATE INDEX fin_receipt_reviews_company_idx ON public.fin_receipt_reviews(company_id);
GRANT SELECT ON public.fin_receipt_reviews TO authenticated;
GRANT ALL ON public.fin_receipt_reviews TO service_role;
ALTER TABLE public.fin_receipt_reviews ENABLE ROW LEVEL SECURITY;
CREATE POLICY admin_read ON public.fin_receipt_reviews FOR SELECT TO authenticated USING ((SELECT public.has_role((SELECT auth.uid()),'admin')) AND public.owns_company(company_id));
CREATE POLICY tenant_isolation ON public.fin_receipt_reviews AS RESTRICTIVE TO authenticated USING (tenant_id=(SELECT public.current_tenant_id())) WITH CHECK (tenant_id=(SELECT public.current_tenant_id()));
CREATE TRIGGER a1_tenant_write_guard BEFORE DELETE OR UPDATE ON public.fin_receipt_reviews FOR EACH ROW EXECUTE FUNCTION public.tg_tenant_write_guard();
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.fin_receipt_reviews FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id();
CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON public.fin_receipt_reviews FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('fin_invoices','invoice_id');

CREATE FUNCTION public.fin_guard_receipt_review() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE tx text;
BEGIN
 IF TG_TABLE_NAME='fin_journal_entries' THEN
  IF NEW.source NOT IN ('bank','bank-part','wacht','wacht-part') OR NEW.source_ref IS NULL THEN RETURN NEW; END IF;
  tx:=split_part(NEW.source_ref,':',1);
 ELSIF TG_TABLE_NAME='fin_bank_tx' THEN tx:=OLD.id::text;
 ELSIF TG_OP='DELETE' THEN tx:=OLD.transaction_id::text;
 ELSE tx:=NEW.transaction_id::text; END IF;
 IF EXISTS(SELECT 1 FROM public.fin_receipt_reviews r WHERE r.transaction_id::text=tx AND r.released_at IS NULL) THEN
  RAISE EXCEPTION 'Deze ontvangst staat in betwisting: hef eerst de betwisting op, er wordt niets van geboekt';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.fin_guard_receipt_review() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER a0_receipt_review BEFORE INSERT OR UPDATE OR DELETE ON public.fin_bank_allocations FOR EACH ROW EXECUTE FUNCTION public.fin_guard_receipt_review();
CREATE TRIGGER a0_receipt_review BEFORE UPDATE OF entry_id, matched_invoice_id, matched_purchase_invoice_id, amount ON public.fin_bank_tx FOR EACH ROW EXECUTE FUNCTION public.fin_guard_receipt_review();
CREATE TRIGGER a0_receipt_review BEFORE INSERT ON public.fin_journal_entries FOR EACH ROW EXECUTE FUNCTION public.fin_guard_receipt_review();

CREATE FUNCTION public.fin_hold_disputed_receipt(_transaction uuid, _invoice uuid, _gross numeric, _note text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE t public.fin_bank_tx; f public.fin_invoices; st record; uid uuid:=auth.uid(); fee numeric; new_id uuid; res jsonb;
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 IF btrim(coalesce(_note,''))='' OR char_length(_note)>500 THEN RAISE EXCEPTION 'Noteer kort waarom het bedrag betwist is'; END IF;
 SELECT * INTO t FROM public.fin_bank_tx WHERE id=_transaction AND user_id=uid AND public.owns_company(company_id) AND tenant_id=public.current_tenant_id() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verrichting niet gevonden'; END IF;
 IF t.amount<=0 OR t.entry_id IS NOT NULL OR t.matched_invoice_id IS NOT NULL OR t.matched_purchase_invoice_id IS NOT NULL
  OR EXISTS(SELECT 1 FROM public.fin_bank_allocations WHERE transaction_id=t.id) THEN RAISE EXCEPTION 'Deze verrichting is al verwerkt of is geen ontvangst'; END IF;
 SELECT * INTO f FROM public.fin_invoices WHERE id=_invoice AND company_id=t.company_id AND user_id=uid FOR UPDATE;
 IF NOT FOUND OR f.doc_type<>'factuur' OR f.direction<>'verkoop' OR f.status<>'betaald' THEN RAISE EXCEPTION 'Kies een betaald gemarkeerde verkoopfactuur'; END IF;
 SELECT * INTO st FROM public.fin_bank_link_status(t.company_id,f.id);
 IF st.invoice_id IS NULL OR st.historic OR st.uncertain OR st.bank_rest<=0 THEN RAISE EXCEPTION 'Van deze factuur is niets eenduidig meer af te letteren'; END IF;
 IF _gross IS NULL OR st.card_paid<>_gross THEN RAISE EXCEPTION 'Het bruto bedrag (%) is niet het kaartbedrag op de werkbon van deze factuur (%)',_gross,st.card_paid; END IF;
 fee:=round(_gross-t.amount,2);
 IF fee<0 OR fee>round(_gross*0.1,2) THEN RAISE EXCEPTION 'Bruto bedrag past niet bij deze verrichting'; END IF;
 IF t.amount<=st.bank_rest THEN RAISE EXCEPTION 'Er is geen bedrag boven de factuur om in betwisting te houden'; END IF;
 res:=public.fin_split_bank_payment(t.id,jsonb_build_array(jsonb_build_object('type','paid','id',f.id,'amount',st.bank_rest)));
 INSERT INTO public.fin_receipt_reviews(tenant_id,company_id,user_id,transaction_id,invoice_id,gross,fee,linked,disputed,bank_open,note)
  VALUES(t.tenant_id,t.company_id,uid,t.id,f.id,_gross,fee,st.bank_rest,round(_gross-st.bank_rest,2),round(t.amount-st.bank_rest,2),btrim(_note)) RETURNING id INTO new_id;
 INSERT INTO public.fin_audit(company_id,user_id,entity,entity_id,action,detail) VALUES(t.company_id,uid,'bankverrichting',t.id,'ontvangst_in_betwisting',
  jsonb_build_object('factuur',f.id,'nummer',f.number,'gekoppeld',st.bank_rest,'bruto',_gross,'commissie_niet_geboekt',fee,'betwist',round(_gross-st.bank_rest,2),'bank_ongeboekt',round(t.amount-st.bank_rest,2),'toelichting',btrim(_note)));
 RETURN res||jsonb_build_object('reviewId',new_id,'linked',st.bank_rest,'disputed',round(_gross-st.bank_rest,2),'bankOpen',round(t.amount-st.bank_rest,2));
END $fn$;
REVOKE ALL ON FUNCTION public.fin_hold_disputed_receipt(uuid,uuid,numeric,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fin_hold_disputed_receipt(uuid,uuid,numeric,text) TO authenticated, service_role;

-- Betwisting opheffen boekt niets; de rest van de ontvangst staat daarna gewoon weer bij Te verwerken.
CREATE FUNCTION public.fin_release_receipt_review(_id uuid, _note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE r public.fin_receipt_reviews; uid uuid:=auth.uid();
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 IF btrim(coalesce(_note,''))='' OR char_length(_note)>500 THEN RAISE EXCEPTION 'Noteer kort wat er beslist is'; END IF;
 SELECT * INTO r FROM public.fin_receipt_reviews WHERE id=_id AND released_at IS NULL AND public.owns_company(company_id) AND tenant_id=public.current_tenant_id() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Betwiste ontvangst niet gevonden'; END IF;
 UPDATE public.fin_receipt_reviews SET released_at=now(), released_by=uid, release_note=btrim(_note) WHERE id=r.id;
 INSERT INTO public.fin_audit(company_id,user_id,entity,entity_id,action,detail) VALUES(r.company_id,uid,'bankverrichting',r.transaction_id,'betwisting_opgeheven',jsonb_build_object('factuur',r.invoice_id,'betwist',r.disputed,'toelichting',btrim(_note)));
END $fn$;
REVOKE ALL ON FUNCTION public.fin_release_receipt_review(uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fin_release_receipt_review(uuid,text) TO authenticated, service_role;

-- Gekozen, al opgehaalde Ponto-ontvangsten in Boekhouding klaarzetten: alleen ter controle, nooit meteen geboekt.
ALTER TABLE public.fin_bank_tx ADD COLUMN review_only boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.fin_bank_tx.review_only IS 'Door de beheerder geselecteerd uit de opgehaalde Ponto-verrichtingen: nooit automatisch afletteren of boeken';

-- Leest alleen. De boekhoudrekening komt uit de eerdere verrichtingen van dezelfde Ponto-rekening; is die niet eenduidig, dan kan de regel niet klaargezet worden.
CREATE FUNCTION public.fin_ponto_receipts_pending(_company uuid)
RETURNS TABLE(transaction_key text, execution_date date, amount numeric, remittance text, counterpart_name text, bank_account text, state text)
LANGUAGE sql STABLE SET search_path TO 'public' AS $fn$
 WITH co AS (SELECT c.id, c.tenant_id FROM public.companies c WHERE c.id=_company AND c.tenant_id=public.current_tenant_id()),
 acc AS (SELECT split_part(b.dedupe_key,':',2) AS account_id, min(b.bank_account) AS nr, count(DISTINCT coalesce(b.bank_account,'')) AS n
  FROM public.fin_bank_tx b JOIN co ON co.id=b.company_id WHERE b.dedupe_key LIKE 'ponto:%' GROUP BY 1)
 SELECT p.transaction_key, p.execution_date, p.amount, p.remittance, p.counterpart_name, CASE WHEN a.n=1 THEN a.nr END,
  CASE WHEN p.execution_date IS NULL THEN 'datum_ontbreekt'
   WHEN a.n IS DISTINCT FROM 1 OR a.nr IS NULL THEN 'rekening_onbekend'
   WHEN EXISTS(SELECT 1 FROM public.ponto_reconciliations r WHERE r.transaction_key=p.transaction_key) THEN 'al_gekoppeld'
   WHEN EXISTS(SELECT 1 FROM public.fin_bank_tx b WHERE b.company_id=co.id AND b.bank_account=a.nr AND b.tx_date=p.execution_date AND b.amount=p.amount AND b.dedupe_key NOT LIKE 'ponto:%') THEN 'mogelijk_dubbel'
   ELSE 'klaar' END
 FROM public.ponto_transactions p JOIN co ON co.tenant_id=p.tenant_id LEFT JOIN acc a ON a.account_id=p.account_id
 WHERE p.amount>0 AND NOT EXISTS(SELECT 1 FROM public.fin_bank_tx b WHERE b.company_id=co.id AND b.dedupe_key='ponto:'||p.transaction_key)
 ORDER BY p.transaction_key
$fn$;
REVOKE ALL ON FUNCTION public.fin_ponto_receipts_pending(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fin_ponto_receipts_pending(uuid) TO authenticated, service_role;

CREATE FUNCTION public.fin_import_ponto_receipts(_company uuid, _keys text[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE uid uuid:=auth.uid(); tenant uuid; k text; p public.ponto_transactions; b public.fin_bank_tx; nr text; n int; new_id uuid; added int:=0; existing int:=0; total_amount numeric:=0;
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 IF _keys IS NULL OR coalesce(array_length(_keys,1),0)=0 OR array_length(_keys,1)>50 THEN RAISE EXCEPTION 'Kies 1 tot 50 ontvangsten'; END IF;
 IF array_position(_keys,NULL) IS NOT NULL OR (SELECT count(DISTINCT x) FROM unnest(_keys) x)<>array_length(_keys,1) THEN RAISE EXCEPTION 'Elke ontvangst mag maar één keer gekozen worden'; END IF;
 SELECT tenant_id INTO tenant FROM public.companies WHERE id=_company AND user_id=uid AND public.owns_company(id) AND tenant_id=public.current_tenant_id() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Boekhouding niet gevonden'; END IF;
 FOR k IN SELECT x FROM unnest(_keys) x ORDER BY x LOOP
  SELECT * INTO p FROM public.ponto_transactions WHERE transaction_key=k AND tenant_id=tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'Deze ontvangst is niet via Ponto opgehaald'; END IF;
  IF p.amount<=0 THEN RAISE EXCEPTION 'Alleen ontvangsten kunnen zo klaargezet worden'; END IF;
  IF p.execution_date IS NULL THEN RAISE EXCEPTION 'De bankdatum ontbreekt bij Ponto; deze ontvangst wordt niet klaargezet'; END IF;
  SELECT * INTO b FROM public.fin_bank_tx WHERE dedupe_key='ponto:'||k AND tenant_id=tenant LIMIT 1;
  IF FOUND THEN
   IF b.company_id<>_company OR b.amount<>p.amount THEN RAISE EXCEPTION 'Deze ontvangst staat al anders in een boekhouding; controleer eerst die verrichting'; END IF;
   existing:=existing+1; CONTINUE;
  END IF;
  IF EXISTS(SELECT 1 FROM public.ponto_reconciliations WHERE transaction_key=k) THEN RAISE EXCEPTION 'De ontvangst van % op % is al aan een factuur gekoppeld; haal ze op met de gewone Ponto-ophaling',p.amount,p.execution_date; END IF;
  SELECT count(DISTINCT coalesce(x.bank_account,'')), min(x.bank_account) INTO n, nr FROM public.fin_bank_tx x WHERE x.company_id=_company AND x.dedupe_key LIKE 'ponto:%' AND split_part(x.dedupe_key,':',2)=p.account_id;
  IF n<>1 OR nr IS NULL OR NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=_company AND number=nr AND active) THEN RAISE EXCEPTION 'De boekhoudrekening van deze Ponto-rekening is niet eenduidig'; END IF;
  IF EXISTS(SELECT 1 FROM public.fin_bank_tx x WHERE x.company_id=_company AND x.bank_account=nr AND x.tx_date=p.execution_date AND x.amount=p.amount AND x.dedupe_key NOT LIKE 'ponto:%') THEN
   RAISE EXCEPTION 'Op % staat al een ontvangst van % uit een ander bestand; controleer eerst of het dezelfde is',p.execution_date,p.amount; END IF;
  INSERT INTO public.fin_bank_tx(tenant_id,user_id,company_id,bank_account,tx_date,amount,counterparty,description,dedupe_key,review_only)
   VALUES(tenant,uid,_company,nr,p.execution_date,p.amount,p.counterpart_name,left(p.remittance,1000),'ponto:'||k,true) ON CONFLICT (company_id,dedupe_key) DO NOTHING RETURNING id INTO new_id;
  IF new_id IS NULL THEN existing:=existing+1; CONTINUE; END IF;
  IF EXISTS(SELECT 1 FROM public.fin_bank_tx WHERE id=new_id AND (entry_id IS NOT NULL OR matched_invoice_id IS NOT NULL OR matched_purchase_invoice_id IS NOT NULL)) THEN RAISE EXCEPTION 'Deze ontvangst zou meteen geboekt worden; er is niets klaargezet'; END IF;
  INSERT INTO public.fin_audit(company_id,user_id,entity,entity_id,action,detail) VALUES(_company,uid,'bankverrichting',new_id,'ponto_ontvangst_klaargezet',jsonb_build_object('sleutel',k,'bedrag',p.amount,'datum',p.execution_date,'rekening',nr));
  added:=added+1; total_amount:=total_amount+p.amount; new_id:=NULL;
 END LOOP;
 RETURN jsonb_build_object('added',added,'existing',existing,'total',total_amount);
END $fn$;
REVOKE ALL ON FUNCTION public.fin_import_ponto_receipts(uuid,text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fin_import_ponto_receipts(uuid,text[]) TO authenticated, service_role;
