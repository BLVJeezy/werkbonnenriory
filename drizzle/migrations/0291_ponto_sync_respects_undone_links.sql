-- Wat de beheerder losgekoppeld heeft, blijft ook in de uurlijkse controle van hem, net als op het bankscherm.
CREATE OR REPLACE FUNCTION public.fin_ponto_key_reserved(_key text)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path TO 'public' AS $$
 SELECT EXISTS(SELECT 1 FROM public.fin_bank_tx b WHERE b.dedupe_key='ponto:'||_key AND b.tenant_id=public.default_tenant_id()
  AND (b.review_only
   OR EXISTS(SELECT 1 FROM public.fin_receipt_reviews r WHERE r.transaction_id=b.id AND r.released_at IS NULL)
   OR EXISTS(SELECT 1 FROM public.fin_audit a WHERE a.company_id=b.company_id AND a.entity='bankverrichting' AND a.entity_id=b.id AND a.action IN ('koppeling_ongedaan','verdeling_ongedaan'))))
$$;

CREATE OR REPLACE FUNCTION public.link_bank_transaction(p_transaction_key text, p_invoice_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE tx public.ponto_transactions; inv public.invoices; balance numeric; paid numeric; payment_date timestamptz;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
  SELECT * INTO tx FROM public.ponto_transactions WHERE transaction_key=p_transaction_key AND tenant_id=public.current_tenant_id() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Verrichting niet gevonden'; END IF;
  IF tx.amount <= 0 THEN RAISE EXCEPTION 'Kies een inkomende betaling voor een verkoopfactuur'; END IF;
  SELECT * INTO inv FROM public.invoices WHERE id=p_invoice_id AND tenant_id = public.current_tenant_id() FOR UPDATE;
  IF NOT FOUND OR inv.kind <> 'factuur' THEN RAISE EXCEPTION 'Factuur niet gevonden'; END IF;
  balance := round(inv.total - coalesce(inv.paid_amount,0), 2);
  IF balance <= 0 THEN RAISE EXCEPTION 'Deze factuur is al volledig betaald'; END IF;
  IF tx.amount > balance THEN RAISE EXCEPTION 'Het bedrag is hoger dan het openstaande saldo'; END IF;
  payment_date := coalesce(tx.execution_date::timestamp AT TIME ZONE 'Europe/Brussels', now());
  INSERT INTO public.ponto_reconciliations(transaction_key,invoice_id,amount,payment_ref,paid_at)
    VALUES(tx.transaction_key,inv.id,tx.amount,tx.remittance,payment_date) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION 'Deze verrichting is al gekoppeld'; END IF;
  paid := round(coalesce(inv.paid_amount,0)+tx.amount,2);
  UPDATE public.invoices SET paid_amount=paid, paid_at=CASE WHEN paid>=inv.total THEN payment_date ELSE inv.paid_at END WHERE id=inv.id;
  RETURN paid;
END;
$function$

;
