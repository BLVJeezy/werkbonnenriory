-- Incassobureau: wat volgens het document al door derden is voldaan, sluit bij goedkeuring automatisch aan.
ALTER TABLE public.suppliers ADD COLUMN IF NOT EXISTS collection_agency boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.suppliers.collection_agency IS 'Incassobureau: het op de factuur als reeds voldaan vermelde bedrag is door het bureau ingehouden (betaald door de schuldenaar) en hoeft niet meer betaald te worden.';
ALTER TABLE public.purchase_invoices ADD COLUMN IF NOT EXISTS document_prepaid numeric NOT NULL DEFAULT 0;
ALTER TABLE public.purchase_invoices ADD COLUMN IF NOT EXISTS third_party_paid numeric NOT NULL DEFAULT 0;
ALTER TABLE public.purchase_invoices ADD CONSTRAINT purchase_third_party_nonnegative CHECK (document_prepaid >= 0 AND third_party_paid >= 0);
COMMENT ON COLUMN public.purchase_invoices.document_prepaid IS 'Reeds voldaan bedrag zoals het document het vermeldt (UBL PrepaidAmount); louter een gegeven, verandert zelf geen saldo.';
COMMENT ON COLUMN public.purchase_invoices.third_party_paid IS 'Deel van document_prepaid dat bij goedkeuring als door derden voldaan is verrekend; zit ook in bank_paid_base.';
UPDATE public.suppliers SET collection_agency = true WHERE id IN ('964c7266-cbe5-49c7-9876-5e3835950f36','e0ce5567-2a25-443a-b330-7ee1f5b253c4');

CREATE OR REPLACE FUNCTION public.purchase_third_party_settle() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE amt numeric; doc_total numeric;
BEGIN
  IF NEW.kind <> 'factuur' THEN RETURN NEW; END IF;
  -- Terug naar controle: de verrekening vervalt, zodat een verbeterd document opnieuw beoordeeld wordt.
  IF NEW.status = 'te_controleren' AND OLD.status <> 'te_controleren' AND OLD.third_party_paid > 0 THEN
    NEW.bank_paid_base := greatest(NEW.bank_paid_base - OLD.third_party_paid, 0);
    NEW.third_party_paid := 0;
    RETURN NEW;
  END IF;
  IF NOT (OLD.status = 'te_controleren' AND NEW.status = 'goedgekeurd' AND NEW.document_prepaid > 0 AND NEW.third_party_paid = 0) THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.id = NEW.supplier_id AND s.tenant_id = NEW.tenant_id AND s.collection_agency) THEN RETURN NEW; END IF;
  -- Een document dat alleen het restbedrag als totaal kreeg, krijgt zijn volledige totaal terug (netto + btw).
  doc_total := round(NEW.net + NEW.vat, 2);
  IF NEW.total < doc_total - 0.005 AND abs(NEW.total + NEW.document_prepaid - doc_total) < 0.015 THEN NEW.total := doc_total; END IF;
  amt := round(least(NEW.document_prepaid, greatest(abs(NEW.total) - public.purchase_paid_amount(NEW), 0)), 2);
  IF amt <= 0 THEN RETURN NEW; END IF;
  NEW.third_party_paid := amt;
  NEW.bank_paid_base := NEW.bank_paid_base + amt;
  IF abs(NEW.total) - public.purchase_paid_amount(NEW) < 0.005 THEN
    NEW.status := 'betaald';
    NEW.paid_at := coalesce(NEW.paid_at, NEW.invoice_date::timestamptz, now());
  END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.purchase_third_party_settle() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS ac_third_party_settle ON public.purchase_invoices;
CREATE TRIGGER ac_third_party_settle BEFORE UPDATE OF status ON public.purchase_invoices FOR EACH ROW EXECUTE FUNCTION public.purchase_third_party_settle();

