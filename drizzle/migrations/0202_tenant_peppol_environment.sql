ALTER TABLE public.tenant_peppol_tests
  ADD COLUMN IF NOT EXISTS environment text NOT NULL DEFAULT 'test'
  CHECK (environment IN ('test', 'live'));
COMMENT ON COLUMN public.tenant_peppol_tests.environment IS 'Peppyrus-omgeving waarin de sleutel van dit bedrijf werkt: live of test.';