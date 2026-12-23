CREATE TABLE public.companies (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid DEFAULT auth.uid(), name text, enterprise_number text, simpla_bound boolean DEFAULT false, created_at timestamp with time zone DEFAULT now(), tenant_id uuid);
CREATE TABLE public.credit_note_allocations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), credit_note_id uuid, invoice_id uuid, allocation_type text, amount numeric, allocated_date date DEFAULT CURRENT_DATE, bank_tx_id uuid, idempotency_key text, note text, created_by uuid DEFAULT auth.uid(), created_at timestamp with time zone DEFAULT now(), reversed_at timestamp with time zone, reversed_by uuid, fin_invoice_id uuid, reversal_reason text, tenant_id uuid);
CREATE TABLE public.customers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, street text, house_number text, postal_code text, city text, phone text, email text, vat_number text, match_key text, created_at timestamp with time zone DEFAULT now(), billing_email text, project_name text, customer_number text, customer_numbers text[] DEFAULT '{}'::text[], default_vat_rate numeric, identity_key text, vrij_beroep boolean DEFAULT false, branch_id uuid, branch_manual boolean DEFAULT false, syndicus text, syndicus_company text, syndicus_contact text, syndicus_vat_number text, syndicus_street text, syndicus_house_number text, syndicus_postal_code text, syndicus_city text, syndicus_phone text, syndicus_email text, syndicus_billing_email text, contacts jsonb DEFAULT '[]'::jsonb, customer_category text, syndicus_id uuid, vme_syndicus_pending boolean DEFAULT false, sector_id uuid, tenant_id uuid);
CREATE TABLE public.fin_audit (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid DEFAULT auth.uid(), company_id uuid, entity text, entity_id uuid, action text, detail jsonb, created_at timestamp with time zone DEFAULT now(), tenant_id uuid);
CREATE TABLE public.fin_bank_allocations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), transaction_id uuid, company_id uuid, user_id uuid, invoice_id uuid, purchase_invoice_id uuid, amount numeric, entry_id uuid, mode text, tenant_id uuid);
CREATE TABLE public.fin_bank_tx (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid DEFAULT auth.uid(), company_id uuid, tx_date date, amount numeric, counterparty text, description text, bank_account text, dedupe_key text, matched_invoice_id uuid, entry_id uuid, created_at timestamp with time zone DEFAULT now(), counterparty_account text, matched_purchase_invoice_id uuid, tenant_id uuid);
CREATE TABLE public.fin_invoice_lines (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid DEFAULT auth.uid(), company_id uuid, invoice_id uuid, description text, ex_vat numeric DEFAULT 0, vat numeric DEFAULT 0, account text, category text, is_investment boolean DEFAULT false, suggestion_rule_id uuid, confidence numeric, vat_rate smallint, tenant_id uuid);
CREATE TABLE public.fin_invoices (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid DEFAULT auth.uid(), company_id uuid, direction text, doc_type text DEFAULT 'factuur'::text, original_invoice_id uuid, counterparty text, number text, invoice_date date, due_date date, status text DEFAULT 'open'::text, review_status text DEFAULT 'te_beoordelen'::text, bank_ref text, paid_at date, source text DEFAULT 'handmatig'::text, source_ref text, created_at timestamp with time zone DEFAULT now(), paid_amount numeric DEFAULT 0, tenant_id uuid);
CREATE TABLE public.fin_journal_entries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid DEFAULT auth.uid(), company_id uuid, journal text, entry_date date, description text, reference text, source text, source_ref text, created_at timestamp with time zone DEFAULT now(), tenant_id uuid);
CREATE TABLE public.fin_journal_lines (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid DEFAULT auth.uid(), company_id uuid, entry_id uuid, account text, debit numeric DEFAULT 0, credit numeric DEFAULT 0, vat_grid text, description text, tenant_id uuid);
CREATE TABLE public.invoices (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), number text, work_order_id uuid, issue_date date DEFAULT CURRENT_DATE, due_date date, customer jsonb, lines jsonb, vat_rate numeric, net numeric, vat numeric, total numeric, paid_amount numeric DEFAULT 0, status text DEFAULT 'concept'::text, sent_via text, sent_to text, sent_at timestamp with time zone, send_error text, created_at timestamp with time zone DEFAULT now(), pdf_sent_at timestamp with time zone, okioki_sent_at timestamp with time zone, delivery_lock_until timestamp with time zone, kind text DEFAULT 'factuur'::text, credit_for uuid, paid_at timestamp with time zone, contract_id uuid, contract_reference text, auto_send_started_at timestamp with time zone, post_requested_at timestamp with time zone, post_sent_at timestamp with time zone, post_reference text, post_error text, note text, extra_work_order_ids uuid[] DEFAULT '{}'::uuid[], peppol_sent_at timestamp with time zone, accountant_sent_at timestamp with time zone, updated_at timestamp with time zone DEFAULT now(), tenant_id uuid);
CREATE TABLE public.ponto_reconciliations (transaction_key text, purchase_invoice_id uuid, invoice_id uuid, amount numeric, payment_ref text, paid_at timestamp with time zone, created_at timestamp with time zone DEFAULT now(), tenant_id uuid);
CREATE OR REPLACE FUNCTION public.fin_validate_invoice()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$ BEGIN IF NEW.original_invoice_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.fin_invoices WHERE id=NEW.original_invoice_id AND company_id=NEW.company_id) THEN RAISE EXCEPTION 'Oorspronkelijke factuur hoort niet bij dit bedrijf'; END IF; IF NEW.due_date IS NOT NULL AND NEW.invoice_date IS NOT NULL AND NEW.due_date<NEW.invoice_date THEN RAISE EXCEPTION 'Vervaldatum ligt voor factuurdatum'; END IF; RETURN NEW; END $function$
;
CREATE OR REPLACE FUNCTION public.fin_validate_links()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$ BEGIN IF TG_TABLE_NAME='fin_bank_tx' THEN IF NEW.matched_invoice_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.fin_invoices WHERE id=NEW.matched_invoice_id AND company_id=NEW.company_id AND user_id=NEW.user_id) THEN RAISE EXCEPTION 'Factuur hoort niet bij dit bedrijf'; END IF; IF NEW.entry_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.fin_journal_entries WHERE id=NEW.entry_id AND company_id=NEW.company_id AND user_id=NEW.user_id) THEN RAISE EXCEPTION 'Boeking hoort niet bij dit bedrijf'; END IF; ELSIF TG_TABLE_NAME='fin_investments' AND NEW.invoice_line_id IS NOT NULL THEN IF NOT EXISTS(SELECT 1 FROM public.fin_invoice_lines l JOIN public.fin_invoices i ON i.id=l.invoice_id WHERE l.id=NEW.invoice_line_id AND i.company_id=NEW.company_id AND i.user_id=NEW.user_id) THEN RAISE EXCEPTION 'Investering hoort niet bij deze factuur'; END IF; END IF; RETURN NEW; END $function$
;
CREATE OR REPLACE FUNCTION public.same_invoice_customer(a jsonb, b jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
DECLARE
  vat_a text;
  vat_b text;
  name_a text;
  name_b text;
BEGIN
  vat_a := regexp_replace(upper(coalesce(a->>'vatNumber', '')), '[^A-Z0-9]', '', 'g');
  vat_b := regexp_replace(upper(coalesce(b->>'vatNumber', '')), '[^A-Z0-9]', '', 'g');
  IF vat_a <> '' AND vat_b <> '' THEN
    RETURN vat_a = vat_b;
  END IF;
  name_a := lower(regexp_replace(trim(coalesce(a->>'name', '')), '\s+', ' ', 'g'));
  name_b := lower(regexp_replace(trim(coalesce(b->>'name', '')), '\s+', ' ', 'g'));
  IF name_a = '' OR name_b = '' THEN
    RETURN false;
  END IF;
  RETURN name_a = name_b;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.set_tenant_id()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.tenant_id IS NULL THEN NEW.tenant_id := public.default_tenant_id(); END IF;
  RETURN NEW;
END $function$
;
CREATE OR REPLACE FUNCTION public.tg_same_tenant_credit_note_allocations()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$DECLARE t uuid; BEGIN IF NEW.tenant_id IS NULL THEN RAISE EXCEPTION 'Bedrijf onbekend' USING ERRCODE = '42501'; END IF; IF TG_OP = 'UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN RAISE EXCEPTION 'Gegevens kunnen niet naar een ander bedrijf verhuizen' USING ERRCODE = '42501'; END IF; IF NEW.bank_tx_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.bank_tx_id IS DISTINCT FROM OLD.bank_tx_id) THEN SELECT x.tenant_id INTO t FROM public.fin_bank_tx x WHERE x.id = NEW.bank_tx_id; IF FOUND AND t IS DISTINCT FROM NEW.tenant_id THEN RAISE EXCEPTION 'Verwijzing naar gegevens van een ander bedrijf geweigerd' USING ERRCODE = '42501'; END IF; END IF; IF NEW.credit_note_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.credit_note_id IS DISTINCT FROM OLD.credit_note_id) THEN SELECT x.tenant_id INTO t FROM public.invoices x WHERE x.id = NEW.credit_note_id; IF FOUND AND t IS DISTINCT FROM NEW.tenant_id THEN RAISE EXCEPTION 'Verwijzing naar gegevens van een ander bedrijf geweigerd' USING ERRCODE = '42501'; END IF; END IF; IF NEW.fin_invoice_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.fin_invoice_id IS DISTINCT FROM OLD.fin_invoice_id) THEN SELECT x.tenant_id INTO t FROM public.fin_invoices x WHERE x.id = NEW.fin_invoice_id; IF FOUND AND t IS DISTINCT FROM NEW.tenant_id THEN RAISE EXCEPTION 'Verwijzing naar gegevens van een ander bedrijf geweigerd' USING ERRCODE = '42501'; END IF; END IF; IF NEW.invoice_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id) THEN SELECT x.tenant_id INTO t FROM public.invoices x WHERE x.id = NEW.invoice_id; IF FOUND AND t IS DISTINCT FROM NEW.tenant_id THEN RAISE EXCEPTION 'Verwijzing naar gegevens van een ander bedrijf geweigerd' USING ERRCODE = '42501'; END IF; END IF; RETURN NEW; END$function$
;
CREATE OR REPLACE FUNCTION public.tg_tenant_write_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.uid() IS NOT NULL AND OLD.tenant_id IS DISTINCT FROM public.current_tenant_id() THEN
    RAISE EXCEPTION 'TENANT_MISMATCH: dit document hoort niet bij dit bedrijf' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $function$
;
CREATE OR REPLACE FUNCTION public.tk_tenant_from_parent()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v uuid; v_ref uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'Gegevens kunnen niet naar een ander bedrijf verhuizen' USING ERRCODE = '42501';
  END IF;
  v_ref := nullif(to_jsonb(NEW) ->> TG_ARGV[1], '')::uuid;
  IF v_ref IS NOT NULL THEN
    EXECUTE format('SELECT tenant_id FROM public.%I WHERE id = $1', TG_ARGV[0]) INTO v USING v_ref;
  END IF;
  IF v IS NOT NULL THEN
    IF NEW.tenant_id IS NOT NULL AND NEW.tenant_id <> v THEN
      RAISE EXCEPTION 'Verwijzing naar gegevens van een ander bedrijf geweigerd' USING ERRCODE = '42501';
    END IF;
    NEW.tenant_id := v;
  ELSIF NEW.tenant_id IS NULL THEN
    NEW.tenant_id := public.default_tenant_id();
  END IF;
  IF NEW.tenant_id IS NULL THEN RAISE EXCEPTION 'Bedrijf onbekend' USING ERRCODE = '42501'; END IF;
  RETURN NEW;
END $function$
;