CREATE OR REPLACE FUNCTION public.ingest_purchase_document(p_document jsonb, p_attachment_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE p public.purchase_invoices; r public.purchase_invoices; n text; s text; v text; result_action text; finance_exists boolean; pre numeric;
BEGIN
 IF coalesce(auth.role(),'') <> 'service_role' AND NOT coalesce(public.has_role(auth.uid(),'admin'),false) THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
 IF p_document->>'source' NOT IN ('mail','peppol') THEN RAISE EXCEPTION 'Ongeldige documentbron'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('purchase_document_ingestion',0));
 IF p_attachment_key IS NOT NULL AND EXISTS(SELECT 1 FROM public.purchase_mail_imports WHERE attachment_key=p_attachment_key) THEN RETURN jsonb_build_object('action','skipped'); END IF;
 pre:=CASE WHEN coalesce(p_document->>'kind','factuur')='factuur' THEN greatest(coalesce((p_document->>'document_prepaid')::numeric,0),0) ELSE 0 END;
 n:=regexp_replace(lower(coalesce(p_document->>'invoice_number','')),'[^a-z0-9]','','g');
 s:=regexp_replace(lower(coalesce(p_document->>'supplier_name','')),'[^a-z0-9]','','g');
 v:=regexp_replace(lower(coalesce(p_document->>'supplier_vat','')),'[^a-z0-9]','','g');
 SELECT * INTO p FROM public.purchase_invoices x WHERE x.tenant_id = public.default_tenant_id() AND (
 (p_document->>'peppyrus_message_id' IS NOT NULL AND x.peppyrus_message_id=p_document->>'peppyrus_message_id') OR
 (p_document->>'upload_hash' IS NOT NULL AND x.upload_hash=p_document->>'upload_hash') OR
 ((s<>'' OR v<>'') AND ((v<>'' AND regexp_replace(lower(coalesce(x.supplier_vat,'')),'[^a-z0-9]','','g')=v) OR (s<>'' AND regexp_replace(lower(x.supplier_name),'[^a-z0-9]','','g')=s AND (v='' OR coalesce(x.supplier_vat,'')='' OR regexp_replace(lower(x.supplier_vat),'[^a-z0-9]','','g')=v))) AND x.kind=coalesce(p_document->>'kind','factuur') AND
 ((n<>'' AND regexp_replace(lower(coalesce(x.invoice_number,'')),'[^a-z0-9]','','g')=n) OR (n='' AND coalesce(x.invoice_number,'')='' AND x.invoice_date=(p_document->>'invoice_date')::date AND x.total=(p_document->>'total')::numeric)))
 ) ORDER BY (x.source='peppol') DESC,x.created_at LIMIT 1 FOR UPDATE;
 IF p.id IS NOT NULL THEN
  result_action:='skipped'; r:=p;
  IF p_document->>'source'='peppol' AND p.peppyrus_message_id IS NULL THEN
   UPDATE public.purchase_invoices SET source='peppol',peppyrus_message_id=p_document->>'peppyrus_message_id',original_ubl_path=p_document->>'original_ubl_path',pdf_path=coalesce(p_document->>'pdf_path',pdf_path),
    supplier_vat=CASE WHEN status='te_controleren' AND booked_at IS NULL THEN p_document->>'supplier_vat' ELSE supplier_vat END,
    supplier_iban=CASE WHEN status='te_controleren' AND booked_at IS NULL THEN p_document->>'supplier_iban' ELSE supplier_iban END,
    supplier_bic=CASE WHEN status='te_controleren' AND booked_at IS NULL THEN p_document->>'supplier_bic' ELSE supplier_bic END,
    lines=CASE WHEN status='te_controleren' AND booked_at IS NULL THEN p_document->'lines' ELSE lines END,
    net=CASE WHEN status='te_controleren' AND booked_at IS NULL THEN (p_document->>'net')::numeric ELSE net END,
    vat=CASE WHEN status='te_controleren' AND booked_at IS NULL THEN (p_document->>'vat')::numeric ELSE vat END,
    total=CASE WHEN status='te_controleren' AND booked_at IS NULL THEN (p_document->>'total')::numeric ELSE total END,
    due_date=CASE WHEN status='te_controleren' AND booked_at IS NULL THEN (p_document->>'due_date')::date ELSE due_date END,
    payment_ref=CASE WHEN status='te_controleren' AND booked_at IS NULL THEN p_document->>'payment_ref' ELSE payment_ref END,
    document_prepaid=CASE WHEN status='te_controleren' AND booked_at IS NULL THEN pre ELSE document_prepaid END
   WHERE id=p.id RETURNING * INTO r; result_action:='upgraded';
  END IF;
 ELSE
  IF p_document->>'source'='mail' AND n<>'' AND s<>'' THEN
   SELECT EXISTS(SELECT 1 FROM public.fin_invoices f JOIN public.companies c ON c.id=f.company_id WHERE f.tenant_id = public.default_tenant_id() AND f.direction='aankoop' AND lower(trim(c.name))='riory bv' AND (auth.role()='service_role' OR f.user_id=auth.uid()) AND regexp_replace(lower(coalesce(f.number,'')),'[^a-z0-9]','','g')=n AND regexp_replace(lower(coalesce(f.counterparty,'')),'[^a-z0-9]','','g')=s) INTO finance_exists;
  END IF;
  IF coalesce(finance_exists,false) THEN result_action:='skipped';
  ELSE
   INSERT INTO public.purchase_invoices(supplier_name,supplier_vat,supplier_iban,supplier_bic,invoice_number,invoice_date,due_date,lines,net,vat,total,payment_ref,source,status,pdf_path,email_message_id,upload_hash,peppyrus_message_id,kind,original_ubl_path,document_prepaid)
   VALUES(coalesce(p_document->>'supplier_name','Onbekend'),p_document->>'supplier_vat',p_document->>'supplier_iban',p_document->>'supplier_bic',p_document->>'invoice_number',(p_document->>'invoice_date')::date,(p_document->>'due_date')::date,coalesce(p_document->'lines','[]'),coalesce((p_document->>'net')::numeric,0),coalesce((p_document->>'vat')::numeric,0),coalesce((p_document->>'total')::numeric,0),p_document->>'payment_ref',p_document->>'source','te_controleren',p_document->>'pdf_path',p_document->>'email_message_id',p_document->>'upload_hash',p_document->>'peppyrus_message_id',coalesce(p_document->>'kind','factuur'),p_document->>'original_ubl_path',pre) RETURNING * INTO r; result_action:='imported';
  END IF;
 END IF;
 IF p_attachment_key IS NOT NULL THEN INSERT INTO public.purchase_mail_imports(attachment_key,purchase_invoice_id) VALUES(p_attachment_key,r.id); END IF;
 RETURN jsonb_build_object('action',result_action,'id',r.id,'supplier_id',r.supplier_id);
END $function$;
