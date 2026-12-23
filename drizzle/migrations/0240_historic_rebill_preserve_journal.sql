-- Vergrendel de bestaande boekingsregels tijdens de laatste bewijscontrole.
CREATE FUNCTION public.tg_rebill_lock_journal() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE e uuid;
BEGIN
 SELECT entry_id INTO e FROM public.fin_bank_tx WHERE id=NEW.bank_tx_id AND tenant_id=NEW.tenant_id FOR UPDATE;
 PERFORM 1 FROM public.fin_journal_entries WHERE id=e AND company_id=NEW.company_id AND tenant_id=NEW.tenant_id FOR SHARE;
 PERFORM 1 FROM public.fin_journal_lines WHERE entry_id=e ORDER BY id FOR SHARE;
 RETURN NEW;
END $$;
CREATE TRIGGER a0_rebill_lock_journal BEFORE INSERT ON public.sales_rebills FOR EACH ROW EXECUTE FUNCTION public.tg_rebill_lock_journal();

-- Na bevestiging blijft diezelfde bestaande bankboeking ongewijzigd.
CREATE FUNCTION public.tg_rebill_journal_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE e uuid;
BEGIN
 IF TG_TABLE_NAME='fin_journal_entries' THEN e:=OLD.id; ELSE e:=OLD.entry_id; END IF;
 IF EXISTS(SELECT 1 FROM public.sales_rebills r JOIN public.fin_bank_tx b ON b.id=r.bank_tx_id WHERE b.entry_id=e) THEN
  RAISE EXCEPTION 'Deze bankboeking is gebruikt voor een historische herfacturatie en blijft ongewijzigd';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE TRIGGER a8_rebill_journal_guard BEFORE UPDATE OR DELETE ON public.fin_journal_entries FOR EACH ROW EXECUTE FUNCTION public.tg_rebill_journal_guard();
CREATE TRIGGER a8_rebill_journal_guard BEFORE UPDATE OR DELETE ON public.fin_journal_lines FOR EACH ROW EXECUTE FUNCTION public.tg_rebill_journal_guard();

CREATE FUNCTION public.tg_rebill_journal_insert_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.sales_rebills r JOIN public.fin_bank_tx b ON b.id=r.bank_tx_id WHERE b.entry_id=NEW.entry_id) THEN
  RAISE EXCEPTION 'Deze bankboeking is gebruikt voor een historische herfacturatie en blijft ongewijzigd';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER a8_rebill_journal_insert_guard BEFORE INSERT ON public.fin_journal_lines FOR EACH ROW EXECUTE FUNCTION public.tg_rebill_journal_insert_guard();
