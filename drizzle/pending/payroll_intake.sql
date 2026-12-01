-- NIET TOEGEPAST. Loonbetalingen: opdrachtenlijsten, SEPA-bestand per lijst en persoonlijke
-- loonbrieven. Toe te passen ná employee_portal.sql (gebruikt tk_my_employee_id), pas na
-- uitdrukkelijke vrijgave en samen met de private opslagbucket 'payroll-private' (die wordt
-- met het opslaghulpmiddel aangemaakt, niet met SQL).
--
-- Uitgangspunten:
--  * Alleen de beheerder leest deze tabellen. Schrijven gebeurt uitsluitend via de functies
--    hieronder, die bij elke aanroep opnieuw de beheerder controleren.
--  * Bedragen zijn hele eurocenten (bigint). Een aangemaakt of gedownload bestand is nooit
--    een betaling: niets hier raakt bank, boekhouding of betaalstatus.
--  * Een medewerker ziet alleen eigen, gepubliceerde loonbrieven; de identiteit komt uit de
--    sessie. Rijksregisternummers worden nergens bewaard.
--  * Inname uit de mailbox en de planner staan standaard UIT.

CREATE FUNCTION public.payroll_is_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT auth.uid() IS NOT NULL AND public.has_role(auth.uid(), 'admin')
$$;
REVOKE ALL ON FUNCTION public.payroll_is_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_is_admin() TO authenticated, service_role;

-- Beheerder, of de servertaak van de mailinname (geen gebruiker, databaserol service_role).
CREATE FUNCTION public.payroll_can_ingest() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.payroll_is_admin() OR (auth.uid() IS NULL AND current_setting('role', true) = 'service_role')
$$;
REVOKE ALL ON FUNCTION public.payroll_can_ingest() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_can_ingest() TO authenticated, service_role;

-- 1. Instellingen (één rij). Alles staat uit tot de eigenaar het aanzet.
CREATE TABLE public.payroll_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  intake_enabled boolean NOT NULL DEFAULT false,
  scheduler_enabled boolean NOT NULL DEFAULT false,
  mailbox text NOT NULL DEFAULT 'info@riory.be',
  approved_senders text[] NOT NULL DEFAULT '{}',
  subject_family text NOT NULL DEFAULT 'Loondocumenten',
  customer_reference text NOT NULL DEFAULT '',
  employer_no text NOT NULL DEFAULT '',
  payer_name text NOT NULL DEFAULT '',
  payer_iban text NOT NULL DEFAULT '',
  payer_bic text,
  payer_confirmed_at timestamptz,
  payer_confirmed_by uuid,
  last_run_at timestamptz,
  last_run_state text,
  checkpoint timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
GRANT SELECT ON public.payroll_settings TO authenticated;
GRANT ALL ON public.payroll_settings TO service_role;
ALTER TABLE public.payroll_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY payroll_admin_read ON public.payroll_settings FOR SELECT TO authenticated USING (public.payroll_is_admin());
INSERT INTO public.payroll_settings (id) VALUES (true);

-- 2. Elk ontvangen bestand, één keer per inhoud.
CREATE TABLE public.payroll_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('order_list', 'payslip')),
  source text NOT NULL CHECK (source IN ('mail', 'manual')),
  message_id text,
  attachment_id text,
  file_name text NOT NULL,
  sha256 text NOT NULL UNIQUE CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_path text NOT NULL UNIQUE,
  file_size bigint NOT NULL CHECK (file_size > 0),
  page_count integer NOT NULL DEFAULT 0,
  trusted boolean NOT NULL DEFAULT false,
  status text NOT NULL CHECK (status IN ('processed', 'duplicate', 'quarantined')),
  reason text,
  received_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (message_id, attachment_id)
);
GRANT SELECT ON public.payroll_documents TO authenticated;
GRANT ALL ON public.payroll_documents TO service_role;
ALTER TABLE public.payroll_documents ENABLE ROW LEVEL SECURITY;
CREATE POLICY payroll_admin_read ON public.payroll_documents FOR SELECT TO authenticated USING (public.payroll_is_admin());

-- 3. Opdrachtenlijsten, per uitbetaling en versie. Oudere versies blijven zichtbaar.
CREATE TABLE public.payroll_order_lists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES public.payroll_documents(id),
  run_id text,
  employer text,
  version integer NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 99),
  is_current boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'review' CHECK (status IN ('review', 'ready', 'superseded')),
  period_month date CHECK (period_month IS NULL OR extract(day FROM period_month) = 1),
  payroll_kind text NOT NULL DEFAULT 'loon' CHECK (payroll_kind IN ('loon', 'voorschot', 'eindejaarspremie', 'vakantiegeld', 'andere')),
  expected_count integer,
  expected_total_cents bigint,
  parsed_count integer NOT NULL,
  parsed_total_cents bigint NOT NULL,
  payer_iban text,
  payer_bic text,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  issues jsonb NOT NULL DEFAULT '[]'::jsonb,
  acknowledged text[] NOT NULL DEFAULT '{}',
  reviewed_by uuid,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, version),
  UNIQUE (run_id, fingerprint)
);
CREATE UNIQUE INDEX payroll_one_current_list ON public.payroll_order_lists (run_id) WHERE is_current AND run_id IS NOT NULL;
GRANT SELECT ON public.payroll_order_lists TO authenticated;
GRANT ALL ON public.payroll_order_lists TO service_role;
ALTER TABLE public.payroll_order_lists ENABLE ROW LEVEL SECURITY;
CREATE POLICY payroll_admin_read ON public.payroll_order_lists FOR SELECT TO authenticated USING (public.payroll_is_admin());

CREATE TABLE public.payroll_order_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  list_id uuid NOT NULL REFERENCES public.payroll_order_lists(id),
  seq integer NOT NULL CHECK (seq > 0),
  source_ref text NOT NULL,
  beneficiary_name text NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  remittance_source text NOT NULL DEFAULT '',
  iban text NOT NULL,
  iban_valid boolean NOT NULL,
  bic text,
  street text NOT NULL DEFAULT '',
  city text NOT NULL DEFAULT '',
  classification text NOT NULL DEFAULT 'unclassified' CHECK (classification IN ('unclassified', 'salary', 'director_fee', 'other')),
  classified_by uuid,
  classified_at timestamptz,
  UNIQUE (list_id, seq)
);
GRANT SELECT ON public.payroll_order_rows TO authenticated;
GRANT ALL ON public.payroll_order_rows TO service_role;
ALTER TABLE public.payroll_order_rows ENABLE ROW LEVEL SECURITY;
CREATE POLICY payroll_admin_read ON public.payroll_order_rows FOR SELECT TO authenticated USING (public.payroll_is_admin());

