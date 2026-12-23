CREATE OR REPLACE FUNCTION public.tg_rebill_invoice_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.sales_rebills;
BEGIN
  SELECT * INTO r FROM public.sales_rebills WHERE credit_note_id = OLD.id OR replacement_invoice_id = OLD.id LIMIT 1;
  IF FOUND THEN
    IF NEW.number IS DISTINCT FROM OLD.number OR NEW.issue_date IS DISTINCT FROM OLD.issue_date OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.net IS DISTINCT FROM OLD.net
       OR NEW.vat IS DISTINCT FROM OLD.vat OR NEW.total IS DISTINCT FROM OLD.total OR NEW.vat_rate IS DISTINCT FROM OLD.vat_rate OR NEW.lines IS DISTINCT FROM OLD.lines
       OR NEW.paid_amount IS DISTINCT FROM OLD.paid_amount OR NEW.credit_for_fin_invoice_id IS DISTINCT FROM OLD.credit_for_fin_invoice_id THEN
      RAISE EXCEPTION 'Document % hoort bij een historische herfacturatie: nummer, datum, btw, bedragen en betaling liggen vast', OLD.number;
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.paid_amount IS DISTINCT FROM OLD.paid_amount OR NEW.total IS DISTINCT FROM OLD.total) AND EXISTS(SELECT 1 FROM public.sales_rebills s WHERE s.surplus_invoice_id=OLD.id) THEN
    IF round(NEW.paid_amount, 2) < coalesce((SELECT sum(s.surplus_amount) FROM public.sales_rebills s WHERE s.surplus_invoice_id = OLD.id), 0)
       OR round(NEW.total, 2) < coalesce((SELECT sum(s.surplus_amount) FROM public.sales_rebills s WHERE s.surplus_invoice_id = OLD.id), 0) THEN
      RAISE EXCEPTION 'Op factuur % is een deel van een eerdere ontvangst afgeboekt; dat bedrag kan niet verwijderd worden', OLD.number;
    END IF;
  END IF;
  RETURN NEW;
END $$;
