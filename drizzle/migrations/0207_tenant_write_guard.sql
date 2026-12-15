-- Tenant isolation for writes that run inside SECURITY DEFINER functions, where row-level security does not apply.
-- A signed-in caller may only change rows of the own company; server jobs without a user session are unaffected.
CREATE OR REPLACE FUNCTION public.tg_tenant_write_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND OLD.tenant_id IS DISTINCT FROM public.current_tenant_id() THEN
    RAISE EXCEPTION 'TENANT_MISMATCH: dit document hoort niet bij dit bedrijf' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS a1_tenant_write_guard ON public.invoices;
CREATE TRIGGER a1_tenant_write_guard BEFORE UPDATE OR DELETE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public.tg_tenant_write_guard();

DROP TRIGGER IF EXISTS a1_tenant_write_guard ON public.fin_invoices;
CREATE TRIGGER a1_tenant_write_guard BEFORE UPDATE OR DELETE ON public.fin_invoices
  FOR EACH ROW EXECUTE FUNCTION public.tg_tenant_write_guard();

DROP TRIGGER IF EXISTS a1_tenant_write_guard ON public.purchase_invoices;
CREATE TRIGGER a1_tenant_write_guard BEFORE UPDATE OR DELETE ON public.purchase_invoices
  FOR EACH ROW EXECUTE FUNCTION public.tg_tenant_write_guard();

DROP TRIGGER IF EXISTS a1_tenant_write_guard ON public.fin_bank_tx;
CREATE TRIGGER a1_tenant_write_guard BEFORE UPDATE OR DELETE ON public.fin_bank_tx
  FOR EACH ROW EXECUTE FUNCTION public.tg_tenant_write_guard();

-- A recording's file reference must stay inside the folder of the row's own company:
-- the first company keeps its existing paths (no t/ prefix), every other company uses t/<tenant>/.
CREATE OR REPLACE FUNCTION public.tg_communication_path_tenant()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.storage_path IS NULL THEN RETURN NEW; END IF;
  IF NEW.tenant_id IS NOT DISTINCT FROM public.home_tenant_id() THEN
    IF NEW.storage_path LIKE 't/%' OR NEW.storage_path LIKE '%..%' THEN
      RAISE EXCEPTION 'TENANT_MISMATCH: opnamebestand hoort niet bij dit bedrijf' USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.tenant_id IS NULL
     OR left(NEW.storage_path, length('t/' || NEW.tenant_id::text || '/')) <> 't/' || NEW.tenant_id::text || '/'
     OR NEW.storage_path LIKE '%..%' THEN
    RAISE EXCEPTION 'TENANT_MISMATCH: opnamebestand hoort niet bij dit bedrijf' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS zz_communication_path_tenant ON public.customer_communications;
CREATE TRIGGER zz_communication_path_tenant BEFORE INSERT OR UPDATE ON public.customer_communications
  FOR EACH ROW EXECUTE FUNCTION public.tg_communication_path_tenant();