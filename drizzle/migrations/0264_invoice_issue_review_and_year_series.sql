-- Jaarreeks is een uitdrukkelijke keuze per bedrijf; standaard loopt elke nummering gewoon door.
ALTER TABLE public.settings ADD COLUMN invoice_year_series boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.settings.invoice_year_series IS 'Door de beheerder gekozen: de factuurnummering begint elk jaar opnieuw bij 1. Uit = nummering loopt door, ook als er een jaartal in lijkt te staan.';

ALTER TABLE public.invoices
  ADD COLUMN issue_review text,
  ADD COLUMN issue_review_at timestamptz,
  ADD COLUMN issue_review_by uuid,
  ADD COLUMN issue_review_note text,
  ADD CONSTRAINT invoices_issue_review CHECK (issue_review IS NULL OR (issue_review IN ('uitgereikt', 'niet_uitgereikt') AND issue_review_at IS NOT NULL AND issue_review_note IS NOT NULL));
COMMENT ON COLUMN public.invoices.issue_review IS 'Vaststelling van de beheerder of dit document op zijn factuurdatum aan de klant is uitgereikt. NULL = niet nagekeken; wordt nooit automatisch ingevuld.';
COMMENT ON COLUMN public.invoices.auto_send_started_at IS 'Gezet vlak voor de eerste aanbieding aan het klantkanaal. Zonder pdf_sent_at of peppol_sent_at is de uitkomst onzeker en stopt elke nieuwe verzending tot een beheerder het nakeek.';

-- Zelfde nummering als voorheen; alleen met de keuze "jaarreeks" begint een nieuw jaar op 1.
CREATE OR REPLACE FUNCTION public.take_invoice_number(p_tenant uuid, p_issue date) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n integer; p text; yearly boolean; y text := to_char(p_issue, 'YYYY'); old text;
BEGIN
  SELECT next_invoice_number, coalesce(invoice_prefix, ''), invoice_year_series INTO n, p, yearly FROM public.settings WHERE tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Geen instellingen voor dit bedrijf'; END IF;
  IF yearly THEN
    old := substring(p from '(?:^|[^0-9])(20[0-9]{2})(?:[^0-9]|$)');
    IF old IS NOT NULL THEN
      IF old < y THEN p := replace(p, old, y); n := 1; END IF;
    ELSIF p !~ '[0-9]$' AND n::text ~ '^20[0-9]{2}[0-9]{1,6}$' AND left(n::text, 4) < y THEN
      n := (y || lpad('1', length(n::text) - 4, '0'))::integer;
    END IF;
  END IF;
  UPDATE public.settings SET next_invoice_number = n + 1, invoice_prefix = p WHERE tenant_id = p_tenant;
  RETURN p || n::text;
END $$;
REVOKE ALL ON FUNCTION public.take_invoice_number(uuid, date) FROM PUBLIC, anon, authenticated;

-- De beheerder legt vast wat hij nakeek. Verstuurt, verwijdert, crediteert of hernummert niets.
CREATE FUNCTION public.review_invoice_issue(p_invoice uuid, p_issued boolean, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE inv public.invoices; note text := left(btrim(coalesce(p_note, '')), 1000);
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
  IF p_issued IS NULL OR length(note) < 5 THEN RAISE EXCEPTION 'Noteer kort wat je hebt nagekeken'; END IF;
  SELECT * INTO inv FROM public.invoices WHERE id = p_invoice AND tenant_id = public.default_tenant_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Factuur niet gevonden' USING ERRCODE = '42501'; END IF;
  IF inv.status = 'verzonden' OR coalesce(inv.pdf_sent_at, inv.peppol_sent_at, inv.post_sent_at) IS NOT NULL THEN
    RAISE EXCEPTION 'Dit document is al aan de klant uitgereikt';
  END IF;
  IF inv.delivery_lock_until > now() THEN RAISE EXCEPTION 'De factuur wordt net verzonden; probeer zo opnieuw'; END IF;
  UPDATE public.invoices SET
    issue_review = CASE WHEN p_issued THEN 'uitgereikt' ELSE 'niet_uitgereikt' END,
    issue_review_at = now(), issue_review_by = auth.uid(), issue_review_note = note, send_error = NULL,
    status = CASE WHEN p_issued THEN 'verzonden' ELSE 'concept' END,
    sent_via = CASE WHEN p_issued THEN 'bevestigd' ELSE sent_via END,
    auto_send_started_at = CASE WHEN p_issued THEN auto_send_started_at END
  WHERE id = inv.id;
END $$;
REVOKE ALL ON FUNCTION public.review_invoice_issue(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_invoice_issue(uuid, boolean, text) TO authenticated;

-- Ongewijzigd, behalve de nieuwe controle: een ouder of onzeker document eerst nakijken.
CREATE OR REPLACE FUNCTION public.delete_unsent_invoice(_invoice_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_inv public.invoices;
  v_num integer;
  v_prefix text;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT * INTO v_inv FROM public.invoices WHERE id = _invoice_id FOR UPDATE;
  IF NOT FOUND OR v_inv.tenant_id IS DISTINCT FROM public.current_tenant_id() THEN RAISE EXCEPTION 'Factuur niet gevonden'; END IF;
  IF v_inv.status <> 'concept' OR v_inv.sent_at IS NOT NULL OR v_inv.pdf_sent_at IS NOT NULL OR v_inv.okioki_sent_at IS NOT NULL OR v_inv.post_sent_at IS NOT NULL OR v_inv.peppol_sent_at IS NOT NULL THEN
    RAISE EXCEPTION 'Alleen nog niet verzonden concepten kunnen worden verwijderd';
  END IF;
  IF v_inv.auto_send_started_at IS NOT NULL OR (v_inv.issue_date < public.brussels_today() AND v_inv.issue_review IS DISTINCT FROM 'niet_uitgereikt') THEN
    RAISE EXCEPTION 'Controleer eerst of de factuur al aan de klant uitgereikt werd';
  END IF;
  IF abs(coalesce(v_inv.paid_amount, 0)) > 0.005 THEN
    RAISE EXCEPTION 'Dit document is al (deels) betaald of verrekend en kan niet worden verwijderd';
  END IF;
  IF EXISTS (SELECT 1 FROM public.credit_note_allocations WHERE (credit_note_id = _invoice_id OR invoice_id = _invoice_id) AND reversed_at IS NULL) THEN
    RAISE EXCEPTION 'Dit document heeft al verrekende creditnota-allocaties en kan niet worden verwijderd';
  END IF;
  IF EXISTS (SELECT 1 FROM public.invoices WHERE credit_for = _invoice_id) THEN
    RAISE EXCEPTION 'Er bestaat een creditnota op deze factuur';
  END IF;

  DELETE FROM public.invoices WHERE id = _invoice_id;

  SELECT invoice_prefix, next_invoice_number INTO v_prefix, v_num FROM public.settings WHERE tenant_id = v_inv.tenant_id FOR UPDATE;
  IF v_inv.number = v_prefix || (v_num - 1)::text THEN
    UPDATE public.settings SET next_invoice_number = v_num - 1 WHERE tenant_id = v_inv.tenant_id;
  END IF;
END;
$$;