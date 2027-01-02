-- Afletterfuncties: bank-rest uit werkelijke koppelingen, geen stille afronding, en elke opzoeking binnen het eigen bedrijf.
-- owns_company kijkt alleen naar de eigenaar; deze functies draaien met verhoogde rechten en bakenen het bedrijf dus zelf af.
CREATE FUNCTION public.fin_is_card_receipt(_counterparty text, _description text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $fn$
 SELECT (coalesce(_counterparty,'')||' '||coalesce(_description,'')) ~* '(\mccv\M|europabank|worldline|bancontact|payconiq|sumup|viva wallet|mollie|bruto:)'
$fn$;
REVOKE ALL ON FUNCTION public.fin_is_card_receipt(text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fin_is_card_receipt(text,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fin_local_invoice_id(_tenant uuid, _source_ref text, _number text, _normalize boolean DEFAULT false) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path TO 'public' AS $fn$
DECLARE v uuid; n int;
BEGIN
 IF _tenant IS NULL THEN RETURN NULL; END IF;
 SELECT i.id INTO v FROM public.invoices i WHERE i.kind='factuur' AND i.tenant_id=_tenant AND ('wb-'||i.id::text)=_source_ref;
 IF v IS NOT NULL OR _number IS NULL OR btrim(_number)='' THEN RETURN v; END IF;
 SELECT count(*), min(i.id::text)::uuid INTO n, v FROM public.invoices i WHERE i.kind='factuur' AND i.tenant_id=_tenant
  AND CASE WHEN _normalize THEN regexp_replace(upper(i.number),'\s','','g')=regexp_replace(upper(_number),'\s','','g') ELSE i.number=_number END;
 IF n>1 THEN RAISE EXCEPTION 'Factuurnummer is niet uniek'; END IF;
 RETURN v;
END $fn$;
REVOKE ALL ON FUNCTION public.fin_local_invoice_id(uuid,text,text,boolean) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fin_split_bank_payment(_transaction uuid, _allocations jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
 t public.fin_bank_tx;
 p public.purchase_invoices;
 f public.fin_invoices;
 local public.invoices;
 uid uuid:=auth.uid();
 a jsonb;
 invoice_total numeric;
 paid numeric;
 part numeric;
 parts numeric:=0;
 parts_aankoop numeric:=0;
 parts_verkoop numeric:=0;
 allocated numeric:=0;
 direction_value text;
 counter_aankoop text;
 counter_verkoop text;
 entry uuid;
 key_value text;
 refs text:='';
 names text:='';
 is_riory boolean;
 card_part numeric:=0;
 wb_card numeric;
 is_card boolean;
 journal_lines jsonb;
 st record;
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 IF jsonb_typeof(_allocations) IS DISTINCT FROM 'array' OR jsonb_array_length(_allocations)<1 OR jsonb_array_length(_allocations)>50 THEN RAISE EXCEPTION 'Kies 1 tot 50 facturen'; END IF;
 SELECT * INTO t FROM public.fin_bank_tx WHERE id=_transaction AND user_id=uid AND public.owns_company(company_id) AND tenant_id=public.current_tenant_id() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verrichting niet gevonden'; END IF;
 IF t.amount=0 OR t.entry_id IS NOT NULL OR t.matched_invoice_id IS NOT NULL OR t.matched_purchase_invoice_id IS NOT NULL THEN RAISE EXCEPTION 'Deze verrichting is al verwerkt of heeft geen bedrag'; END IF;
 direction_value:=CASE WHEN t.amount<0 THEN 'aankoop' ELSE 'verkoop' END;
 counter_aankoop:=public.fin_active_control_account(t.company_id,'aankoop');
 counter_verkoop:=public.fin_active_control_account(t.company_id,'verkoop');
 is_riory:=EXISTS(SELECT 1 FROM public.companies WHERE id=t.company_id AND lower(trim(name))='riory bv');
 IF NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=t.bank_account AND active) THEN RAISE EXCEPTION 'Actieve bankrekening ontbreekt'; END IF;
 key_value:=CASE WHEN t.dedupe_key LIKE 'ponto:%' THEN substr(t.dedupe_key,7) ELSE 'finance:'||t.id::text END;
 IF EXISTS(SELECT 1 FROM public.ponto_reconciliations WHERE transaction_key=key_value AND tenant_id IS DISTINCT FROM t.tenant_id) THEN RAISE EXCEPTION 'Deze verrichting is al gebruikt'; END IF;
 INSERT INTO public.ponto_reconciliations(tenant_id,transaction_key,amount,payment_ref,paid_at) VALUES(t.tenant_id,key_value,t.amount,t.description,t.tx_date::timestamp AT TIME ZONE 'Europe/Brussels') ON CONFLICT DO NOTHING;
 IF NOT FOUND AND NOT EXISTS(SELECT 1 FROM public.fin_bank_allocations WHERE transaction_id=t.id) THEN RAISE EXCEPTION 'Deze verrichting is al gebruikt'; END IF;
 SELECT coalesce(sum(amount),0) INTO allocated FROM public.fin_bank_allocations WHERE transaction_id=t.id;
 FOR a IN SELECT value FROM jsonb_array_elements(_allocations) ORDER BY value->>'id' LOOP
  part:=(a->>'amount')::numeric;
  IF part IS NULL OR part<=0 OR part<>round(part,2) THEN RAISE EXCEPTION 'Vul een positief bedrag met maximaal twee decimalen in'; END IF;
  parts:=parts+part;
  IF a->>'type'='purchase' THEN
   IF NOT is_riory OR direction_value<>'aankoop' THEN RAISE EXCEPTION 'Aankoopfacturen uit deze app horen bij Riory BV'; END IF;
   SELECT * INTO p FROM public.purchase_invoices WHERE id=(a->>'id')::uuid AND tenant_id=t.tenant_id FOR UPDATE;
   IF NOT FOUND OR p.kind<>'factuur' OR p.status NOT IN ('goedgekeurd','betaling_klaargezet') THEN RAISE EXCEPTION 'Kies goedgekeurde, onbetaalde aankoopfacturen'; END IF;
   SELECT coalesce(sum(-amount),0)+p.bank_paid_base INTO paid FROM public.ponto_reconciliations WHERE purchase_invoice_id=p.id AND tenant_id=t.tenant_id;
   paid:=paid+coalesce((SELECT sum(amount) FROM public.fin_bank_allocations WHERE purchase_invoice_id=p.id),0);
   IF part>round(p.total-paid,2) THEN RAISE EXCEPTION 'Bedrag overschrijdt saldo van aankoopfactuur %',p.invoice_number; END IF;
   INSERT INTO public.fin_bank_allocations(transaction_id,company_id,user_id,purchase_invoice_id,amount,mode) VALUES(t.id,t.company_id,uid,p.id,part,'purchase') ON CONFLICT(transaction_id,purchase_invoice_id) WHERE purchase_invoice_id IS NOT NULL DO UPDATE SET amount=fin_bank_allocations.amount+EXCLUDED.amount;
   UPDATE public.purchase_invoices SET status=CASE WHEN paid+part>=total THEN 'betaald' ELSE 'goedgekeurd' END,paid_at=CASE WHEN paid+part>=total THEN t.tx_date::timestamp AT TIME ZONE 'Europe/Brussels' ELSE NULL END,bank_transaction_key=key_value,bank_payment_ref=t.description WHERE id=p.id AND tenant_id=t.tenant_id;
   parts_aankoop:=parts_aankoop+part;
   refs:=refs||CASE WHEN refs='' THEN '' ELSE ', ' END||coalesce(p.invoice_number,''); names:=names||CASE WHEN names='' THEN '' ELSE ', ' END||coalesce(p.supplier_name,'');
  ELSIF a->>'type'='finance' THEN
   SELECT * INTO f FROM public.fin_invoices WHERE id=(a->>'id')::uuid AND company_id=t.company_id AND user_id=uid FOR UPDATE;
   IF NOT FOUND OR f.doc_type NOT IN ('factuur','creditnota')
      OR (f.doc_type='factuur' AND f.direction<>direction_value)
      OR (f.doc_type='creditnota' AND f.direction=direction_value) THEN
    RAISE EXCEPTION 'Factuur of creditnota past niet bij deze verrichting';
   END IF;
   IF f.direction='aankoop' AND t.amount>0 AND public.fin_is_card_receipt(t.counterparty,t.description) THEN RAISE EXCEPTION 'Een kaartontvangst van klanten hoort nooit bij een aankoopcreditnota'; END IF;
   SELECT round(abs(coalesce(sum(ex_vat+vat),0)),2) INTO invoice_total FROM public.fin_invoice_lines WHERE invoice_id=f.id;
   paid:=f.paid_amount; local:=NULL;
   IF f.doc_type='factuur' AND f.direction='verkoop' AND is_riory THEN
    SELECT * INTO local FROM public.invoices WHERE id=public.fin_local_invoice_id(t.tenant_id,f.source_ref,f.number,false) AND tenant_id=t.tenant_id FOR UPDATE;
    IF local.id IS NOT NULL THEN
     IF abs(local.total-invoice_total)>0.005 THEN RAISE EXCEPTION 'Factuurbedragen verschillen'; END IF;
     paid:=local.paid_amount;
    END IF;
   END IF;
   card_part:=0;
   is_card:=t.amount>0 AND (coalesce(t.counterparty,'')||' '||coalesce(t.description,'')) ~* '(ccv|europabank|worldline|bancontact|payconiq|sumup|viva wallet|mollie|bruto:)';
   IF is_card AND local.id IS NOT NULL THEN
    SELECT coalesce(sum(w.paid_amount),0) INTO wb_card FROM public.work_orders w WHERE w.tenant_id=t.tenant_id AND (w.id=local.work_order_id OR w.id=ANY(coalesce(local.extra_work_order_ids,'{}'::uuid[]))) AND w.paid_at IS NOT NULL AND w.paid_method ~* '(bancontact|kaart|card|visa|master|maestro|payconiq)';
    wb_card:=wb_card-coalesce((SELECT sum(amount) FROM public.fin_bank_allocations WHERE invoice_id=f.id AND mode='paid'),0);
    card_part:=greatest(0,least(part,round(wb_card,2)));
   END IF;
   IF part-card_part>round(invoice_total-paid,2)+0.005 THEN RAISE EXCEPTION 'Bedrag overschrijdt saldo van % %',CASE WHEN f.doc_type='creditnota' THEN 'creditnota' ELSE 'factuur' END,f.number; END IF;
   part:=part-card_part;
   IF card_part>0 THEN INSERT INTO public.fin_bank_allocations(transaction_id,company_id,user_id,invoice_id,amount,mode) VALUES(t.id,t.company_id,uid,f.id,card_part+part,CASE WHEN part>0 THEN 'finance' ELSE 'paid' END) ON CONFLICT(transaction_id,invoice_id) WHERE invoice_id IS NOT NULL DO UPDATE SET amount=fin_bank_allocations.amount+EXCLUDED.amount; END IF;
   IF card_part=0 THEN INSERT INTO public.fin_bank_allocations(transaction_id,company_id,user_id,invoice_id,amount,mode) VALUES(t.id,t.company_id,uid,f.id,part,'finance') ON CONFLICT(transaction_id,invoice_id) WHERE invoice_id IS NOT NULL DO UPDATE SET amount=fin_bank_allocations.amount+EXCLUDED.amount;
   END IF;
   UPDATE public.fin_invoices SET paid_amount=round(paid+part,2),status=CASE WHEN round(paid+part,2)>=invoice_total-0.005 THEN 'betaald' ELSE 'open' END,paid_at=CASE WHEN round(paid+part,2)>=invoice_total-0.005 THEN t.tx_date ELSE NULL END,bank_ref=key_value WHERE id=f.id;
   IF local.id IS NOT NULL THEN UPDATE public.invoices SET paid_amount=round(paid+part,2),paid_at=CASE WHEN round(paid+part,2)>=invoice_total-0.005 THEN t.tx_date::timestamp AT TIME ZONE 'Europe/Brussels' ELSE paid_at END WHERE id=local.id AND tenant_id=t.tenant_id; END IF;
   part:=part+card_part;
   IF f.direction='aankoop' THEN parts_aankoop:=parts_aankoop+part; ELSE parts_verkoop:=parts_verkoop+part; END IF;
   refs:=refs||CASE WHEN refs='' THEN '' ELSE ', ' END||coalesce(f.number,''); names:=names||CASE WHEN names='' THEN '' ELSE ', ' END||coalesce(f.counterparty,'');
  ELSIF a->>'type' IN ('paid','paid_cash') THEN
   SELECT * INTO f FROM public.fin_invoices WHERE id=(a->>'id')::uuid AND company_id=t.company_id AND user_id=uid FOR UPDATE;
   IF NOT FOUND OR f.doc_type<>'factuur' OR f.direction<>direction_value OR f.status<>'betaald' THEN RAISE EXCEPTION 'Kies een betaald gemarkeerde factuur die bij deze verrichting past'; END IF;
   -- Betaald door de klant, bank nog niet (volledig) gekoppeld: alleen het werkelijke restsaldo, het betaalde bedrag wijzigt niet.
   SELECT * INTO st FROM public.fin_bank_link_status(t.company_id,f.id);
   IF st.invoice_id IS NULL OR st.historic THEN RAISE EXCEPTION 'Factuur % is al voldaan door een historische herfacturatie',f.number; END IF;
   IF st.uncertain THEN RAISE EXCEPTION 'De bestaande bankkoppeling van factuur % is niet eenduidig; controleer eerst die boeking',f.number; END IF;
   -- 'paid_cash': een echte storting van cash die op de werkbon ontvangen is; apart van kaart en overschrijving.
   IF a->>'type'='paid_cash' THEN
    IF t.amount<=0 THEN RAISE EXCEPTION 'Een cashstorting is een ontvangst op de bank'; END IF;
    IF part>st.cash_rest THEN RAISE EXCEPTION 'Bedrag overschrijdt de nog niet gestorte cash van factuur % (nog % te verantwoorden)',f.number,st.cash_rest; END IF;
   ELSIF part>st.bank_rest THEN RAISE EXCEPTION 'Bedrag overschrijdt het nog niet afgeletterde deel van factuur % (nog % af te letteren)',f.number,st.bank_rest; END IF;
   IF EXISTS(SELECT 1 FROM public.fin_bank_allocations x WHERE x.transaction_id=t.id AND x.invoice_id=f.id AND x.mode IS DISTINCT FROM a->>'type') THEN RAISE EXCEPTION 'Factuur % is op deze verrichting al op een andere manier gekoppeld',f.number; END IF;
   INSERT INTO public.fin_audit(company_id,user_id,entity,entity_id,action,detail) VALUES(t.company_id,uid,'bankverrichting',t.id,'betaalde_factuur_bank_gekoppeld',jsonb_build_object('factuur',f.id,'nummer',f.number,'bedrag',part,'soort',a->>'type','bank_gekoppeld_voor',st.bank_linked,'nog_af_te_letteren_voor',st.bank_rest,'cash_voor',st.cash_rest));
   INSERT INTO public.fin_bank_allocations(transaction_id,company_id,user_id,invoice_id,amount,mode) VALUES(t.id,t.company_id,uid,f.id,part,a->>'type') ON CONFLICT(transaction_id,invoice_id) WHERE invoice_id IS NOT NULL DO UPDATE SET amount=fin_bank_allocations.amount+EXCLUDED.amount;
   UPDATE public.fin_invoices SET bank_ref=coalesce(bank_ref,key_value) WHERE id=f.id;
   IF f.direction='aankoop' THEN parts_aankoop:=parts_aankoop+part; ELSE parts_verkoop:=parts_verkoop+part; END IF;
   refs:=refs||CASE WHEN refs='' THEN '' ELSE ', ' END||coalesce(f.number,''); names:=names||CASE WHEN names='' THEN '' ELSE ', ' END||coalesce(f.counterparty,'');
  ELSE RAISE EXCEPTION 'Ongeldig factuurtype'; END IF;
 END LOOP;
 IF round(parts+allocated,2)>round(abs(t.amount),2) THEN RAISE EXCEPTION 'De verdeling overschrijdt het nog openstaande bankbedrag'; END IF;
 IF parts_aankoop>0 AND NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=counter_aankoop AND active) THEN RAISE EXCEPTION 'Actieve leveranciersrekening ontbreekt'; END IF;
 IF parts_verkoop>0 AND NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=counter_verkoop AND active) THEN RAISE EXCEPTION 'Actieve klantenrekening ontbreekt'; END IF;
 journal_lines:=jsonb_build_array(jsonb_build_object('account',t.bank_account,'debit',CASE WHEN t.amount>0 THEN parts ELSE 0 END,'credit',CASE WHEN t.amount<0 THEN parts ELSE 0 END));
 IF parts_aankoop>0 THEN
  journal_lines:=journal_lines||jsonb_build_array(jsonb_build_object('account',counter_aankoop,'debit',CASE WHEN t.amount<0 THEN parts_aankoop ELSE 0 END,'credit',CASE WHEN t.amount>0 THEN parts_aankoop ELSE 0 END));
 END IF;
 IF parts_verkoop>0 THEN
  journal_lines:=journal_lines||jsonb_build_array(jsonb_build_object('account',counter_verkoop,'debit',CASE WHEN t.amount<0 THEN parts_verkoop ELSE 0 END,'credit',CASE WHEN t.amount>0 THEN parts_verkoop ELSE 0 END));
 END IF;
 entry:=public.fin_post_entry(t.company_id,'bank',t.tx_date,'Verdeelde betaling '||names,refs,'bank-part',public.fin_bank_part_reference(t.id,allocated,parts),journal_lines);
 UPDATE public.fin_bank_allocations SET entry_id=entry WHERE transaction_id=t.id AND ((invoice_id::text IN (SELECT value->>'id' FROM jsonb_array_elements(_allocations))) OR (purchase_invoice_id::text IN (SELECT value->>'id' FROM jsonb_array_elements(_allocations))));
 UPDATE public.fin_bank_tx SET entry_id=CASE WHEN round(parts+allocated,2)=round(abs(t.amount),2) THEN entry ELSE NULL END WHERE id=t.id;
 RETURN jsonb_build_object('entryId',entry,'invoices',jsonb_array_length(_allocations),'bankRemaining',round(abs(t.amount)-parts-allocated,2));
END $function$;

CREATE OR REPLACE FUNCTION public.fin_reconcile_bank_multi(_transaction uuid, _invoices uuid[], _bank_account text, _counter_account text, _gross numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_variable
DECLARE t public.fin_bank_tx; f public.fin_invoices; local public.invoices; uid uuid:=auth.uid(); fee numeric:=0; diff numeric; lines jsonb; key text; entry uuid;
 total numeric; bal numeric; sumbal numeric:=0; gross numeric; inv uuid; is_riory boolean; dir text; nrs text:=''; names text:=''; first_inv uuid; n int:=0;
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 IF _invoices IS NULL OR array_length(_invoices,1) IS NULL OR array_length(_invoices,1)>50 THEN RAISE EXCEPTION 'Kies 1 tot 50 facturen'; END IF;
 SELECT * INTO t FROM public.fin_bank_tx WHERE id=_transaction AND user_id=uid AND public.owns_company(company_id) AND tenant_id=public.current_tenant_id() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verrichting niet gevonden'; END IF;
 IF t.entry_id IS NOT NULL OR t.matched_invoice_id IS NOT NULL THEN RAISE EXCEPTION 'Deze verrichting is al gekoppeld'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=_bank_account AND active) OR NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=_counter_account AND active) THEN RAISE EXCEPTION 'Kies bestaande actieve grootboekrekeningen'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number='653000' AND active) THEN RAISE EXCEPTION 'Rekening 653000 (bankkosten) ontbreekt'; END IF;
 is_riory:=EXISTS(SELECT 1 FROM public.companies WHERE id=t.company_id AND lower(trim(name))='riory bv');
 key:=CASE WHEN t.dedupe_key LIKE 'ponto:%' THEN substr(t.dedupe_key,7) ELSE 'finance:'||t.id::text END;
 IF EXISTS(SELECT 1 FROM public.ponto_reconciliations WHERE transaction_key=key AND tenant_id IS DISTINCT FROM t.tenant_id) THEN RAISE EXCEPTION 'Deze verrichting is al gebruikt'; END IF;
 IF EXISTS(SELECT 1 FROM public.ponto_reconciliations WHERE transaction_key=key) THEN RAISE EXCEPTION 'Deze verrichting is al gebruikt'; END IF;
 -- Eerst alle saldi bepalen en vergrendelen.
 FOREACH inv IN ARRAY (SELECT array_agg(DISTINCT x) FROM unnest(_invoices) x) LOOP
  SELECT * INTO f FROM public.fin_invoices WHERE id=inv AND company_id=t.company_id AND user_id=uid FOR UPDATE;
  IF NOT FOUND OR f.doc_type<>'factuur' THEN RAISE EXCEPTION 'Kies facturen, geen creditnota'; END IF;
  IF dir IS NULL THEN dir:=f.direction; ELSIF dir<>f.direction THEN RAISE EXCEPTION 'Meng geen aankoop- en verkoopfacturen'; END IF;
  IF (f.direction='verkoop' AND t.amount<=0) OR (f.direction='aankoop' AND t.amount>=0) THEN RAISE EXCEPTION 'Betalingsrichting past niet bij factuur %', f.number; END IF;
  SELECT coalesce(sum(ex_vat+vat),0) INTO total FROM public.fin_invoice_lines WHERE invoice_id=f.id;
  bal:=round(total-f.paid_amount,2);
  local:=NULL;
  IF f.direction='verkoop' AND is_riory THEN
   SELECT * INTO local FROM public.invoices WHERE id=public.fin_local_invoice_id(t.tenant_id,f.source_ref,f.number,true) AND tenant_id=t.tenant_id FOR UPDATE;
   IF FOUND THEN bal:=round(local.total-local.paid_amount,2); END IF;
  END IF;
  IF bal<=0 THEN RAISE EXCEPTION 'Factuur % is al volledig betaald', f.number; END IF;
  sumbal:=sumbal+bal; n:=n+1;
 END LOOP;
 gross:=coalesce(_gross,abs(t.amount));
 IF _gross IS NOT NULL THEN
  fee:=round(_gross-abs(t.amount),2);
  IF t.amount<=0 OR fee<0 OR fee>round(_gross*0.1,2) THEN RAISE EXCEPTION 'Bruto bedrag past niet bij deze verrichting'; END IF;
  IF fee>0 AND NOT public.fin_gross_in_description(t.description,_gross) THEN RAISE EXCEPTION 'Het bruto bedrag staat niet in de mededeling van deze verrichting; een onverklaard verschil is geen commissie'; END IF;
 END IF;
 diff:=round(gross-sumbal,2); -- positief = te veel betaald
 IF diff>0 THEN RAISE EXCEPTION 'Het bedrag (%) is hoger dan het openstaande saldo (%)', gross, sumbal; END IF;
 IF n=1 AND diff<0 THEN NULL; -- gedeeltelijke betaling van één factuur mag
 ELSIF diff<0 THEN RAISE EXCEPTION 'Het bedrag (%) dekt de gekozen facturen (%) niet volledig', gross, sumbal; END IF;
 -- Geen stille afronding: de ontvangst sluit exact, of één factuur wordt gedeeltelijk betaald en de rest blijft open.
 IF t.amount>0 THEN
  lines:=jsonb_build_array(jsonb_build_object('account',_bank_account,'debit',t.amount,'credit',0),
   jsonb_build_object('account',_counter_account,'debit',0,'credit',gross));
  IF fee>0 THEN lines:=lines||jsonb_build_array(jsonb_build_object('account','653000','debit',fee,'credit',0));
  ELSIF fee<0 THEN lines:=lines||jsonb_build_array(jsonb_build_object('account','653000','debit',0,'credit',-fee)); END IF;
 ELSE
  lines:=jsonb_build_array(jsonb_build_object('account',_bank_account,'debit',0,'credit',-t.amount),
   jsonb_build_object('account',_counter_account,'debit',gross,'credit',0));
 END IF;
 INSERT INTO public.ponto_reconciliations(tenant_id,transaction_key,invoice_id,amount,payment_ref,paid_at) VALUES(t.tenant_id,key,NULL,t.amount,t.description,t.tx_date::timestamp AT TIME ZONE 'Europe/Brussels') ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RAISE EXCEPTION 'Deze verrichting is al gebruikt'; END IF;
 -- Facturen afletteren (volledig, of gedeeltelijk bij één factuur).
 FOREACH inv IN ARRAY (SELECT array_agg(DISTINCT x) FROM unnest(_invoices) x) LOOP
  SELECT * INTO f FROM public.fin_invoices WHERE id=inv AND company_id=t.company_id AND user_id=uid;
  SELECT coalesce(sum(ex_vat+vat),0) INTO total FROM public.fin_invoice_lines WHERE invoice_id=f.id;
  local:=NULL;
  IF f.direction='verkoop' AND is_riory THEN
   SELECT * INTO local FROM public.invoices WHERE id=public.fin_local_invoice_id(t.tenant_id,f.source_ref,f.number,true) AND tenant_id=t.tenant_id;
  END IF;
  IF n=1 AND diff<>0 THEN bal:=gross; ELSE bal:=CASE WHEN local.id IS NOT NULL THEN round(local.total-local.paid_amount,2) ELSE round(total-f.paid_amount,2) END; END IF;
  IF local.id IS NOT NULL THEN
   UPDATE public.invoices SET paid_amount=round(paid_amount+bal,2), paid_at=CASE WHEN round(paid_amount+bal,2)>=local.total-0.005 THEN t.tx_date::timestamp AT TIME ZONE 'Europe/Brussels' ELSE paid_at END WHERE id=local.id AND tenant_id=t.tenant_id;
   IF n=1 THEN UPDATE public.ponto_reconciliations SET invoice_id=local.id WHERE transaction_key=key AND tenant_id=t.tenant_id; END IF;
  END IF;
  UPDATE public.fin_invoices SET paid_amount=round(f.paid_amount+bal,2), status=CASE WHEN round(f.paid_amount+bal,2)>=total-0.005 THEN 'betaald' ELSE 'open' END,
   paid_at=CASE WHEN round(f.paid_amount+bal,2)>=total-0.005 THEN t.tx_date ELSE NULL END, bank_ref=key WHERE id=f.id;
  first_inv:=coalesce(first_inv,f.id); nrs:=nrs||CASE WHEN nrs='' THEN '' ELSE ', ' END||coalesce(f.number,''); IF names='' THEN names:=coalesce(f.counterparty,''); END IF;
 END LOOP;
 entry:=public.fin_post_entry(t.company_id,'bank',t.tx_date,'Betaling '||names||' '||nrs,left(nrs,200),'bank',t.id::text,lines);
 UPDATE public.fin_bank_tx SET entry_id=entry,matched_invoice_id=first_inv WHERE id=t.id;
 RETURN jsonb_build_object('invoices',n,'entryId',entry,'rounding',0);
