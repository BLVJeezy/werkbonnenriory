-- Testbasis: minimale tabellen en de afletterfuncties zoals ze vóór migratie 0286 in de database staan (ongewijzigd overgenomen).
CREATE TABLE public.fin_accounts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, company_id uuid, number text, name text, active boolean DEFAULT true, tenant_id uuid);
CREATE TABLE public.work_orders (id uuid PRIMARY KEY, number integer, paid_amount numeric, paid_method text, paid_at timestamp with time zone, tenant_id uuid);
CREATE TABLE public.purchase_invoices (id uuid PRIMARY KEY, kind text, status text, total numeric, bank_paid_base numeric DEFAULT 0, invoice_number text, supplier_name text, paid_at timestamp with time zone, bank_transaction_key text, bank_payment_ref text, tenant_id uuid);
ALTER TABLE public.ponto_reconciliations ADD PRIMARY KEY (transaction_key);
ALTER TABLE public.fin_bank_tx ADD CONSTRAINT fin_bank_tx_company_id_dedupe_key_key UNIQUE (company_id, dedupe_key);
CREATE TABLE public.ponto_transactions (transaction_key text PRIMARY KEY, account_id text NOT NULL, amount numeric(12,2) NOT NULL, remittance text, counterpart_name text, execution_date date, synced_at timestamptz NOT NULL DEFAULT now(), tenant_id uuid);
CREATE UNIQUE INDEX allocation_fin_unique ON public.fin_bank_allocations (transaction_id, invoice_id) WHERE invoice_id IS NOT NULL;
CREATE UNIQUE INDEX allocation_purchase_unique ON public.fin_bank_allocations (transaction_id, purchase_invoice_id) WHERE purchase_invoice_id IS NOT NULL;
CREATE OR REPLACE FUNCTION public.fin_post_entry(_company uuid, _journal text, _date date, _description text, _reference text, _source text, _source_ref text, _lines jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$ DECLARE _id uuid; _d numeric:=0; _c numeric:=0; l jsonb; _uid uuid:=auth.uid(); BEGIN IF _uid IS NULL OR NOT public.owns_company(_company) THEN RAISE EXCEPTION 'Geen toegang tot dit bedrijf'; END IF; IF jsonb_typeof(_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(_lines)<2 THEN RAISE EXCEPTION 'Een boeking heeft minstens twee lijnen nodig'; END IF; FOR l IN SELECT * FROM jsonb_array_elements(_lines) LOOP IF coalesce((l->>'debit')::numeric,0)<0 OR coalesce((l->>'credit')::numeric,0)<0 THEN RAISE EXCEPTION 'Negatieve bedragen niet toegelaten'; END IF; IF NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=_company AND number=l->>'account') THEN RAISE EXCEPTION 'Rekening % bestaat niet in het rekeningschema',l->>'account'; END IF; _d:=_d+coalesce((l->>'debit')::numeric,0); _c:=_c+coalesce((l->>'credit')::numeric,0); END LOOP; IF round(_d,2)<>round(_c,2) OR _d=0 THEN RAISE EXCEPTION 'Boeking niet in evenwicht'; END IF;
INSERT INTO public.fin_journal_entries(user_id,company_id,journal,entry_date,description,reference,source,source_ref) VALUES(_uid,_company,_journal,_date,_description,_reference,_source,_source_ref) RETURNING id INTO _id;
INSERT INTO public.fin_journal_lines(user_id,company_id,entry_id,account,debit,credit,vat_grid,description) SELECT _uid,_company,_id,x->>'account',round(coalesce((x->>'debit')::numeric,0),2),round(coalesce((x->>'credit')::numeric,0),2),nullif(x->>'vat_grid',''),x->>'description' FROM jsonb_array_elements(_lines) x;
INSERT INTO public.fin_audit(user_id,company_id,entity,entity_id,action,detail) VALUES(_uid,_company,'boeking',_id,'geboekt',jsonb_build_object('dagboek',_journal,'bron',_source,'bedrag',round(_d,2))); RETURN _id; END $function$
;
CREATE OR REPLACE FUNCTION public.fin_active_control_account(_company uuid, _direction text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE prefix_value text; standard_value text; account_value text;
BEGIN
 IF _direction NOT IN ('aankoop','verkoop') OR _direction IS NULL THEN RAISE EXCEPTION 'Ongeldige factuurrichting'; END IF;
 prefix_value:=CASE WHEN _direction='aankoop' THEN '440' ELSE '400' END;
 standard_value:=prefix_value||'000';
 SELECT number INTO account_value FROM public.fin_accounts
 WHERE company_id=_company AND active AND number LIKE prefix_value||'%'
 ORDER BY (number=standard_value) DESC,number LIMIT 1;
 IF account_value IS NULL THEN RAISE EXCEPTION 'Actieve centralisatierekening (%) ontbreekt',prefix_value; END IF;
 RETURN account_value;
END $function$
;
CREATE OR REPLACE FUNCTION public.fin_bank_part_reference(_transaction uuid, _allocated numeric, _parts numeric)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
 SELECT _transaction::text || ':' || (round((_allocated + _parts) * 100,0)::bigint)::text
$function$
;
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
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 IF jsonb_typeof(_allocations) IS DISTINCT FROM 'array' OR jsonb_array_length(_allocations)<1 OR jsonb_array_length(_allocations)>50 THEN RAISE EXCEPTION 'Kies 1 tot 50 facturen'; END IF;
 SELECT * INTO t FROM public.fin_bank_tx WHERE id=_transaction AND user_id=uid AND public.owns_company(company_id) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verrichting niet gevonden'; END IF;
 IF t.amount=0 OR t.entry_id IS NOT NULL OR t.matched_invoice_id IS NOT NULL OR t.matched_purchase_invoice_id IS NOT NULL THEN RAISE EXCEPTION 'Deze verrichting is al verwerkt of heeft geen bedrag'; END IF;
 direction_value:=CASE WHEN t.amount<0 THEN 'aankoop' ELSE 'verkoop' END;
 counter_aankoop:=public.fin_active_control_account(t.company_id,'aankoop');
 counter_verkoop:=public.fin_active_control_account(t.company_id,'verkoop');
 is_riory:=EXISTS(SELECT 1 FROM public.companies WHERE id=t.company_id AND lower(trim(name))='riory bv');
 IF NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=t.bank_account AND active) THEN RAISE EXCEPTION 'Actieve bankrekening ontbreekt'; END IF;
 key_value:=CASE WHEN t.dedupe_key LIKE 'ponto:%' THEN substr(t.dedupe_key,7) ELSE 'finance:'||t.id::text END;
 INSERT INTO public.ponto_reconciliations(transaction_key,amount,payment_ref,paid_at) VALUES(key_value,t.amount,t.description,t.tx_date::timestamp AT TIME ZONE 'Europe/Brussels') ON CONFLICT DO NOTHING;
 IF NOT FOUND AND NOT EXISTS(SELECT 1 FROM public.fin_bank_allocations WHERE transaction_id=t.id) THEN RAISE EXCEPTION 'Deze verrichting is al gebruikt'; END IF;
 SELECT coalesce(sum(amount),0) INTO allocated FROM public.fin_bank_allocations WHERE transaction_id=t.id;
 FOR a IN SELECT value FROM jsonb_array_elements(_allocations) ORDER BY value->>'id' LOOP
  part:=(a->>'amount')::numeric;
  IF part IS NULL OR part<=0 OR part<>round(part,2) THEN RAISE EXCEPTION 'Vul een positief bedrag met maximaal twee decimalen in'; END IF;
  parts:=parts+part;
  IF a->>'type'='purchase' THEN
   IF NOT is_riory OR direction_value<>'aankoop' THEN RAISE EXCEPTION 'Aankoopfacturen uit deze app horen bij Riory BV'; END IF;
   SELECT * INTO p FROM public.purchase_invoices WHERE id=(a->>'id')::uuid FOR UPDATE;
   IF NOT FOUND OR p.kind<>'factuur' OR p.status NOT IN ('goedgekeurd','betaling_klaargezet') THEN RAISE EXCEPTION 'Kies goedgekeurde, onbetaalde aankoopfacturen'; END IF;
   SELECT coalesce(sum(-amount),0)+p.bank_paid_base INTO paid FROM public.ponto_reconciliations WHERE purchase_invoice_id=p.id;
   paid:=paid+coalesce((SELECT sum(amount) FROM public.fin_bank_allocations WHERE purchase_invoice_id=p.id),0);
   IF part>round(p.total-paid,2) THEN RAISE EXCEPTION 'Bedrag overschrijdt saldo van aankoopfactuur %',p.invoice_number; END IF;
   INSERT INTO public.fin_bank_allocations(transaction_id,company_id,user_id,purchase_invoice_id,amount,mode) VALUES(t.id,t.company_id,uid,p.id,part,'purchase') ON CONFLICT(transaction_id,purchase_invoice_id) WHERE purchase_invoice_id IS NOT NULL DO UPDATE SET amount=fin_bank_allocations.amount+EXCLUDED.amount;
   UPDATE public.purchase_invoices SET status=CASE WHEN paid+part>=total THEN 'betaald' ELSE 'goedgekeurd' END,paid_at=CASE WHEN paid+part>=total THEN t.tx_date::timestamp AT TIME ZONE 'Europe/Brussels' ELSE NULL END,bank_transaction_key=key_value,bank_payment_ref=t.description WHERE id=p.id;
   parts_aankoop:=parts_aankoop+part;
   refs:=refs||CASE WHEN refs='' THEN '' ELSE ', ' END||coalesce(p.invoice_number,''); names:=names||CASE WHEN names='' THEN '' ELSE ', ' END||coalesce(p.supplier_name,'');
  ELSIF a->>'type'='finance' THEN
   SELECT * INTO f FROM public.fin_invoices WHERE id=(a->>'id')::uuid AND company_id=t.company_id AND user_id=uid FOR UPDATE;
   IF NOT FOUND OR f.doc_type NOT IN ('factuur','creditnota')
      OR (f.doc_type='factuur' AND f.direction<>direction_value)
      OR (f.doc_type='creditnota' AND f.direction=direction_value) THEN
    RAISE EXCEPTION 'Factuur of creditnota past niet bij deze verrichting';
   END IF;
   SELECT round(abs(coalesce(sum(ex_vat+vat),0)),2) INTO invoice_total FROM public.fin_invoice_lines WHERE invoice_id=f.id;
   paid:=f.paid_amount; local:=NULL;
   IF f.doc_type='factuur' AND f.direction='verkoop' AND is_riory THEN
    SELECT * INTO local FROM public.invoices WHERE kind='factuur' AND ('wb-'||id::text)=f.source_ref FOR UPDATE;
    IF NOT FOUND THEN
     IF (SELECT count(*) FROM public.invoices WHERE kind='factuur' AND number=f.number)>1 THEN RAISE EXCEPTION 'Factuurnummer is niet uniek'; END IF;
     SELECT * INTO local FROM public.invoices WHERE kind='factuur' AND number=f.number FOR UPDATE;
    END IF;
    IF local.id IS NOT NULL THEN
     IF abs(local.total-invoice_total)>0.005 THEN RAISE EXCEPTION 'Factuurbedragen verschillen'; END IF;
     paid:=local.paid_amount;
    END IF;
   END IF;
   card_part:=0;
   is_card:=t.amount>0 AND (coalesce(t.counterparty,'')||' '||coalesce(t.description,'')) ~* '(ccv|europabank|worldline|bancontact|payconiq|sumup|viva wallet|mollie|bruto:)';
   IF is_card AND local.id IS NOT NULL THEN
    SELECT coalesce(sum(w.paid_amount),0) INTO wb_card FROM public.work_orders w WHERE (w.id=local.work_order_id OR w.id=ANY(coalesce(local.extra_work_order_ids,'{}'::uuid[]))) AND w.paid_at IS NOT NULL AND w.paid_method ~* '(bancontact|kaart|card|visa|master|maestro|payconiq)';
    wb_card:=wb_card-coalesce((SELECT sum(amount) FROM public.fin_bank_allocations WHERE invoice_id=f.id AND mode='paid'),0);
    card_part:=greatest(0,least(part,round(wb_card,2)));
   END IF;
   IF part-card_part>round(invoice_total-paid,2)+0.005 THEN RAISE EXCEPTION 'Bedrag overschrijdt saldo van % %',CASE WHEN f.doc_type='creditnota' THEN 'creditnota' ELSE 'factuur' END,f.number; END IF;
   part:=part-card_part;
   IF card_part>0 THEN INSERT INTO public.fin_bank_allocations(transaction_id,company_id,user_id,invoice_id,amount,mode) VALUES(t.id,t.company_id,uid,f.id,card_part+part,CASE WHEN part>0 THEN 'finance' ELSE 'paid' END) ON CONFLICT(transaction_id,invoice_id) WHERE invoice_id IS NOT NULL DO UPDATE SET amount=fin_bank_allocations.amount+EXCLUDED.amount; END IF;
   IF card_part=0 THEN INSERT INTO public.fin_bank_allocations(transaction_id,company_id,user_id,invoice_id,amount,mode) VALUES(t.id,t.company_id,uid,f.id,part,'finance') ON CONFLICT(transaction_id,invoice_id) WHERE invoice_id IS NOT NULL DO UPDATE SET amount=fin_bank_allocations.amount+EXCLUDED.amount;
   END IF;
   UPDATE public.fin_invoices SET paid_amount=round(paid+part,2),status=CASE WHEN round(paid+part,2)>=invoice_total-0.005 THEN 'betaald' ELSE 'open' END,paid_at=CASE WHEN round(paid+part,2)>=invoice_total-0.005 THEN t.tx_date ELSE NULL END,bank_ref=key_value WHERE id=f.id;
   IF local.id IS NOT NULL THEN UPDATE public.invoices SET paid_amount=round(paid+part,2),paid_at=CASE WHEN round(paid+part,2)>=invoice_total-0.005 THEN t.tx_date::timestamp AT TIME ZONE 'Europe/Brussels' ELSE paid_at END WHERE id=local.id; END IF;
   part:=part+card_part;
   IF f.direction='aankoop' THEN parts_aankoop:=parts_aankoop+part; ELSE parts_verkoop:=parts_verkoop+part; END IF;
   refs:=refs||CASE WHEN refs='' THEN '' ELSE ', ' END||coalesce(f.number,''); names:=names||CASE WHEN names='' THEN '' ELSE ', ' END||coalesce(f.counterparty,'');
  ELSIF a->>'type'='paid' THEN
   SELECT * INTO f FROM public.fin_invoices WHERE id=(a->>'id')::uuid AND company_id=t.company_id AND user_id=uid FOR UPDATE;
   IF NOT FOUND OR f.doc_type<>'factuur' OR f.direction<>direction_value OR f.status<>'betaald' THEN RAISE EXCEPTION 'Kies een betaald gemarkeerde factuur die bij deze verrichting past'; END IF;
   IF EXISTS(SELECT 1 FROM public.fin_bank_tx WHERE matched_invoice_id=f.id) THEN RAISE EXCEPTION 'Factuur % heeft al een betaling',f.number; END IF;
   SELECT coalesce(sum(ex_vat+vat),0) INTO invoice_total FROM public.fin_invoice_lines WHERE invoice_id=f.id;
   SELECT coalesce(sum(amount),0) INTO paid FROM public.fin_bank_allocations WHERE invoice_id=f.id;
   IF part>round(invoice_total-paid,2) THEN RAISE EXCEPTION 'Bedrag overschrijdt het nog niet afgeletterde deel van factuur %',f.number; END IF;
   INSERT INTO public.fin_bank_allocations(transaction_id,company_id,user_id,invoice_id,amount,mode) VALUES(t.id,t.company_id,uid,f.id,part,'paid') ON CONFLICT(transaction_id,invoice_id) WHERE invoice_id IS NOT NULL DO UPDATE SET amount=fin_bank_allocations.amount+EXCLUDED.amount;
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
END $function$

;
CREATE OR REPLACE FUNCTION public.fin_settle_paid_invoice(_transaction uuid, _invoice uuid, _bank_account text, _counter_account text, _gross numeric DEFAULT NULL::numeric)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE t public.fin_bank_tx; f public.fin_invoices; total numeric; key text; entry uuid; uid uuid:=auth.uid(); fee numeric:=0; lines jsonb;
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 SELECT * INTO t FROM public.fin_bank_tx WHERE id=_transaction AND user_id=uid AND public.owns_company(company_id) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verrichting niet gevonden'; END IF;
 IF t.entry_id IS NOT NULL OR t.matched_invoice_id IS NOT NULL THEN RAISE EXCEPTION 'Deze verrichting is al gekoppeld'; END IF;
 SELECT * INTO f FROM public.fin_invoices WHERE id=_invoice AND company_id=t.company_id AND user_id=uid FOR UPDATE;
 IF NOT FOUND OR f.doc_type<>'factuur' OR f.status<>'betaald' THEN RAISE EXCEPTION 'Kies een factuur die als betaald gemarkeerd is'; END IF;
 IF EXISTS(SELECT 1 FROM public.fin_bank_tx WHERE matched_invoice_id=f.id) THEN RAISE EXCEPTION 'Deze factuur heeft al een betaling'; END IF;
 IF (f.direction='verkoop' AND t.amount<=0) OR (f.direction='aankoop' AND t.amount>=0) THEN RAISE EXCEPTION 'Betalingsrichting past niet bij de factuur'; END IF;
 SELECT coalesce(sum(ex_vat+vat),0) INTO total FROM public.fin_invoice_lines WHERE invoice_id=f.id;
 IF NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=_bank_account AND active) OR NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=_counter_account AND active) THEN RAISE EXCEPTION 'Kies bestaande actieve grootboekrekeningen'; END IF;
 IF _gross IS NOT NULL THEN
  fee:=round(_gross-abs(t.amount),2);
  IF t.amount<=0 OR fee<0 OR fee>round(_gross*0.1,2) THEN RAISE EXCEPTION 'Bruto bedrag past niet bij deze verrichting'; END IF;
  IF fee>0 AND NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number='653000' AND active) THEN RAISE EXCEPTION 'Rekening 653000 (bankkosten) ontbreekt'; END IF;
 END IF;
 lines:=jsonb_build_array(jsonb_build_object('account',_bank_account,'debit',greatest(t.amount,0),'credit',greatest(-t.amount,0),'description',CASE WHEN fee>0 THEN 'Netto uitbetaling '||coalesce(t.counterparty,'') END),jsonb_build_object('account',_counter_account,'debit',greatest(-t.amount,0),'credit',greatest(t.amount,0)+fee,'description',CASE WHEN fee>0 THEN 'Bruto ontvangen factuur '||coalesce(f.number,'') END));
 IF fee>0 THEN lines:=lines||jsonb_build_array(jsonb_build_object('account','653000','debit',fee,'credit',0,'description','Commissie kaartbetaling '||coalesce(t.counterparty,'')||' · factuur '||coalesce(f.number,'')||' · bruto '||to_char(_gross,'FM999999990.00')||' · netto '||to_char(abs(t.amount),'FM999999990.00')||' · commissie '||to_char(fee,'FM999999990.00'))); END IF;
 IF abs(abs(t.amount)+fee-total)>0.025 THEN RAISE EXCEPTION 'Bedrag verschilt van het factuurbedrag'; END IF;
 key:=CASE WHEN t.dedupe_key LIKE 'ponto:%' THEN substr(t.dedupe_key,7) ELSE 'finance:'||t.id::text END;
 INSERT INTO public.ponto_reconciliations(transaction_key,amount,payment_ref,paid_at) VALUES(key,t.amount,t.description,t.tx_date::timestamp AT TIME ZONE 'Europe/Brussels') ON CONFLICT DO NOTHING;
 entry:=public.fin_post_entry(t.company_id,'bank',t.tx_date,'Betaling '||coalesce(f.counterparty,'')||' '||coalesce(f.number,''),f.number,'bank',t.id::text,lines);
 UPDATE public.fin_bank_tx SET entry_id=entry,matched_invoice_id=f.id WHERE id=t.id;
 UPDATE public.fin_invoices SET bank_ref=coalesce(bank_ref,key) WHERE id=f.id;
 RETURN entry;
