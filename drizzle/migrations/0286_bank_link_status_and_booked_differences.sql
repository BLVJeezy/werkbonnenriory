-- "Betaald door de klant" is niet hetzelfde als "afgeletterd met de bank". Deze migratie leidt de bankkoppeling af uit werkelijke
-- boekingen en laat een betalingsverschil dat AL in de boekhouding staat aan zijn factuur hangen. Er wordt nergens een nieuw verschil
-- geboekt: er bestaat bewust geen grens of automatische afboeking.
CREATE TABLE public.fin_payment_differences (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES public.tenants(id),
 company_id uuid NOT NULL REFERENCES public.companies(id),
 user_id uuid NOT NULL,
 invoice_id uuid NOT NULL REFERENCES public.fin_invoices(id),
 transaction_id uuid REFERENCES public.fin_bank_tx(id),
 entry_id uuid NOT NULL UNIQUE REFERENCES public.fin_journal_entries(id),
 amount numeric(12,2) NOT NULL CHECK (amount>0),
 account text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.fin_payment_differences IS 'Bestaande, door de gebruiker geboekte betalingsverschillen, gekoppeld aan hun factuur; maakt zelf nooit een boeking';
CREATE INDEX fin_payment_differences_invoice_idx ON public.fin_payment_differences(invoice_id);
CREATE INDEX fin_payment_differences_tenant_idx ON public.fin_payment_differences(tenant_id);
CREATE INDEX fin_payment_differences_company_idx ON public.fin_payment_differences(company_id);
CREATE INDEX fin_payment_differences_tx_idx ON public.fin_payment_differences(transaction_id) WHERE transaction_id IS NOT NULL;
GRANT SELECT ON public.fin_payment_differences TO authenticated;
GRANT ALL ON public.fin_payment_differences TO service_role;
ALTER TABLE public.fin_payment_differences ENABLE ROW LEVEL SECURITY;
CREATE POLICY admin_read ON public.fin_payment_differences FOR SELECT TO authenticated USING ((SELECT public.has_role((SELECT auth.uid()),'admin')) AND public.owns_company(company_id));
CREATE POLICY tenant_isolation ON public.fin_payment_differences AS RESTRICTIVE TO authenticated USING (tenant_id=(SELECT public.current_tenant_id())) WITH CHECK (tenant_id=(SELECT public.current_tenant_id()));
CREATE TRIGGER a1_tenant_write_guard BEFORE DELETE OR UPDATE ON public.fin_payment_differences FOR EACH ROW EXECUTE FUNCTION public.tg_tenant_write_guard();
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.fin_payment_differences FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id();
CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON public.fin_payment_differences FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('fin_invoices','invoice_id');

-- Een bruto bedrag telt alleen als bewijs voor een kaartcommissie wanneer het in de mededeling van de verrichting staat.
CREATE FUNCTION public.fin_gross_in_description(_description text, _gross numeric) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $fn$
 SELECT _gross IS NOT NULL AND (strpos(replace(coalesce(_description,''),'.',''),replace(to_char(_gross,'FM999999990.00'),'.',','))>0 OR strpos(coalesce(_description,''),to_char(_gross,'FM999999990.00'))>0)
$fn$;
-- Een kostenrekening (65…) die in het eigen rekeningschema een betalingsverschil heet; nooit een vast nummer.
CREATE FUNCTION public.fin_is_difference_account(_company uuid, _account text) RETURNS boolean
LANGUAGE sql STABLE SET search_path TO 'public' AS $fn$
 SELECT EXISTS(SELECT 1 FROM public.fin_accounts WHERE company_id=_company AND number=_account AND number LIKE '65%' AND name ~* 'betalingsverschil')
$fn$;
REVOKE ALL ON FUNCTION public.fin_is_difference_account(uuid,text), public.fin_gross_in_description(text,numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fin_is_difference_account(uuid,text), public.fin_gross_in_description(text,numeric) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fin_bank_link_status(_company uuid, _invoice uuid DEFAULT NULL)
RETURNS TABLE(invoice_id uuid, local_invoice_id uuid, total numeric, credited numeric, customer_paid numeric,
 bank_linked numeric, bank_rest numeric, bank_over numeric, cent_diff numeric, uncertain boolean, historic boolean,
 wb_paid numeric, wb_method text, wb_paid_at timestamptz, payment_diff numeric, cash_paid numeric, cash_rest numeric,
 card_paid numeric, card_dates date[], wb_numbers text)
LANGUAGE sql STABLE SET search_path TO 'public' AS $fn$
WITH co AS (SELECT c.id, c.tenant_id FROM public.companies c WHERE c.id=_company),
tot AS (SELECT l.invoice_id, round(sum(l.ex_vat+l.vat),2) AS amt FROM public.fin_invoice_lines l JOIN co ON co.id=l.company_id GROUP BY 1),
base AS (
 SELECT f.id, f.direction, f.status, coalesce(f.paid_amount,0) AS paid_amount, f.source_ref,
  li.id AS local_id, coalesce(li.paid_amount,0) AS local_paid, li.work_order_id, li.extra_work_order_ids,
  coalesce(t.amt,0) AS total
 FROM public.fin_invoices f JOIN co ON co.id=f.company_id
 LEFT JOIN tot t ON t.invoice_id=f.id
 LEFT JOIN public.invoices li ON li.kind='factuur' AND li.tenant_id=co.tenant_id AND ('wb-'||li.id::text)=f.source_ref
 WHERE f.doc_type='factuur'
),
local_cn AS (SELECT c.credit_for AS local_id, sum(abs(c.total)) AS amt FROM public.invoices c JOIN co ON co.tenant_id=c.tenant_id WHERE c.kind='creditnota' AND c.credit_for IS NOT NULL GROUP BY 1),
fin_cn AS (SELECT cn.original_invoice_id AS id, sum(abs(coalesce(t.amt,0))) AS amt FROM public.fin_invoices cn JOIN co ON co.id=cn.company_id LEFT JOIN tot t ON t.invoice_id=cn.id WHERE cn.doc_type='creditnota' AND cn.original_invoice_id IS NOT NULL GROUP BY 1),
led_fin AS (SELECT a.fin_invoice_id AS id, sum(a.amount) AS amt FROM public.credit_note_allocations a JOIN co ON co.tenant_id=a.tenant_id WHERE a.reversed_at IS NULL AND a.fin_invoice_id IS NOT NULL AND a.allocation_type IN ('auto_origin','manual_offset','historic_rebill') GROUP BY 1),
led_loc AS (SELECT a.invoice_id AS local_id, sum(a.amount) AS amt FROM public.credit_note_allocations a JOIN co ON co.tenant_id=a.tenant_id WHERE a.reversed_at IS NULL AND a.invoice_id IS NOT NULL AND a.allocation_type IN ('auto_origin','manual_offset','historic_rebill') GROUP BY 1),
cred AS (
 SELECT b.id, least(b.total, greatest(coalesce(lc.amt,0)+coalesce(fc.amt,0), coalesce(lf.amt,0)+coalesce(ll.amt,0))) AS credited
 FROM base b LEFT JOIN local_cn lc ON lc.local_id=b.local_id LEFT JOIN fin_cn fc ON fc.id=b.id
 LEFT JOIN led_fin lf ON lf.id=b.id LEFT JOIN led_loc ll ON ll.local_id=b.local_id
),
allocated_tx AS (SELECT DISTINCT a.transaction_id FROM public.fin_bank_allocations a JOIN co ON co.id=a.company_id),
-- Rechtstreeks gekoppelde bankboekingen (zonder verdeling): via de gekoppelde verrichting of het factuurnummer in de boekingsreferentie.
ent_inv AS (
 SELECT e.id AS entry_id, b.id AS inv_id
 FROM public.fin_journal_entries e JOIN co ON co.id=e.company_id
 CROSS JOIN LATERAL regexp_split_to_table(e.reference, ',') AS n(num)
 JOIN public.fin_invoices b ON b.company_id=co.id AND b.doc_type='factuur' AND b.number=btrim(n.num)
 WHERE e.source='bank' AND e.reference IS NOT NULL AND btrim(n.num)<>''
  AND NOT EXISTS(SELECT 1 FROM public.fin_bank_tx bt JOIN allocated_tx x ON x.transaction_id=bt.id WHERE bt.entry_id=e.id)
 UNION
 SELECT bt.entry_id, bt.matched_invoice_id
 FROM public.fin_bank_tx bt JOIN co ON co.id=bt.company_id
 JOIN public.fin_invoices b ON b.id=bt.matched_invoice_id AND b.company_id=co.id AND b.doc_type='factuur'
 WHERE bt.entry_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM allocated_tx x WHERE x.transaction_id=bt.id)
),
eg AS (
 SELECT l.entry_id,
  sum(CASE WHEN l.account LIKE '40%' THEN l.credit-l.debit ELSE 0 END) AS sales,
  sum(CASE WHEN l.account LIKE '44%' THEN l.debit-l.credit ELSE 0 END) AS purch
 FROM public.fin_journal_lines l WHERE l.entry_id IN (SELECT entry_id FROM ent_inv) GROUP BY 1
),
pair AS (
 SELECT p.inv_id, b.total-c.credited AS net_total,
  CASE WHEN b.direction='verkoop' THEN g.sales ELSE g.purch END AS gross,
  count(*) OVER w AS n, sum(b.total-c.credited) OVER w AS sum_net
 FROM ent_inv p JOIN base b ON b.id=p.inv_id JOIN cred c ON c.id=b.id JOIN eg g ON g.entry_id=p.entry_id
 WINDOW w AS (PARTITION BY p.entry_id, b.direction)
),
-- Eén boeking voor meerdere facturen bewaart geen bedrag per factuur: sluit het totaal, dan is elke factuur volledig gekoppeld;
-- sluit het niet, dan is de koppeling niet eenduidig en wordt er niets extra voorgesteld.
legacy AS (SELECT inv_id, sum(CASE WHEN n=1 THEN gross ELSE net_total END) AS amt, bool_or(n>1 AND abs(gross-sum_net)>0.005) AS uncertain FROM pair GROUP BY 1),
alloc AS (SELECT a.invoice_id, sum(a.amount) AS amt, coalesce(sum(a.amount) FILTER (WHERE a.mode='paid_cash'),0) AS cash FROM public.fin_bank_allocations a JOIN co ON co.id=a.company_id WHERE a.invoice_id IS NOT NULL GROUP BY 1),
-- Uitdrukkelijk bevestigde betalingsverschillen (klant betaalde iets minder dan geregistreerd): geen bankontvangst, wel verantwoord.
pdiff AS (SELECT d.invoice_id, sum(d.amount) AS amt FROM public.fin_payment_differences d JOIN co ON co.id=d.company_id GROUP BY 1),
wo AS (SELECT DISTINCT b.id, u.wid FROM base b CROSS JOIN LATERAL unnest(array_append(coalesce(b.extra_work_order_ids,'{}'::uuid[]), b.work_order_id)) AS u(wid) WHERE b.local_id IS NOT NULL AND u.wid IS NOT NULL),
wb AS (SELECT wo.id, sum(w.paid_amount) AS paid, string_agg(DISTINCT w.paid_method, ', ') AS method, max(w.paid_at) AS paid_at, coalesce(sum(w.paid_amount) FILTER (WHERE w.paid_method ~* '(cash|contant)'),0) AS cash,
  coalesce(sum(w.paid_amount) FILTER (WHERE w.paid_method ~* '(bancontact|kaart|card|visa|master|maestro|payconiq)'),0) AS card,
  array_agg(DISTINCT (w.paid_at AT TIME ZONE 'Europe/Brussels')::date) FILTER (WHERE w.paid_method ~* '(bancontact|kaart|card|visa|master|maestro|payconiq)') AS card_dates,
  string_agg(DISTINCT w.number::text, ', ') AS numbers
  FROM wo JOIN co ON true JOIN public.work_orders w ON w.id=wo.wid AND w.tenant_id=co.tenant_id WHERE w.paid_at IS NOT NULL GROUP BY 1),
hist AS (
 SELECT r.original_fin_invoice_id::text AS k FROM public.sales_rebills r JOIN co ON co.id=r.company_id
 UNION SELECT 'wb-'||r.replacement_invoice_id::text FROM public.sales_rebills r JOIN co ON co.id=r.company_id
 UNION SELECT 'wb-'||r.credit_note_id::text FROM public.sales_rebills r JOIN co ON co.id=r.company_id
),
calc AS (
 SELECT b.id, b.local_id, b.total, c.credited,
  CASE WHEN b.status='betaald' THEN b.total-c.credited ELSE least(b.total-c.credited, greatest(b.paid_amount, b.local_paid)) END AS cp,
  round(coalesce(lg.amt,0)+coalesce(al.amt,0),2) AS linked,
  coalesce(lg.uncertain,false) AS uncertain,
  (EXISTS(SELECT 1 FROM hist h WHERE h.k=b.id::text OR h.k=b.source_ref)) AS historic,
  wb.paid AS wb_paid, wb.method AS wb_method, wb.paid_at AS wb_paid_at,
  coalesce(pd.amt,0) AS pdiff, coalesce(wb.cash,0) AS cash_paid, coalesce(al.cash,0) AS cash_linked,
  coalesce(wb.card,0) AS card_paid, coalesce(wb.card_dates,'{}'::date[]) AS card_dates, wb.numbers AS wb_numbers
 FROM base b JOIN cred c ON c.id=b.id LEFT JOIN legacy lg ON lg.inv_id=b.id LEFT JOIN alloc al ON al.invoice_id=b.id LEFT JOIN wb ON wb.id=b.id LEFT JOIN pdiff pd ON pd.invoice_id=b.id
 WHERE _invoice IS NULL OR b.id=_invoice
),
-- Cash die op de werkbon ontvangen is, verwacht geen bankontvangst: ze staat apart tot een echte storting eraan gekoppeld wordt.
fin AS (
 SELECT c.*, round(c.cp-c.linked-c.pdiff,2) AS unl,
  CASE WHEN c.historic OR c.uncertain THEN 0 ELSE greatest(0, least(round(c.cash_paid-c.cash_linked,2), round(c.cp-c.linked-c.pdiff,2))) END AS cash_open
 FROM calc c
)
SELECT id, local_id, total, credited, round(cp,2), linked,
 CASE WHEN historic OR uncertain OR unl-cash_open<0.005 THEN 0 ELSE round(unl-cash_open,2) END,
 CASE WHEN linked+pdiff-(total-credited)>0.02 THEN round(linked+pdiff-(total-credited),2) ELSE 0 END,
 CASE WHEN NOT historic AND NOT uncertain AND unl<=-0.005 AND linked+pdiff-(total-credited)<=0.02 THEN unl ELSE 0 END,
 uncertain, historic, wb_paid, wb_method, wb_paid_at, pdiff, cash_paid, cash_open, card_paid, card_dates, wb_numbers
FROM fin
$fn$;
REVOKE ALL ON FUNCTION public.fin_bank_link_status(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fin_bank_link_status(uuid,uuid) TO authenticated, service_role;

-- Bestaande handmatige boekingen met de vorm van een betalingsverschil die nog aan geen factuur hangen (leest alleen).
CREATE FUNCTION public.fin_payment_difference_candidates(_company uuid) RETURNS TABLE(entry_id uuid, entry_date date, description text, amount numeric, account text)
LANGUAGE sql STABLE SET search_path TO 'public' AS $fn$
 SELECT e.id, e.entry_date, e.description, d.debit, d.account
 FROM public.fin_journal_entries e
 JOIN public.fin_journal_lines d ON d.entry_id=e.id AND d.debit>0 AND d.credit=0 AND public.fin_is_difference_account(_company,d.account)
 JOIN public.fin_journal_lines k ON k.entry_id=e.id AND k.credit=d.debit AND k.debit=0 AND k.account LIKE '400%'
 WHERE e.company_id=_company AND e.source='handmatig' AND e.journal='divers'
  AND (SELECT count(*) FROM public.fin_journal_lines x WHERE x.entry_id=e.id)=2
  AND NOT EXISTS(SELECT 1 FROM public.fin_payment_differences p WHERE p.entry_id=e.id)
 ORDER BY e.entry_date DESC, e.id
$fn$;
REVOKE ALL ON FUNCTION public.fin_payment_difference_candidates(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fin_payment_difference_candidates(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fin_claim_difference_entry(_invoice uuid, _entry uuid, _amount numeric, _transaction uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE f public.fin_invoices; e public.fin_journal_entries; d public.fin_payment_differences; uid uuid:=auth.uid(); acct text; n int; ok int; new_id uuid;
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 SELECT * INTO f FROM public.fin_invoices WHERE id=_invoice AND user_id=uid AND public.owns_company(company_id) AND tenant_id=public.current_tenant_id() FOR UPDATE;
 IF NOT FOUND OR f.doc_type<>'factuur' OR f.direction<>'verkoop' THEN RAISE EXCEPTION 'Verkoopfactuur niet gevonden'; END IF;
 IF _transaction IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.fin_bank_tx b WHERE b.id=_transaction AND b.company_id=f.company_id AND b.tenant_id=f.tenant_id) THEN RAISE EXCEPTION 'Verrichting niet gevonden in deze boekhouding'; END IF;
 SELECT * INTO e FROM public.fin_journal_entries WHERE id=_entry AND company_id=f.company_id FOR UPDATE;
 IF NOT FOUND OR e.tenant_id IS DISTINCT FROM f.tenant_id THEN RAISE EXCEPTION 'Boeking niet gevonden in deze boekhouding'; END IF;
 SELECT * INTO d FROM public.fin_payment_differences WHERE entry_id=e.id AND company_id=f.company_id;
 IF FOUND THEN
  IF d.invoice_id=f.id AND d.amount=_amount THEN RETURN d.id; END IF;
  RAISE EXCEPTION 'Deze boeking is al als betalingsverschil aan een factuur gekoppeld';
 END IF;
 IF e.source<>'handmatig' OR e.journal<>'divers' THEN RAISE EXCEPTION 'Kies een handmatige diverse boeking'; END IF;
 IF _amount IS NULL OR _amount<=0 OR _amount<>round(_amount,2) THEN RAISE EXCEPTION 'Ongeldig bedrag'; END IF;
 -- De rekening staat in de bestaande boeking zelf; er wordt er geen gekozen of verondersteld.
 SELECT l.account INTO acct FROM public.fin_journal_lines l WHERE l.entry_id=e.id AND l.debit=_amount AND l.credit=0 AND public.fin_is_difference_account(f.company_id,l.account);
 IF acct IS NULL THEN RAISE EXCEPTION 'Deze boeking is geen betalingsverschil van exact %',_amount; END IF;
 SELECT count(*), count(*) FILTER (WHERE (l.account=acct AND l.debit=_amount AND l.credit=0) OR (l.account LIKE '400%' AND l.credit=_amount AND l.debit=0)) INTO n, ok FROM public.fin_journal_lines l WHERE l.entry_id=e.id;
 IF n<>2 OR ok<>2 OR NOT EXISTS(SELECT 1 FROM public.fin_journal_lines l WHERE l.entry_id=e.id AND l.account=acct AND l.debit=_amount)
  OR NOT EXISTS(SELECT 1 FROM public.fin_journal_lines l WHERE l.entry_id=e.id AND l.account LIKE '400%' AND l.credit=_amount) THEN
  RAISE EXCEPTION 'Deze boeking is geen betalingsverschil van % (verwacht: debet % en credit klanten, exact dat bedrag)',_amount,acct;
 END IF;
 INSERT INTO public.fin_payment_differences(tenant_id,company_id,user_id,invoice_id,transaction_id,entry_id,amount,account)
  VALUES(f.tenant_id,f.company_id,uid,f.id,_transaction,e.id,_amount,acct) RETURNING id INTO new_id;
 INSERT INTO public.fin_audit(company_id,user_id,entity,entity_id,action,detail) VALUES(f.company_id,uid,'factuur',f.id,'betalingsverschil_gekoppeld',jsonb_build_object('boeking',e.id,'bedrag',_amount,'rekening',acct,'bestaande_boeking',true,'verrichting',_transaction));
 RETURN new_id;
END $function$;
REVOKE ALL ON FUNCTION public.fin_claim_difference_entry(uuid,uuid,numeric,uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fin_claim_payment_difference(_invoice uuid, _entry uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE f public.fin_invoices; st record; amt numeric; uid uuid:=auth.uid(); d public.fin_payment_differences;
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 SELECT * INTO f FROM public.fin_invoices WHERE id=_invoice AND user_id=uid AND public.owns_company(company_id) AND tenant_id=public.current_tenant_id() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verkoopfactuur niet gevonden'; END IF;
 SELECT * INTO d FROM public.fin_payment_differences WHERE entry_id=_entry AND company_id=f.company_id;
 IF FOUND AND d.invoice_id=f.id THEN RETURN d.id; END IF;
 SELECT * INTO st FROM public.fin_bank_link_status(f.company_id,f.id);
 IF st.invoice_id IS NULL OR st.historic OR st.uncertain THEN RAISE EXCEPTION 'De bankkoppeling van deze factuur is niet eenduidig of historisch'; END IF;
 SELECT sum(l.debit) INTO amt FROM public.fin_journal_lines l JOIN public.fin_journal_entries e ON e.id=l.entry_id WHERE e.id=_entry AND e.company_id=f.company_id AND public.fin_is_difference_account(f.company_id,l.account);
 IF amt IS NULL THEN RAISE EXCEPTION 'Deze boeking is geen betalingsverschil'; END IF;
 IF amt>st.bank_rest THEN RAISE EXCEPTION 'Het betalingsverschil (%) is groter dan wat nog af te letteren is (%)',amt,st.bank_rest; END IF;
 RETURN public.fin_claim_difference_entry(f.id,_entry,amt,NULL);
END $function$;
REVOKE ALL ON FUNCTION public.fin_claim_payment_difference(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fin_claim_payment_difference(uuid,uuid) TO authenticated, service_role;

-- Alleen de koppeling vervalt; de bestaande boeking blijft altijd staan.
CREATE FUNCTION public.fin_release_payment_difference(_difference uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE d public.fin_payment_differences; uid uuid:=auth.uid();
BEGIN
 IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 SELECT * INTO d FROM public.fin_payment_differences WHERE id=_difference AND public.owns_company(company_id) AND tenant_id=public.current_tenant_id() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Betalingsverschil niet gevonden'; END IF;
 DELETE FROM public.fin_payment_differences WHERE id=d.id;
 INSERT INTO public.fin_audit(company_id,user_id,entity,entity_id,action,detail) VALUES(d.company_id,uid,'factuur',d.invoice_id,'betalingsverschil_losgekoppeld',jsonb_build_object('boeking',d.entry_id,'bedrag',d.amount,'bestaande_boeking_behouden',true));
 RETURN jsonb_build_object('invoice',d.invoice_id,'entryKept',true);
END $fn$;
REVOKE ALL ON FUNCTION public.fin_release_payment_difference(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fin_release_payment_difference(uuid) TO authenticated, service_role;