END $function$;

CREATE OR REPLACE FUNCTION public.fin_reconcile_bank(_transaction uuid, _invoice uuid, _bank_account text, _counter_account text, _gross numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_variable
DECLARE t public.fin_bank_tx; f public.fin_invoices; local public.invoices; claim public.ponto_reconciliations; amount numeric; total numeric; balance numeric; key text; entry uuid; paid numeric; existing_claim boolean:=false; uid uuid:=auth.uid(); fee numeric:=0; lines jsonb;
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 SELECT * INTO t FROM public.fin_bank_tx WHERE id=_transaction AND user_id=uid AND public.owns_company(company_id) AND tenant_id=public.current_tenant_id() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verrichting niet gevonden'; END IF;
 IF t.entry_id IS NOT NULL OR t.matched_invoice_id IS NOT NULL THEN RAISE EXCEPTION 'Deze verrichting is al gekoppeld'; END IF;
 SELECT * INTO f FROM public.fin_invoices WHERE id=_invoice AND company_id=t.company_id AND user_id=uid FOR UPDATE;
 IF NOT FOUND OR f.doc_type<>'factuur' THEN RAISE EXCEPTION 'Kies een factuur, geen creditnota'; END IF;
 IF (f.direction='verkoop' AND t.amount<=0) OR (f.direction='aankoop' AND t.amount>=0) THEN RAISE EXCEPTION 'Betalingsrichting past niet bij de factuur'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=_bank_account AND active) OR NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=_counter_account AND active) THEN RAISE EXCEPTION 'Kies bestaande actieve grootboekrekeningen'; END IF;
 SELECT coalesce(sum(ex_vat+vat),0) INTO total FROM public.fin_invoice_lines WHERE invoice_id=f.id;
 balance:=round(total-f.paid_amount,2);
 IF _gross IS NOT NULL THEN
  fee:=round(_gross-abs(t.amount),2);
  IF t.amount<=0 OR fee<0 OR fee>round(_gross*0.1,2) THEN RAISE EXCEPTION 'Bruto bedrag past niet bij deze verrichting'; END IF;
  IF fee>0 AND NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number='653000' AND active) THEN RAISE EXCEPTION 'Rekening 653000 (bankkosten) ontbreekt'; END IF;
  IF fee>0 AND NOT public.fin_gross_in_description(t.description,_gross) THEN RAISE EXCEPTION 'Het bruto bedrag staat niet in de mededeling van deze verrichting; een onverklaard verschil is geen commissie'; END IF;
 END IF;
 lines:=jsonb_build_array(jsonb_build_object('account',_bank_account,'debit',greatest(t.amount,0),'credit',greatest(-t.amount,0),'description',CASE WHEN fee>0 THEN 'Netto uitbetaling '||coalesce(t.counterparty,'') END),jsonb_build_object('account',_counter_account,'debit',greatest(-t.amount,0),'credit',greatest(t.amount,0)+fee,'description',CASE WHEN fee>0 THEN 'Bruto ontvangen factuur '||coalesce(f.number,'') END));
 IF fee>0 THEN lines:=lines||jsonb_build_array(jsonb_build_object('account','653000','debit',fee,'credit',0,'description','Commissie kaartbetaling '||coalesce(t.counterparty,'')||' · factuur '||coalesce(f.number,'')||' · bruto '||to_char(_gross,'FM999999990.00')||' · netto '||to_char(abs(t.amount),'FM999999990.00')||' · commissie '||to_char(fee,'FM999999990.00'))); END IF;
 amount:=abs(t.amount)+fee;
 key:=CASE WHEN t.dedupe_key LIKE 'ponto:%' THEN substr(t.dedupe_key,7) ELSE 'finance:'||t.id::text END;
 IF EXISTS(SELECT 1 FROM public.ponto_reconciliations WHERE transaction_key=key AND tenant_id IS DISTINCT FROM t.tenant_id) THEN RAISE EXCEPTION 'Deze verrichting is al gebruikt'; END IF;
 SELECT * INTO claim FROM public.ponto_reconciliations WHERE transaction_key=key AND tenant_id=t.tenant_id FOR UPDATE;
 existing_claim:=FOUND;
 IF f.direction='verkoop' AND EXISTS(SELECT 1 FROM public.companies WHERE id=f.company_id AND lower(trim(name))='riory bv') THEN
  SELECT * INTO local FROM public.invoices WHERE id=public.fin_local_invoice_id(t.tenant_id,f.source_ref,f.number,true) AND tenant_id=t.tenant_id FOR UPDATE;
  IF FOUND AND abs(local.total-total)>0.005 THEN RAISE EXCEPTION 'Factuurbedragen verschillen; controleer de gekoppelde factuur'; END IF;
 END IF;
 IF existing_claim THEN
  IF local.id IS NULL OR claim.invoice_id IS DISTINCT FROM local.id OR abs(claim.amount-t.amount)>0.005 THEN RAISE EXCEPTION 'Deze verrichting is al gebruikt'; END IF;
  paid:=local.paid_amount;
 ELSE
  IF local.id IS NOT NULL THEN balance:=round(local.total-local.paid_amount,2); END IF;
  IF balance<=0 THEN RAISE EXCEPTION 'Deze factuur is al volledig betaald'; END IF;
  IF amount>balance THEN RAISE EXCEPTION 'Het bedrag is hoger dan het openstaande saldo'; END IF;
  INSERT INTO public.ponto_reconciliations(tenant_id,transaction_key,invoice_id,amount,payment_ref,paid_at) VALUES(t.tenant_id,key,local.id,t.amount,t.description,t.tx_date::timestamp AT TIME ZONE 'Europe/Brussels') ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION 'Deze verrichting is al gebruikt'; END IF;
  paid:=round(coalesce(local.paid_amount,f.paid_amount)+amount,2);
  IF local.id IS NOT NULL THEN UPDATE public.invoices SET paid_amount=paid,paid_at=CASE WHEN paid>=local.total THEN t.tx_date::timestamp AT TIME ZONE 'Europe/Brussels' ELSE paid_at END WHERE id=local.id AND tenant_id=t.tenant_id; END IF;
 END IF;
 entry:=public.fin_post_entry(t.company_id,'bank',t.tx_date,'Betaling '||coalesce(f.counterparty,'')||' '||coalesce(f.number,''),f.number,'bank',t.id::text,lines);
 UPDATE public.fin_bank_tx SET entry_id=entry,matched_invoice_id=f.id WHERE id=t.id;
 UPDATE public.fin_invoices SET paid_amount=paid,status=CASE WHEN paid>=total THEN 'betaald' ELSE 'open' END,paid_at=CASE WHEN paid>=total THEN t.tx_date ELSE NULL END,bank_ref=key WHERE id=f.id;
 RETURN jsonb_build_object('paidAmount',paid,'remaining',greatest(total-paid,0),'localInvoiceId',local.id,'entryId',entry);
