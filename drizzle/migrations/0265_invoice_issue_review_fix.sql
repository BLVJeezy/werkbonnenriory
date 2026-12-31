-- 0264 gebruikte een variabele met dezelfde naam als een kolom; verder identiek.
CREATE OR REPLACE FUNCTION public.review_invoice_issue(p_invoice uuid, p_issued boolean, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE inv public.invoices; v_note text := left(btrim(coalesce(p_note, '')), 1000);
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
  IF p_issued IS NULL OR length(v_note) < 5 THEN RAISE EXCEPTION 'Noteer kort wat je hebt nagekeken'; END IF;
  SELECT * INTO inv FROM public.invoices WHERE id = p_invoice AND tenant_id = public.default_tenant_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Factuur niet gevonden' USING ERRCODE = '42501'; END IF;
  IF inv.status = 'verzonden' OR coalesce(inv.pdf_sent_at, inv.peppol_sent_at, inv.post_sent_at) IS NOT NULL THEN
    RAISE EXCEPTION 'Dit document is al aan de klant uitgereikt';
  END IF;
  IF inv.delivery_lock_until > now() THEN RAISE EXCEPTION 'De factuur wordt net verzonden; probeer zo opnieuw'; END IF;
  UPDATE public.invoices SET
    issue_review = CASE WHEN p_issued THEN 'uitgereikt' ELSE 'niet_uitgereikt' END,
    issue_review_at = now(), issue_review_by = auth.uid(), issue_review_note = v_note, send_error = NULL,
    status = CASE WHEN p_issued THEN 'verzonden' ELSE 'concept' END,
    sent_via = CASE WHEN p_issued THEN 'bevestigd' ELSE sent_via END,
    auto_send_started_at = CASE WHEN p_issued THEN auto_send_started_at END
  WHERE id = inv.id;
END $$;