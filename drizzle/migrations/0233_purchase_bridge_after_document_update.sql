DROP TRIGGER IF EXISTS ponto_receipt_book_purchase ON public.ponto_reconciliations;
COMMENT ON FUNCTION public.ponto_receipt_book_purchase() IS 'DEPRECATED: use purchase_document_book_ponto after document update; receipt insert can be inside a manual booking transaction.';
CREATE OR REPLACE FUNCTION public.purchase_document_book_ponto() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE tx uuid;
BEGIN
 FOR tx IN SELECT t.id FROM public.fin_bank_tx t JOIN public.ponto_reconciliations r ON t.dedupe_key='ponto:'||r.transaction_key AND r.tenant_id=t.tenant_id WHERE r.purchase_invoice_id=NEW.id AND t.tenant_id=NEW.tenant_id AND t.entry_id IS NULL AND t.matched_invoice_id IS NULL AND t.matched_purchase_invoice_id IS NULL ORDER BY t.id LOOP PERFORM public.fin_book_reconciled_purchase_tx(tx); END LOOP;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.purchase_document_book_ponto() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER purchase_document_book_ponto AFTER UPDATE OF status,bank_transaction_key,paid_at ON public.purchase_invoices FOR EACH ROW EXECUTE FUNCTION public.purchase_document_book_ponto();