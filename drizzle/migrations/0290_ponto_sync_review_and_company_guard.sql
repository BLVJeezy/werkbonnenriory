-- De uurlijkse Ponto-controle blijft binnen één bedrijf en raakt nooit een ontvangst die ter controle klaarstaat of in betwisting is.
-- Dezelfde sleutelvergrendeling in het klaarzetten en in de controle: wie eerst komt, wint; nooit allebei.
CREATE OR REPLACE FUNCTION public.fin_ponto_key_reserved(_key text)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO 'public' AS $$
 SELECT EXISTS(SELECT 1 FROM public.fin_bank_tx b WHERE b.dedupe_key='ponto:'||_key AND b.tenant_id=public.default_tenant_id()
  AND (b.review_only OR EXISTS(SELECT 1 FROM public.fin_receipt_reviews r WHERE r.transaction_id=b.id AND r.released_at IS NULL)))
$$;
REVOKE ALL ON FUNCTION public.fin_ponto_key_reserved(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fin_ponto_key_reserved(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.reconcile_sales_payment(p_id uuid, p_key text, p_amount numeric, p_ref text, p_date timestamptz)
RETURNS boolean LANGUAGE plpgsql SET search_path TO 'public' AS $fn$
DECLARE r public.invoices; tx uuid; tenant uuid:=public.default_tenant_id();
BEGIN
 IF tenant IS NULL OR p_key IS NULL THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ponto:'||p_key,0));
 IF public.fin_ponto_key_reserved(p_key) THEN RETURN false; END IF;
 SELECT * INTO r FROM public.invoices WHERE id=p_id AND tenant_id=tenant FOR UPDATE;
 IF NOT FOUND OR r.kind='creditnota' OR p_amount<=0 OR abs((r.total-coalesce(r.paid_amount,0))-p_amount)>=0.005 THEN RETURN false; END IF;
 INSERT INTO public.ponto_reconciliations(transaction_key,invoice_id,amount,payment_ref,paid_at,tenant_id) VALUES(p_key,p_id,p_amount,p_ref,p_date,tenant) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE public.invoices SET paid_amount=r.total,paid_at=p_date WHERE id=p_id;
 IF auth.uid() IS NULL OR public.has_role(auth.uid(),'admin') THEN
  FOR tx IN SELECT id FROM public.fin_bank_tx WHERE dedupe_key='ponto:'||p_key AND tenant_id=tenant LOOP PERFORM public.fin_book_reconciled_sales_tx(tx); END LOOP;
 END IF;
 RETURN true;
END $fn$;

CREATE OR REPLACE FUNCTION public.reconcile_purchase_payment(p_id uuid, p_key text, p_amount numeric, p_ref text, p_date timestamptz)
RETURNS boolean LANGUAGE plpgsql SET search_path TO 'public' AS $fn$
DECLARE r public.purchase_invoices; tenant uuid:=public.default_tenant_id();
BEGIN
 IF tenant IS NULL OR p_key IS NULL THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ponto:'||p_key,0));
 IF public.fin_ponto_key_reserved(p_key) THEN RETURN false; END IF;
 SELECT * INTO r FROM public.purchase_invoices WHERE id=p_id AND tenant_id=tenant FOR UPDATE;
 IF NOT FOUND OR r.status NOT IN ('goedgekeurd','betaling_klaargezet') OR abs(abs(r.total)-r.bank_paid_base-abs(p_amount)) >= 0.005 OR (r.kind='factuur' AND p_amount>=0) OR (r.kind='creditnota' AND p_amount<=0) THEN RETURN false; END IF;
 INSERT INTO public.ponto_reconciliations(transaction_key,purchase_invoice_id,amount,payment_ref,paid_at,tenant_id) VALUES(p_key,p_id,p_amount,p_ref,p_date,tenant) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE public.purchase_invoices SET status='betaald',paid_at=p_date,bank_transaction_key=p_key,bank_payment_ref=p_ref WHERE id=p_id;
 RETURN true;
END $fn$;

CREATE OR REPLACE FUNCTION public.fin_import_ponto_receipts(_company uuid, _keys text[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE uid uuid:=auth.uid(); tenant uuid; k text; p public.ponto_transactions; b public.fin_bank_tx; nr text; n int; new_id uuid; added int:=0; existing int:=0; total_amount numeric:=0;
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 IF _keys IS NULL OR coalesce(array_length(_keys,1),0)=0 OR array_length(_keys,1)>50 THEN RAISE EXCEPTION 'Kies 1 tot 50 ontvangsten'; END IF;
 IF array_position(_keys,NULL) IS NOT NULL OR (SELECT count(DISTINCT x) FROM unnest(_keys) x)<>array_length(_keys,1) THEN RAISE EXCEPTION 'Elke ontvangst mag maar één keer gekozen worden'; END IF;
 FOR k IN SELECT x FROM unnest(_keys) x ORDER BY x LOOP PERFORM pg_advisory_xact_lock(hashtextextended('ponto:'||k,0)); END LOOP;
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