END $function$
;
CREATE OR REPLACE FUNCTION public.fin_settle_paid_invoices(_transaction uuid, _invoices uuid[], _bank_account text, _counter_account text, _gross numeric DEFAULT NULL::numeric)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_variable
DECLARE t public.fin_bank_tx; f public.fin_invoices; tot numeric; sumtot numeric:=0; key text; entry uuid; uid uuid:=auth.uid(); fee numeric:=0; lines jsonb; inv uuid; nrs text:=''; names text:=''; first_inv uuid;
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 IF _invoices IS NULL OR array_length(_invoices,1) IS NULL OR array_length(_invoices,1)>50 THEN RAISE EXCEPTION 'Kies 1 tot 50 facturen'; END IF;
 SELECT * INTO t FROM public.fin_bank_tx WHERE id=_transaction AND user_id=uid AND public.owns_company(company_id) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verrichting niet gevonden'; END IF;
 IF t.entry_id IS NOT NULL OR t.matched_invoice_id IS NOT NULL THEN RAISE EXCEPTION 'Deze verrichting is al gekoppeld'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=_bank_account AND active) OR NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number=_counter_account AND active) THEN RAISE EXCEPTION 'Kies bestaande actieve grootboekrekeningen'; END IF;
 FOREACH inv IN ARRAY (SELECT array_agg(DISTINCT x) FROM unnest(_invoices) x) LOOP
  SELECT * INTO f FROM public.fin_invoices WHERE id=inv AND company_id=t.company_id AND user_id=uid FOR UPDATE;
  IF NOT FOUND OR f.doc_type<>'factuur' OR f.status<>'betaald' THEN RAISE EXCEPTION 'Kies facturen die als betaald gemarkeerd zijn'; END IF;
  IF EXISTS(SELECT 1 FROM public.fin_bank_tx WHERE matched_invoice_id=f.id) OR EXISTS(SELECT 1 FROM public.fin_bank_allocations WHERE invoice_id=f.id) THEN RAISE EXCEPTION 'Factuur % heeft al een betaling', f.number; END IF;
  IF (f.direction='verkoop' AND t.amount<=0) OR (f.direction='aankoop' AND t.amount>=0) THEN RAISE EXCEPTION 'Betalingsrichting past niet bij factuur %', f.number; END IF;
  SELECT coalesce(sum(ex_vat+vat),0) INTO tot FROM public.fin_invoice_lines WHERE invoice_id=f.id;
  sumtot:=sumtot+tot;
  nrs:=nrs||CASE WHEN nrs='' THEN '' ELSE ', ' END||coalesce(f.number,''); names:=names||CASE WHEN names='' THEN '' ELSE ', ' END||coalesce(f.counterparty,'');
  first_inv:=coalesce(first_inv,f.id);
 END LOOP;
 IF _gross IS NOT NULL THEN
  fee:=round(_gross-abs(t.amount),2);
  IF t.amount<=0 OR fee<0 OR fee>round(_gross*0.1,2) THEN RAISE EXCEPTION 'Bruto bedrag past niet bij deze verrichting'; END IF;
  IF fee>0 AND NOT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=t.company_id AND number='653000' AND active) THEN RAISE EXCEPTION 'Rekening 653000 (bankkosten) ontbreekt'; END IF;
 END IF;
 IF abs(abs(t.amount)+fee-sumtot)>0.025 THEN RAISE EXCEPTION 'Bedrag (%) verschilt van het totaal van de facturen (%)', abs(t.amount)+fee, sumtot; END IF;
 lines:=jsonb_build_array(jsonb_build_object('account',_bank_account,'debit',greatest(t.amount,0),'credit',greatest(-t.amount,0),'description',CASE WHEN fee>0 THEN 'Netto uitbetaling '||coalesce(t.counterparty,'') END),
  jsonb_build_object('account',_counter_account,'debit',greatest(-t.amount,0),'credit',greatest(t.amount,0)+fee,'description',CASE WHEN fee>0 THEN 'Bruto ontvangen facturen '||nrs END));
 IF fee>0 THEN lines:=lines||jsonb_build_array(jsonb_build_object('account','653000','debit',fee,'credit',0,'description','Commissie kaartbetaling '||coalesce(t.counterparty,'')||' · facturen '||nrs||' · bruto '||to_char(_gross,'FM999999990.00')||' · netto '||to_char(abs(t.amount),'FM999999990.00')||' · commissie '||to_char(fee,'FM999999990.00'))); END IF;
 key:=CASE WHEN t.dedupe_key LIKE 'ponto:%' THEN substr(t.dedupe_key,7) ELSE 'finance:'||t.id::text END;
 INSERT INTO public.ponto_reconciliations(transaction_key,amount,payment_ref,paid_at) VALUES(key,t.amount,t.description,t.tx_date::timestamp AT TIME ZONE 'Europe/Brussels') ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RAISE EXCEPTION 'Deze verrichting is al gebruikt'; END IF;
 entry:=public.fin_post_entry(t.company_id,'bank',t.tx_date,'Betaling '||names||' '||nrs,left(nrs,200),'bank',t.id::text,lines);
 UPDATE public.fin_bank_tx SET entry_id=entry,matched_invoice_id=first_inv WHERE id=t.id;
 UPDATE public.fin_invoices SET bank_ref=coalesce(bank_ref,key) WHERE id = ANY(_invoices);
 RETURN entry;
