CREATE TABLE public.tenant_peppol_tests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  api_key text NOT NULL CHECK (length(api_key) BETWEEN 8 AND 400),
  participant_id text,
  sender_id text,
  checked_at timestamptz,
  test_number text,
  test_message_id text,
  test_sent_at timestamptz,
  test_received_at timestamptz,
  test_result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenant_peppol_tests_tenant_key UNIQUE (tenant_id)
);
-- Bewust geen rechten voor aangemelde gebruikers: de sleutel is alleen leesbaar voor de server.
REVOKE ALL ON public.tenant_peppol_tests FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.tenant_peppol_tests TO service_role;
ALTER TABLE public.tenant_peppol_tests ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.tenant_peppol_tests AS RESTRICTIVE FOR ALL TO authenticated USING (tenant_id = (SELECT public.current_tenant_id())) WITH CHECK (tenant_id = (SELECT public.current_tenant_id()));
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.tenant_peppol_tests FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id();
CREATE FUNCTION public.tg_same_tenant_peppol_tests() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $fn$
BEGIN
 IF NEW.tenant_id IS NULL OR (TG_OP = 'UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id) THEN RAISE EXCEPTION 'Gegevens kunnen niet naar een ander bedrijf verhuizen' USING ERRCODE = '42501'; END IF;
 IF EXISTS (SELECT 1 FROM public.tenants WHERE id = NEW.tenant_id AND is_home) THEN RAISE EXCEPTION 'Het eerste bedrijf gebruikt zijn eigen Peppol-koppeling' USING ERRCODE = '42501'; END IF;
 IF EXISTS (SELECT 1 FROM public.tenant_peppol_tests o WHERE o.tenant_id <> NEW.tenant_id AND (o.api_key = NEW.api_key OR (NEW.participant_id IS NOT NULL AND o.participant_id = NEW.participant_id))) THEN
   RAISE EXCEPTION 'Deze Peppol-koppeling is al in gebruik' USING ERRCODE = '42501';
 END IF;
 NEW.updated_at := now();
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.tg_same_tenant_peppol_tests() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON public.tenant_peppol_tests FOR EACH ROW EXECUTE FUNCTION public.tg_same_tenant_peppol_tests();