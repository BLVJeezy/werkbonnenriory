CREATE TABLE public.purchase_credit_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  credit_id uuid NOT NULL REFERENCES public.purchase_invoices(id),
  invoice_id uuid NOT NULL REFERENCES public.purchase_invoices(id),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT purchase_credit_distinct CHECK (credit_id <> invoice_id)
);
CREATE INDEX purchase_credit_allocations_credit_idx ON public.purchase_credit_allocations(credit_id);
CREATE INDEX purchase_credit_allocations_invoice_idx ON public.purchase_credit_allocations(invoice_id);
CREATE INDEX purchase_credit_allocations_tenant_idx ON public.purchase_credit_allocations(tenant_id);
GRANT SELECT ON public.purchase_credit_allocations TO authenticated;
GRANT ALL ON public.purchase_credit_allocations TO service_role;
ALTER TABLE public.purchase_credit_allocations ENABLE ROW LEVEL SECURITY;
CREATE POLICY admin_read ON public.purchase_credit_allocations FOR SELECT TO authenticated USING ((select public.has_role((select auth.uid()),'admin')));
CREATE POLICY tenant_isolation ON public.purchase_credit_allocations AS RESTRICTIVE FOR ALL TO authenticated USING (tenant_id=(select public.current_tenant_id())) WITH CHECK (tenant_id=(select public.current_tenant_id()));
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.purchase_credit_allocations FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id();
CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON public.purchase_credit_allocations FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('purchase_invoices','invoice_id');
CREATE TRIGGER ac_same_tenant_credit BEFORE INSERT OR UPDATE ON public.purchase_credit_allocations FOR EACH ROW EXECUTE FUNCTION public.tk_tenant_from_parent('purchase_invoices','credit_id');
CREATE TRIGGER a1_tenant_write_guard BEFORE UPDATE OR DELETE ON public.purchase_credit_allocations FOR EACH ROW EXECUTE FUNCTION public.tg_tenant_write_guard();

COMMENT ON COLUMN public.purchase_invoices.bank_paid_base IS 'Reeds voldaan bedrag zonder bankverrichting: expliciet gekoppelde extra betalingen en met een creditnota afgeboekte bedragen (purchase_credit_allocations).';

-- Wat al voldaan is op een aankoopdocument: basis + bankkoppelingen + verdeelde bankbetalingen.
CREATE FUNCTION public.purchase_paid_amount(p public.purchase_invoices) RETURNS numeric
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT round(p.bank_paid_base
    + coalesce((SELECT sum(CASE WHEN p.kind='creditnota' THEN r.amount ELSE -r.amount END) FROM public.ponto_reconciliations r WHERE r.purchase_invoice_id=p.id),0)
    + coalesce((SELECT sum(a.amount) FROM public.fin_bank_allocations a WHERE a.purchase_invoice_id=p.id),0), 2)
