-- 1. Achtergrondtaken (service_role) mogen het bedrijf meegeven in de x-tenant-id-header.
--    Aangemelde gebruikers houden altijd het bedrijf van hun eigen rol; zonder header blijft de bestaande terugval gelden.
CREATE OR REPLACE FUNCTION public.default_tenant_id()
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v uuid; h text;
BEGIN
  v := public.current_tenant_id();
  IF v IS NOT NULL THEN RETURN v; END IF;
  IF coalesce(auth.role(), '') = 'service_role' THEN
    BEGIN
      h := nullif(current_setting('request.headers', true), '')::json ->> 'x-tenant-id';
    EXCEPTION WHEN others THEN h := NULL;
    END;
    IF h IS NOT NULL AND h <> '' THEN
      SELECT id INTO v FROM public.tenants WHERE id::text = lower(h);
      IF v IS NULL THEN RAISE EXCEPTION 'Onbekend bedrijf'; END IF;
      RETURN v;
    END IF;
  END IF;
  SELECT CASE WHEN count(*) = 1 THEN (array_agg(id))[1] END INTO v FROM public.tenants WHERE status = 'open';
  RETURN v;
END $function$;

-- 2. Eén instellingenrij per bedrijf.
CREATE UNIQUE INDEX IF NOT EXISTS settings_tenant_key ON public.settings (tenant_id);

-- 3. Tellers per bedrijf (werkbon- en klantnummers).
CREATE TABLE public.tenant_counters (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  name text NOT NULL,
  value bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, name)
);
GRANT ALL ON public.tenant_counters TO service_role;
ALTER TABLE public.tenant_counters ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.tenant_counters FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id();
CREATE POLICY tenant_isolation ON public.tenant_counters AS RESTRICTIVE FOR ALL TO authenticated
  USING (tenant_id = (SELECT public.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT public.current_tenant_id()));

INSERT INTO public.tenant_counters (tenant_id, name, value)
SELECT t.id, 'work_order', (SELECT CASE WHEN is_called THEN last_value ELSE last_value - 1 END FROM public.work_orders_number_seq)
  FROM public.tenants t WHERE t.status = 'open';
INSERT INTO public.tenant_counters (tenant_id, name, value)
SELECT t.id, 'customer', (SELECT CASE WHEN is_called THEN last_value ELSE last_value - 1 END FROM public.customer_number_seq)
  FROM public.tenants t WHERE t.status = 'open';

CREATE FUNCTION public.next_tenant_number(p_tenant uuid, p_name text)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v bigint;
BEGIN
  IF p_tenant IS NULL THEN RAISE EXCEPTION 'Bedrijf onbekend voor nummering'; END IF;
  INSERT INTO public.tenant_counters (tenant_id, name, value) VALUES (p_tenant, p_name, 1)
  ON CONFLICT (tenant_id, name) DO UPDATE SET value = public.tenant_counters.value + 1
  RETURNING value INTO v;
  RETURN v;
