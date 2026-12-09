-- Applies ONLY after bedrijven_pilot.sql in the separate companies backend.
-- Never apply this file to the Riory database.
DO $$ BEGIN
  IF to_regclass('public.work_orders') IS NOT NULL OR to_regclass('public.company_members') IS NULL THEN
    RAISE EXCEPTION 'Dit bestand hoort alleen in de aparte bedrijvenbackend';
  END IF;
END $$;
ALTER TABLE public.companies ADD COLUMN newsletter_provider text NOT NULL DEFAULT 'geen'
  CHECK (newsletter_provider IN ('geen', 'brevo', 'mailchimp', 'mailerlite', 'anders'));
CREATE FUNCTION public.company_set_newsletter_provider(_company uuid, _provider text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM public.company_require(_company, ARRAY['owner']);
  IF _provider IS NULL OR _provider NOT IN ('geen', 'brevo', 'mailchimp', 'mailerlite', 'anders') THEN
    RAISE EXCEPTION 'Onbekende nieuwsbriefdienst' USING ERRCODE = '22023';
  END IF;
  UPDATE public.companies SET newsletter_provider = _provider WHERE id = _company;
  PERFORM public.company_log(_company, 'nieuwsbriefdienst_gekozen', _company);
END $$;
REVOKE ALL ON FUNCTION public.company_set_newsletter_provider(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.company_set_newsletter_provider(uuid, text) TO authenticated;