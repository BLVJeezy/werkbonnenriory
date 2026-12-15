-- Bedrijfsinstellingen: alleen de beheerder leest de volledige rij. Stap 1 (alleen toevoegen): een leesweg die ploegen en
-- marketing enkel geeft wat hun schermen en documenten nodig hebben.
-- Stap 2 (drizzle/pending/settings_admin_only_lock.sql) sluit het rechtstreeks lezen af, pas nadat de app gepubliceerd is.
CREATE OR REPLACE FUNCTION public.company_settings() RETURNS SETOF public.settings
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.settings%ROWTYPE;
  v_tenant uuid := public.current_tenant_id();
  v_admin boolean := public.has_role(auth.uid(), 'admin');
  v_crew boolean := public.has_role(auth.uid(), 'technician');
BEGIN
  IF v_tenant IS NULL OR NOT (v_admin OR v_crew OR public.has_role(auth.uid(), 'marketing')) THEN RETURN; END IF;
  FOR r IN SELECT * FROM public.settings s WHERE s.tenant_id = v_tenant LOOP
    IF NOT v_admin THEN
      r.next_invoice_number := 0; r.next_quote_number := 0; r.invoice_prefix := ''; r.payment_days := 0; r.terms_text := NULL;
      r.company_iban := NULL; r.company_bic := NULL; r.accountant_email := '';
      r.ponto_client_ciphertext := NULL; r.ponto_last_sync := NULL; r.peppol_active := false; r.peppol_webhook_secret := NULL;
      r.newsletter_ai_denial := NULL; r.insurance_report_ai_denial := NULL; r.portal_automations := '{}'::jsonb;
      r.disabled_modules := '{}'; r.dashboard_product_groups := NULL;
      r.mailbox_invoice := NULL; r.mailbox_appointment := NULL; r.mailbox_general := NULL;
      IF NOT v_crew OR public.crew_hides_prices() THEN r.km_rate := 0; END IF;
    END IF;
    RETURN NEXT r;
  END LOOP;
END $$;

REVOKE ALL ON FUNCTION public.company_settings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.company_settings() TO authenticated, service_role;