END $function$;
REVOKE ALL ON FUNCTION public.next_tenant_number(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.next_tenant_number(uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.assign_customer_number()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.customer_number IS NULL OR btrim(NEW.customer_number) = '' THEN
    NEW.customer_number := lpad(public.next_tenant_number(COALESCE(NEW.tenant_id, public.default_tenant_id()), 'customer')::text, 6, '0');
  END IF;
  IF NEW.customer_numbers IS NULL OR array_length(NEW.customer_numbers, 1) IS NULL THEN
    NEW.customer_numbers := ARRAY[NEW.customer_number];
  ELSIF NOT (NEW.customer_number = ANY(NEW.customer_numbers)) THEN
    NEW.customer_numbers := array_prepend(NEW.customer_number, NEW.customer_numbers);
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.assign_work_order_number_on_complete()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.number IS NULL AND NEW.status = 'afgetekend' AND OLD.status IS DISTINCT FROM 'afgetekend' THEN
    NEW.number := public.next_tenant_number(NEW.tenant_id, 'work_order');
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.assign_work_order_number_on_time_entry()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  UPDATE public.work_orders w
  SET number = public.next_tenant_number(w.tenant_id, 'work_order')
  WHERE w.id = NEW.work_order_id AND w.number IS NULL;
  RETURN NEW;
END;
$function$;

-- 4. Factuur- en offertenummers uit de instellingen van het eigen bedrijf.
CREATE UNIQUE INDEX IF NOT EXISTS invoices_tenant_number_key ON public.invoices (tenant_id, number);

CREATE OR REPLACE FUNCTION public.next_invoice_number()
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE n integer; p text; t uuid := public.default_tenant_id();
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  UPDATE public.settings SET next_invoice_number = next_invoice_number + 1 WHERE tenant_id = t
    RETURNING next_invoice_number - 1, invoice_prefix INTO n, p;
  IF NOT FOUND THEN RAISE EXCEPTION 'Geen instellingen voor dit bedrijf'; END IF;
  RETURN p || n::text;
END $function$;

CREATE OR REPLACE FUNCTION public.next_quote_number()
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE n int; t uuid := public.default_tenant_id();
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin'::app_role) THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;
  UPDATE public.settings SET next_quote_number = next_quote_number + 1 WHERE tenant_id = t RETURNING next_quote_number - 1 INTO n;
  IF NOT FOUND THEN RAISE EXCEPTION 'Geen instellingen voor dit bedrijf'; END IF;
  RETURN 'OFF-' || n;
END
$function$;

CREATE OR REPLACE FUNCTION public.create_numbered_invoice(p_work_order_id uuid, p_issue_date date, p_due_date date, p_customer jsonb, p_lines jsonb, p_vat_rate numeric, p_net numeric, p_vat numeric, p_total numeric, p_paid_amount numeric, p_kind text DEFAULT 'factuur'::text, p_credit_for uuid DEFAULT NULL::uuid, p_contract_reference text DEFAULT NULL::text)
 RETURNS invoices
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE n integer; p text; r public.invoices; t uuid := public.default_tenant_id();
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  UPDATE public.settings SET next_invoice_number = next_invoice_number + 1 WHERE tenant_id = t
    RETURNING next_invoice_number - 1, invoice_prefix INTO n, p;
  IF NOT FOUND THEN RAISE EXCEPTION 'Geen instellingen voor dit bedrijf'; END IF;
  INSERT INTO public.invoices(tenant_id, number, work_order_id, issue_date, due_date, customer, lines, vat_rate, net, vat, total, paid_amount, kind, credit_for, contract_reference)
  VALUES (t, p || n::text, p_work_order_id, p_issue_date, p_due_date, p_customer, p_lines, p_vat_rate, p_net, p_vat, p_total, p_paid_amount, p_kind, p_credit_for, p_contract_reference)
  RETURNING * INTO r;
  RETURN r;
END;
$function$;

-- Contractfacturen lopen zonder aangemelde gebruiker: het bedrijf is dat van de werkbon zelf.
CREATE OR REPLACE FUNCTION public.create_contract_completion_invoice(p_work_order uuid, p_customer jsonb, p_lines jsonb, p_net numeric, p_vat numeric, p_total numeric, p_vat_rate numeric, p_reference text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$ DECLARE q public.contract_billing_queue; result uuid; issue date=(now() AT TIME ZONE 'Europe/Brussels')::date; n integer; prefix text; days integer; t uuid;
BEGIN
  SELECT * INTO q FROM public.contract_billing_queue WHERE work_order_id=p_work_order FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No queued completion'; END IF;
  SELECT id INTO result FROM public.invoices WHERE work_order_id=p_work_order AND contract_id IS NOT NULL AND kind='factuur';
  IF result IS NULL THEN
    SELECT tenant_id INTO t FROM public.work_orders WHERE id=p_work_order;
    UPDATE public.settings SET next_invoice_number=next_invoice_number+1 WHERE tenant_id=t RETURNING next_invoice_number-1,invoice_prefix,payment_days INTO n,prefix,days;
    IF NOT FOUND THEN RAISE EXCEPTION 'Geen instellingen voor dit bedrijf'; END IF;
    INSERT INTO public.invoices(tenant_id,number,work_order_id,contract_id,contract_reference,issue_date,due_date,customer,lines,vat_rate,net,vat,total,paid_amount)
    VALUES(t,prefix||n::text,p_work_order,q.contract_id,p_reference,issue,issue+days,p_customer,p_lines,p_vat_rate,p_net,p_vat,p_total,0) RETURNING id INTO result;
  END IF;
  UPDATE public.contract_billing_queue SET invoice_id=result,status='created',updated_at=now() WHERE work_order_id=p_work_order;
  RETURN result;
END $function$;

-- Zelfcontrole: Riory telt exact verder waar de oude tellers stonden.
DO $$
DECLARE w bigint; c bigint; sw bigint; sc bigint;
BEGIN
  SELECT value INTO w FROM public.tenant_counters WHERE name = 'work_order';
  SELECT value INTO c FROM public.tenant_counters WHERE name = 'customer';
  SELECT CASE WHEN is_called THEN last_value ELSE last_value - 1 END INTO sw FROM public.work_orders_number_seq;
  SELECT CASE WHEN is_called THEN last_value ELSE last_value - 1 END INTO sc FROM public.customer_number_seq;
  IF w IS DISTINCT FROM sw OR c IS DISTINCT FROM sc THEN
    RAISE EXCEPTION 'tenant_numbering: tellers wijken af (werkbon % / %, klant % / %)', w, sw, c, sc;
  END IF;
  IF (SELECT count(*) FROM public.settings s JOIN public.tenants t ON t.id = s.tenant_id WHERE t.status = 'open') <> 1 THEN
    RAISE EXCEPTION 'tenant_numbering: het open bedrijf heeft niet precies één instellingenrij';
  END IF;
END $$;