END $function$;

CREATE OR REPLACE FUNCTION public.fin_settle_paid_invoice(_transaction uuid, _invoice uuid, _bank_account text, _counter_account text, _gross numeric DEFAULT NULL::numeric)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE t public.fin_bank_tx; f public.fin_invoices; total numeric; key text; entry uuid; uid uuid:=auth.uid(); fee numeric:=0; lines jsonb; st record;
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 SELECT * INTO t FROM public.fin_bank_tx WHERE id=_transaction AND user_id=uid AND public.owns_company(company_id) AND tenant_id=public.current_tenant_id() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verrichting niet gevonden'; END IF;
 IF t.entry_id IS NOT NULL OR t.matched_invoice_id IS NOT NULL THEN RAISE EXCEPTION 'Deze verrichting is al gekoppeld'; END IF;
 SELECT * INTO f FROM public.fin_invoices WHERE id=_invoice AND company_id=t.company_id AND user_id=uid FOR UPDATE;
 IF NOT FOUND OR f.doc_type<>'factuur' OR f.status<>'betaald' THEN RAISE EXCEPTION 'Kies een factuur die als betaald gemarkeerd is'; END IF;
 IF EXISTS(SELECT 1 FROM public.fin_bank_allocations WHERE transaction_id=t.id) THEN RAISE EXCEPTION 'Deze verrichting is al gedeeltelijk verdeeld'; END IF;
 SELECT * INTO st FROM public.fin_bank_link_status(t.company_id,f.id);
 IF st.invoice_id IS NULL OR st.historic THEN RAISE EXCEPTION 'Deze factuur is al voldaan door een historische herfacturatie'; END IF;
 IF st.uncertain THEN RAISE EXCEPTION 'De bestaande bankkoppeling van deze factuur is niet eenduidig; controleer eerst die boeking'; END IF;
 IF st.bank_rest<=0 THEN RAISE EXCEPTION 'Deze factuur heeft al een betaling'; END IF;
 IF (f.direction='verkoop' AND t.amount<=0) OR (f.direction='aankoop' AND t.amount>=0) THEN RAISE EXCEPTION 'Betalingsrichting past niet bij de factuur'; END IF;
 total:=st.bank_rest;
 IF NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=_bank_account AND active) OR NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=_counter_account AND active) THEN RAISE EXCEPTION 'Kies bestaande actieve grootboekrekeningen'; END IF;
 IF _gross IS NOT NULL THEN
  fee:=round(_gross-abs(t.amount),2);
  IF t.amount<=0 OR fee<0 OR fee>round(_gross*0.1,2) THEN RAISE EXCEPTION 'Bruto bedrag past niet bij deze verrichting'; END IF;
  IF fee>0 AND NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number='653000' AND active) THEN RAISE EXCEPTION 'Rekening 653000 (bankkosten) ontbreekt'; END IF;
  IF fee>0 AND NOT public.fin_gross_in_description(t.description,_gross) THEN RAISE EXCEPTION 'Het bruto bedrag staat niet in de mededeling van deze verrichting; een onverklaard verschil is geen commissie'; END IF;
 END IF;
 lines:=jsonb_build_array(jsonb_build_object('account',_bank_account,'debit',greatest(t.amount,0),'credit',greatest(-t.amount,0),'description',CASE WHEN fee>0 THEN 'Netto uitbetaling '||coalesce(t.counterparty,'') END),jsonb_build_object('account',_counter_account,'debit',greatest(-t.amount,0),'credit',greatest(t.amount,0)+fee,'description',CASE WHEN fee>0 THEN 'Bruto ontvangen factuur '||coalesce(f.number,'') END));
 IF fee>0 THEN lines:=lines||jsonb_build_array(jsonb_build_object('account','653000','debit',fee,'credit',0,'description','Commissie kaartbetaling '||coalesce(t.counterparty,'')||' · factuur '||coalesce(f.number,'')||' · bruto '||to_char(_gross,'FM999999990.00')||' · netto '||to_char(abs(t.amount),'FM999999990.00')||' · commissie '||to_char(fee,'FM999999990.00'))); END IF;
 IF abs(abs(t.amount)+fee-total)>0.005 THEN RAISE EXCEPTION 'Bedrag verschilt van het nog af te letteren bedrag (%); een verschil boek je alleen uitdrukkelijk als betalingsverschil',total; END IF;
 key:=CASE WHEN t.dedupe_key LIKE 'ponto:%' THEN substr(t.dedupe_key,7) ELSE 'finance:'||t.id::text END;
 IF EXISTS(SELECT 1 FROM public.ponto_reconciliations WHERE transaction_key=key AND tenant_id IS DISTINCT FROM t.tenant_id) THEN RAISE EXCEPTION 'Deze verrichting is al gebruikt'; END IF;
 INSERT INTO public.ponto_reconciliations(tenant_id,transaction_key,amount,payment_ref,paid_at) VALUES(t.tenant_id,key,t.amount,t.description,t.tx_date::timestamp AT TIME ZONE 'Europe/Brussels') ON CONFLICT DO NOTHING;
 entry:=public.fin_post_entry(t.company_id,'bank',t.tx_date,'Betaling '||coalesce(f.counterparty,'')||' '||coalesce(f.number,''),f.number,'bank',t.id::text,lines);
 UPDATE public.fin_bank_tx SET entry_id=entry,matched_invoice_id=f.id WHERE id=t.id;
 UPDATE public.fin_invoices SET bank_ref=coalesce(bank_ref,key) WHERE id=f.id;
 INSERT INTO public.fin_audit(company_id,user_id,entity,entity_id,action,detail) VALUES(t.company_id,uid,'bankverrichting',t.id,'betaalde_factuur_bank_gekoppeld',jsonb_build_object('factuur',f.id,'nummer',f.number,'bedrag',round(abs(t.amount)+fee,2),'bank_gekoppeld_voor',st.bank_linked,'nog_af_te_letteren_voor',st.bank_rest));
 RETURN entry;