-- 4. Aangemaakte SEPA-bestanden. Eén bestand per lijst en per nagekeken uitvoering
--    (datum + rekening). Het bestand zelf wordt bewaard zodat een tweede download exact
--    hetzelfde bestand geeft.
CREATE TABLE public.payroll_sepa_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  list_id uuid NOT NULL REFERENCES public.payroll_order_lists(id),
  config_key text NOT NULL,
  execution_date date NOT NULL,
  payer_name text NOT NULL,
  payer_iban text NOT NULL,
  payer_bic text,
  tx_count integer NOT NULL CHECK (tx_count > 0),
  total_cents bigint NOT NULL CHECK (total_cents > 0),
  message_id text NOT NULL,
  xml text NOT NULL,
  xml_sha256 text NOT NULL CHECK (xml_sha256 ~ '^[0-9a-f]{64}$'),
  downloads integer NOT NULL DEFAULT 1,
  exception_reason text,
  submitted_at timestamptz,
  submitted_by uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (list_id, config_key)
);
GRANT SELECT ON public.payroll_sepa_files TO authenticated;
GRANT ALL ON public.payroll_sepa_files TO service_role;
ALTER TABLE public.payroll_sepa_files ENABLE ROW LEVEL SECURITY;
CREATE POLICY payroll_admin_read ON public.payroll_sepa_files FOR SELECT TO authenticated USING (public.payroll_is_admin());

-- 5. Wie deed wat. Alleen toevoegen; geen namen, rekeningen of bedragen in de detailtekst.
CREATE TABLE public.payroll_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  actor uuid,
  action text NOT NULL,
  list_id uuid,
  file_id uuid,
  payslip_id uuid,
  detail text
);
GRANT SELECT ON public.payroll_audit TO authenticated;
GRANT ALL ON public.payroll_audit TO service_role;
ALTER TABLE public.payroll_audit ENABLE ROW LEVEL SECURITY;
CREATE POLICY payroll_admin_read ON public.payroll_audit FOR SELECT TO authenticated USING (public.payroll_is_admin());

-- 6. Koppeling werkgevers- + werknemersnummer van het sociaal secretariaat → medewerker.
--    Alleen door de beheerder bevestigd; nooit afgeleid uit een naam of mailadres.
CREATE TABLE public.payroll_worker_crosswalk (
  employer_no text NOT NULL,
  worker_no text NOT NULL,
  employee_id uuid NOT NULL REFERENCES public.tk_employees(id) ON DELETE CASCADE,
  confirmed_by uuid NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (employer_no, worker_no),
  UNIQUE (employer_no, employee_id)
);
GRANT SELECT ON public.payroll_worker_crosswalk TO authenticated;
GRANT ALL ON public.payroll_worker_crosswalk TO service_role;
ALTER TABLE public.payroll_worker_crosswalk ENABLE ROW LEVEL SECURITY;
CREATE POLICY payroll_admin_read ON public.payroll_worker_crosswalk FOR SELECT TO authenticated USING (public.payroll_is_admin());

-- 7. Loonbrieven: één persoonlijk bestand per medewerker, periode en versie.
CREATE TABLE public.payroll_payslips (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES public.payroll_documents(id),
  employer_no text NOT NULL,
  worker_no text NOT NULL,
  employee_id uuid REFERENCES public.tk_employees(id) ON DELETE SET NULL,
  period_from date NOT NULL,
  period_to date NOT NULL CHECK (period_to >= period_from),
  version integer NOT NULL DEFAULT 1,
  is_current boolean NOT NULL DEFAULT false,
  status text NOT NULL CHECK (status IN ('published', 'review', 'superseded', 'revoked')),
  reason text,
  storage_path text NOT NULL UNIQUE,
  file_size bigint NOT NULL CHECK (file_size > 0),
  page_count integer NOT NULL CHECK (page_count > 0),
  sha256 text NOT NULL UNIQUE CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('published', 'superseded') OR employee_id IS NOT NULL)
);
CREATE UNIQUE INDEX payroll_one_current_payslip ON public.payroll_payslips (employee_id, period_from, period_to) WHERE is_current;
GRANT SELECT ON public.payroll_payslips TO authenticated;
GRANT ALL ON public.payroll_payslips TO service_role;
ALTER TABLE public.payroll_payslips ENABLE ROW LEVEL SECURITY;
CREATE POLICY payroll_admin_read ON public.payroll_payslips FOR SELECT TO authenticated USING (public.payroll_is_admin());

