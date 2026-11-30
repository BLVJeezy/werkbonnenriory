-- Medewerkersportaal "Mijn werk" — NOG NIET TOEGEPAST.
-- Dit bestand staat bewust buiten drizzle/migrations en het journaal: het wordt pas bij de
-- release, ongewijzigd, als één migratie toegepast. Alles is additief; bestaande tabellen,
-- kolommen, policies en functies blijven ongewijzigd.

-- 1. Delen van een bestaand personeelsdocument met de medewerker zelf (standaard: niet gedeeld).
--    Aparte tabel i.p.v. een kolom: tk_import_snapshot vergelijkt tk_employee_documents rij per rij
--    met de oude tikklok, een extra kolom zou die controle laten afwijken.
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

-- 2. De actieve medewerker achter de ingelogde gebruiker. Nooit een ID uit de aanvraag.
CREATE FUNCTION public.tk_my_employee_id() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id FROM public.tk_employees WHERE user_id = auth.uid() AND active = true LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.tk_my_employee_id() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_my_employee_id() TO service_role;

-- 3. Atomair in- en uittikken, gedeeld door de PIN-tikklok en de persoonlijke login.
--    De medewerkerrij wordt vergrendeld: twee gelijktijdige aanvragen kunnen nooit
--    twee open registraties of een dubbele uittik opleveren.
CREATE FUNCTION public.tk_clock_employee(p_employee_id uuid, p_action text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_emp public.tk_employees%ROWTYPE;
  v_open public.tk_time_entries%ROWTYPE;
  v_has_open boolean;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('in', 'out') THEN RAISE EXCEPTION 'TK_INVALID_ACTION'; END IF;
  SELECT * INTO v_emp FROM public.tk_employees WHERE id = p_employee_id FOR UPDATE;
  IF NOT FOUND OR NOT v_emp.active THEN RAISE EXCEPTION 'TK_NOT_ACTIVE'; END IF;
  SELECT * INTO v_open FROM public.tk_time_entries
    WHERE employee_id = v_emp.id AND clock_out IS NULL ORDER BY clock_in DESC LIMIT 1;
  v_has_open := FOUND;
  IF p_action = 'in' THEN
    IF v_has_open THEN RAISE EXCEPTION 'TK_ALREADY_IN'; END IF;
    INSERT INTO public.tk_time_entries (employee_id, clock_in) VALUES (v_emp.id, v_now) RETURNING * INTO v_open;
    -- Ploegtracking: zonder lopende toewijzing start er één voor de actieve ploeg.
    IF v_emp.current_technician_id IS NOT NULL AND NOT EXISTS (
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

-- 4. Eigen gegevens lezen: alleen via deze functies, er komt geen bredere RLS op de HR-tabellen.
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
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id, t.clock_in, t.clock_out FROM public.tk_time_entries t
  WHERE t.employee_id = public.tk_my_employee_id() AND t.clock_in >= p_from AND t.clock_in < p_to
  ORDER BY t.clock_in DESC LIMIT 2000
$$;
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

-- Pad van één eigen, gedeeld document; een vreemd of niet-gedeeld ID geeft niets terug.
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

-- Contracten die de beheerder naar de medewerker stuurde (ter ondertekening of getekend);
-- concepten en gearchiveerde contracten blijven intern.
CREATE FUNCTION public.tk_my_contracts()
RETURNS TABLE (id uuid, contract_type text, status text, job_title text, starts_on date, ends_on date, body text,
               employer_signed_name text, employer_signed_at timestamptz, employee_signed_name text, employee_signed_at timestamptz, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id, c.contract_type, c.status, c.job_title, c.starts_on, c.ends_on, c.body,
         c.employer_signed_name, c.employer_signed_at, c.employee_signed_name, c.employee_signed_at, c.created_at
  FROM public.tk_employment_contracts c
  WHERE c.employee_id = public.tk_my_employee_id() AND c.status IN ('awaiting_signature', 'signed')
  ORDER BY c.created_at DESC
$$;
REVOKE ALL ON FUNCTION public.tk_my_contracts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_my_contracts() TO authenticated, service_role;

-- 5. Opslag: de private bucket blijft privé; een medewerker mag alleen het bestand van een
--    eigen, gedeeld document lezen. Ook de ondertekende downloadlink wordt hierdoor bewaakt.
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

-- 6. Marketingtoegang van een medewerker vervalt zodra hij inactief wordt, zijn login
--    ontkoppeld wordt of de medewerker verwijderd wordt. Losse marketinglogins hebben geen
--    medewerker en blijven ongemoeid.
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

-- 7. Taken: een persoonlijke medewerkerlogin voert alleen uit. Aanmaken en verwijderen bleef al
--    voorbehouden aan de beheerder (geen policy); deze trigger beperkt bijwerken tot de
--    uitvoeringsvelden. Beheerder, ploeglogins en servertaken behouden hun bestaande gedrag.
--    De naam begint met a0 zodat hij vóór de andere BEFORE-triggers loopt en alleen de
--    wijziging van de medewerker zelf beoordeelt.
CREATE FUNCTION public.tk_guard_employee_work_order() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_allowed text[] := ARRAY[
    'status', 'work_notes', 'warranty', 'no_intervention', 'no_answer_at',
    'signature', 'signed_name', 'signed_at',
    'paid_amount', 'paid_method', 'paid_at',
    'distance_km', 'branch_id',
    'number', 'reopened_at', 'signing_code'
  ];
BEGIN
  IF v_uid IS NOT NULL AND NOT public.has_role(v_uid, 'admin')
     AND EXISTS (SELECT 1 FROM public.tk_employees e WHERE e.user_id = v_uid) THEN
    IF TG_OP <> 'UPDATE' THEN
      RAISE EXCEPTION 'Alleen de beheerder kan taken aanmaken of verwijderen' USING ERRCODE = '42501';
    END IF;
    IF public.tk_my_employee_id() IS NULL THEN
      RAISE EXCEPTION 'Deze medewerker is niet actief' USING ERRCODE = '42501';
    END IF;
    IF (to_jsonb(NEW) - v_allowed) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed) THEN
      RAISE EXCEPTION 'Medewerkers kunnen alleen de uitvoering van een taak bijwerken' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.tk_guard_employee_work_order() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER a0_employee_execution_only BEFORE INSERT OR UPDATE OR DELETE ON public.work_orders
  FOR EACH ROW EXECUTE FUNCTION public.tk_guard_employee_work_order();