END $function$;

CREATE OR REPLACE FUNCTION public.fin_settle_paid_gross(_transaction uuid, _allocations jsonb, _gross numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE t public.fin_bank_tx; f public.fin_invoices; st record; uid uuid:=auth.uid(); a jsonb; part numeric; parts numeric:=0;
 fee numeric; counter text; key_value text; entry uuid; refs text:=''; names text:=''; lines jsonb; seen uuid[]:='{}'::uuid[]; inv uuid; gross_text text;
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 IF jsonb_typeof(_allocations) IS DISTINCT FROM 'array' OR jsonb_array_length(_allocations)<1 OR jsonb_array_length(_allocations)>50 THEN RAISE EXCEPTION 'Kies 1 tot 50 facturen'; END IF;
 SELECT * INTO t FROM public.fin_bank_tx WHERE id=_transaction AND user_id=uid AND public.owns_company(company_id) AND tenant_id=public.current_tenant_id() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verrichting niet gevonden'; END IF;
 IF t.amount<=0 OR t.entry_id IS NOT NULL OR t.matched_invoice_id IS NOT NULL OR t.matched_purchase_invoice_id IS NOT NULL
  OR EXISTS(SELECT 1 FROM public.fin_bank_allocations WHERE transaction_id=t.id) THEN RAISE EXCEPTION 'Deze verrichting is al verwerkt of is geen ontvangst'; END IF;
 IF _gross IS NULL OR _gross<>round(_gross,2) THEN RAISE EXCEPTION 'Bruto bedrag ontbreekt'; END IF;
 fee:=round(_gross-t.amount,2);
 IF fee<0 OR fee>round(_gross*0.1,2) THEN RAISE EXCEPTION 'Bruto bedrag past niet bij deze verrichting'; END IF;
 IF fee>0 THEN
  gross_text:=to_char(_gross,'FM999999990.00');
  IF strpos(replace(coalesce(t.description,''),'.',''),replace(gross_text,'.',','))=0 AND strpos(coalesce(t.description,''),gross_text)=0 THEN RAISE EXCEPTION 'Het bruto bedrag staat niet in de mededeling van deze verrichting'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number='653000' AND active) THEN RAISE EXCEPTION 'Rekening 653000 (bankkosten) ontbreekt'; END IF;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=t.bank_account AND active) THEN RAISE EXCEPTION 'Actieve bankrekening ontbreekt'; END IF;
 counter:=public.fin_active_control_account(t.company_id,'verkoop');
 key_value:=CASE WHEN t.dedupe_key LIKE 'ponto:%' THEN substr(t.dedupe_key,7) ELSE 'finance:'||t.id::text END;
 IF EXISTS(SELECT 1 FROM public.ponto_reconciliations WHERE transaction_key=key_value AND tenant_id IS DISTINCT FROM t.tenant_id) THEN RAISE EXCEPTION 'Deze verrichting is al gebruikt'; END IF;
 INSERT INTO public.ponto_reconciliations(tenant_id,transaction_key,amount,payment_ref,paid_at) VALUES(t.tenant_id,key_value,t.amount,t.description,t.tx_date::timestamp AT TIME ZONE 'Europe/Brussels') ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RAISE EXCEPTION 'Deze verrichting is al gebruikt'; END IF;
 FOR a IN SELECT value FROM jsonb_array_elements(_allocations) ORDER BY value->>'id' LOOP
  part:=(a->>'amount')::numeric; inv:=(a->>'id')::uuid;
  IF part IS NULL OR part<=0 OR part<>round(part,2) THEN RAISE EXCEPTION 'Vul een positief bedrag met maximaal twee decimalen in'; END IF;
  IF inv=ANY(seen) THEN RAISE EXCEPTION 'Elke factuur mag maar één keer voorkomen'; END IF;
  seen:=seen||inv;
  SELECT * INTO f FROM public.fin_invoices WHERE id=inv AND company_id=t.company_id AND user_id=uid FOR UPDATE;
  IF NOT FOUND OR f.doc_type<>'factuur' OR f.direction<>'verkoop' OR f.status<>'betaald' THEN RAISE EXCEPTION 'Kies betaald gemarkeerde verkoopfacturen'; END IF;
  SELECT * INTO st FROM public.fin_bank_link_status(t.company_id,f.id);
  IF st.invoice_id IS NULL OR st.historic THEN RAISE EXCEPTION 'Factuur % is al voldaan door een historische herfacturatie',f.number; END IF;
  IF st.uncertain THEN RAISE EXCEPTION 'De bestaande bankkoppeling van factuur % is niet eenduidig; controleer eerst die boeking',f.number; END IF;
  IF part>st.bank_rest THEN RAISE EXCEPTION 'Bedrag overschrijdt het nog niet afgeletterde deel van factuur % (nog % af te letteren)',f.number,st.bank_rest; END IF;
  INSERT INTO public.fin_bank_allocations(transaction_id,company_id,user_id,invoice_id,amount,mode) VALUES(t.id,t.company_id,uid,f.id,part,'paid');
  UPDATE public.fin_invoices SET bank_ref=coalesce(bank_ref,key_value) WHERE id=f.id;
  INSERT INTO public.fin_audit(company_id,user_id,entity,entity_id,action,detail) VALUES(t.company_id,uid,'bankverrichting',t.id,'betaalde_factuur_bank_gekoppeld',jsonb_build_object('factuur',f.id,'nummer',f.number,'bedrag',part,'bruto',_gross,'commissie',fee,'bank_gekoppeld_voor',st.bank_linked,'nog_af_te_letteren_voor',st.bank_rest));
  parts:=parts+part;
  refs:=refs||CASE WHEN refs='' THEN '' ELSE ', ' END||coalesce(f.number,''); names:=names||CASE WHEN names='' THEN '' ELSE ', ' END||coalesce(f.counterparty,'');
 END LOOP;
 IF round(parts,2)<>round(_gross,2) THEN RAISE EXCEPTION 'De toegekende bedragen (%) moeten samen exact het bruto bedrag (%) zijn',round(parts,2),round(_gross,2); END IF;
 lines:=jsonb_build_array(
  jsonb_build_object('account',t.bank_account,'debit',t.amount,'credit',0,'description',CASE WHEN fee>0 THEN 'Netto uitbetaling '||coalesce(t.counterparty,'') END),
  jsonb_build_object('account',counter,'debit',0,'credit',_gross,'description',CASE WHEN fee>0 THEN 'Bruto ontvangen facturen '||refs END));
 IF fee>0 THEN lines:=lines||jsonb_build_array(jsonb_build_object('account','653000','debit',fee,'credit',0,'description','Commissie kaartbetaling '||coalesce(t.counterparty,'')||' · facturen '||refs||' · bruto '||to_char(_gross,'FM999999990.00')||' · netto '||to_char(t.amount,'FM999999990.00')||' · commissie '||to_char(fee,'FM999999990.00'))); END IF;
 entry:=public.fin_post_entry(t.company_id,'bank',t.tx_date,'Betaling '||names||' '||refs,left(refs,200),'bank-part',public.fin_bank_part_reference(t.id,0,parts),lines);
 UPDATE public.fin_bank_allocations SET entry_id=entry WHERE transaction_id=t.id;
 UPDATE public.fin_bank_tx SET entry_id=entry WHERE id=t.id;
 RETURN jsonb_build_object('entryId',entry,'invoices',jsonb_array_length(_allocations),'gross',_gross,'fee',fee);