-- ---------------------------------------------------------------------------
-- Functies
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.payroll_save_settings(p jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_enabled boolean; v_senders text[]; v_reference text; v_iban text; v_old public.payroll_settings;
BEGIN
  IF NOT public.payroll_is_admin() THEN RAISE EXCEPTION 'PAY_FORBIDDEN'; END IF;
  SELECT * INTO v_old FROM public.payroll_settings WHERE id FOR UPDATE;
  v_enabled := COALESCE((p ->> 'intake_enabled')::boolean, v_old.intake_enabled);
  v_senders := CASE WHEN p ? 'approved_senders' THEN ARRAY(SELECT lower(trim(x)) FROM jsonb_array_elements_text(p -> 'approved_senders') x WHERE trim(x) <> '') ELSE v_old.approved_senders END;
  v_reference := COALESCE(trim(p ->> 'customer_reference'), v_old.customer_reference);
  IF EXISTS (SELECT 1 FROM unnest(v_senders) s WHERE s !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') THEN RAISE EXCEPTION 'PAY_SENDER_INVALID'; END IF;
  IF v_enabled AND (cardinality(v_senders) = 0 OR v_reference = '') THEN RAISE EXCEPTION 'PAY_INTAKE_NOT_CONFIGURED'; END IF;
  v_iban := upper(regexp_replace(COALESCE(p ->> 'payer_iban', v_old.payer_iban), '\s', '', 'g'));
  UPDATE public.payroll_settings SET
    intake_enabled = v_enabled, approved_senders = v_senders, customer_reference = v_reference,
    employer_no = COALESCE(trim(p ->> 'employer_no'), employer_no),
    payer_name = COALESCE(trim(p ->> 'payer_name'), payer_name),
    payer_iban = v_iban,
    payer_bic = CASE WHEN p ? 'payer_bic' THEN nullif(upper(trim(p ->> 'payer_bic')), '') ELSE payer_bic END,
    payer_confirmed_at = CASE WHEN v_iban <> '' AND COALESCE((p ->> 'payer_confirmed')::boolean, false) THEN now()
                              WHEN v_iban IS DISTINCT FROM v_old.payer_iban THEN NULL ELSE payer_confirmed_at END,
    payer_confirmed_by = CASE WHEN v_iban <> '' AND COALESCE((p ->> 'payer_confirmed')::boolean, false) THEN auth.uid()
                              WHEN v_iban IS DISTINCT FROM v_old.payer_iban THEN NULL ELSE payer_confirmed_by END,
    updated_at = now(), updated_by = auth.uid()
  WHERE id;
  INSERT INTO public.payroll_audit (actor, action, detail) VALUES (auth.uid(), 'settings_saved',
    CASE WHEN v_enabled IS DISTINCT FROM v_old.intake_enabled THEN CASE WHEN v_enabled THEN 'inname aangezet' ELSE 'inname uitgezet' END END);
END $$;
REVOKE ALL ON FUNCTION public.payroll_save_settings(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_save_settings(jsonb) TO authenticated, service_role;

-- Opdrachtenlijst opnemen. Idempotent: hetzelfde bestand of dezelfde opdrachten in een ander
-- bestand geven geen tweede lijst; gewijzigde opdrachten voor dezelfde uitbetaling geven een
-- nieuwe versie en maken de vorige ongeschikt.
CREATE FUNCTION public.payroll_ingest_order_list(p_doc jsonb, p_list jsonb, p_rows jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_doc uuid; v_list uuid; v_existing uuid; v_version integer; v_run text := nullif(trim(p_list ->> 'run_id'), '');
        v_issues jsonb := COALESCE(p_list -> 'issues', '[]'::jsonb); v_sha text := p_doc ->> 'sha256';
BEGIN
  IF NOT public.payroll_can_ingest() THEN RAISE EXCEPTION 'PAY_FORBIDDEN'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('payroll:' || COALESCE(v_run, v_sha)));
  PERFORM pg_advisory_xact_lock(hashtext('payroll-doc:' || v_sha));
  SELECT d.id INTO v_existing FROM public.payroll_documents d WHERE d.sha256 = v_sha;
  IF v_existing IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'duplicate_file', 'list_id', (SELECT l.id FROM public.payroll_order_lists l WHERE l.document_id = v_existing));
  END IF;
  SELECT l.id INTO v_list FROM public.payroll_order_lists l WHERE l.run_id = v_run AND l.fingerprint = p_list ->> 'fingerprint';
  INSERT INTO public.payroll_documents (kind, source, message_id, attachment_id, file_name, sha256, storage_path, file_size, page_count, trusted, status, reason, received_at, created_by)
    VALUES ('order_list', p_doc ->> 'source', p_doc ->> 'message_id', p_doc ->> 'attachment_id', p_doc ->> 'file_name', v_sha, p_doc ->> 'storage_path',
            (p_doc ->> 'file_size')::bigint, COALESCE((p_doc ->> 'page_count')::integer, 0), COALESCE((p_doc ->> 'trusted')::boolean, false),
            CASE WHEN v_list IS NOT NULL THEN 'duplicate' ELSE 'processed' END, CASE WHEN v_list IS NOT NULL THEN 'same_instructions' END,
            (p_doc ->> 'received_at')::timestamptz, auth.uid())
    RETURNING id INTO v_doc;
  IF v_list IS NOT NULL THEN
    INSERT INTO public.payroll_audit (actor, action, list_id, detail) VALUES (auth.uid(), 'duplicate_content', v_list, 'zelfde opdrachten in een ander bestand');
    RETURN jsonb_build_object('status', 'duplicate_content', 'list_id', v_list);
  END IF;
  SELECT COALESCE(max(l.version), 0) + 1 INTO v_version FROM public.payroll_order_lists l WHERE l.run_id = v_run;
  IF v_version > 1 THEN
    UPDATE public.payroll_order_lists SET is_current = false, status = 'superseded' WHERE run_id = v_run AND is_current;
    v_issues := v_issues || jsonb_build_array(jsonb_build_object('code', 'correction'));
  END IF;
  INSERT INTO public.payroll_order_lists (document_id, run_id, employer, version, expected_count, expected_total_cents, parsed_count, parsed_total_cents, payer_iban, payer_bic, fingerprint, issues)
    VALUES (v_doc, v_run, p_list ->> 'employer', v_version, (p_list ->> 'expected_count')::integer, (p_list ->> 'expected_total_cents')::bigint,
            jsonb_array_length(p_rows), COALESCE((SELECT sum((r ->> 'amount_cents')::bigint) FROM jsonb_array_elements(p_rows) r), 0),
            p_list ->> 'payer_iban', p_list ->> 'payer_bic', p_list ->> 'fingerprint', v_issues)
    RETURNING id INTO v_list;
  INSERT INTO public.payroll_order_rows (list_id, seq, source_ref, beneficiary_name, amount_cents, remittance_source, iban, iban_valid, bic, street, city)
    SELECT v_list, (r ->> 'seq')::integer, r ->> 'source_ref', r ->> 'name', (r ->> 'amount_cents')::bigint, COALESCE(r ->> 'remittance', ''),
           r ->> 'iban', (r ->> 'iban_valid')::boolean, nullif(r ->> 'bic', ''), COALESCE(r ->> 'street', ''), COALESCE(r ->> 'city', '')
    FROM jsonb_array_elements(p_rows) r;
  INSERT INTO public.payroll_audit (actor, action, list_id, detail) VALUES (auth.uid(), 'list_imported', v_list, 'versie ' || v_version);
  RETURN jsonb_build_object('status', 'created', 'list_id', v_list, 'version', v_version);
END $$;
REVOKE ALL ON FUNCTION public.payroll_ingest_order_list(jsonb, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_ingest_order_list(jsonb, jsonb, jsonb) TO authenticated, service_role;

-- Een bestand dat niet verwerkt mag worden (bestuurdersvergoeding, onleesbaar, gemengd…).
CREATE FUNCTION public.payroll_quarantine_document(p_doc jsonb, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_doc uuid;
BEGIN
  IF NOT public.payroll_can_ingest() THEN RAISE EXCEPTION 'PAY_FORBIDDEN'; END IF;
  INSERT INTO public.payroll_documents (kind, source, message_id, attachment_id, file_name, sha256, storage_path, file_size, page_count, trusted, status, reason, received_at, created_by)
    VALUES (p_doc ->> 'kind', p_doc ->> 'source', p_doc ->> 'message_id', p_doc ->> 'attachment_id', p_doc ->> 'file_name', p_doc ->> 'sha256', p_doc ->> 'storage_path',
            (p_doc ->> 'file_size')::bigint, COALESCE((p_doc ->> 'page_count')::integer, 0), COALESCE((p_doc ->> 'trusted')::boolean, false), 'quarantined', p_reason,
            (p_doc ->> 'received_at')::timestamptz, auth.uid())
    ON CONFLICT (sha256) DO NOTHING RETURNING id INTO v_doc;
  IF v_doc IS NULL THEN RETURN jsonb_build_object('status', 'duplicate_file'); END IF;
  INSERT INTO public.payroll_audit (actor, action, detail) VALUES (auth.uid(), 'document_quarantined', p_reason);
  RETURN jsonb_build_object('status', 'quarantined', 'document_id', v_doc);
END $$;
REVOKE ALL ON FUNCTION public.payroll_quarantine_document(jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_quarantine_document(jsonb, text) TO authenticated, service_role;

-- Niets mag nog wijzigen aan een lijst waarvoor al een bestand bestaat.
CREATE FUNCTION public.payroll_list_frozen(p_list_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.payroll_sepa_files f WHERE f.list_id = p_list_id)
$$;
REVOKE ALL ON FUNCTION public.payroll_list_frozen(uuid) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.payroll_classify_rows(p_list_id uuid, p_row_ids uuid[], p_classification text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_list public.payroll_order_lists; v_n integer;
BEGIN
  IF NOT public.payroll_is_admin() THEN RAISE EXCEPTION 'PAY_FORBIDDEN'; END IF;
  IF p_classification NOT IN ('salary', 'director_fee', 'other', 'unclassified') THEN RAISE EXCEPTION 'PAY_CLASSIFICATION_INVALID'; END IF;
  SELECT * INTO v_list FROM public.payroll_order_lists WHERE id = p_list_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PAY_NOT_FOUND'; END IF;
  IF NOT v_list.is_current OR v_list.status = 'superseded' THEN RAISE EXCEPTION 'PAY_SUPERSEDED'; END IF;
  IF public.payroll_list_frozen(p_list_id) THEN RAISE EXCEPTION 'PAY_FROZEN'; END IF;
  UPDATE public.payroll_order_rows SET classification = p_classification, classified_by = auth.uid(), classified_at = now()
    WHERE list_id = p_list_id AND (p_row_ids IS NULL OR id = ANY (p_row_ids));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  -- Een wijziging na de controle vraagt een nieuwe controle.
  UPDATE public.payroll_order_lists SET status = 'review', reviewed_by = NULL, reviewed_at = NULL WHERE id = p_list_id AND status = 'ready';
  INSERT INTO public.payroll_audit (actor, action, list_id, detail) VALUES (auth.uid(), 'rows_classified', p_list_id, v_n || ' rij(en) → ' || p_classification);
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.payroll_classify_rows(uuid, uuid[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_classify_rows(uuid, uuid[], text) TO authenticated, service_role;

CREATE FUNCTION public.payroll_acknowledge_issue(p_list_id uuid, p_code text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.payroll_is_admin() THEN RAISE EXCEPTION 'PAY_FORBIDDEN'; END IF;
  IF p_code NOT IN ('duplicate_rows', 'correction') THEN RAISE EXCEPTION 'PAY_ISSUE_BLOCKS'; END IF;
  UPDATE public.payroll_order_lists SET acknowledged = array_append(acknowledged, p_code)
    WHERE id = p_list_id AND is_current AND status = 'review' AND NOT (p_code = ANY (acknowledged))
      AND issues @> jsonb_build_array(jsonb_build_object('code', p_code));
  IF NOT FOUND THEN RAISE EXCEPTION 'PAY_NOT_FOUND'; END IF;
  INSERT INTO public.payroll_audit (actor, action, list_id, detail) VALUES (auth.uid(), 'issue_acknowledged', p_list_id, p_code);
END $$;
REVOKE ALL ON FUNCTION public.payroll_acknowledge_issue(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_acknowledge_issue(uuid, text) TO authenticated, service_role;

-- Waarom een lijst (nog) geen bestand mag krijgen; leeg = in orde.
CREATE FUNCTION public.payroll_list_blockers(p_list_id uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT ARRAY(
    SELECT b FROM public.payroll_order_lists l, LATERAL (VALUES
      (CASE WHEN NOT l.is_current OR l.status = 'superseded' THEN 'superseded' END),
      (CASE WHEN l.run_id IS NULL THEN 'run_id_missing' END),
      (CASE WHEN l.expected_count IS NULL OR l.expected_total_cents IS NULL THEN 'total_or_count_missing' END),
      (CASE WHEN l.expected_count IS DISTINCT FROM l.parsed_count OR l.parsed_count IS DISTINCT FROM (SELECT count(*)::integer FROM public.payroll_order_rows r WHERE r.list_id = l.id) THEN 'count_mismatch' END),
      (CASE WHEN l.expected_total_cents IS DISTINCT FROM l.parsed_total_cents OR l.parsed_total_cents IS DISTINCT FROM (SELECT COALESCE(sum(r.amount_cents), 0) FROM public.payroll_order_rows r WHERE r.list_id = l.id) THEN 'total_mismatch' END),
      (CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(l.issues) i WHERE NOT ((i ->> 'code') IN ('duplicate_rows', 'correction') AND (i ->> 'code') = ANY (l.acknowledged))) THEN 'open_issues' END),
      (CASE WHEN EXISTS (SELECT 1 FROM public.payroll_order_rows r WHERE r.list_id = l.id AND NOT r.iban_valid) THEN 'iban_invalid' END),
      (CASE WHEN EXISTS (SELECT 1 FROM public.payroll_order_rows r WHERE r.list_id = l.id AND r.classification = 'unclassified') THEN 'unclassified_rows' END)
    ) AS t(b) WHERE l.id = p_list_id AND b IS NOT NULL)
$$;
REVOKE ALL ON FUNCTION public.payroll_list_blockers(uuid) FROM PUBLIC, anon, authenticated;

-- Uitdrukkelijke controle door de beheerder: periode, aantal en totaal worden opnieuw ingetikt.
CREATE FUNCTION public.payroll_approve_list(p_list_id uuid, p_period_month date, p_payroll_kind text, p_count integer, p_total_cents bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_list public.payroll_order_lists; v_blockers text[];
BEGIN
  IF NOT public.payroll_is_admin() THEN RAISE EXCEPTION 'PAY_FORBIDDEN'; END IF;
  SELECT * INTO v_list FROM public.payroll_order_lists WHERE id = p_list_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PAY_NOT_FOUND'; END IF;
  IF public.payroll_list_frozen(p_list_id) THEN RAISE EXCEPTION 'PAY_FROZEN'; END IF;
  v_blockers := public.payroll_list_blockers(p_list_id);
  IF cardinality(v_blockers) > 0 THEN RAISE EXCEPTION 'PAY_BLOCKED:%', array_to_string(v_blockers, ','); END IF;
  IF p_period_month IS NULL OR extract(day FROM p_period_month) <> 1 THEN RAISE EXCEPTION 'PAY_PERIOD_INVALID'; END IF;
  IF p_count IS DISTINCT FROM v_list.parsed_count OR p_total_cents IS DISTINCT FROM v_list.parsed_total_cents THEN RAISE EXCEPTION 'PAY_CONTROL_MISMATCH'; END IF;
  UPDATE public.payroll_order_lists SET status = 'ready', period_month = p_period_month, payroll_kind = p_payroll_kind, reviewed_by = auth.uid(), reviewed_at = now() WHERE id = p_list_id;
  INSERT INTO public.payroll_audit (actor, action, list_id) VALUES (auth.uid(), 'list_approved', p_list_id);
END $$;
REVOKE ALL ON FUNCTION public.payroll_approve_list(uuid, date, text, integer, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_approve_list(uuid, date, text, integer, bigint) TO authenticated, service_role;

-- Bestand vastleggen. Eén bestand per lijst en uitvoering: een tweede aanvraag (ook
-- gelijktijdig) krijgt exact het eerste bestand terug. Na 'ingediend' komt er geen nieuw
-- bestand zonder uitdrukkelijke uitzondering met reden.
CREATE FUNCTION public.payroll_register_sepa(p_list_id uuid, p_execution_date date, p_count integer, p_total_cents bigint, p_message_id text, p_xml text, p_exception_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_list public.payroll_order_lists; v_set public.payroll_settings; v_file public.payroll_sepa_files; v_key text; v_today date := (now() AT TIME ZONE 'Europe/Brussels')::date;
        v_reason text := nullif(trim(COALESCE(p_exception_reason, '')), ''); v_others integer;
BEGIN
  IF NOT public.payroll_is_admin() THEN RAISE EXCEPTION 'PAY_FORBIDDEN'; END IF;
  SELECT * INTO v_list FROM public.payroll_order_lists WHERE id = p_list_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PAY_NOT_FOUND'; END IF;
  SELECT * INTO v_set FROM public.payroll_settings WHERE id;
  IF v_set.payer_iban = '' OR v_set.payer_name = '' OR v_set.payer_confirmed_at IS NULL THEN RAISE EXCEPTION 'PAY_PAYER_NOT_CONFIRMED'; END IF;
  v_key := p_execution_date::text || '|' || v_set.payer_iban;
  SELECT * INTO v_file FROM public.payroll_sepa_files WHERE list_id = p_list_id AND config_key = v_key AND v_reason IS NULL;
  IF FOUND THEN
    UPDATE public.payroll_sepa_files SET downloads = downloads + 1 WHERE id = v_file.id;
    INSERT INTO public.payroll_audit (actor, action, list_id, file_id) VALUES (auth.uid(), 'sepa_downloaded_again', p_list_id, v_file.id);
    RETURN jsonb_build_object('created', false, 'file_id', v_file.id, 'xml', v_file.xml, 'xml_sha256', v_file.xml_sha256, 'created_at', v_file.created_at, 'submitted_at', v_file.submitted_at, 'downloads', v_file.downloads + 1);
  END IF;
  IF NOT v_list.is_current OR v_list.status <> 'ready' OR cardinality(public.payroll_list_blockers(p_list_id)) > 0 THEN RAISE EXCEPTION 'PAY_NOT_READY'; END IF;
  IF p_count IS DISTINCT FROM v_list.parsed_count OR p_total_cents IS DISTINCT FROM v_list.parsed_total_cents THEN RAISE EXCEPTION 'PAY_CONTROL_MISMATCH'; END IF;
  IF p_execution_date IS NULL OR p_execution_date < v_today OR p_execution_date > v_today + 60 THEN RAISE EXCEPTION 'PAY_DATE_INVALID'; END IF;
  IF EXISTS (SELECT 1 FROM public.payroll_sepa_files f WHERE f.list_id = p_list_id AND f.submitted_at IS NOT NULL) THEN
    IF v_reason IS NULL THEN RAISE EXCEPTION 'PAY_ALREADY_SUBMITTED'; END IF;
    v_key := v_key || '|uitzondering ' || (SELECT count(*) + 1 FROM public.payroll_sepa_files f WHERE f.list_id = p_list_id);
  ELSIF v_reason IS NOT NULL THEN RAISE EXCEPTION 'PAY_EXCEPTION_NOT_NEEDED';
  END IF;
  -- Dezelfde uitbetaling mag niet via een andere versie al ingediend zijn.
  IF v_reason IS NULL AND EXISTS (SELECT 1 FROM public.payroll_sepa_files f JOIN public.payroll_order_lists o ON o.id = f.list_id
                                  WHERE o.run_id = v_list.run_id AND o.id <> p_list_id AND f.submitted_at IS NOT NULL) THEN RAISE EXCEPTION 'PAY_EARLIER_VERSION_SUBMITTED'; END IF;
  IF length(p_xml) < 200 OR position('pain.001.001.09' IN p_xml) = 0 OR position('<BtchBookg>false</BtchBookg>' IN p_xml) = 0 OR position('<BtchBookg>true' IN p_xml) > 0 THEN RAISE EXCEPTION 'PAY_FILE_INVALID'; END IF;
  SELECT count(*) INTO v_others FROM public.payroll_sepa_files f WHERE f.list_id = p_list_id;
  INSERT INTO public.payroll_sepa_files (list_id, config_key, execution_date, payer_name, payer_iban, payer_bic, tx_count, total_cents, message_id, xml, xml_sha256, exception_reason, created_by)
    VALUES (p_list_id, v_key, p_execution_date, v_set.payer_name, v_set.payer_iban, v_set.payer_bic, v_list.parsed_count, v_list.parsed_total_cents, p_message_id, p_xml,
            encode(sha256(convert_to(p_xml, 'UTF8')), 'hex'), v_reason, auth.uid())
    RETURNING * INTO v_file;
  INSERT INTO public.payroll_audit (actor, action, list_id, file_id, detail) VALUES (auth.uid(), 'sepa_created', p_list_id, v_file.id,
    CASE WHEN v_reason IS NOT NULL THEN 'uitzondering: ' || v_reason WHEN v_others > 0 THEN 'andere uitvoering dan een eerder bestand' END);
  RETURN jsonb_build_object('created', true, 'file_id', v_file.id, 'xml', v_file.xml, 'xml_sha256', v_file.xml_sha256, 'created_at', v_file.created_at, 'submitted_at', NULL, 'downloads', 1, 'other_files', v_others);
END $$;
REVOKE ALL ON FUNCTION public.payroll_register_sepa(uuid, date, integer, bigint, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_register_sepa(uuid, date, integer, bigint, text, text, text) TO authenticated, service_role;

CREATE FUNCTION public.payroll_download_sepa(p_file_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_file public.payroll_sepa_files;
BEGIN
  IF NOT public.payroll_is_admin() THEN RAISE EXCEPTION 'PAY_FORBIDDEN'; END IF;
  UPDATE public.payroll_sepa_files SET downloads = downloads + 1 WHERE id = p_file_id RETURNING * INTO v_file;
  IF NOT FOUND THEN RAISE EXCEPTION 'PAY_NOT_FOUND'; END IF;
  INSERT INTO public.payroll_audit (actor, action, list_id, file_id) VALUES (auth.uid(), 'sepa_downloaded_again', v_file.list_id, v_file.id);
  RETURN jsonb_build_object('created', false, 'file_id', v_file.id, 'xml', v_file.xml, 'xml_sha256', v_file.xml_sha256, 'created_at', v_file.created_at, 'submitted_at', v_file.submitted_at, 'downloads', v_file.downloads);
END $$;
REVOKE ALL ON FUNCTION public.payroll_download_sepa(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_download_sepa(uuid) TO authenticated, service_role;

-- Handmatige aantekening dat het bestand bij de bank is ingediend. Dit zegt niets over betaald.
CREATE FUNCTION public.payroll_mark_submitted(p_file_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_list uuid;
BEGIN
  IF NOT public.payroll_is_admin() THEN RAISE EXCEPTION 'PAY_FORBIDDEN'; END IF;
  UPDATE public.payroll_sepa_files SET submitted_at = now(), submitted_by = auth.uid() WHERE id = p_file_id AND submitted_at IS NULL RETURNING list_id INTO v_list;
  IF NOT FOUND THEN RAISE EXCEPTION 'PAY_NOT_FOUND'; END IF;
  INSERT INTO public.payroll_audit (actor, action, list_id, file_id) VALUES (auth.uid(), 'sepa_marked_submitted', v_list, p_file_id);
END $$;
REVOKE ALL ON FUNCTION public.payroll_mark_submitted(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_mark_submitted(uuid) TO authenticated, service_role;

CREATE FUNCTION public.payroll_log_view(p_document_id uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_path text;
BEGIN
  IF NOT public.payroll_is_admin() THEN RAISE EXCEPTION 'PAY_FORBIDDEN'; END IF;
  SELECT storage_path INTO v_path FROM public.payroll_documents WHERE id = p_document_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'PAY_NOT_FOUND'; END IF;
  INSERT INTO public.payroll_audit (actor, action, detail) VALUES (auth.uid(), 'original_opened', p_document_id::text);
  RETURN v_path;
END $$;
REVOKE ALL ON FUNCTION public.payroll_log_view(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_log_view(uuid) TO authenticated, service_role;

-- Loonbrieven ------------------------------------------------------------------

-- Publiceert één vastgehouden loonbrief als alles klopt; anders blijft hij vastgehouden met de reden.
CREATE FUNCTION public.payroll_try_publish(p_payslip_id uuid, p_trusted boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_slip public.payroll_payslips; v_set public.payroll_settings; v_employee uuid; v_version integer;
BEGIN
  SELECT * INTO v_slip FROM public.payroll_payslips WHERE id = p_payslip_id FOR UPDATE;
  IF NOT FOUND OR v_slip.status <> 'review' THEN RETURN COALESCE(v_slip.status, 'missing'); END IF;
  SELECT * INTO v_set FROM public.payroll_settings WHERE id;
  IF v_set.employer_no = '' OR v_slip.employer_no <> v_set.employer_no THEN
    UPDATE public.payroll_payslips SET reason = 'employer_mismatch' WHERE id = p_payslip_id; RETURN 'review';
  END IF;
  SELECT employee_id INTO v_employee FROM public.payroll_worker_crosswalk WHERE employer_no = v_slip.employer_no AND worker_no = v_slip.worker_no;
  IF v_employee IS NULL THEN UPDATE public.payroll_payslips SET reason = 'unknown_worker' WHERE id = p_payslip_id; RETURN 'review'; END IF;
  IF NOT p_trusted THEN UPDATE public.payroll_payslips SET reason = 'untrusted_source', employee_id = NULL WHERE id = p_payslip_id; RETURN 'review'; END IF;
  PERFORM 1 FROM public.tk_employees WHERE id = v_employee FOR UPDATE;
  SELECT COALESCE(max(version), 0) + 1 INTO v_version FROM public.payroll_payslips
    WHERE employee_id = v_employee AND period_from = v_slip.period_from AND period_to = v_slip.period_to AND status IN ('published', 'superseded', 'revoked');
  UPDATE public.payroll_payslips SET is_current = false, status = 'superseded'
    WHERE employee_id = v_employee AND period_from = v_slip.period_from AND period_to = v_slip.period_to AND is_current;
  UPDATE public.payroll_payslips SET employee_id = v_employee, status = 'published', reason = NULL, version = v_version, is_current = true, published_at = now() WHERE id = p_payslip_id;
  INSERT INTO public.payroll_audit (actor, action, payslip_id, detail) VALUES (auth.uid(), 'payslip_published', p_payslip_id, 'versie ' || v_version);
  RETURN 'published';
END $$;
REVOKE ALL ON FUNCTION public.payroll_try_publish(uuid, boolean) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.payroll_ingest_payslips(p_doc jsonb, p_slips jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_doc uuid; v_slip jsonb; v_id uuid; v_out jsonb := '[]'::jsonb; v_trusted boolean := COALESCE((p_doc ->> 'trusted')::boolean, false);
BEGIN
  IF NOT public.payroll_can_ingest() THEN RAISE EXCEPTION 'PAY_FORBIDDEN'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('payroll-doc:' || (p_doc ->> 'sha256')));
  IF EXISTS (SELECT 1 FROM public.payroll_documents WHERE sha256 = p_doc ->> 'sha256') THEN RETURN jsonb_build_object('status', 'duplicate_file', 'slips', '[]'::jsonb); END IF;
  INSERT INTO public.payroll_documents (kind, source, message_id, attachment_id, file_name, sha256, storage_path, file_size, page_count, trusted, status, received_at, created_by)
    VALUES ('payslip', p_doc ->> 'source', p_doc ->> 'message_id', p_doc ->> 'attachment_id', p_doc ->> 'file_name', p_doc ->> 'sha256', p_doc ->> 'storage_path',
            (p_doc ->> 'file_size')::bigint, COALESCE((p_doc ->> 'page_count')::integer, 0), v_trusted, 'processed', (p_doc ->> 'received_at')::timestamptz, auth.uid())
    RETURNING id INTO v_doc;
  FOR v_slip IN SELECT * FROM jsonb_array_elements(p_slips) LOOP
    INSERT INTO public.payroll_payslips (document_id, employer_no, worker_no, period_from, period_to, status, reason, storage_path, file_size, page_count, sha256)
      VALUES (v_doc, v_slip ->> 'employer_no', v_slip ->> 'worker_no', (v_slip ->> 'period_from')::date, (v_slip ->> 'period_to')::date, 'review', 'unknown_worker',
              v_slip ->> 'storage_path', (v_slip ->> 'file_size')::bigint, (v_slip ->> 'page_count')::integer, v_slip ->> 'sha256')
      ON CONFLICT (sha256) DO NOTHING RETURNING id INTO v_id;
    IF v_id IS NULL THEN v_out := v_out || jsonb_build_array(jsonb_build_object('status', 'duplicate'));
    ELSE v_out := v_out || jsonb_build_array(jsonb_build_object('id', v_id, 'status', public.payroll_try_publish(v_id, v_trusted)));
    END IF;
  END LOOP;
  RETURN jsonb_build_object('status', 'created', 'document_id', v_doc, 'slips', v_out);
END $$;
REVOKE ALL ON FUNCTION public.payroll_ingest_payslips(jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_ingest_payslips(jsonb, jsonb) TO authenticated, service_role;

-- De beheerder bevestigt wie bij een werknemersnummer hoort. Een bestaande koppeling naar
-- iemand anders wordt nooit stil overschreven.
CREATE FUNCTION public.payroll_set_crosswalk(p_worker_no text, p_employee_id uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_employer text; v_existing uuid; v_slip uuid; v_n integer := 0;
BEGIN
  IF NOT public.payroll_is_admin() THEN RAISE EXCEPTION 'PAY_FORBIDDEN'; END IF;
  SELECT employer_no INTO v_employer FROM public.payroll_settings WHERE id;
  IF v_employer = '' THEN RAISE EXCEPTION 'PAY_EMPLOYER_NOT_SET'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tk_employees WHERE id = p_employee_id) THEN RAISE EXCEPTION 'PAY_NOT_FOUND'; END IF;
  SELECT employee_id INTO v_existing FROM public.payroll_worker_crosswalk WHERE employer_no = v_employer AND worker_no = trim(p_worker_no);
  IF v_existing IS NOT NULL AND v_existing <> p_employee_id THEN RAISE EXCEPTION 'PAY_WORKER_CONFLICT'; END IF;
  IF EXISTS (SELECT 1 FROM public.payroll_worker_crosswalk WHERE employer_no = v_employer AND employee_id = p_employee_id AND worker_no <> trim(p_worker_no)) THEN RAISE EXCEPTION 'PAY_EMPLOYEE_HAS_OTHER_NUMBER'; END IF;
  INSERT INTO public.payroll_worker_crosswalk (employer_no, worker_no, employee_id, confirmed_by) VALUES (v_employer, trim(p_worker_no), p_employee_id, auth.uid()) ON CONFLICT DO NOTHING;
  INSERT INTO public.payroll_audit (actor, action, detail) VALUES (auth.uid(), 'crosswalk_confirmed', NULL);
  -- Vastgehouden loonbrieven van dit nummer uit een vertrouwde bron komen nu vrij.
  FOR v_slip IN SELECT s.id FROM public.payroll_payslips s JOIN public.payroll_documents d ON d.id = s.document_id
                WHERE s.status = 'review' AND s.reason = 'unknown_worker' AND s.employer_no = v_employer AND s.worker_no = trim(p_worker_no) AND d.trusted ORDER BY s.created_at LOOP
    IF public.payroll_try_publish(v_slip, true) = 'published' THEN v_n := v_n + 1; END IF;
  END LOOP;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.payroll_set_crosswalk(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_set_crosswalk(text, uuid) TO authenticated, service_role;

-- De beheerder geeft één vastgehouden loonbrief vrij nadat hij het origineel bekeek (bv. bron
-- zonder afzenderbewijs). De koppeling moet nog altijd bestaan.
CREATE FUNCTION public.payroll_release_payslip(p_payslip_id uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_status text;
BEGIN
  IF NOT public.payroll_is_admin() THEN RAISE EXCEPTION 'PAY_FORBIDDEN'; END IF;
  v_status := public.payroll_try_publish(p_payslip_id, true);
  IF v_status <> 'published' THEN RAISE EXCEPTION 'PAY_CANNOT_RELEASE'; END IF;
  RETURN v_status;
END $$;
REVOKE ALL ON FUNCTION public.payroll_release_payslip(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_release_payslip(uuid) TO authenticated, service_role;

-- Intrekken: de medewerker ziet hem meteen niet meer. Een eerdere versie komt niet stil terug.
CREATE FUNCTION public.payroll_revoke_payslip(p_payslip_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.payroll_is_admin() THEN RAISE EXCEPTION 'PAY_FORBIDDEN'; END IF;
  UPDATE public.payroll_payslips SET status = 'revoked', is_current = false WHERE id = p_payslip_id AND status IN ('published', 'superseded');
  IF NOT FOUND THEN RAISE EXCEPTION 'PAY_NOT_FOUND'; END IF;
  INSERT INTO public.payroll_audit (actor, action, payslip_id) VALUES (auth.uid(), 'payslip_revoked', p_payslip_id);
END $$;
REVOKE ALL ON FUNCTION public.payroll_revoke_payslip(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_revoke_payslip(uuid) TO authenticated, service_role;

-- Eigen loonbrieven van de ingelogde, actieve medewerker. Geen ID uit de aanvraag.
CREATE FUNCTION public.tk_my_payslips()
RETURNS TABLE (id uuid, period_from date, period_to date, version integer, is_current boolean, file_size bigint, published_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.id, s.period_from, s.period_to, s.version, s.is_current, s.file_size, s.published_at
  FROM public.payroll_payslips s
  WHERE s.employee_id = public.tk_my_employee_id() AND s.status IN ('published', 'superseded')
  ORDER BY s.period_from DESC, s.version DESC
$$;
REVOKE ALL ON FUNCTION public.tk_my_payslips() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_my_payslips() TO authenticated, service_role;

CREATE FUNCTION public.tk_my_payslip_file(p_payslip_id uuid)
RETURNS TABLE (storage_path text, period_from date, version integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.storage_path, s.period_from, s.version
  FROM public.payroll_payslips s
  WHERE s.id = p_payslip_id AND s.employee_id = public.tk_my_employee_id() AND s.status IN ('published', 'superseded')
$$;
REVOKE ALL ON FUNCTION public.tk_my_payslip_file(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_my_payslip_file(uuid) TO authenticated, service_role;

-- Opslag: private bucket 'payroll-private'. De beheerder leest en voegt toe; een medewerker
-- leest alleen het bestand van een eigen, zichtbare loonbrief. Niemand wijzigt of wist.
CREATE FUNCTION public.payroll_my_object(p_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.payroll_payslips s
    WHERE s.storage_path = p_name AND s.employee_id = public.tk_my_employee_id() AND s.status IN ('published', 'superseded'))
$$;
REVOKE ALL ON FUNCTION public.payroll_my_object(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_my_object(text) TO authenticated, service_role;

CREATE POLICY "payroll_admin_storage_read" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'payroll-private' AND public.payroll_is_admin());
CREATE POLICY "payroll_admin_storage_insert" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'payroll-private' AND public.payroll_is_admin());
CREATE POLICY "payroll_employee_storage_read" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'payroll-private' AND public.payroll_my_object(name));

-- Leesfuncties voor het beheerscherm (één aanroep, altijd met beheerderscontrole).
CREATE FUNCTION public.payroll_overview() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.payroll_is_admin() THEN RAISE EXCEPTION 'PAY_FORBIDDEN'; END IF;
  RETURN jsonb_build_object(
    'settings', (SELECT to_jsonb(s) - 'updated_by' - 'payer_confirmed_by' FROM public.payroll_settings s WHERE s.id),
    'lists', COALESCE((SELECT jsonb_agg(x ORDER BY x.created_at DESC) FROM (
      SELECT l.id, l.run_id, l.employer, l.version, l.is_current, l.status, l.period_month, l.payroll_kind, l.expected_count, l.expected_total_cents,
             l.parsed_count, l.parsed_total_cents, l.issues, l.acknowledged, l.reviewed_at, l.created_at, l.document_id,
             d.file_name, d.source, d.received_at, public.payroll_list_blockers(l.id) AS blockers,
             (SELECT count(*) FROM public.payroll_documents o WHERE o.status = 'duplicate' AND o.kind = 'order_list'
                AND EXISTS (SELECT 1 FROM public.payroll_audit a WHERE a.list_id = l.id AND a.action = 'duplicate_content')) AS duplicate_copies,
             COALESCE((SELECT jsonb_agg(jsonb_build_object('id', f.id, 'execution_date', f.execution_date, 'created_at', f.created_at, 'downloads', f.downloads,
                         'submitted_at', f.submitted_at, 'exception_reason', f.exception_reason, 'tx_count', f.tx_count, 'total_cents', f.total_cents) ORDER BY f.created_at)
                       FROM public.payroll_sepa_files f WHERE f.list_id = l.id), '[]'::jsonb) AS files
      FROM public.payroll_order_lists l JOIN public.payroll_documents d ON d.id = l.document_id) x), '[]'::jsonb),
    'held', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', d.id, 'kind', d.kind, 'file_name', d.file_name, 'reason', d.reason, 'source', d.source, 'created_at', d.created_at) ORDER BY d.created_at DESC)
                      FROM public.payroll_documents d WHERE d.status = 'quarantined'), '[]'::jsonb),
    'payslips', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'document_id', s.document_id, 'worker_no', s.worker_no, 'employer_no', s.employer_no, 'employee_id', s.employee_id,
                            'employee_name', e.name, 'period_from', s.period_from, 'period_to', s.period_to, 'version', s.version, 'is_current', s.is_current,
                            'status', s.status, 'reason', s.reason, 'created_at', s.created_at) ORDER BY s.period_from DESC, s.created_at DESC)
                          FROM public.payroll_payslips s LEFT JOIN public.tk_employees e ON e.id = s.employee_id), '[]'::jsonb),
    'crosswalk', COALESCE((SELECT jsonb_agg(jsonb_build_object('worker_no', c.worker_no, 'employee_id', c.employee_id, 'employee_name', e.name) ORDER BY e.name)
                           FROM public.payroll_worker_crosswalk c JOIN public.tk_employees e ON e.id = c.employee_id), '[]'::jsonb),
    'employees', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', e.id, 'name', e.name, 'active', e.active) ORDER BY e.name) FROM public.tk_employees e), '[]'::jsonb),
    'audit', COALESCE((SELECT jsonb_agg(a ORDER BY a.id DESC) FROM (SELECT id, at, action, list_id, file_id, payslip_id, detail FROM public.payroll_audit ORDER BY id DESC LIMIT 60) a), '[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.payroll_overview() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_overview() TO authenticated, service_role;

CREATE FUNCTION public.payroll_list_detail(p_list_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v jsonb;
BEGIN
  IF NOT public.payroll_is_admin() THEN RAISE EXCEPTION 'PAY_FORBIDDEN'; END IF;
  SELECT jsonb_build_object('list', to_jsonb(l) - 'fingerprint' - 'reviewed_by', 'blockers', public.payroll_list_blockers(l.id), 'frozen', public.payroll_list_frozen(l.id),
           'payer', (SELECT jsonb_build_object('name', s.payer_name, 'iban', s.payer_iban, 'bic', s.payer_bic, 'confirmed', s.payer_confirmed_at IS NOT NULL) FROM public.payroll_settings s WHERE s.id),
           'rows', COALESCE((SELECT jsonb_agg(to_jsonb(r) - 'classified_by' - 'list_id' ORDER BY r.seq) FROM public.payroll_order_rows r WHERE r.list_id = l.id), '[]'::jsonb))
    INTO v FROM public.payroll_order_lists l WHERE l.id = p_list_id;
  IF v IS NULL THEN RAISE EXCEPTION 'PAY_NOT_FOUND'; END IF;
  RETURN v;
END $$;
REVOKE ALL ON FUNCTION public.payroll_list_detail(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_list_detail(uuid) TO authenticated, service_role;

-- Stand van de mailinname: alleen een code en een tijdstip, nooit mailinhoud.
CREATE FUNCTION public.payroll_record_run(p_state text, p_checkpoint timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.payroll_can_ingest() THEN RAISE EXCEPTION 'PAY_FORBIDDEN'; END IF;
  IF p_state !~ '^[a-z_]{1,40}(:[0-9]{1,6}){0,3}$' THEN RAISE EXCEPTION 'PAY_STATE_INVALID'; END IF;
  UPDATE public.payroll_settings SET last_run_at = now(), last_run_state = p_state, checkpoint = GREATEST(COALESCE(checkpoint, p_checkpoint), COALESCE(p_checkpoint, checkpoint)) WHERE id;
END $$;
REVOKE ALL ON FUNCTION public.payroll_record_run(text, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_record_run(text, timestamptz) TO authenticated, service_role;

CREATE FUNCTION public.payroll_intake_settings() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.payroll_can_ingest() THEN RAISE EXCEPTION 'PAY_FORBIDDEN'; END IF;
  RETURN (SELECT jsonb_build_object('enabled', s.intake_enabled, 'mailbox', s.mailbox, 'approvedSenders', to_jsonb(s.approved_senders), 'subjectFamily', s.subject_family,
                                    'customerReference', s.customer_reference, 'checkpoint', s.checkpoint) FROM public.payroll_settings s WHERE s.id);
END $$;
REVOKE ALL ON FUNCTION public.payroll_intake_settings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_intake_settings() TO authenticated, service_role;
