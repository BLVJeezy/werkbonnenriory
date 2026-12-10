ALTER TABLE public.settings
  ADD COLUMN IF NOT EXISTS company_terms_pdf text,
  ADD COLUMN IF NOT EXISTS company_terms_name text;
COMMENT ON COLUMN public.settings.company_terms_pdf IS 'Eigen algemene voorwaarden als PDF (base64), achteraan op documenten van dit bedrijf.';