END $function$
;
CREATE OR REPLACE FUNCTION public.fin_protect_bank_part_entry()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$ BEGIN IF OLD.source='bank-part' THEN RAISE EXCEPTION 'Een gedeeltelijk afgeletterde betaling kan niet als losse boeking verwijderd worden'; END IF; RETURN OLD; END $function$
;
CREATE OR REPLACE FUNCTION public.fin_undo_bank_allocations(_transaction uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE t public.fin_bank_tx; a public.fin_bank_allocations; f public.fin_invoices; local public.invoices; uid uuid:=auth.uid(); key_value text; tot numeric; n int:=0; m text;
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 SELECT * INTO t FROM public.fin_bank_tx WHERE id=_transaction AND public.owns_company(company_id) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verrichting niet gevonden'; END IF;
 key_value:=CASE WHEN t.dedupe_key LIKE 'ponto:%' THEN substr(t.dedupe_key,7) ELSE 'finance:'||t.id::text END;
 FOR a IN SELECT * FROM public.fin_bank_allocations WHERE transaction_id=t.id FOR UPDATE LOOP
  m:=coalesce(a.mode, CASE WHEN a.purchase_invoice_id IS NOT NULL THEN 'purchase' ELSE 'finance' END);
  IF m='purchase' THEN
   UPDATE public.purchase_invoices SET status='goedgekeurd',paid_at=NULL,bank_transaction_key=NULL,bank_payment_ref=NULL WHERE id=a.purchase_invoice_id AND status='betaald' OR (id=a.purchase_invoice_id AND bank_transaction_key=key_value);
  ELSE
   SELECT * INTO f FROM public.fin_invoices WHERE id=a.invoice_id FOR UPDATE;
   IF m='finance' AND f.id IS NOT NULL THEN
    SELECT coalesce(sum(ex_vat+vat),0) INTO tot FROM public.fin_invoice_lines WHERE invoice_id=f.id;
    UPDATE public.fin_invoices SET paid_amount=greatest(0,round(paid_amount-a.amount,2)),status=CASE WHEN round(paid_amount-a.amount,2)>=tot-0.005 THEN 'betaald' ELSE 'open' END,paid_at=CASE WHEN round(paid_amount-a.amount,2)>=tot-0.005 THEN paid_at ELSE NULL END,bank_ref=CASE WHEN bank_ref=key_value THEN NULL ELSE bank_ref END WHERE id=f.id;
    SELECT * INTO local FROM public.invoices WHERE kind='factuur' AND (('wb-'||id::text)=f.source_ref OR number=f.number) ORDER BY CASE WHEN ('wb-'||id::text)=f.source_ref THEN 0 ELSE 1 END LIMIT 1 FOR UPDATE;
    IF local.id IS NOT NULL THEN UPDATE public.invoices SET paid_amount=greatest(0,round(paid_amount-a.amount,2)),paid_at=CASE WHEN round(paid_amount-a.amount,2)>=total-0.005 THEN paid_at ELSE NULL END WHERE id=local.id; END IF;
   ELSIF f.id IS NOT NULL THEN
    UPDATE public.fin_invoices SET bank_ref=CASE WHEN bank_ref=key_value THEN NULL ELSE bank_ref END WHERE id=f.id;
   END IF;
  END IF;
  n:=n+1;
 END LOOP;
 IF n=0 THEN RAISE EXCEPTION 'Deze verrichting heeft geen verdeelde betaling'; END IF;
 UPDATE public.fin_bank_tx SET entry_id=NULL WHERE id=t.id;
 DELETE FROM public.fin_bank_allocations WHERE transaction_id=t.id;
 ALTER TABLE public.fin_journal_entries DISABLE TRIGGER protect_bank_part_delete;
 DELETE FROM public.fin_journal_lines WHERE entry_id IN (SELECT id FROM public.fin_journal_entries WHERE company_id=t.company_id AND source='bank-part' AND (source_ref=t.id::text OR source_ref LIKE t.id::text||':%'));
 DELETE FROM public.fin_journal_entries WHERE company_id=t.company_id AND source='bank-part' AND (source_ref=t.id::text OR source_ref LIKE t.id::text||':%');
 ALTER TABLE public.fin_journal_entries ENABLE TRIGGER protect_bank_part_delete;
 DELETE FROM public.ponto_reconciliations WHERE transaction_key=key_value AND invoice_id IS NULL AND purchase_invoice_id IS NULL;
 INSERT INTO public.fin_audit(company_id,user_id,entity,entity_id,action,detail) VALUES(t.company_id,uid,'bankverrichting',t.id,'verdeling_ongedaan',jsonb_build_object('facturen',n));
 RETURN jsonb_build_object('invoices',n);
END $function$
;
CREATE TRIGGER protect_bank_part_delete BEFORE DELETE ON public.fin_journal_entries FOR EACH ROW EXECUTE FUNCTION fin_protect_bank_part_entry();
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.fin_journal_entries FOR EACH ROW EXECUTE FUNCTION set_tenant_id();
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.fin_journal_lines FOR EACH ROW EXECUTE FUNCTION set_tenant_id();
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.fin_bank_allocations FOR EACH ROW EXECUTE FUNCTION set_tenant_id();
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.ponto_reconciliations FOR EACH ROW EXECUTE FUNCTION set_tenant_id();
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
CREATE OR REPLACE FUNCTION public.fin_undo_invoice_bank(_transaction uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_variable
DECLARE t public.fin_bank_tx; f public.fin_invoices; claim public.ponto_reconciliations; uid uuid:=auth.uid(); key text; fee numeric:=0; amount numeric; total numeric; paid numeric; local public.invoices;
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 SELECT * INTO t FROM public.fin_bank_tx WHERE id=_transaction AND public.owns_company(company_id) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verrichting niet gevonden'; END IF;
 IF t.matched_invoice_id IS NULL THEN RAISE EXCEPTION 'Deze verrichting is niet aan een factuur gekoppeld'; END IF;
 IF EXISTS(SELECT 1 FROM public.fin_bank_allocations WHERE transaction_id=t.id) THEN RAISE EXCEPTION 'Verdeelde betaling: gebruik het terugdraaien van de verdeling'; END IF;
 SELECT * INTO f FROM public.fin_invoices WHERE id=t.matched_invoice_id AND company_id=t.company_id FOR UPDATE;
 IF t.entry_id IS NOT NULL THEN SELECT coalesce(sum(debit),0) INTO fee FROM public.fin_journal_lines WHERE entry_id=t.entry_id AND account='653000'; END IF;
 amount:=round(abs(t.amount)+fee,2);
 key:=CASE WHEN t.dedupe_key LIKE 'ponto:%' THEN substr(t.dedupe_key,7) ELSE 'finance:'||t.id::text END;
 SELECT * INTO claim FROM public.ponto_reconciliations WHERE transaction_key=key FOR UPDATE;
 IF FOUND THEN
  IF claim.invoice_id IS NOT NULL THEN
   SELECT * INTO local FROM public.invoices WHERE id=claim.invoice_id FOR UPDATE;
   IF local.id IS NOT NULL THEN UPDATE public.invoices SET paid_amount=greatest(0,round(paid_amount-amount,2)),paid_at=CASE WHEN round(paid_amount-amount,2)>=total-0.005 THEN paid_at ELSE NULL END WHERE id=local.id; END IF;
  END IF;
  IF claim.purchase_invoice_id IS NULL THEN DELETE FROM public.ponto_reconciliations WHERE transaction_key=key; END IF;
 END IF;
 UPDATE public.fin_bank_tx SET entry_id=NULL, matched_invoice_id=NULL WHERE id=t.id;
 IF t.entry_id IS NOT NULL THEN
  DELETE FROM public.fin_journal_lines WHERE entry_id=t.entry_id;
  DELETE FROM public.fin_journal_entries WHERE id=t.entry_id AND company_id=t.company_id;
 END IF;
 IF f.id IS NOT NULL THEN
  SELECT coalesce(sum(ex_vat+vat),0) INTO total FROM public.fin_invoice_lines WHERE invoice_id=f.id;
  paid:=greatest(0,round(f.paid_amount-amount,2));
  UPDATE public.fin_invoices SET paid_amount=paid,
    status=CASE WHEN paid>=total-0.005 AND total>0 THEN 'betaald' ELSE 'open' END,
    paid_at=CASE WHEN paid>=total-0.005 AND total>0 THEN paid_at ELSE NULL END,
    bank_ref=CASE WHEN bank_ref IN (key, t.id::text) THEN NULL ELSE bank_ref END
  WHERE id=f.id;
 END IF;
 INSERT INTO public.fin_audit(company_id,user_id,entity,entity_id,action,detail) VALUES(t.company_id,uid,'bankverrichting',t.id,'koppeling_ongedaan',jsonb_build_object('factuur',f.id,'bedrag',amount));
 RETURN jsonb_build_object('invoice',f.id,'paidAmount',paid);
END $function$
;
