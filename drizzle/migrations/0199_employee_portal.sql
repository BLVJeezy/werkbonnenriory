-- Medewerkersportaal "Mijn werk" (uit drizzle/pending/employee_portal.sql, aangepast aan de afscherming per bedrijf).

CREATE TABLE public.tk_employee_document_shares (
  document_id uuid PRIMARY KEY REFERENCES public.tk_employee_documents(id) ON DELETE CASCADE,
  shared_by uuid,
  shared_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, DELETE ON public.tk_employee_document_shares TO authenticated;
GRANT ALL ON public.tk_employee_document_shares TO service_role;
ALTER TABLE public.tk_employee_document_shares ENABLE ROW LEVEL SECURITY;
CREATE POLICY "admin manage document shares" ON public.tk_employee_document_shares
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE TABLE public.tk_employee_contract_shares (
  contract_id uuid PRIMARY KEY REFERENCES public.tk_employment_contracts(id) ON DELETE CASCADE,
  shared_by uuid,
  shared_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, DELETE ON public.tk_employee_contract_shares TO authenticated;
GRANT ALL ON public.tk_employee_contract_shares TO service_role;
ALTER TABLE public.tk_employee_contract_shares ENABLE ROW LEVEL SECURITY;
CREATE POLICY "admin manage contract shares" ON public.tk_employee_contract_shares
  FOR ALL TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin')))
  WITH CHECK ((SELECT public.has_role((SELECT auth.uid()), 'admin')));

CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = _user_id AND r.role = _role)
    AND (_role <> 'marketing' OR NOT EXISTS (
      SELECT 1 FROM public.tk_employees e WHERE e.user_id = _user_id AND NOT e.active
    ))
$$;

CREATE OR REPLACE FUNCTION public.my_technician_id() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(
    (SELECT t.id FROM public.technicians t WHERE t.user_id = auth.uid() LIMIT 1),
    (SELECT e.current_technician_id FROM public.tk_employees e
     JOIN public.tk_employee_crews ec ON ec.employee_id = e.id AND ec.technician_id = e.current_technician_id
     JOIN public.technicians t ON t.id = ec.technician_id
     WHERE e.user_id = auth.uid() AND e.active AND NOT t.external_planning LIMIT 1)
  )
$$;

GRANT SELECT(user_id, current_technician_id) ON public.tk_employees TO authenticated;

CREATE FUNCTION public.tk_my_employee_id() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id FROM public.tk_employees WHERE user_id = auth.uid() AND active = true LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.tk_my_employee_id() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_my_employee_id() TO service_role;

CREATE FUNCTION public.tk_clock_employee(p_employee_id uuid, p_action text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_emp public.tk_employees%ROWTYPE;
  v_open public.tk_time_entries%ROWTYPE;
  v_has_open boolean;
  v_now timestamptz;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('in', 'out') THEN RAISE EXCEPTION 'TK_INVALID_ACTION'; END IF;
  SELECT * INTO v_emp FROM public.tk_employees WHERE id = p_employee_id FOR UPDATE;
  IF NOT FOUND OR NOT v_emp.active THEN RAISE EXCEPTION 'TK_NOT_ACTIVE'; END IF;
  v_now := clock_timestamp();
  IF (SELECT count(*) FROM public.tk_time_entries WHERE employee_id = v_emp.id AND clock_out IS NULL) > 1 THEN
    RAISE EXCEPTION 'TK_MULTIPLE_OPEN';
  END IF;
  SELECT * INTO v_open FROM public.tk_time_entries
    WHERE employee_id = v_emp.id AND clock_out IS NULL ORDER BY clock_in DESC LIMIT 1;
  v_has_open := FOUND;
  IF p_action = 'in' THEN
    IF v_has_open THEN RAISE EXCEPTION 'TK_ALREADY_IN'; END IF;
    INSERT INTO public.tk_time_entries (employee_id, clock_in) VALUES (v_emp.id, v_now) RETURNING * INTO v_open;
    IF EXISTS (
      SELECT 1 FROM public.tk_employee_crews ec JOIN public.technicians t ON t.id = ec.technician_id
      WHERE ec.employee_id = v_emp.id AND ec.technician_id = v_emp.current_technician_id AND NOT t.external_planning
    ) AND NOT EXISTS (
      SELECT 1 FROM public.tk_employee_crew_assignments a WHERE a.employee_id = v_emp.id AND a.ended_at IS NULL
    ) THEN
      INSERT INTO public.tk_employee_crew_assignments (employee_id, technician_id, started_at, note)
      VALUES (v_emp.id, v_emp.current_technician_id, v_now, 'Automatisch bij intikken');
    END IF;
    RETURN jsonb_build_object('action', 'in', 'name', v_emp.name, 'clock_in', v_open.clock_in);
  END IF;
  IF NOT v_has_open THEN RAISE EXCEPTION 'TK_NOT_IN'; END IF;
  UPDATE public.tk_time_entries SET clock_out = v_now WHERE id = v_open.id AND clock_out IS NULL;
  RETURN jsonb_build_object('action', 'out', 'name', v_emp.name, 'clock_in', v_open.clock_in, 'clock_out', v_now);
END $$;
REVOKE ALL ON FUNCTION public.tk_clock_employee(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_clock_employee(uuid, text) TO service_role;

CREATE FUNCTION public.tk_my_clock(p_action text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid := public.tk_my_employee_id();
BEGIN
  IF v_id IS NULL THEN RAISE EXCEPTION 'TK_NO_EMPLOYEE'; END IF;
  RETURN public.tk_clock_employee(v_id, p_action);
END $$;
REVOKE ALL ON FUNCTION public.tk_my_clock(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_my_clock(text) TO authenticated, service_role;

CREATE FUNCTION public.tk_my_work() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'name', e.name,
    'open_clock_in', (SELECT t.clock_in FROM public.tk_time_entries t
                       WHERE t.employee_id = e.id AND t.clock_out IS NULL ORDER BY t.clock_in DESC LIMIT 1)
  )
  FROM public.tk_employees e WHERE e.id = public.tk_my_employee_id()
$$;
REVOKE ALL ON FUNCTION public.tk_my_work() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_my_work() TO authenticated, service_role;

CREATE FUNCTION public.tk_my_hours(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (id uuid, clock_in timestamptz, clock_out timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from OR p_to - p_from > interval '400 days' THEN
    RAISE EXCEPTION 'Ongeldige urenperiode';
  END IF;
  RETURN QUERY SELECT t.id, t.clock_in, t.clock_out FROM public.tk_time_entries t
    WHERE t.employee_id = public.tk_my_employee_id() AND t.clock_in >= p_from AND t.clock_in < p_to
    ORDER BY t.clock_in DESC;
END $$;
REVOKE ALL ON FUNCTION public.tk_my_hours(timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_my_hours(timestamptz, timestamptz) TO authenticated, service_role;

CREATE FUNCTION public.tk_my_documents()
RETURNS TABLE (id uuid, title text, document_type text, file_name text, mime_type text, file_size bigint, expires_on date, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT d.id, d.title, d.document_type, d.file_name, d.mime_type, d.file_size, d.expires_on, d.created_at
  FROM public.tk_employee_documents d
  JOIN public.tk_employee_document_shares s ON s.document_id = d.id
  WHERE d.employee_id = public.tk_my_employee_id()
  ORDER BY d.created_at DESC
$$;
REVOKE ALL ON FUNCTION public.tk_my_documents() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_my_documents() TO authenticated, service_role;

CREATE FUNCTION public.tk_my_document_file(p_document_id uuid)
RETURNS TABLE (storage_path text, file_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT d.storage_path, d.file_name
  FROM public.tk_employee_documents d
  JOIN public.tk_employee_document_shares s ON s.document_id = d.id
  WHERE d.id = p_document_id AND d.employee_id = public.tk_my_employee_id()
$$;
REVOKE ALL ON FUNCTION public.tk_my_document_file(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_my_document_file(uuid) TO authenticated, service_role;

CREATE FUNCTION public.tk_my_contracts()
RETURNS TABLE (id uuid, contract_type text, status text, job_title text, starts_on date, ends_on date, body text,
               employer_signed_name text, employer_signed_at timestamptz, employee_signed_name text, employee_signed_at timestamptz, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id, c.contract_type, c.status, c.job_title, c.starts_on, c.ends_on, c.body,
         c.employer_signed_name, c.employer_signed_at, c.employee_signed_name, c.employee_signed_at, c.created_at
  FROM public.tk_employment_contracts c
  JOIN public.tk_employee_contract_shares s ON s.contract_id = c.id
  WHERE c.employee_id = public.tk_my_employee_id() AND c.status IN ('awaiting_signature', 'signed')
  ORDER BY c.created_at DESC
$$;
REVOKE ALL ON FUNCTION public.tk_my_contracts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_my_contracts() TO authenticated, service_role;

CREATE FUNCTION public.tk_my_shared_object(p_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.tk_employee_documents d
    JOIN public.tk_employee_document_shares s ON s.document_id = d.id
    WHERE d.storage_path = p_name AND d.employee_id = public.tk_my_employee_id()
  )
$$;
REVOKE ALL ON FUNCTION public.tk_my_shared_object(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_my_shared_object(text) TO authenticated, service_role;

CREATE POLICY "tk_employee_shared_storage_read" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'tikklok-documents' AND public.tk_my_shared_object(name));

CREATE FUNCTION public.tk_revoke_employee_marketing() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF OLD.user_id IS NOT NULL AND (
    TG_OP = 'DELETE' OR NEW.active = false OR NEW.user_id IS DISTINCT FROM OLD.user_id
  ) THEN
    DELETE FROM public.user_roles WHERE user_id = OLD.user_id AND role = 'marketing';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.tk_revoke_employee_marketing() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER tk_revoke_employee_marketing AFTER UPDATE OF active, user_id OR DELETE ON public.tk_employees
  FOR EACH ROW EXECUTE FUNCTION public.tk_revoke_employee_marketing();

CREATE FUNCTION public.tk_set_employee_marketing(p_employee_id uuid, p_enabled boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_emp public.tk_employees%ROWTYPE;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'Alleen de beheerder' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_emp FROM public.tk_employees WHERE id = p_employee_id AND tenant_id = public.current_tenant_id() FOR UPDATE;
  IF NOT FOUND OR v_emp.user_id IS NULL THEN RAISE EXCEPTION 'Persoonlijke login ontbreekt'; END IF;
  IF p_enabled AND NOT v_emp.active THEN RAISE EXCEPTION 'Medewerker is niet actief'; END IF;
  IF p_enabled IS NULL THEN RAISE EXCEPTION 'Ongeldige keuze'; END IF;
  IF p_enabled THEN
    INSERT INTO public.user_roles (user_id, role) VALUES (v_emp.user_id, 'marketing') ON CONFLICT (user_id, role) DO NOTHING;
  ELSE
    DELETE FROM public.user_roles WHERE user_id = v_emp.user_id AND role = 'marketing';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.tk_set_employee_marketing(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_set_employee_marketing(uuid, boolean) TO authenticated, service_role;

CREATE FUNCTION public.tk_my_switch_crew(p_technician_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_emp public.tk_employees%ROWTYPE; v_now timestamptz;
BEGIN
  SELECT * INTO v_emp FROM public.tk_employees WHERE user_id = auth.uid() AND active FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Geen actieve medewerker'; END IF;
  PERFORM 1 FROM public.tk_employee_crews ec JOIN public.technicians t ON t.id = ec.technician_id
    WHERE ec.employee_id = v_emp.id AND ec.technician_id = p_technician_id AND NOT t.external_planning
    FOR SHARE OF ec, t;
  IF NOT FOUND THEN RAISE EXCEPTION 'Je hebt geen toegang tot deze ploeg' USING ERRCODE = '42501'; END IF;
  IF v_emp.current_technician_id = p_technician_id THEN RETURN false; END IF;
  v_now := clock_timestamp();
  UPDATE public.tk_employee_crew_assignments SET ended_at = v_now WHERE employee_id = v_emp.id AND ended_at IS NULL;
  INSERT INTO public.tk_employee_crew_assignments (employee_id, technician_id, started_at, assigned_by)
    VALUES (v_emp.id, p_technician_id, v_now, auth.uid());
  UPDATE public.tk_employees SET current_technician_id = p_technician_id WHERE id = v_emp.id;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.tk_my_switch_crew(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_my_switch_crew(uuid) TO authenticated, service_role;

CREATE FUNCTION public.tk_guard_open_entry() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.employee_id = OLD.employee_id
    AND NEW.clock_in = OLD.clock_in AND NEW.clock_out IS NOT DISTINCT FROM OLD.clock_out THEN RETURN NEW; END IF;
  PERFORM 1 FROM public.tk_employees WHERE id = NEW.employee_id FOR UPDATE;
  IF NEW.clock_out IS NULL AND EXISTS (
    SELECT 1 FROM public.tk_time_entries t WHERE t.employee_id = NEW.employee_id AND t.clock_out IS NULL AND t.id <> NEW.id
  ) THEN RAISE EXCEPTION 'TK_ALREADY_IN'; END IF;
  IF NEW.clock_out IS NOT NULL AND NEW.clock_out < NEW.clock_in THEN RAISE EXCEPTION 'TK_INVALID_TIME'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.tk_guard_open_entry() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER tk_guard_open_entry BEFORE INSERT OR UPDATE ON public.tk_time_entries
  FOR EACH ROW EXECUTE FUNCTION public.tk_guard_open_entry();

CREATE FUNCTION public.tk_guard_employee_work_order() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_crew uuid;
  v_payment boolean;
  v_allowed text[] := ARRAY[
    'status', 'work_notes', 'warranty', 'no_intervention', 'no_answer_at',
    'signature', 'signed_name', 'signed_at', 'paid_amount', 'paid_method', 'paid_at'
  ];
BEGIN
  -- Automatische gevolgen van een andere handeling (bv. werkbonnummer bij de eerste tijdregistratie) zijn geen invoer van de medewerker.
  IF pg_trigger_depth() > 1 THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF v_uid IS NOT NULL AND NOT public.has_role(v_uid, 'admin')
     AND EXISTS (SELECT 1 FROM public.tk_employees e WHERE e.user_id = v_uid)
     AND NOT EXISTS (SELECT 1 FROM public.technicians t WHERE t.user_id = v_uid) THEN
    IF TG_OP <> 'UPDATE' THEN
      RAISE EXCEPTION 'Alleen de beheerder kan taken aanmaken of verwijderen' USING ERRCODE = '42501';
    END IF;
    v_crew := public.my_technician_id();
    IF public.tk_my_employee_id() IS NULL OR v_crew IS NULL OR OLD.technician_id IS DISTINCT FROM v_crew THEN
      RAISE EXCEPTION 'Geen actieve goedgekeurde ploeg voor deze taak' USING ERRCODE = '42501';
    END IF;
    IF (to_jsonb(NEW) - v_allowed) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed) THEN
      RAISE EXCEPTION 'Medewerkers kunnen alleen de uitvoering van een taak bijwerken' USING ERRCODE = '42501';
    END IF;
    IF OLD.status = 'afgetekend' THEN
      IF NOT public.my_crew_sees_signed() OR OLD.paid_at IS NOT NULL
        OR EXISTS (SELECT 1 FROM public.invoices i WHERE i.work_order_id = OLD.id)
        OR NEW.status <> 'toegewezen' OR NEW.signature IS NOT NULL OR NEW.signed_name IS NOT NULL OR NEW.signed_at IS NOT NULL
        OR (to_jsonb(NEW) - ARRAY['status','signature','signed_name','signed_at'])
           IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','signature','signed_name','signed_at']) THEN
        RAISE EXCEPTION 'Afgetekende werkbon kan niet worden gewijzigd' USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.status IS DISTINCT FROM OLD.status AND NEW.status NOT IN ('bezig', 'afgetekend') THEN
      RAISE EXCEPTION 'Ongeldige uitvoeringsstatus' USING ERRCODE = '42501';
    END IF;
    SELECT can_payment INTO v_payment FROM public.technicians WHERE id = v_crew;
    IF (NEW.paid_amount IS DISTINCT FROM OLD.paid_amount OR NEW.paid_method IS DISTINCT FROM OLD.paid_method OR NEW.paid_at IS DISTINCT FROM OLD.paid_at)
      AND NOT coalesce(v_payment, false) THEN
      RAISE EXCEPTION 'Deze ploeg mag niet afrekenen' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.tk_guard_employee_work_order() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER a0_employee_execution_only BEFORE INSERT OR UPDATE OR DELETE ON public.work_orders
  FOR EACH ROW EXECUTE FUNCTION public.tk_guard_employee_work_order();

CREATE FUNCTION public.tk_my_execute_work_order(p_work_order_id uuid, p_patch jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_old public.work_orders%ROWTYPE; v_next public.work_orders%ROWTYPE;
  v_allowed text[] := ARRAY['status','work_notes','warranty','no_intervention','no_answer_at','signature','signed_name','signed_at','paid_amount','paid_method','paid_at'];
BEGIN
  IF public.tk_my_employee_id() IS NULL THEN RAISE EXCEPTION 'Geen actieve medewerker' USING ERRCODE='42501'; END IF;
  IF p_patch IS NULL OR jsonb_typeof(p_patch)<>'object' OR EXISTS (
    SELECT 1 FROM jsonb_object_keys(p_patch) k WHERE NOT k=ANY(v_allowed)
  ) THEN RAISE EXCEPTION 'Alleen uitvoeringsvelden toegestaan' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_old FROM public.work_orders WHERE id=p_work_order_id AND technician_id=public.my_technician_id() FOR UPDATE;
  IF NOT FOUND OR v_old.status='afgetekend' OR v_old.not_needed OR v_old.status='offerte' THEN
    RAISE EXCEPTION 'Geen uitvoerbare taak voor deze ploeg' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_next FROM jsonb_populate_record(v_old,p_patch);
  UPDATE public.work_orders SET status=v_next.status,work_notes=v_next.work_notes,warranty=v_next.warranty,
    no_intervention=v_next.no_intervention,no_answer_at=v_next.no_answer_at,
    signature=v_next.signature,signed_name=v_next.signed_name,signed_at=v_next.signed_at,
    paid_amount=v_next.paid_amount,paid_method=v_next.paid_method,paid_at=v_next.paid_at
  WHERE id=v_old.id;
END $$;
REVOKE ALL ON FUNCTION public.tk_my_execute_work_order(uuid,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.tk_my_execute_work_order(uuid,jsonb) TO authenticated,service_role;

-- Eén app voor alle bedrijven: de twee nieuwe tabellen volgen dezelfde afscherming als de andere medewerkerstabellen.
ALTER TABLE public.tk_employee_document_shares ADD COLUMN tenant_id uuid REFERENCES public.tenants(id);
ALTER TABLE public.tk_employee_contract_shares ADD COLUMN tenant_id uuid REFERENCES public.tenants(id);
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.tk_employee_document_shares FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id();
CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.tk_employee_contract_shares FOR EACH ROW EXECUTE FUNCTION public.set_tenant_id();
CREATE FUNCTION public.tg_same_tenant_tk_employee_document_shares() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid;
BEGIN
  IF NEW.tenant_id IS NULL THEN RAISE EXCEPTION 'Bedrijf onbekend' USING ERRCODE = '42501'; END IF;
  IF TG_OP = 'UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN RAISE EXCEPTION 'Gegevens kunnen niet naar een ander bedrijf verhuizen' USING ERRCODE = '42501'; END IF;
  SELECT x.tenant_id INTO t FROM public.tk_employee_documents x WHERE x.id = NEW.document_id;
  IF FOUND AND t IS DISTINCT FROM NEW.tenant_id THEN RAISE EXCEPTION 'Verwijzing naar gegevens van een ander bedrijf geweigerd' USING ERRCODE = '42501'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.tg_same_tenant_tk_employee_document_shares() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON public.tk_employee_document_shares FOR EACH ROW EXECUTE FUNCTION public.tg_same_tenant_tk_employee_document_shares();
CREATE FUNCTION public.tg_same_tenant_tk_employee_contract_shares() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid;
BEGIN
  IF NEW.tenant_id IS NULL THEN RAISE EXCEPTION 'Bedrijf onbekend' USING ERRCODE = '42501'; END IF;
  IF TG_OP = 'UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN RAISE EXCEPTION 'Gegevens kunnen niet naar een ander bedrijf verhuizen' USING ERRCODE = '42501'; END IF;
  SELECT x.tenant_id INTO t FROM public.tk_employment_contracts x WHERE x.id = NEW.contract_id;
  IF FOUND AND t IS DISTINCT FROM NEW.tenant_id THEN RAISE EXCEPTION 'Verwijzing naar gegevens van een ander bedrijf geweigerd' USING ERRCODE = '42501'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.tg_same_tenant_tk_employee_contract_shares() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON public.tk_employee_contract_shares FOR EACH ROW EXECUTE FUNCTION public.tg_same_tenant_tk_employee_contract_shares();
CREATE POLICY tenant_isolation ON public.tk_employee_document_shares AS RESTRICTIVE FOR ALL TO authenticated
  USING (tenant_id = (SELECT public.current_tenant_id())) WITH CHECK (tenant_id = (SELECT public.current_tenant_id()));
CREATE POLICY home_only ON public.tk_employee_document_shares AS RESTRICTIVE FOR ALL TO authenticated
  USING (tenant_id = (SELECT public.home_tenant_id())) WITH CHECK (tenant_id = (SELECT public.home_tenant_id()));
CREATE POLICY tenant_isolation ON public.tk_employee_contract_shares AS RESTRICTIVE FOR ALL TO authenticated
  USING (tenant_id = (SELECT public.current_tenant_id())) WITH CHECK (tenant_id = (SELECT public.current_tenant_id()));
CREATE POLICY home_only ON public.tk_employee_contract_shares AS RESTRICTIVE FOR ALL TO authenticated
  USING (tenant_id = (SELECT public.home_tenant_id())) WITH CHECK (tenant_id = (SELECT public.home_tenant_id()));

-- Voorlopig rechtstreeks in een ploeg: wie een eigen login en precies één goedgekeurde ploeg heeft, staat meteen in die ploeg.
UPDATE public.tk_employees e SET current_technician_id = (SELECT c.technician_id FROM public.tk_employee_crews c WHERE c.employee_id = e.id)
WHERE e.user_id IS NOT NULL AND e.active AND e.current_technician_id IS NULL
  AND (SELECT count(*) FROM public.tk_employee_crews c WHERE c.employee_id = e.id) = 1;