END $function$;

CREATE OR REPLACE FUNCTION public.fin_settle_paid_invoices(_transaction uuid, _invoices uuid[], _bank_account text, _counter_account text, _gross numeric DEFAULT NULL::numeric)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_variable
DECLARE t public.fin_bank_tx; f public.fin_invoices; tot numeric; sumtot numeric:=0; key text; entry uuid; uid uuid:=auth.uid(); fee numeric:=0; lines jsonb; inv uuid; nrs text:=''; names text:=''; first_inv uuid; st record;
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 IF _invoices IS NULL OR array_length(_invoices,1) IS NULL OR array_length(_invoices,1)>50 THEN RAISE EXCEPTION 'Kies 1 tot 50 facturen'; END IF;
 SELECT * INTO t FROM public.fin_bank_tx WHERE id=_transaction AND user_id=uid AND public.owns_company(company_id) AND tenant_id=public.current_tenant_id() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verrichting niet gevonden'; END IF;
 IF t.entry_id IS NOT NULL OR t.matched_invoice_id IS NOT NULL THEN RAISE EXCEPTION 'Deze verrichting is al gekoppeld'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=_bank_account AND active) OR NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=_counter_account AND active) THEN RAISE EXCEPTION 'Kies bestaande actieve grootboekrekeningen'; END IF;
 FOREACH inv IN ARRAY (SELECT array_agg(DISTINCT x) FROM unnest(_invoices) x) LOOP
  SELECT * INTO f FROM public.fin_invoices WHERE id=inv AND company_id=t.company_id AND user_id=uid FOR UPDATE;
  IF NOT FOUND OR f.doc_type<>'factuur' OR f.status<>'betaald' THEN RAISE EXCEPTION 'Kies facturen die als betaald gemarkeerd zijn'; END IF;
  IF EXISTS(SELECT 1 FROM public.fin_bank_allocations a WHERE a.transaction_id=t.id) THEN RAISE EXCEPTION 'Deze verrichting is al gedeeltelijk verdeeld'; END IF;
  SELECT * INTO st FROM public.fin_bank_link_status(t.company_id,f.id);
  IF st.invoice_id IS NULL OR st.historic OR st.uncertain OR st.bank_linked<>0 OR st.bank_rest<=0 THEN RAISE EXCEPTION 'Factuur % heeft al een betaling', f.number; END IF;
  IF (f.direction='verkoop' AND t.amount<=0) OR (f.direction='aankoop' AND t.amount>=0) THEN RAISE EXCEPTION 'Betalingsrichting past niet bij factuur %', f.number; END IF;
  tot:=st.bank_rest;
  sumtot:=sumtot+tot;
  nrs:=nrs||CASE WHEN nrs='' THEN '' ELSE ', ' END||coalesce(f.number,''); names:=names||CASE WHEN names='' THEN '' ELSE ', ' END||coalesce(f.counterparty,'');
  first_inv:=coalesce(first_inv,f.id);
 END LOOP;
 IF _gross IS NOT NULL THEN
  fee:=round(_gross-abs(t.amount),2);
  IF t.amount<=0 OR fee<0 OR fee>round(_gross*0.1,2) THEN RAISE EXCEPTION 'Bruto bedrag past niet bij deze verrichting'; END IF;
  IF fee>0 AND NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number='653000' AND active) THEN RAISE EXCEPTION 'Rekening 653000 (bankkosten) ontbreekt'; END IF;
  IF fee>0 AND NOT public.fin_gross_in_description(t.description,_gross) THEN RAISE EXCEPTION 'Het bruto bedrag staat niet in de mededeling van deze verrichting; een onverklaard verschil is geen commissie'; END IF;
 END IF;
 IF abs(abs(t.amount)+fee-sumtot)>0.005 THEN RAISE EXCEPTION 'Bedrag (%) verschilt van het totaal van de facturen (%)', abs(t.amount)+fee, sumtot; END IF;
 lines:=jsonb_build_array(jsonb_build_object('account',_bank_account,'debit',greatest(t.amount,0),'credit',greatest(-t.amount,0),'description',CASE WHEN fee>0 THEN 'Netto uitbetaling '||coalesce(t.counterparty,'') END),
  jsonb_build_object('account',_counter_account,'debit',greatest(-t.amount,0),'credit',greatest(t.amount,0)+fee,'description',CASE WHEN fee>0 THEN 'Bruto ontvangen facturen '||nrs END));
 IF fee>0 THEN lines:=lines||jsonb_build_array(jsonb_build_object('account','653000','debit',fee,'credit',0,'description','Commissie kaartbetaling '||coalesce(t.counterparty,'')||' · facturen '||nrs||' · bruto '||to_char(_gross,'FM999999990.00')||' · netto '||to_char(abs(t.amount),'FM999999990.00')||' · commissie '||to_char(fee,'FM999999990.00'))); END IF;
 key:=CASE WHEN t.dedupe_key LIKE 'ponto:%' THEN substr(t.dedupe_key,7) ELSE 'finance:'||t.id::text END;
 IF EXISTS(SELECT 1 FROM public.ponto_reconciliations WHERE transaction_key=key AND tenant_id IS DISTINCT FROM t.tenant_id) THEN RAISE EXCEPTION 'Deze verrichting is al gebruikt'; END IF;
 INSERT INTO public.ponto_reconciliations(tenant_id,transaction_key,amount,payment_ref,paid_at) VALUES(t.tenant_id,key,t.amount,t.description,t.tx_date::timestamp AT TIME ZONE 'Europe/Brussels') ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RAISE EXCEPTION 'Deze verrichting is al gebruikt'; END IF;
 entry:=public.fin_post_entry(t.company_id,'bank',t.tx_date,'Betaling '||names||' '||nrs,left(nrs,200),'bank',t.id::text,lines);
 UPDATE public.fin_bank_tx SET entry_id=entry,matched_invoice_id=first_inv WHERE id=t.id;
 UPDATE public.fin_invoices SET bank_ref=coalesce(bank_ref,key) WHERE id = ANY(_invoices) AND company_id=t.company_id AND user_id=uid;
 INSERT INTO public.fin_audit(company_id,user_id,entity,entity_id,action,detail) VALUES(t.company_id,uid,'bankverrichting',t.id,'betaalde_factuur_bank_gekoppeld',jsonb_build_object('facturen',to_jsonb(_invoices),'nummers',nrs,'bedrag',round(abs(t.amount)+fee,2)));
 RETURN entry;
END $function$;

