-- Alleen een globale beheerder (login zonder bedrijf) kan een nieuwe globale beheerder toevoegen.
CREATE OR REPLACE FUNCTION public.platform_add_admin(p_user uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
BEGIN
  IF NOT public.is_global_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Alleen een globale beheerder kan een globale beheerder toevoegen' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = p_user) THEN
    RAISE EXCEPTION 'Een login van een bedrijf kan geen globale beheerder worden' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.platform_admins (user_id, company_login) VALUES (p_user, false);
END $fn$;

-- Een bankverrichting van een ander bedrijf wordt nooit geboekt door een aangemelde beheerder.
CREATE OR REPLACE FUNCTION public.fin_book_reconciled_sales_tx(_tx uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
DECLARE t public.fin_bank_tx; r public.ponto_reconciliations; loc public.invoices; f public.fin_invoices; ctrl text; e uuid;
BEGIN
 IF auth.uid() IS NOT NULL AND NOT public.has_role(auth.uid(),'admin') THEN RETURN NULL; END IF;
 SELECT * INTO t FROM public.fin_bank_tx WHERE id=_tx FOR UPDATE;
 IF NOT FOUND OR t.entry_id IS NOT NULL OR t.matched_invoice_id IS NOT NULL OR t.dedupe_key NOT LIKE 'ponto:%' OR t.amount<=0 THEN RETURN NULL; END IF;
 IF auth.uid() IS NOT NULL AND t.tenant_id IS DISTINCT FROM public.current_tenant_id() THEN RETURN NULL; END IF;
 SELECT * INTO r FROM public.ponto_reconciliations WHERE transaction_key=substr(t.dedupe_key,7) AND invoice_id IS NOT NULL;
 IF NOT FOUND OR abs(r.amount-t.amount)>=0.005 THEN RETURN NULL; END IF;
 SELECT * INTO loc FROM public.invoices WHERE id=r.invoice_id;
 SELECT * INTO f FROM public.fin_invoices WHERE company_id=t.company_id AND doc_type='factuur' AND direction='verkoop'
   AND (source_ref='wb-'||loc.id::text OR regexp_replace(upper(number),'\s','','g')=regexp_replace(upper(loc.number),'\s','','g')) LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 ctrl:=public.fin_active_control_account(t.company_id,'verkoop');
 IF ctrl IS NULL OR t.bank_account IS NULL THEN RETURN NULL; END IF;
 INSERT INTO public.fin_journal_entries(user_id,company_id,journal,entry_date,description,reference,source,source_ref)
  VALUES(t.user_id,t.company_id,'bank',t.tx_date,'Betaling '||coalesce(f.counterparty,'')||' '||coalesce(f.number,''),f.number,'bank',t.id::text) RETURNING id INTO e;
 INSERT INTO public.fin_journal_lines(user_id,company_id,entry_id,account,debit,credit) VALUES
  (t.user_id,t.company_id,e,t.bank_account,t.amount,0),(t.user_id,t.company_id,e,ctrl,0,t.amount);
 UPDATE public.fin_bank_tx SET entry_id=e,matched_invoice_id=f.id WHERE id=t.id;
 UPDATE public.fin_invoices SET paid_amount=coalesce(loc.paid_amount,paid_amount),status=CASE WHEN coalesce(loc.paid_amount,0)>=loc.total-0.005 THEN 'betaald' ELSE status END,paid_at=coalesce(paid_at,t.tx_date),bank_ref=coalesce(bank_ref,r.transaction_key) WHERE id=f.id;
 RETURN e;
END $fn$;

-- Een goedgekeurde offerte wordt alleen binnen het eigen bedrijf een taak.
CREATE OR REPLACE FUNCTION public.ensure_approved_quote_task(p_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
DECLARE q public.quotes%ROWTYPE; s public.work_orders%ROWTYPE; task_id uuid; description_text text; skipped_text text;
BEGIN
 SELECT * INTO q FROM public.quotes WHERE id=p_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Offerte niet gevonden'; END IF;
 IF auth.uid() IS NOT NULL AND q.tenant_id IS DISTINCT FROM public.current_tenant_id() THEN RAISE EXCEPTION 'Offerte niet gevonden'; END IF;
 IF q.status<>'akkoord' THEN RAISE EXCEPTION 'De klant heeft deze offerte nog niet goedgekeurd'; END IF;
 IF q.work_order_id IS NOT NULL THEN RETURN q.work_order_id; END IF;
 SELECT * INTO s FROM public.work_orders WHERE id=q.source_work_order_id;
 SELECT string_agg('- '||(l->>'description')||': '||(l->>'quantity')||' '||COALESCE(l->>'unit',''), E'\n') INTO description_text FROM jsonb_array_elements(q.lines) l WHERE COALESCE((l->>'optional')::boolean,false)=false;
 SELECT string_agg('- '||split_part(l->>'description',E'\n',1), E'\n') INTO skipped_text FROM jsonb_array_elements(q.lines) l WHERE COALESCE((l->>'optional')::boolean,false)=true;
 INSERT INTO public.work_orders(customer_name,street,house_number,postal_code,city,address,email,billing_email,vat_number,vat_rate,description,technician_id,status,phone,activity_id,customer_id,project_id,project_name,use_site_address,site_street,site_house_number,site_postal_code,site_city,site_contact_name,site_contact_phone,distance_km,urgent)
 VALUES(q.customer->>'name',q.customer->>'street',q.customer->>'houseNumber',q.customer->>'postalCode',q.customer->>'city',q.customer->>'address',COALESCE(s.email,q.customer->>'email'),q.customer->>'email',q.customer->>'vatNumber',q.vat_rate,
  'Offerte '||q.number||' (goedgekeurd)'||E'\n\n'||'UIT TE VOEREN (nodig voor het werk):'||E'\n'||COALESCE(description_text,'-')||CASE WHEN skipped_text IS NOT NULL THEN E'\n\n'||'NIET GEKOZEN DOOR KLANT — NIET UITVOEREN:'||E'\n'||skipped_text ELSE '' END,
  q.technician_id,CASE WHEN q.technician_id IS NULL THEN 'nieuw' ELSE 'toegewezen' END,s.phone,s.activity_id,s.customer_id,s.project_id,s.project_name,
  CASE WHEN q.use_site_address THEN true ELSE COALESCE(s.use_site_address,false) END,
  CASE WHEN q.use_site_address THEN q.site_street ELSE s.site_street END,
  CASE WHEN q.use_site_address THEN q.site_house_number ELSE s.site_house_number END,
  CASE WHEN q.use_site_address THEN q.site_postal_code ELSE s.site_postal_code END,
  CASE WHEN q.use_site_address THEN q.site_city ELSE s.site_city END,
  s.site_contact_name,s.site_contact_phone,
  CASE WHEN q.use_site_address THEN NULL ELSE s.distance_km END,
  COALESCE(s.urgent,false)) RETURNING id INTO task_id;
 UPDATE public.quotes SET work_order_id=task_id WHERE id=q.id;
 RETURN task_id;
END $fn$;

-- Een factuur of creditnota verwijst alleen naar een taak of factuur van het eigen bedrijf.
CREATE OR REPLACE FUNCTION public.create_numbered_invoice(p_work_order_id uuid, p_issue_date date, p_due_date date, p_customer jsonb, p_lines jsonb, p_vat_rate numeric, p_net numeric, p_vat numeric, p_total numeric, p_paid_amount numeric, p_kind text DEFAULT 'factuur'::text, p_credit_for uuid DEFAULT NULL::uuid, p_contract_reference text DEFAULT NULL::text)
RETURNS public.invoices LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
DECLARE n integer; p text; r public.invoices; t uuid := public.default_tenant_id();
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_work_order_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.work_orders w WHERE w.id = p_work_order_id AND w.tenant_id = t) THEN
    RAISE EXCEPTION 'Werkbon niet gevonden' USING ERRCODE = '42501';
  END IF;
  IF p_credit_for IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = p_credit_for AND i.tenant_id = t) THEN
    RAISE EXCEPTION 'Factuur niet gevonden' USING ERRCODE = '42501';
  END IF;
  UPDATE public.settings SET next_invoice_number = next_invoice_number + 1 WHERE tenant_id = t
    RETURNING next_invoice_number - 1, invoice_prefix INTO n, p;
  IF NOT FOUND THEN RAISE EXCEPTION 'Geen instellingen voor dit bedrijf'; END IF;
  INSERT INTO public.invoices(tenant_id, number, work_order_id, issue_date, due_date, customer, lines, vat_rate, net, vat, total, paid_amount, kind, credit_for, contract_reference)
  VALUES (t, p || n::text, p_work_order_id, p_issue_date, p_due_date, p_customer, p_lines, p_vat_rate, p_net, p_vat, p_total, p_paid_amount, p_kind, p_credit_for, p_contract_reference)
  RETURNING * INTO r;
  RETURN r;
END;
$fn$;

-- Rechtstreekse wijzigingen vanuit de app door een login die geen beheerder is (ploeg, marketing):
-- current_user is alleen 'authenticated' bij een rechtstreekse aanvraag, niet binnen een databasefunctie met eigen controle.
CREATE OR REPLACE FUNCTION public.tg_work_order_planning_admin_only()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $fn$
BEGIN
  IF current_user = 'authenticated' AND auth.uid() IS NOT NULL AND NOT public.has_role(auth.uid(), 'admin')
     AND (NEW.scheduled_date IS DISTINCT FROM OLD.scheduled_date
       OR NEW.sort_order IS DISTINCT FROM OLD.sort_order
       OR NEW.not_needed IS DISTINCT FROM OLD.not_needed) THEN
    RAISE EXCEPTION 'Alleen de beheerder kan een taak verplaatsen, wegzetten of terugzetten' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS a2_planning_admin_only ON public.work_orders;
CREATE TRIGGER a2_planning_admin_only BEFORE UPDATE ON public.work_orders
  FOR EACH ROW EXECUTE FUNCTION public.tg_work_order_planning_admin_only();

CREATE OR REPLACE FUNCTION public.tg_customer_vat_admin_only()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $fn$
BEGIN
  IF current_user = 'authenticated' AND auth.uid() IS NOT NULL AND NOT public.has_role(auth.uid(), 'admin')
     AND ((TG_OP = 'INSERT' AND NEW.default_vat_rate IS NOT NULL)
       OR (TG_OP = 'UPDATE' AND NEW.default_vat_rate IS DISTINCT FROM OLD.default_vat_rate)) THEN
    RAISE EXCEPTION 'Alleen de beheerder kan het btw-tarief van een klant kiezen' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS ac_vat_admin_only ON public.customers;
CREATE TRIGGER ac_vat_admin_only BEFORE INSERT OR UPDATE ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.tg_customer_vat_admin_only();

-- De Simpla-koppeling draait op één sleutel van het eerste bedrijf: geen ander bedrijf kan ze aanzetten.
CREATE OR REPLACE FUNCTION public.tg_simpla_home_only()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $fn$
BEGIN
  IF NEW.simpla_bound AND NEW.tenant_id IS DISTINCT FROM public.home_tenant_id() THEN
    RAISE EXCEPTION 'De Simpla-koppeling is voor dit bedrijf niet beschikbaar' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $fn$;
DROP TRIGGER IF EXISTS ac_simpla_home_only ON public.companies;
CREATE TRIGGER ac_simpla_home_only BEFORE INSERT OR UPDATE ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.tg_simpla_home_only();