$$;
REVOKE ALL ON FUNCTION public.purchase_paid_amount(public.purchase_invoices) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.purchase_payment_state() RETURNS TABLE(id uuid, paid numeric, credited numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT x.id, x.paid, x.credited FROM (
    SELECT p.id, public.purchase_paid_amount(p) AS paid,
      coalesce((SELECT sum(c.amount) FROM public.purchase_credit_allocations c WHERE c.tenant_id=p.tenant_id AND (c.invoice_id=p.id OR c.credit_id=p.id)),0) AS credited
    FROM public.purchase_invoices p
    WHERE p.tenant_id=public.current_tenant_id() AND public.has_role(auth.uid(),'admin')
  ) x WHERE x.paid<>0 OR x.credited<>0
$$;
REVOKE ALL ON FUNCTION public.purchase_payment_state() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.purchase_payment_state() TO authenticated, service_role;

CREATE FUNCTION public.offset_purchase_credit_note(p_credit uuid, p_invoice uuid, p_amount numeric, p_replace_payment_file boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid:=auth.uid(); t uuid:=public.current_tenant_id(); c public.purchase_invoices; i public.purchase_invoices;
  amt numeric:=round(coalesce(p_amount,0),2); c_open numeric; i_open numeric; alloc uuid;
BEGIN
  IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
  IF t IS NULL OR p_credit IS NULL OR p_invoice IS NULL OR p_credit=p_invoice THEN RAISE EXCEPTION 'Kies een creditnota en een andere factuur'; END IF;
  IF amt<=0 THEN RAISE EXCEPTION 'Bedrag moet groter zijn dan 0'; END IF;
  -- Vaste volgorde voorkomt dat twee gelijktijdige afboekingen op elkaar wachten.
  PERFORM 1 FROM public.purchase_invoices WHERE id IN (p_credit,p_invoice) AND tenant_id=t ORDER BY id FOR UPDATE;
  SELECT * INTO c FROM public.purchase_invoices WHERE id=p_credit AND tenant_id=t;
  IF NOT FOUND THEN RAISE EXCEPTION 'Creditnota niet gevonden'; END IF;
  SELECT * INTO i FROM public.purchase_invoices WHERE id=p_invoice AND tenant_id=t;
  IF NOT FOUND THEN RAISE EXCEPTION 'Factuur niet gevonden'; END IF;
  IF c.kind<>'creditnota' THEN RAISE EXCEPTION 'Het gekozen document is geen creditnota'; END IF;
  IF i.kind<>'factuur' THEN RAISE EXCEPTION 'Kies een gewone aankoopfactuur om mee af te boeken'; END IF;
  IF c.status<>'goedgekeurd' THEN RAISE EXCEPTION 'Controleer en keur de creditnota eerst goed'; END IF;
  IF i.status='betaling_klaargezet' AND NOT coalesce(p_replace_payment_file,false) THEN RAISE EXCEPTION 'Voor deze factuur is al een betaalbestand gemaakt; bevestig dat je dat bestand niet meer gebruikt'; END IF;
  IF i.status NOT IN ('goedgekeurd','betaling_klaargezet') THEN RAISE EXCEPTION 'Kies een goedgekeurde, nog niet betaalde aankoopfactuur'; END IF;
  IF NOT (CASE WHEN c.supplier_id IS NOT NULL AND i.supplier_id IS NOT NULL THEN c.supplier_id=i.supplier_id ELSE lower(trim(c.supplier_name))=lower(trim(i.supplier_name)) END) THEN
    RAISE EXCEPTION 'Creditnota en factuur zijn niet van dezelfde leverancier';
  END IF;
  c_open:=round(abs(c.total)-public.purchase_paid_amount(c),2);
  i_open:=round(i.total-public.purchase_paid_amount(i),2);
  IF amt>c_open THEN RAISE EXCEPTION 'Bedrag (%) is groter dan het saldo van de creditnota (%)',amt,greatest(c_open,0); END IF;
  IF amt>i_open THEN RAISE EXCEPTION 'Bedrag (%) is groter dan het saldo van de factuur (%)',amt,greatest(i_open,0); END IF;
  INSERT INTO public.purchase_credit_allocations(tenant_id,credit_id,invoice_id,amount,created_by) VALUES(t,c.id,i.id,amt,uid) RETURNING id INTO alloc;
  UPDATE public.purchase_invoices SET bank_paid_base=bank_paid_base+amt,
    status=CASE WHEN c_open-amt<=0.005 THEN 'betaald' ELSE status END,
    paid_at=CASE WHEN c_open-amt<=0.005 THEN now() ELSE paid_at END
  WHERE id=c.id;
  UPDATE public.purchase_invoices SET bank_paid_base=bank_paid_base+amt,
    status=CASE WHEN i_open-amt<=0.005 THEN 'betaald' ELSE 'goedgekeurd' END,
    paid_at=CASE WHEN i_open-amt<=0.005 THEN now() ELSE NULL END,
    payment_file_at=CASE WHEN i_open-amt<=0.005 THEN payment_file_at ELSE NULL END
  WHERE id=i.id;
  RETURN jsonb_build_object('allocation',alloc,'amount',amt,'creditRemaining',round(c_open-amt,2),'invoiceRemaining',round(i_open-amt,2));
END $$;
REVOKE ALL ON FUNCTION public.offset_purchase_credit_note(uuid,uuid,numeric,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.offset_purchase_credit_note(uuid,uuid,numeric,boolean) TO authenticated, service_role;

CREATE FUNCTION public.undo_purchase_credit_offset(p_allocation uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid:=auth.uid(); t uuid:=public.current_tenant_id(); a public.purchase_credit_allocations; d public.purchase_invoices; paid numeric;
BEGIN
  IF uid IS NULL OR NOT public.has_role(uid,'admin') THEN RAISE EXCEPTION 'Alleen voor beheerder'; END IF;
  SELECT * INTO a FROM public.purchase_credit_allocations WHERE id=p_allocation AND tenant_id=t FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Afboeking niet gevonden'; END IF;
  PERFORM 1 FROM public.purchase_invoices WHERE id IN (a.credit_id,a.invoice_id) AND tenant_id=t ORDER BY id FOR UPDATE;
  IF EXISTS(SELECT 1 FROM public.purchase_invoices WHERE id=a.invoice_id AND status='betaling_klaargezet') THEN
    RAISE EXCEPTION 'Voor het saldo van deze factuur is al een betaalbestand gemaakt; de afboeking kan niet meer ongedaan gemaakt worden';
  END IF;
  FOR d IN SELECT * FROM public.purchase_invoices WHERE id IN (a.credit_id,a.invoice_id) AND tenant_id=t ORDER BY id LOOP
    paid:=public.purchase_paid_amount(d);
    UPDATE public.purchase_invoices SET bank_paid_base=greatest(bank_paid_base-a.amount,0),
      status=CASE WHEN status='betaald' AND paid>=abs(total)-0.005 AND paid-a.amount<abs(total)-0.005 THEN 'goedgekeurd' ELSE status END,
      paid_at=CASE WHEN status='betaald' AND paid>=abs(total)-0.005 AND paid-a.amount<abs(total)-0.005 THEN NULL ELSE paid_at END
    WHERE id=d.id;
  END LOOP;
  DELETE FROM public.purchase_credit_allocations WHERE id=a.id;
  RETURN jsonb_build_object('credit',a.credit_id,'invoice',a.invoice_id,'amount',a.amount);
END $$;
REVOKE ALL ON FUNCTION public.undo_purchase_credit_offset(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.undo_purchase_credit_offset(uuid) TO authenticated, service_role;

-- Automatische bankherkenning: het saldo na afboeking telt, niet het oorspronkelijke bedrag.
CREATE OR REPLACE FUNCTION public.reconcile_purchase_payment(p_id uuid, p_key text, p_amount numeric, p_ref text, p_date timestamp with time zone)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE r public.purchase_invoices; BEGIN
SELECT * INTO r FROM public.purchase_invoices WHERE id = p_id FOR UPDATE;
IF NOT FOUND OR r.status NOT IN ('goedgekeurd','betaling_klaargezet') OR abs(abs(r.total)-r.bank_paid_base-abs(p_amount)) >= 0.005 OR (r.kind='factuur' AND p_amount>=0) OR (r.kind='creditnota' AND p_amount<=0) THEN RETURN false; END IF;
INSERT INTO public.ponto_reconciliations(transaction_key,purchase_invoice_id,amount,payment_ref,paid_at) VALUES (p_key,p_id,p_amount,p_ref,p_date) ON CONFLICT DO NOTHING;
IF NOT FOUND THEN RETURN false; END IF;
UPDATE public.purchase_invoices SET status='betaald',paid_at=p_date,bank_transaction_key=p_key,bank_payment_ref=p_ref WHERE id=p_id;
RETURN true;
END; $function$;