CREATE FUNCTION public.fin_settle_paid_with_booked_difference(_transaction uuid, _invoice uuid, _existing_entry uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE t public.fin_bank_tx; f public.fin_invoices; st record; uid uuid:=auth.uid(); diff numeric; res jsonb; diff_id uuid;
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 SELECT * INTO t FROM public.fin_bank_tx WHERE id=_transaction AND user_id=uid AND public.owns_company(company_id) AND tenant_id=public.current_tenant_id() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verrichting niet gevonden'; END IF;
 IF t.amount<=0 OR t.entry_id IS NOT NULL OR t.matched_invoice_id IS NOT NULL OR t.matched_purchase_invoice_id IS NOT NULL
  OR EXISTS(SELECT 1 FROM public.fin_bank_allocations WHERE transaction_id=t.id) THEN RAISE EXCEPTION 'Deze verrichting is al verwerkt of is geen ontvangst'; END IF;
 SELECT * INTO f FROM public.fin_invoices WHERE id=_invoice AND company_id=t.company_id AND user_id=uid FOR UPDATE;
 IF NOT FOUND OR f.doc_type<>'factuur' OR f.direction<>'verkoop' OR f.status<>'betaald' THEN RAISE EXCEPTION 'Kies een betaald gemarkeerde verkoopfactuur'; END IF;
 SELECT * INTO st FROM public.fin_bank_link_status(t.company_id,f.id);
 IF st.invoice_id IS NULL OR st.historic OR st.uncertain THEN RAISE EXCEPTION 'De bankkoppeling van factuur % is niet eenduidig of historisch',f.number; END IF;
 diff:=round(st.bank_rest-t.amount,2);
 IF diff<=0 THEN RAISE EXCEPTION 'Er is geen tekort te verantwoorden tussen ontvangst (%) en het nog af te letteren bedrag (%)',t.amount,st.bank_rest; END IF;
 -- De bestaande boeking moet exact dit tekort zijn; daarna sluit de ontvangst precies. Er komt geen tweede kost.
 diff_id:=public.fin_claim_difference_entry(f.id,_existing_entry,diff,t.id);
 res:=public.fin_split_bank_payment(t.id,jsonb_build_array(jsonb_build_object('type','paid','id',f.id,'amount',t.amount)));
 SELECT * INTO st FROM public.fin_bank_link_status(t.company_id,f.id);
 IF st.bank_rest<>0 THEN RAISE EXCEPTION 'Ontvangst en bestaand betalingsverschil sluiten niet exact'; END IF;
 RETURN res||jsonb_build_object('differenceId',diff_id,'difference',diff);
END $function$;
REVOKE ALL ON FUNCTION public.fin_settle_paid_gross(uuid,jsonb,numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fin_settle_paid_gross(uuid,jsonb,numeric) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fin_settle_paid_with_booked_difference(uuid,uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fin_settle_paid_with_booked_difference(uuid,uuid,uuid) TO authenticated, service_role;


CREATE OR REPLACE FUNCTION public.fin_undo_invoice_bank(_transaction uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_variable
DECLARE t public.fin_bank_tx; f public.fin_invoices; claim public.ponto_reconciliations; uid uuid:=auth.uid(); key text; fee numeric:=0; amount numeric; total numeric; paid numeric; local public.invoices; paid_only boolean:=false; legacy_paid boolean:=false; wb_paid numeric;
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 SELECT * INTO t FROM public.fin_bank_tx WHERE id=_transaction AND public.owns_company(company_id) AND tenant_id=public.current_tenant_id() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verrichting niet gevonden'; END IF;
 IF t.matched_invoice_id IS NULL THEN RAISE EXCEPTION 'Deze verrichting is niet aan een factuur gekoppeld'; END IF;
 IF EXISTS(SELECT 1 FROM public.fin_bank_allocations WHERE transaction_id=t.id) THEN RAISE EXCEPTION 'Verdeelde betaling: gebruik het terugdraaien van de verdeling'; END IF;
 SELECT * INTO f FROM public.fin_invoices WHERE id=t.matched_invoice_id AND company_id=t.company_id FOR UPDATE;
 IF t.entry_id IS NOT NULL THEN SELECT coalesce(sum(debit),0) INTO fee FROM public.fin_journal_lines WHERE entry_id=t.entry_id AND account='653000'; END IF;
 amount:=round(abs(t.amount)+fee,2);
 -- Was dit een koppeling van een al betaalde factuur (alleen bankkant geboekt)? Dan mag ongedaan maken het betaalde bedrag niet verlagen.
 SELECT a.action='betaalde_factuur_bank_gekoppeld' INTO paid_only FROM public.fin_audit a
  WHERE a.company_id=t.company_id AND a.entity='bankverrichting' AND a.entity_id=t.id AND a.action IN ('betaalde_factuur_bank_gekoppeld','koppeling_ongedaan','verdeling_ongedaan')
  ORDER BY a.created_at DESC, a.id DESC LIMIT 1;
 paid_only:=coalesce(paid_only,false);
 key:=CASE WHEN t.dedupe_key LIKE 'ponto:%' THEN substr(t.dedupe_key,7) ELSE 'finance:'||t.id::text END;
 IF EXISTS(SELECT 1 FROM public.ponto_reconciliations WHERE transaction_key=key AND tenant_id IS DISTINCT FROM t.tenant_id) THEN RAISE EXCEPTION 'Deze verrichting is al gebruikt'; END IF;
 -- Oudere koppeling zonder markering: alleen als sluitend bewezen is dat ze uitsluitend de bankkant boekte.
 -- Bewijs: één verkoopfactuur van deze app met een eerdere werkbonbetaling, de bankclaim verwijst naar geen enkele factuur
 -- (een gewone aflettering legt die verwijzing altijd vast) en het betaalde bedrag is lager dan werkbon + deze ontvangst.
 IF NOT paid_only AND f.id IS NOT NULL AND f.direction='verkoop' AND t.entry_id IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM public.fin_audit a WHERE a.company_id=t.company_id AND a.entity='bankverrichting' AND a.entity_id=t.id AND a.action IN ('betaalde_factuur_bank_gekoppeld','koppeling_ongedaan','verdeling_ongedaan'))
  AND EXISTS(SELECT 1 FROM public.companies c WHERE c.id=t.company_id AND lower(trim(c.name))='riory bv')
  AND EXISTS(SELECT 1 FROM public.fin_journal_entries e WHERE e.id=t.entry_id AND position(',' in coalesce(e.reference,''))=0)
  AND EXISTS(SELECT 1 FROM public.ponto_reconciliations r WHERE r.transaction_key=key AND r.tenant_id=t.tenant_id AND r.invoice_id IS NULL AND r.purchase_invoice_id IS NULL) THEN
  SELECT sum(w.paid_amount) INTO wb_paid FROM public.invoices li JOIN public.work_orders w ON (w.id=li.work_order_id OR w.id=ANY(coalesce(li.extra_work_order_ids,'{}'::uuid[])))
   WHERE li.kind='factuur' AND li.tenant_id=f.tenant_id AND ('wb-'||li.id::text)=f.source_ref AND w.tenant_id=f.tenant_id AND w.paid_at IS NOT NULL AND (w.paid_at AT TIME ZONE 'Europe/Brussels')::date<=t.tx_date;
  legacy_paid:=wb_paid IS NOT NULL AND wb_paid>0 AND f.paid_amount<round(wb_paid+amount,2)-0.005;
  paid_only:=legacy_paid;
 END IF;
 SELECT * INTO claim FROM public.ponto_reconciliations WHERE transaction_key=key AND tenant_id=t.tenant_id FOR UPDATE;
 IF FOUND THEN
  IF claim.invoice_id IS NOT NULL THEN
   SELECT * INTO local FROM public.invoices WHERE id=claim.invoice_id AND tenant_id=t.tenant_id FOR UPDATE;
   IF local.id IS NOT NULL AND NOT paid_only THEN UPDATE public.invoices SET paid_amount=greatest(0,round(paid_amount-amount,2)),paid_at=CASE WHEN round(paid_amount-amount,2)>=total-0.005 THEN paid_at ELSE NULL END WHERE id=local.id AND tenant_id=t.tenant_id; END IF;
  END IF;
  IF claim.purchase_invoice_id IS NULL THEN DELETE FROM public.ponto_reconciliations WHERE transaction_key=key AND tenant_id=t.tenant_id; END IF;
 END IF;
 UPDATE public.fin_bank_tx SET entry_id=NULL, matched_invoice_id=NULL WHERE id=t.id;
 IF t.entry_id IS NOT NULL THEN
  DELETE FROM public.fin_journal_lines WHERE entry_id IN (SELECT id FROM public.fin_journal_entries WHERE id=t.entry_id AND company_id=t.company_id);
  DELETE FROM public.fin_journal_entries WHERE id=t.entry_id AND company_id=t.company_id;
 END IF;
 IF f.id IS NOT NULL THEN
  SELECT coalesce(sum(ex_vat+vat),0) INTO total FROM public.fin_invoice_lines WHERE invoice_id=f.id;
  paid:=CASE WHEN paid_only THEN f.paid_amount ELSE greatest(0,round(f.paid_amount-amount,2)) END;
  UPDATE public.fin_invoices SET paid_amount=paid,
    status=CASE WHEN paid_only THEN status WHEN paid>=total-0.005 AND total>0 THEN 'betaald' ELSE 'open' END,
    paid_at=CASE WHEN paid_only THEN paid_at WHEN paid>=total-0.005 AND total>0 THEN paid_at ELSE NULL END,
    bank_ref=CASE WHEN bank_ref IN (key, t.id::text) THEN NULL ELSE bank_ref END
  WHERE id=f.id;
 END IF;
 INSERT INTO public.fin_audit(company_id,user_id,entity,entity_id,action,detail) VALUES(t.company_id,uid,'bankverrichting',t.id,'koppeling_ongedaan',jsonb_build_object('factuur',f.id,'bedrag',amount,'alleen_bankkant',paid_only,'ouder_bewijs',legacy_paid));
 RETURN jsonb_build_object('invoice',f.id,'paidAmount',paid);
END $function$;

CREATE OR REPLACE FUNCTION public.fin_undo_bank_allocations(_transaction uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE t public.fin_bank_tx; a public.fin_bank_allocations; f public.fin_invoices; local public.invoices; uid uuid:=auth.uid(); key_value text; tot numeric; n int:=0; m text;
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 SELECT * INTO t FROM public.fin_bank_tx WHERE id=_transaction AND public.owns_company(company_id) AND tenant_id=public.current_tenant_id() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verrichting niet gevonden'; END IF;
 key_value:=CASE WHEN t.dedupe_key LIKE 'ponto:%' THEN substr(t.dedupe_key,7) ELSE 'finance:'||t.id::text END;
 IF EXISTS(SELECT 1 FROM public.ponto_reconciliations WHERE transaction_key=key_value AND tenant_id IS DISTINCT FROM t.tenant_id) THEN RAISE EXCEPTION 'Deze verrichting is al gebruikt'; END IF;
 FOR a IN SELECT * FROM public.fin_bank_allocations WHERE transaction_id=t.id FOR UPDATE LOOP
  m:=coalesce(a.mode, CASE WHEN a.purchase_invoice_id IS NOT NULL THEN 'purchase' ELSE 'finance' END);
  IF m='purchase' THEN
   UPDATE public.purchase_invoices SET status='goedgekeurd',paid_at=NULL,bank_transaction_key=NULL,bank_payment_ref=NULL WHERE id=a.purchase_invoice_id AND tenant_id=t.tenant_id AND (status='betaald' OR bank_transaction_key=key_value);
  ELSE
   SELECT * INTO f FROM public.fin_invoices WHERE id=a.invoice_id AND company_id=t.company_id FOR UPDATE;
   IF m='finance' AND f.id IS NOT NULL THEN
    SELECT coalesce(sum(ex_vat+vat),0) INTO tot FROM public.fin_invoice_lines WHERE invoice_id=f.id;
    UPDATE public.fin_invoices SET paid_amount=greatest(0,round(paid_amount-a.amount,2)),status=CASE WHEN round(paid_amount-a.amount,2)>=tot-0.005 THEN 'betaald' ELSE 'open' END,paid_at=CASE WHEN round(paid_amount-a.amount,2)>=tot-0.005 THEN paid_at ELSE NULL END,bank_ref=CASE WHEN bank_ref=key_value THEN NULL ELSE bank_ref END WHERE id=f.id;
    SELECT * INTO local FROM public.invoices WHERE id=public.fin_local_invoice_id(t.tenant_id,f.source_ref,f.number,false) AND tenant_id=t.tenant_id FOR UPDATE;
    IF local.id IS NOT NULL THEN UPDATE public.invoices SET paid_amount=greatest(0,round(paid_amount-a.amount,2)),paid_at=CASE WHEN round(paid_amount-a.amount,2)>=total-0.005 THEN paid_at ELSE NULL END WHERE id=local.id AND tenant_id=t.tenant_id; END IF;
   ELSIF f.id IS NOT NULL THEN
    UPDATE public.fin_invoices SET bank_ref=CASE WHEN bank_ref=key_value THEN NULL ELSE bank_ref END WHERE id=f.id;
   END IF;
  END IF;
  n:=n+1;
 END LOOP;
 IF n=0 THEN RAISE EXCEPTION 'Deze verrichting heeft geen verdeelde betaling'; END IF;
 UPDATE public.fin_bank_tx SET entry_id=NULL WHERE id=t.id;
 -- Een bestaand betalingsverschil blijft staan en gekoppeld aan de factuur; alleen de band met deze verrichting vervalt.
 UPDATE public.fin_payment_differences SET transaction_id=NULL WHERE transaction_id=t.id AND company_id=t.company_id;
 DELETE FROM public.fin_bank_allocations WHERE transaction_id=t.id;
 ALTER TABLE public.fin_journal_entries DISABLE TRIGGER protect_bank_part_delete;
 DELETE FROM public.fin_journal_lines WHERE entry_id IN (SELECT id FROM public.fin_journal_entries WHERE company_id=t.company_id AND source='bank-part' AND (source_ref=t.id::text OR source_ref LIKE t.id::text||':%'));
 DELETE FROM public.fin_journal_entries WHERE company_id=t.company_id AND source='bank-part' AND (source_ref=t.id::text OR source_ref LIKE t.id::text||':%');
 ALTER TABLE public.fin_journal_entries ENABLE TRIGGER protect_bank_part_delete;
 DELETE FROM public.ponto_reconciliations WHERE transaction_key=key_value AND tenant_id=t.tenant_id AND invoice_id IS NULL AND purchase_invoice_id IS NULL;
 INSERT INTO public.fin_audit(company_id,user_id,entity,entity_id,action,detail) VALUES(t.company_id,uid,'bankverrichting',t.id,'verdeling_ongedaan',jsonb_build_object('facturen',n));
 RETURN jsonb_build_object('invoices',n);
END $function$;

CREATE OR REPLACE FUNCTION public.fin_link_manual_bank(_transaction uuid, _invoice uuid, _mode text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE t public.fin_bank_tx; f public.fin_invoices; local public.invoices; uid uuid:=auth.uid(); invoice_total numeric; current_paid numeric; result jsonb; transaction_key_value text; entry uuid; bank_account_value text; counter_account_value text; lines jsonb;
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 SELECT * INTO t FROM public.fin_bank_tx WHERE id=_transaction AND user_id=uid AND public.owns_company(company_id) AND tenant_id=public.current_tenant_id() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verrichting niet gevonden'; END IF;
 IF t.entry_id IS NOT NULL OR t.matched_invoice_id IS NOT NULL THEN RAISE EXCEPTION 'Deze verrichting is al gekoppeld'; END IF;
 SELECT * INTO f FROM public.fin_invoices WHERE id=_invoice AND company_id=t.company_id AND user_id=uid FOR UPDATE;
 IF NOT FOUND OR f.doc_type<>'factuur' THEN RAISE EXCEPTION 'Kies een factuur, geen creditnota'; END IF;
 bank_account_value:=t.bank_account;
 counter_account_value:=public.fin_active_control_account(t.company_id,f.direction);
 IF NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=bank_account_value AND active) OR NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=counter_account_value AND active) THEN RAISE EXCEPTION 'Actieve bank- of tegenrekening ontbreekt'; END IF;
 SELECT coalesce(sum(ex_vat+vat),0) INTO invoice_total FROM public.fin_invoice_lines WHERE invoice_id=f.id;
 current_paid:=coalesce(f.paid_amount,0);
 IF f.direction='verkoop' AND EXISTS(SELECT 1 FROM public.companies WHERE id=f.company_id AND lower(trim(name))='riory bv') THEN
  SELECT * INTO local FROM public.invoices WHERE id=public.fin_local_invoice_id(t.tenant_id,f.source_ref,f.number,true) AND tenant_id=t.tenant_id FOR UPDATE;
  IF local.id IS NOT NULL THEN
   IF abs(local.total-invoice_total)>0.005 THEN RAISE EXCEPTION 'Factuurbedragen verschillen'; END IF;
   current_paid:=coalesce(local.paid_amount,0);
  END IF;
 END IF;
 IF _mode='overpayment' THEN IF (f.direction='aankoop' AND t.amount>=0) OR (f.direction='verkoop' AND t.amount<=0) THEN RAISE EXCEPTION 'Betalingsrichting past niet bij de factuur'; END IF; RETURN public.fin_split_bank_payment(t.id,jsonb_build_array(jsonb_build_object('type','finance','id',f.id,'amount',least(abs(t.amount),greatest(invoice_total-current_paid,0))))); END IF; IF EXISTS(SELECT 1 FROM public.fin_bank_allocations WHERE transaction_id=t.id) THEN RAISE EXCEPTION 'Letter het resterende bankbedrag via de verdeling af'; END IF; result:=public.fin_manual_bank_amounts(f.direction,invoice_total,current_paid,t.amount,_mode);
 transaction_key_value:=CASE WHEN t.dedupe_key LIKE 'ponto:%' THEN substr(t.dedupe_key,7) ELSE 'finance:'||t.id::text END;
 IF EXISTS(SELECT 1 FROM public.ponto_reconciliations WHERE transaction_key=transaction_key_value AND tenant_id IS DISTINCT FROM t.tenant_id) THEN RAISE EXCEPTION 'Deze verrichting is al gebruikt'; END IF;
 INSERT INTO public.ponto_reconciliations(tenant_id,transaction_key,invoice_id,amount,payment_ref,paid_at) VALUES(t.tenant_id,transaction_key_value,local.id,t.amount,t.description,t.tx_date::timestamp AT TIME ZONE 'Europe/Brussels') ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RAISE EXCEPTION 'Deze verrichting is al gebruikt'; END IF;
 lines:=jsonb_build_array(jsonb_build_object('account',bank_account_value,'debit',greatest(t.amount,0),'credit',greatest(-t.amount,0)),jsonb_build_object('account',counter_account_value,'debit',greatest(-t.amount,0),'credit',greatest(t.amount,0)));
 entry:=public.fin_post_entry(t.company_id,'bank',t.tx_date,CASE WHEN _mode='refund' THEN 'Terugstorting teveel betaald ' ELSE 'Betaling met teveel betaald bedrag ' END||coalesce(f.counterparty,'')||' '||coalesce(f.number,''),f.number,'bank',t.id::text,lines);
 UPDATE public.fin_bank_tx SET entry_id=entry,matched_invoice_id=f.id WHERE id=t.id;
 UPDATE public.fin_invoices SET paid_amount=(result->>'paidAmount')::numeric,status='betaald',paid_at=coalesce(paid_at,t.tx_date),bank_ref=transaction_key_value WHERE id=f.id;
 IF local.id IS NOT NULL THEN UPDATE public.invoices SET paid_amount=(result->>'paidAmount')::numeric,paid_at=coalesce(paid_at,t.tx_date::timestamp AT TIME ZONE 'Europe/Brussels') WHERE id=local.id; END IF;
 RETURN result||jsonb_build_object('entryId',entry);
END $function$;

CREATE OR REPLACE FUNCTION public.fin_allocate_waiting_bank(_transaction uuid, _allocations jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE t public.fin_bank_tx; original_entry uuid; result jsonb; new_entry uuid; remaining_amount numeric; uid uuid:=auth.uid();
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 SELECT * INTO t FROM public.fin_bank_tx WHERE id=_transaction AND user_id=uid AND public.owns_company(company_id) AND tenant_id=public.current_tenant_id() FOR UPDATE;
 IF NOT FOUND OR t.entry_id IS NULL OR t.matched_invoice_id IS NOT NULL OR t.matched_purchase_invoice_id IS NOT NULL THEN RAISE EXCEPTION 'Kies een betaling op de wachtrekening'; END IF;
 original_entry:=t.entry_id;
 PERFORM 1 FROM public.fin_journal_entries WHERE id=original_entry AND company_id=t.company_id AND user_id=uid FOR UPDATE;
 IF NOT FOUND OR (SELECT count(*) FROM public.fin_journal_lines WHERE entry_id=original_entry)<>2
 OR NOT EXISTS(SELECT 1 FROM public.fin_journal_lines WHERE entry_id=original_entry AND account='499000' AND debit=greatest(-t.amount,0) AND credit=greatest(t.amount,0))
 OR NOT EXISTS(SELECT 1 FROM public.fin_journal_lines WHERE entry_id=original_entry AND account=t.bank_account AND debit=greatest(t.amount,0) AND credit=greatest(-t.amount,0))
 OR EXISTS(SELECT 1 FROM public.fin_journal_entries WHERE company_id=t.company_id AND source='wacht' AND source_ref=t.id::text)
 THEN RAISE EXCEPTION 'De wachtrekeningboeking wijkt af of is al doorgeboekt'; END IF;
 SELECT round(abs(t.amount)-coalesce(sum(amount),0),2) INTO remaining_amount FROM public.fin_bank_allocations WHERE transaction_id=t.id;
 IF remaining_amount<=0 THEN RAISE EXCEPTION 'Deze betaling is volledig afgeletterd'; END IF;
 UPDATE public.fin_bank_tx SET entry_id=NULL WHERE id=t.id;
 result:=public.fin_split_bank_payment(t.id,_allocations);
 new_entry:=(result->>'entryId')::uuid;
 -- Reclassify only the newly allocated part; the original bank leg is untouched.
 UPDATE public.fin_journal_lines SET account='499000' WHERE entry_id=new_entry AND account=t.bank_account;
 IF NOT FOUND THEN RAISE EXCEPTION 'Tegenboeking ontbreekt'; END IF;
 UPDATE public.fin_journal_entries SET journal='divers',source='wacht-part',description='Aflettering uit wachtrekening · '||description WHERE id=new_entry;
 UPDATE public.fin_bank_tx SET entry_id=original_entry WHERE id=t.id;
 INSERT INTO public.fin_audit(user_id,company_id,entity,entity_id,action,detail) VALUES(uid,t.company_id,'bank',t.id,'wachtrekening_afgeletterd',jsonb_build_object('originalEntry',original_entry,'allocationEntry',new_entry,'remaining',result->'bankRemaining'));
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.fin_link_purchase_bank(_transaction uuid, _purchase uuid, _mode text DEFAULT 'payment'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE t public.fin_bank_tx; p public.purchase_invoices; uid uuid:=auth.uid(); paid numeric; next_paid numeric; result jsonb; key_value text; entry uuid; lines jsonb; counter_value text;
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 SELECT * INTO t FROM public.fin_bank_tx WHERE id=_transaction AND user_id=uid AND public.owns_company(company_id) AND tenant_id=public.current_tenant_id() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verrichting niet gevonden'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.companies WHERE id=t.company_id AND lower(trim(name))='riory bv') THEN RAISE EXCEPTION 'Aankoopfacturen uit deze app horen bij Riory BV'; END IF;
 IF t.entry_id IS NOT NULL OR t.matched_invoice_id IS NOT NULL OR t.matched_purchase_invoice_id IS NOT NULL THEN RAISE EXCEPTION 'Deze verrichting is al gekoppeld'; END IF;
 SELECT * INTO p FROM public.purchase_invoices WHERE id=_purchase AND tenant_id=t.tenant_id FOR UPDATE;
 IF NOT FOUND OR p.kind<>'factuur' OR p.total<=0 THEN RAISE EXCEPTION 'Kies een aankoopfactuur, geen creditnota'; END IF;
 IF p.status NOT IN ('goedgekeurd','betaling_klaargezet','betaald') THEN RAISE EXCEPTION 'Controleer en keur de aankoopfactuur eerst goed'; END IF;
 SELECT coalesce(sum(-amount),0) INTO paid FROM public.ponto_reconciliations WHERE purchase_invoice_id=p.id;
 paid:=paid+p.bank_paid_base+coalesce((SELECT sum(amount) FROM public.fin_bank_allocations WHERE purchase_invoice_id=p.id),0); IF paid=0 AND p.status='betaald' THEN paid:=p.total; IF _mode='overpayment' THEN UPDATE public.purchase_invoices SET bank_paid_base=p.total WHERE id=p.id; END IF; END IF;
 IF _mode IN ('payment','overpayment') AND p.status<>'betaald' THEN IF t.amount>=0 THEN RAISE EXCEPTION 'Betalingsrichting past niet bij de aankoopfactuur'; END IF; RETURN public.fin_split_bank_payment(t.id,jsonb_build_array(jsonb_build_object('type','purchase','id',p.id,'amount',least(abs(t.amount),greatest(p.total-paid,0))))); END IF; IF EXISTS(SELECT 1 FROM public.fin_bank_allocations WHERE transaction_id=t.id) THEN RAISE EXCEPTION 'Letter het resterende bankbedrag via de verdeling af'; END IF; IF _mode IN ('overpayment','refund') THEN result:=public.fin_manual_bank_amounts('aankoop',p.total,paid,t.amount,_mode); next_paid:=(result->>'paidAmount')::numeric;
 ELSIF _mode='payment' THEN
  IF t.amount>=0 THEN RAISE EXCEPTION 'Betalingsrichting past niet bij de aankoopfactuur'; END IF;
  IF p.status='betaald' THEN
   IF EXISTS(SELECT 1 FROM public.ponto_reconciliations WHERE purchase_invoice_id=p.id) OR abs(-t.amount-p.total)>0.005 THEN RAISE EXCEPTION 'Deze factuur is al betaald'; END IF;
   next_paid:=p.total;
  ELSE
   next_paid:=round(paid-t.amount,2);
   IF next_paid>p.total THEN RAISE EXCEPTION 'Bevestig het teveel betaalde bedrag afzonderlijk'; END IF;
  END IF;
  result:=jsonb_build_object('paidAmount',next_paid,'remaining',greatest(p.total-next_paid,0),'overpaid',greatest(next_paid-p.total,0));
 ELSE RAISE EXCEPTION 'Ongeldige betaalactie'; END IF;
 counter_value:=public.fin_active_control_account(t.company_id,'aankoop'); IF NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=t.bank_account AND active) OR NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=counter_value AND active) THEN RAISE EXCEPTION 'Actieve bankrekening of tegenrekening ontbreekt'; END IF;
 key_value:=CASE WHEN t.dedupe_key LIKE 'ponto:%' THEN substr(t.dedupe_key,7) ELSE 'finance:'||t.id::text END;
 IF EXISTS(SELECT 1 FROM public.ponto_reconciliations WHERE transaction_key=key_value AND tenant_id IS DISTINCT FROM t.tenant_id) THEN RAISE EXCEPTION 'Deze verrichting is al gebruikt'; END IF;
 INSERT INTO public.ponto_reconciliations(tenant_id,transaction_key,purchase_invoice_id,amount,payment_ref,paid_at) VALUES(t.tenant_id,key_value,p.id,t.amount,t.description,t.tx_date::timestamp AT TIME ZONE 'Europe/Brussels') ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RAISE EXCEPTION 'Deze verrichting is al gebruikt'; END IF;
 lines:=jsonb_build_array(jsonb_build_object('account',t.bank_account,'debit',greatest(t.amount,0),'credit',greatest(-t.amount,0)),jsonb_build_object('account',counter_value,'debit',greatest(-t.amount,0),'credit',greatest(t.amount,0)));
 entry:=public.fin_post_entry(t.company_id,'bank',t.tx_date,CASE WHEN _mode='refund' THEN 'Terugstorting aankoop ' ELSE 'Betaling aankoop ' END||coalesce(p.supplier_name,'')||' '||coalesce(p.invoice_number,''),p.invoice_number,'bank',t.id::text,lines);
 UPDATE public.fin_bank_tx SET matched_purchase_invoice_id=p.id,entry_id=entry WHERE id=t.id;
 UPDATE public.purchase_invoices SET status=CASE WHEN next_paid>=total THEN 'betaald' ELSE 'goedgekeurd' END,paid_at=CASE WHEN next_paid>=total THEN coalesce(paid_at,t.tx_date::timestamp AT TIME ZONE 'Europe/Brussels') ELSE NULL END,bank_transaction_key=key_value,bank_payment_ref=t.description WHERE id=p.id;
 RETURN result||jsonb_build_object('entryId',entry);
END $function$;

CREATE OR REPLACE FUNCTION public.fin_undo_purchase_bank(_transaction uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE t public.fin_bank_tx; p public.purchase_invoices; uid uuid:=auth.uid(); key_value text; paid numeric; removed int;
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 SELECT * INTO t FROM public.fin_bank_tx WHERE id=_transaction AND public.owns_company(company_id) AND tenant_id=public.current_tenant_id() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verrichting niet gevonden'; END IF;
 IF t.matched_purchase_invoice_id IS NULL THEN RAISE EXCEPTION 'Deze verrichting is niet aan een aankoopfactuur gekoppeld'; END IF;
 IF EXISTS(SELECT 1 FROM public.fin_bank_allocations WHERE transaction_id=t.id) THEN RAISE EXCEPTION 'Verdeelde betaling: gebruik het terugdraaien van de verdeling'; END IF;
 SELECT * INTO p FROM public.purchase_invoices WHERE id=t.matched_purchase_invoice_id FOR UPDATE;
 key_value:=CASE WHEN t.dedupe_key LIKE 'ponto:%' THEN substr(t.dedupe_key,7) ELSE 'finance:'||t.id::text END;
 DELETE FROM public.ponto_reconciliations WHERE purchase_invoice_id=t.matched_purchase_invoice_id AND transaction_key IN (key_value, t.dedupe_key, 'finance:'||t.id::text);
 GET DIAGNOSTICS removed = ROW_COUNT;
 UPDATE public.fin_bank_tx SET entry_id=NULL, matched_purchase_invoice_id=NULL WHERE id=t.id;
 IF t.entry_id IS NOT NULL THEN DELETE FROM public.fin_journal_entries WHERE id=t.entry_id AND company_id=t.company_id; END IF;
 IF p.id IS NOT NULL THEN
  SELECT coalesce(sum(-amount),0) INTO paid FROM public.ponto_reconciliations WHERE purchase_invoice_id=p.id;
  paid:=paid+coalesce(p.bank_paid_base,0)+coalesce((SELECT sum(amount) FROM public.fin_bank_allocations WHERE purchase_invoice_id=p.id),0);
  UPDATE public.purchase_invoices SET
    status=CASE WHEN paid>=total-0.005 THEN 'betaald' WHEN status='betaald' THEN 'goedgekeurd' ELSE status END,
    paid_at=CASE WHEN paid>=total-0.005 THEN paid_at ELSE NULL END,
    bank_transaction_key=CASE WHEN bank_transaction_key IN (key_value, t.dedupe_key) THEN NULL ELSE bank_transaction_key END,
    bank_payment_ref=CASE WHEN bank_transaction_key IN (key_value, t.dedupe_key) THEN NULL ELSE bank_payment_ref END
  WHERE id=p.id;
 END IF;
 INSERT INTO public.fin_audit(company_id,user_id,entity,entity_id,action,detail) VALUES(t.company_id,uid,'bankverrichting',t.id,'koppeling_ongedaan',jsonb_build_object('aankoopfactuur',p.id,'claims',removed));
 RETURN jsonb_build_object('purchase',p.id,'claimsRemoved',removed);
END $function$;
