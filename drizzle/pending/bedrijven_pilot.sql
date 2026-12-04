-- =====================================================================================
-- Bedrijvenpilot (multi-company) — ONTWERP, NIET TOEGEPAST.
--
-- !! NOOIT uitvoeren op de bestaande werkbonnendatabase. !!
-- Dit bestand hoort bij een APART backendproject met een eigen login (auth) voor de
-- pilotomgeving /bedrijven. Het eerste blok weigert zichzelf wanneer het de bestaande
-- tabellen herkent. Stappen voor een aparte staging: docs/bedrijven-pilot.md.
--
-- Uitgangspunten:
--   * elke rij hoort bij precies één bedrijf (company_id) en verwijzingen blijven binnen
--     dat bedrijf door samengestelde sleutels (company_id, id);
--   * ingelogde gebruikers mogen alleen LEZEN via rijbeveiliging; schrijven kan uitsluitend
--     via de functies onderaan, die de rol van de aanvrager in de database nakijken;
--   * bezoekers zonder login krijgen niets; er is geen service-sleutel nodig in de app;
--   * nieuwe bedrijven en nieuwe teamleden maakt alleen de platformbeheerder aan
--     (platform_* functies, niet uitvoerbaar voor ingelogde gebruikers).
-- =====================================================================================

DO $$
BEGIN
  IF to_regclass('public.work_orders') IS NOT NULL
     OR to_regclass('public.user_roles') IS NOT NULL
     OR to_regclass('public.technicians') IS NOT NULL
     OR to_regclass('public.tk_employees') IS NOT NULL
     OR to_regclass('public.fin_accounts') IS NOT NULL THEN
    RAISE EXCEPTION 'bedrijven_pilot: dit is de bestaande werkbonnendatabase. Dit bestand hoort uitsluitend in het aparte pilotproject.';
  END IF;
END $$;

-- ---------- Tabellen ----------

CREATE TABLE public.companies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 2 AND 120),
  org_number text CHECK (org_number IS NULL OR (org_number = btrim(org_number) AND length(org_number) BETWEEN 1 AND 40)),
  work_order_prefix text NOT NULL DEFAULT 'WB' CHECK (work_order_prefix ~ '^[A-Z0-9]{1,6}$'),
  -- Waarmee het bedrijf werkt: alleen werkbonnen (standaard), alleen leverbonnen of beide.
  document_mode text NOT NULL DEFAULT 'werkbonnen' CHECK (document_mode IN ('werkbonnen', 'leverbonnen', 'beide')),
  delivery_note_prefix text NOT NULL DEFAULT 'LB' CHECK (delivery_note_prefix ~ '^[A-Z0-9]{1,6}$'),
  -- Webshopbestellingen staan uit tot de zaakvoerder ze aanzet.
  shop_orders_enabled boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Teller per bedrijf; niemand leest of schrijft dit rechtstreeks.
CREATE TABLE public.company_counters (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  next_work_order_number integer NOT NULL DEFAULT 1 CHECK (next_work_order_number >= 1),
  -- Leverbonnen hebben een eigen reeks, los van de werkbonnen.
  next_delivery_note_number integer NOT NULL DEFAULT 1 CHECK (next_delivery_note_number >= 1)
);

CREATE TABLE public.company_members (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'planner', 'technician')),
  display_name text NOT NULL CHECK (display_name = btrim(display_name) AND length(display_name) BETWEEN 1 AND 80),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, user_id)
);
CREATE INDEX company_members_user_idx ON public.company_members (user_id, company_id);

CREATE TABLE public.company_customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 160),
  street text NOT NULL DEFAULT '',
  house_number text NOT NULL DEFAULT '',
  postal_code text NOT NULL DEFAULT '',
  city text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);
CREATE INDEX company_customers_company_idx ON public.company_customers (company_id, name);

CREATE TABLE public.company_activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 80),
  hourly_rate numeric(10,2) NOT NULL DEFAULT 0 CHECK (hourly_rate >= 0 AND hourly_rate <= 100000),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);
-- Dezelfde naam mag bij twee bedrijven bestaan, maar niet twee keer binnen één bedrijf.
CREATE UNIQUE INDEX company_activities_name_idx ON public.company_activities (company_id, lower(name));

CREATE TABLE public.company_work_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  number integer NOT NULL CHECK (number >= 1),
  customer_id uuid NOT NULL,
  activity_id uuid,
  assigned_user_id uuid,
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 4000),
  scheduled_date date,
  status text NOT NULL DEFAULT 'gepland' CHECK (status IN ('gepland', 'bezig', 'afgewerkt')),
  work_notes text NOT NULL DEFAULT '' CHECK (length(work_notes) <= 4000),
  started_at timestamptz,
  completed_at timestamptz,
  completed_by uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, number),
  -- Verwijzingen kunnen nooit naar een ander bedrijf wijzen, ook niet door een fout in een functie.
  FOREIGN KEY (company_id, customer_id) REFERENCES public.company_customers (company_id, id),
  FOREIGN KEY (company_id, activity_id) REFERENCES public.company_activities (company_id, id),
  FOREIGN KEY (company_id, assigned_user_id) REFERENCES public.company_members (company_id, user_id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.company_members (company_id, user_id),
  CHECK ((status = 'afgewerkt') = (completed_at IS NOT NULL))
);
CREATE INDEX company_work_orders_plan_idx ON public.company_work_orders (company_id, scheduled_date);
CREATE INDEX company_work_orders_assignee_idx ON public.company_work_orders (assigned_user_id, company_id);
CREATE INDEX company_work_orders_customer_idx ON public.company_work_orders (company_id, customer_id);
CREATE INDEX company_work_orders_activity_idx ON public.company_work_orders (company_id, activity_id);

CREATE TABLE public.company_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  actor uuid,
  action text NOT NULL,
  subject_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX company_audit_company_idx ON public.company_audit (company_id, created_at DESC);

-- ---------- Rechten: alleen lezen voor ingelogde gebruikers, niets voor bezoekers ----------

REVOKE ALL ON public.companies, public.company_counters, public.company_members, public.company_customers,
  public.company_activities, public.company_work_orders, public.company_audit FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.companies, public.company_members, public.company_customers,
  public.company_activities, public.company_work_orders, public.company_audit TO authenticated;
GRANT ALL ON public.companies, public.company_counters, public.company_members, public.company_customers,
  public.company_activities, public.company_work_orders, public.company_audit TO service_role;

ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_work_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_audit ENABLE ROW LEVEL SECURITY;

-- ---------- Hulpfuncties voor de leesregels (één keer per vraag, geen recursie) ----------

CREATE FUNCTION public.my_company_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.company_id FROM public.company_members m JOIN public.companies c ON c.id = m.company_id
  WHERE m.user_id = (SELECT auth.uid()) AND m.active AND c.active
$$;
CREATE FUNCTION public.my_manager_company_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.company_id FROM public.company_members m JOIN public.companies c ON c.id = m.company_id
  WHERE m.user_id = (SELECT auth.uid()) AND m.active AND c.active AND m.role IN ('owner', 'planner')
$$;
CREATE FUNCTION public.my_owner_company_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.company_id FROM public.company_members m JOIN public.companies c ON c.id = m.company_id
  WHERE m.user_id = (SELECT auth.uid()) AND m.active AND c.active AND m.role = 'owner'
$$;
REVOKE ALL ON FUNCTION public.my_company_ids(), public.my_manager_company_ids(), public.my_owner_company_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_company_ids(), public.my_manager_company_ids(), public.my_owner_company_ids() TO authenticated, service_role;

-- ---------- Leesregels ----------

CREATE POLICY "leden lezen hun bedrijf" ON public.companies FOR SELECT TO authenticated
  USING (id IN (SELECT public.my_company_ids()));

-- Zaakvoerder en planner zien het hele team; een uitvoerder alleen zichzelf.
CREATE POLICY "team lezen" ON public.company_members FOR SELECT TO authenticated
  USING (company_id IN (SELECT public.my_manager_company_ids())
         OR (user_id = (SELECT auth.uid()) AND company_id IN (SELECT public.my_company_ids())));

CREATE POLICY "klanten lezen" ON public.company_customers FOR SELECT TO authenticated
  USING (company_id IN (SELECT public.my_manager_company_ids()));

CREATE POLICY "activiteiten lezen" ON public.company_activities FOR SELECT TO authenticated
  USING (company_id IN (SELECT public.my_manager_company_ids()));

-- Uitvoerders zien alleen wat aan henzelf is toegewezen.
CREATE POLICY "werkbonnen lezen" ON public.company_work_orders FOR SELECT TO authenticated
  USING (company_id IN (SELECT public.my_manager_company_ids())
         OR (assigned_user_id = (SELECT auth.uid()) AND company_id IN (SELECT public.my_company_ids())));

CREATE POLICY "logboek lezen" ON public.company_audit FOR SELECT TO authenticated
  USING (company_id IN (SELECT public.my_owner_company_ids()));

-- ---------- Interne controle: wie vraagt dit en met welke rol ----------
-- Dezelfde melding voor "bestaat niet" en "geen recht", zodat niemand kan raden welke bedrijven bestaan.
-- De rij van het lid wordt vastgehouden tot het einde van de bewerking, zodat een rol niet
-- halverwege kan wijzigen.
CREATE FUNCTION public.company_require(_company uuid, _roles text[]) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE _role text;
BEGIN
  IF (SELECT auth.uid()) IS NULL OR _company IS NULL THEN
    RAISE EXCEPTION 'Geen toegang' USING ERRCODE = '42501';
  END IF;
  SELECT m.role INTO _role FROM public.company_members m JOIN public.companies c ON c.id = m.company_id
   WHERE m.company_id = _company AND m.user_id = (SELECT auth.uid()) AND m.active AND c.active
   FOR SHARE OF m;
  IF _role IS NULL OR NOT (_role = ANY (_roles)) THEN
    RAISE EXCEPTION 'Geen toegang' USING ERRCODE = '42501';
  END IF;
  RETURN _role;
END $$;
REVOKE ALL ON FUNCTION public.company_require(uuid, text[]) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.company_log(_company uuid, _action text, _subject uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.company_audit (company_id, actor, action, subject_id) VALUES (_company, (SELECT auth.uid()), _action, _subject)
$$;
REVOKE ALL ON FUNCTION public.company_log(uuid, text, uuid) FROM PUBLIC, anon, authenticated;

-- ---------- Bewerkingen voor het bedrijf zelf ----------

-- Zaakvoerder: naam, ondernemingsnummer en voorvoegsel van de werkbonnummers.
CREATE FUNCTION public.company_update_profile(_company uuid, _name text, _org_number text, _prefix text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM public.company_require(_company, ARRAY['owner']);
  IF length(btrim(coalesce(_name, ''))) < 2 THEN RAISE EXCEPTION 'Vul de naam van het bedrijf in' USING ERRCODE = '22023'; END IF;
  IF upper(btrim(coalesce(_prefix, ''))) !~ '^[A-Z0-9]{1,6}$' THEN RAISE EXCEPTION 'Het voorvoegsel bestaat uit 1 tot 6 letters of cijfers' USING ERRCODE = '22023'; END IF;
  UPDATE public.companies SET name = btrim(_name), org_number = nullif(btrim(coalesce(_org_number, '')), ''),
         work_order_prefix = upper(btrim(_prefix)) WHERE id = _company;
  PERFORM public.company_log(_company, 'bedrijf_gewijzigd', _company);
END $$;

-- Zaakvoerder: rol, naam of actief-status van een BESTAAND teamlid. Nieuwe leden komen alleen via de platformbeheerder.
-- Er blijft altijd minstens één actieve zaakvoerder; gelijktijdige wijzigingen wachten op elkaar.
CREATE FUNCTION public.company_set_member(_company uuid, _user uuid, _role text, _display_name text, _active boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.companies WHERE id = _company FOR UPDATE;
  PERFORM public.company_require(_company, ARRAY['owner']);
  IF _role IS NULL OR _role NOT IN ('owner', 'planner', 'technician') THEN RAISE EXCEPTION 'Onbekende rol' USING ERRCODE = '22023'; END IF;
  IF length(btrim(coalesce(_display_name, ''))) < 1 THEN RAISE EXCEPTION 'Vul een naam in' USING ERRCODE = '22023'; END IF;
  UPDATE public.company_members SET role = _role, display_name = btrim(_display_name), active = coalesce(_active, true)
   WHERE company_id = _company AND user_id = _user;
  IF NOT FOUND THEN RAISE EXCEPTION 'Dit teamlid hoort niet bij dit bedrijf' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.company_members WHERE company_id = _company AND role = 'owner' AND active) THEN
    RAISE EXCEPTION 'Er moet minstens één actieve zaakvoerder blijven' USING ERRCODE = '22023';
  END IF;
  PERFORM public.company_log(_company, 'teamlid_gewijzigd', _user);
END $$;

-- Zaakvoerder of planner: klant toevoegen (_id leeg) of wijzigen.
CREATE FUNCTION public.company_save_customer(_company uuid, _id uuid, _name text, _street text, _house_number text,
  _postal_code text, _city text, _phone text, _email text, _notes text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE _out uuid;
BEGIN
  PERFORM public.company_require(_company, ARRAY['owner', 'planner']);
  IF length(btrim(coalesce(_name, ''))) < 1 THEN RAISE EXCEPTION 'Vul de naam van de klant in' USING ERRCODE = '22023'; END IF;
  IF _id IS NULL THEN
    INSERT INTO public.company_customers (company_id, name, street, house_number, postal_code, city, phone, email, notes)
    VALUES (_company, btrim(_name), btrim(coalesce(_street, '')), btrim(coalesce(_house_number, '')), btrim(coalesce(_postal_code, '')),
            btrim(coalesce(_city, '')), btrim(coalesce(_phone, '')), btrim(coalesce(_email, '')), btrim(coalesce(_notes, '')))
    RETURNING id INTO _out;
  ELSE
    UPDATE public.company_customers SET name = btrim(_name), street = btrim(coalesce(_street, '')), house_number = btrim(coalesce(_house_number, '')),
           postal_code = btrim(coalesce(_postal_code, '')), city = btrim(coalesce(_city, '')), phone = btrim(coalesce(_phone, '')),
           email = btrim(coalesce(_email, '')), notes = btrim(coalesce(_notes, ''))
     WHERE company_id = _company AND id = _id RETURNING id INTO _out;
    IF _out IS NULL THEN RAISE EXCEPTION 'Deze klant hoort niet bij dit bedrijf' USING ERRCODE = '42501'; END IF;
  END IF;
  PERFORM public.company_log(_company, 'klant_bewaard', _out);
  RETURN _out;
END $$;

-- Zaakvoerder: activiteit met uurtarief toevoegen of wijzigen.
CREATE FUNCTION public.company_save_activity(_company uuid, _id uuid, _name text, _hourly_rate numeric, _active boolean) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE _out uuid;
BEGIN
  PERFORM public.company_require(_company, ARRAY['owner']);
  IF length(btrim(coalesce(_name, ''))) < 1 THEN RAISE EXCEPTION 'Vul de naam van de activiteit in' USING ERRCODE = '22023'; END IF;
  IF _hourly_rate IS NULL OR _hourly_rate < 0 OR _hourly_rate > 100000 THEN RAISE EXCEPTION 'Vul een geldig uurtarief in' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.company_activities WHERE company_id = _company AND lower(name) = lower(btrim(_name)) AND id IS DISTINCT FROM _id) THEN
    RAISE EXCEPTION 'Er bestaat al een activiteit met deze naam' USING ERRCODE = '23505';
  END IF;
  IF _id IS NULL THEN
    INSERT INTO public.company_activities (company_id, name, hourly_rate, active)
    VALUES (_company, btrim(_name), round(_hourly_rate, 2), coalesce(_active, true)) RETURNING id INTO _out;
  ELSE
    UPDATE public.company_activities SET name = btrim(_name), hourly_rate = round(_hourly_rate, 2), active = coalesce(_active, true)
     WHERE company_id = _company AND id = _id RETURNING id INTO _out;
    IF _out IS NULL THEN RAISE EXCEPTION 'Deze activiteit hoort niet bij dit bedrijf' USING ERRCODE = '42501'; END IF;
  END IF;
  PERFORM public.company_log(_company, 'activiteit_bewaard', _out);
  RETURN _out;
END $$;

-- Interne controle: mag deze persoon werk toegewezen krijgen (actief lid van hetzelfde bedrijf)?
CREATE FUNCTION public.company_check_assignee(_company uuid, _assignee uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF _assignee IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.company_members
       WHERE company_id = _company AND user_id = _assignee AND active) THEN
    RAISE EXCEPTION 'Toewijzen kan alleen aan een actief lid van het eigen team' USING ERRCODE = '42501';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.company_check_assignee(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Zaakvoerder of planner: werkbon aanmaken. Nummer en rij ontstaan in dezelfde bewerking,
-- zodat elk bedrijf zijn eigen doorlopende reeks zonder gaten of dubbels heeft.
CREATE FUNCTION public.company_create_work_order(_company uuid, _customer uuid, _activity uuid, _description text,
  _scheduled_date date, _assignee uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE _number integer; _out uuid;
BEGIN
  PERFORM public.company_require(_company, ARRAY['owner', 'planner']);
  IF (SELECT document_mode FROM public.companies WHERE id = _company) = 'leverbonnen' THEN
    RAISE EXCEPTION 'Dit bedrijf werkt alleen met leverbonnen' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.company_customers WHERE company_id = _company AND id = _customer) THEN
    RAISE EXCEPTION 'Kies een klant van het eigen bedrijf' USING ERRCODE = '42501';
  END IF;
  IF _activity IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.company_activities WHERE company_id = _company AND id = _activity AND active) THEN
    RAISE EXCEPTION 'Kies een actieve activiteit van het eigen bedrijf' USING ERRCODE = '42501';
  END IF;
  PERFORM public.company_check_assignee(_company, _assignee);
  UPDATE public.company_counters SET next_work_order_number = next_work_order_number + 1
   WHERE company_id = _company RETURNING next_work_order_number - 1 INTO _number;
  IF _number IS NULL THEN RAISE EXCEPTION 'Nummering ontbreekt voor dit bedrijf' USING ERRCODE = '55000'; END IF;
  INSERT INTO public.company_work_orders (company_id, number, customer_id, activity_id, assigned_user_id, description, scheduled_date, created_by)
  VALUES (_company, _number, _customer, _activity, _assignee, btrim(coalesce(_description, '')), _scheduled_date, (SELECT auth.uid()))
  RETURNING id INTO _out;
  PERFORM public.company_log(_company, 'werkbon_aangemaakt', _out);
  RETURN _out;
END $$;

-- Zaakvoerder of planner: dag, uitvoerder en omschrijving van een nog niet afgewerkte werkbon.
CREATE FUNCTION public.company_plan_work_order(_company uuid, _id uuid, _scheduled_date date, _assignee uuid, _description text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE _status text;
BEGIN
  PERFORM public.company_require(_company, ARRAY['owner', 'planner']);
  SELECT status INTO _status FROM public.company_work_orders WHERE company_id = _company AND id = _id FOR UPDATE;
  IF _status IS NULL THEN RAISE EXCEPTION 'Deze werkbon hoort niet bij dit bedrijf' USING ERRCODE = '42501'; END IF;
  IF _status = 'afgewerkt' THEN RAISE EXCEPTION 'Een afgewerkte werkbon kan niet meer verplaatst worden' USING ERRCODE = '22023'; END IF;
  PERFORM public.company_check_assignee(_company, _assignee);
  UPDATE public.company_work_orders SET scheduled_date = _scheduled_date, assigned_user_id = _assignee,
         description = btrim(coalesce(_description, description))
   WHERE company_id = _company AND id = _id;
  PERFORM public.company_log(_company, 'werkbon_gepland', _id);
END $$;

-- Alleen de persoon aan wie de werkbon is toegewezen: starten, notitie bijwerken, afwerken.
-- Klant, dag, toewijzing, nummer en omschrijving blijven onaangeroerd.
CREATE FUNCTION public.company_job_action(_company uuid, _id uuid, _action text, _notes text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE _status text; _assignee uuid;
BEGIN
  PERFORM public.company_require(_company, ARRAY['owner', 'planner', 'technician']);
  SELECT status, assigned_user_id INTO _status, _assignee FROM public.company_work_orders
   WHERE company_id = _company AND id = _id FOR UPDATE;
  IF _status IS NULL OR _assignee IS DISTINCT FROM (SELECT auth.uid()) THEN
    RAISE EXCEPTION 'Deze werkbon is niet aan u toegewezen' USING ERRCODE = '42501';
  END IF;
  IF _status = 'afgewerkt' THEN RAISE EXCEPTION 'Deze werkbon is al afgewerkt' USING ERRCODE = '22023'; END IF;
  IF length(coalesce(_notes, '')) > 4000 THEN RAISE EXCEPTION 'De notitie is te lang' USING ERRCODE = '22023'; END IF;
  IF _action = 'start' THEN
    UPDATE public.company_work_orders SET status = 'bezig', started_at = coalesce(started_at, now())
     WHERE company_id = _company AND id = _id;
  ELSIF _action = 'note' THEN
    UPDATE public.company_work_orders SET work_notes = btrim(coalesce(_notes, '')) WHERE company_id = _company AND id = _id;
  ELSIF _action = 'complete' THEN
    UPDATE public.company_work_orders SET status = 'afgewerkt', started_at = coalesce(started_at, now()), completed_at = now(),
           completed_by = (SELECT auth.uid()), work_notes = btrim(coalesce(_notes, work_notes))
     WHERE company_id = _company AND id = _id;
  ELSE
    RAISE EXCEPTION 'Onbekende actie' USING ERRCODE = '22023';
  END IF;
  PERFORM public.company_log(_company, 'werkbon_' || _action, _id);
END $$;

-- Mijn werk: de eigen toegewezen werkbonnen met klant en activiteit, zonder tarieven en zonder de rest van het klantenbestand.
CREATE FUNCTION public.company_my_jobs(_company uuid) RETURNS TABLE (
  id uuid, number integer, status text, scheduled_date date, description text, work_notes text, completed_at timestamptz,
  customer_name text, street text, house_number text, postal_code text, city text, phone text, activity_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF (SELECT auth.uid()) IS NULL OR NOT EXISTS (SELECT 1 FROM public.company_members m JOIN public.companies c ON c.id = m.company_id
       WHERE m.company_id = _company AND m.user_id = (SELECT auth.uid()) AND m.active AND c.active) THEN
    RAISE EXCEPTION 'Geen toegang' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT w.id, w.number, w.status, w.scheduled_date, w.description, w.work_notes, w.completed_at,
           k.name, k.street, k.house_number, k.postal_code, k.city, k.phone, a.name
      FROM public.company_work_orders w
      JOIN public.company_customers k ON k.company_id = w.company_id AND k.id = w.customer_id
      LEFT JOIN public.company_activities a ON a.company_id = w.company_id AND a.id = w.activity_id
     WHERE w.company_id = _company AND w.assigned_user_id = (SELECT auth.uid())
     ORDER BY w.scheduled_date NULLS LAST, w.number;
END $$;

REVOKE ALL ON FUNCTION
  public.company_update_profile(uuid, text, text, text),
  public.company_set_member(uuid, uuid, text, text, boolean),
  public.company_save_customer(uuid, uuid, text, text, text, text, text, text, text, text),
  public.company_save_activity(uuid, uuid, text, numeric, boolean),
  public.company_create_work_order(uuid, uuid, uuid, text, date, uuid),
  public.company_plan_work_order(uuid, uuid, date, uuid, text),
  public.company_job_action(uuid, uuid, text, text),
  public.company_my_jobs(uuid)
FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  public.company_update_profile(uuid, text, text, text),
  public.company_set_member(uuid, uuid, text, text, boolean),
  public.company_save_customer(uuid, uuid, text, text, text, text, text, text, text, text),
  public.company_save_activity(uuid, uuid, text, numeric, boolean),
  public.company_create_work_order(uuid, uuid, uuid, text, date, uuid),
  public.company_plan_work_order(uuid, uuid, date, uuid, text),
  public.company_job_action(uuid, uuid, text, text),
  public.company_my_jobs(uuid)
TO authenticated;

-- ---------- Platformbeheer: alleen vanuit de databaseconsole van het pilotproject ----------
-- Niet uitvoerbaar voor ingelogde gebruikers of bezoekers. De login moet al bestaan (aangemaakt door de
-- platformbeheerder; openbare registratie staat uit). Een bestaande koppeling wordt nooit stil overschreven.

CREATE FUNCTION public.platform_add_member(_company uuid, _user uuid, _role text, _display_name text) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.companies WHERE id = _company FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Onbekend bedrijf'; END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = _user) THEN RAISE EXCEPTION 'Deze login bestaat niet'; END IF;
  IF EXISTS (SELECT 1 FROM public.company_members WHERE company_id = _company AND user_id = _user) THEN
    RAISE EXCEPTION 'Deze login is al aan dit bedrijf gekoppeld';
  END IF;
  INSERT INTO public.company_members (company_id, user_id, role, display_name) VALUES (_company, _user, _role, btrim(_display_name));
  INSERT INTO public.company_audit (company_id, actor, action, subject_id) VALUES (_company, NULL, 'platform_teamlid_toegevoegd', _user);
END $$;

CREATE FUNCTION public.platform_create_company(_name text, _org_number text, _owner uuid, _owner_name text) RETURNS uuid
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE _out uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = _owner) THEN RAISE EXCEPTION 'Deze login bestaat niet'; END IF;
  INSERT INTO public.companies (name, org_number) VALUES (btrim(_name), nullif(btrim(coalesce(_org_number, '')), '')) RETURNING id INTO _out;
  INSERT INTO public.company_counters (company_id) VALUES (_out);
  PERFORM public.platform_add_member(_out, _owner, 'owner', _owner_name);
  RETURN _out;
END $$;

REVOKE ALL ON FUNCTION public.platform_add_member(uuid, uuid, text, text), public.platform_create_company(text, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.platform_add_member(uuid, uuid, text, text), public.platform_create_company(text, text, uuid, text) TO service_role;


-- =====================================================================================
-- Leverbonnen en webshopbestellingen (vervolg, zelfde aparte pilotbackend)
--
--   * een leverbon is een eigen document met een eigen nummerreeks en ZONDER prijzen;
--   * een bestelling uit een webshop komt binnen in één platformneutraal formaat
--     (docs/bedrijven-pilot.md) en is uniek per bedrijf + winkel + bestelnummer van de winkel;
--   * een volledige, bevestigde bestelling geeft precies één conceptfactuur met de bedragen
--     zoals de winkel ze aanleverde; al het andere komt in "Te controleren";
--   * bedragen, bestellingen en conceptfacturen zijn alleen leesbaar voor de zaakvoerder;
--   * er is geen openbaar intakepunt: inlezen kan alleen de ingelogde zaakvoerder of, later,
--     een serverkoppeling per platform via platform_intake_shop_order.
-- =====================================================================================

CREATE TABLE public.company_shop_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 80),
  platform text NOT NULL DEFAULT 'onbekend' CHECK (platform = btrim(platform) AND length(platform) BETWEEN 1 AND 40),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);
CREATE UNIQUE INDEX company_shop_sources_name_idx ON public.company_shop_sources (company_id, lower(name));

CREATE TABLE public.company_shop_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  source_id uuid NOT NULL,
  external_order_id text NOT NULL CHECK (length(external_order_id) BETWEEN 1 AND 200),
  order_reference text NOT NULL DEFAULT '',
  status text NOT NULL CHECK (status IN ('te_controleren', 'concept_klaar', 'elders_gefactureerd')),
  review_reasons text[] NOT NULL DEFAULT '{}',
  currency text NOT NULL DEFAULT '',
  grand_total numeric,
  customer_name text NOT NULL DEFAULT '',
  customer_email text NOT NULL DEFAULT '',
  customer_id uuid,
  -- De bestelling precies zoals ze binnenkwam; wordt nooit herrekend.
  payload jsonb NOT NULL,
  payload_hash text NOT NULL,
  duplicate_events integer NOT NULL DEFAULT 0,
  received_via text NOT NULL CHECK (received_via IN ('handmatig', 'koppeling')),
  received_by uuid,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  -- De duurzame sleutel tegen dubbels: dezelfde bestelling van dezelfde winkel bestaat één keer per bedrijf.
  UNIQUE (company_id, source_id, external_order_id),
  FOREIGN KEY (company_id, source_id) REFERENCES public.company_shop_sources (company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.company_customers (company_id, id)
);
CREATE INDEX company_shop_orders_list_idx ON public.company_shop_orders (company_id, received_at DESC);
CREATE INDEX company_shop_orders_customer_idx ON public.company_shop_orders (company_id, customer_id);

-- Uitsluitend concept: deze omgeving maakt geen echte factuur, kent geen factuurnummer en verstuurt niets.
CREATE TABLE public.company_draft_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  shop_order_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'concept' CHECK (status = 'concept'),
  order_reference text NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  customer_id uuid,
  customer_name text NOT NULL,
  customer_email text NOT NULL DEFAULT '',
  customer_vat_number text NOT NULL DEFAULT '',
  street text NOT NULL DEFAULT '',
  house_number text NOT NULL DEFAULT '',
  postal_code text NOT NULL DEFAULT '',
  city text NOT NULL DEFAULT '',
  country text NOT NULL DEFAULT '',
  shipping_description text NOT NULL DEFAULT '',
  shipping_net numeric, shipping_tax_rate numeric, shipping_tax numeric, shipping_total numeric,
  discount_description text NOT NULL DEFAULT '',
  discount_net numeric, discount_tax numeric, discount_total numeric,
  net_total numeric NOT NULL,
  tax_total numeric NOT NULL,
  grand_total numeric NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  -- Eén bestelling geeft hoogstens één conceptfactuur, ook bij gelijktijdige meldingen.
  UNIQUE (company_id, shop_order_id),
  FOREIGN KEY (company_id, shop_order_id) REFERENCES public.company_shop_orders (company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.company_customers (company_id, id)
);
CREATE INDEX company_draft_invoices_customer_idx ON public.company_draft_invoices (company_id, customer_id);

CREATE TABLE public.company_draft_invoice_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  draft_invoice_id uuid NOT NULL,
  position integer NOT NULL CHECK (position >= 1),
  sku text NOT NULL DEFAULT '',
  description text NOT NULL,
  quantity numeric NOT NULL,
  unit_price numeric,
  discount numeric,
  tax_rate numeric NOT NULL,
  net numeric NOT NULL,
  tax numeric NOT NULL,
  total numeric NOT NULL,
  UNIQUE (company_id, draft_invoice_id, position),
  FOREIGN KEY (company_id, draft_invoice_id) REFERENCES public.company_draft_invoices (company_id, id) ON DELETE CASCADE
);

CREATE TABLE public.company_delivery_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  number integer NOT NULL CHECK (number >= 1),
  customer_id uuid NOT NULL,
  street text NOT NULL DEFAULT '',
  house_number text NOT NULL DEFAULT '',
  postal_code text NOT NULL DEFAULT '',
  city text NOT NULL DEFAULT '',
  delivery_date date,
  order_reference text NOT NULL DEFAULT '' CHECK (length(order_reference) <= 120),
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 4000),
  status text NOT NULL DEFAULT 'concept' CHECK (status IN ('concept', 'klaar', 'geleverd')),
  delivered_at timestamptz,
  -- Gevuld wanneer de leverbon uit een webshopbestelling komt; hoogstens één leverbon per bestelling.
  shop_order_id uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, number),
  UNIQUE (company_id, shop_order_id),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.company_customers (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.company_members (company_id, user_id),
  FOREIGN KEY (company_id, shop_order_id) REFERENCES public.company_shop_orders (company_id, id),
  CHECK ((status = 'geleverd') = (delivered_at IS NOT NULL))
);
CREATE INDEX company_delivery_notes_customer_idx ON public.company_delivery_notes (company_id, customer_id);
CREATE INDEX company_delivery_notes_date_idx ON public.company_delivery_notes (company_id, delivery_date);

-- Bewust geen prijskolom: een leverbon draagt artikelen en aantallen, nooit bedragen.
CREATE TABLE public.company_delivery_note_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  delivery_note_id uuid NOT NULL,
  position integer NOT NULL CHECK (position >= 1),
  sku text NOT NULL DEFAULT '' CHECK (length(sku) <= 80),
  description text NOT NULL CHECK (description = btrim(description) AND length(description) BETWEEN 1 AND 400),
  quantity numeric NOT NULL CHECK (quantity > 0),
  unit text NOT NULL DEFAULT 'stuk' CHECK (length(unit) BETWEEN 1 AND 20),
  UNIQUE (company_id, delivery_note_id, position),
  FOREIGN KEY (company_id, delivery_note_id) REFERENCES public.company_delivery_notes (company_id, id) ON DELETE CASCADE
);

REVOKE ALL ON public.company_shop_sources, public.company_shop_orders, public.company_draft_invoices, public.company_draft_invoice_lines,
  public.company_delivery_notes, public.company_delivery_note_lines FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.company_shop_sources, public.company_shop_orders, public.company_draft_invoices, public.company_draft_invoice_lines,
  public.company_delivery_notes, public.company_delivery_note_lines TO authenticated;
GRANT ALL ON public.company_shop_sources, public.company_shop_orders, public.company_draft_invoices, public.company_draft_invoice_lines,
  public.company_delivery_notes, public.company_delivery_note_lines TO service_role;

ALTER TABLE public.company_shop_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_shop_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_draft_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_draft_invoice_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_delivery_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_delivery_note_lines ENABLE ROW LEVEL SECURITY;

-- Winkels, bestellingen en conceptfacturen (met bedragen en klantgegevens van de winkel): alleen de zaakvoerder.
CREATE POLICY "winkels lezen" ON public.company_shop_sources FOR SELECT TO authenticated
  USING (company_id IN (SELECT public.my_owner_company_ids()));
CREATE POLICY "bestellingen lezen" ON public.company_shop_orders FOR SELECT TO authenticated
  USING (company_id IN (SELECT public.my_owner_company_ids()));
CREATE POLICY "conceptfacturen lezen" ON public.company_draft_invoices FOR SELECT TO authenticated
  USING (company_id IN (SELECT public.my_owner_company_ids()));
CREATE POLICY "conceptfactuurregels lezen" ON public.company_draft_invoice_lines FOR SELECT TO authenticated
  USING (company_id IN (SELECT public.my_owner_company_ids()));
-- Leverbonnen (zonder prijzen): zaakvoerder en planner. Uitvoerders hebben in deze versie geen leverbonnen.
CREATE POLICY "leverbonnen lezen" ON public.company_delivery_notes FOR SELECT TO authenticated
  USING (company_id IN (SELECT public.my_manager_company_ids()));
CREATE POLICY "leverbonregels lezen" ON public.company_delivery_note_lines FOR SELECT TO authenticated
  USING (company_id IN (SELECT public.my_manager_company_ids()));

-- ---------- Instellingen ----------

-- Zaakvoerder: documentmodus, voorvoegsel van de leverbonnummers en webshopbestellingen aan of uit.
-- Bestaande bonnen en bestellingen blijven bestaan en leesbaar.
CREATE FUNCTION public.company_set_document_mode(_company uuid, _mode text, _delivery_prefix text, _shop_orders boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM public.company_require(_company, ARRAY['owner']);
  IF _mode IS NULL OR _mode NOT IN ('werkbonnen', 'leverbonnen', 'beide') THEN RAISE EXCEPTION 'Onbekende documentkeuze' USING ERRCODE = '22023'; END IF;
  IF upper(btrim(coalesce(_delivery_prefix, ''))) !~ '^[A-Z0-9]{1,6}$' THEN RAISE EXCEPTION 'Het voorvoegsel bestaat uit 1 tot 6 letters of cijfers' USING ERRCODE = '22023'; END IF;
  UPDATE public.companies SET document_mode = _mode, delivery_note_prefix = upper(btrim(_delivery_prefix)),
         shop_orders_enabled = coalesce(_shop_orders, false) WHERE id = _company;
  PERFORM public.company_log(_company, 'documentkeuze_gewijzigd', _company);
END $$;

-- Zaakvoerder: een winkel (bron van bestellingen) toevoegen of wijzigen.
CREATE FUNCTION public.company_save_shop_source(_company uuid, _id uuid, _name text, _platform text, _active boolean) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE _out uuid;
BEGIN
  PERFORM public.company_require(_company, ARRAY['owner']);
  IF length(btrim(coalesce(_name, ''))) < 1 THEN RAISE EXCEPTION 'Vul de naam van de winkel in' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.company_shop_sources WHERE company_id = _company AND lower(name) = lower(btrim(_name)) AND id IS DISTINCT FROM _id) THEN
    RAISE EXCEPTION 'Er bestaat al een winkel met deze naam' USING ERRCODE = '23505';
  END IF;
  IF _id IS NULL THEN
    INSERT INTO public.company_shop_sources (company_id, name, platform, active)
    VALUES (_company, btrim(_name), coalesce(nullif(btrim(coalesce(_platform, '')), ''), 'onbekend'), coalesce(_active, true)) RETURNING id INTO _out;
  ELSE
    UPDATE public.company_shop_sources SET name = btrim(_name), platform = coalesce(nullif(btrim(coalesce(_platform, '')), ''), 'onbekend'),
           active = coalesce(_active, true)
     WHERE company_id = _company AND id = _id RETURNING id INTO _out;
    IF _out IS NULL THEN RAISE EXCEPTION 'Deze winkel hoort niet bij dit bedrijf' USING ERRCODE = '42501'; END IF;
  END IF;
  PERFORM public.company_log(_company, 'winkel_bewaard', _out);
  RETURN _out;
END $$;

-- ---------- Bestellingen lezen uit het neutrale formaat ----------

-- Een bedrag of aantal uit de bestelling, als getal of als tekst met een punt; iets anders telt als ontbrekend.
CREATE FUNCTION public.company_amount(_v jsonb) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN jsonb_typeof(_v) = 'number' THEN (_v #>> '{}')::numeric
              WHEN jsonb_typeof(_v) = 'string' AND (_v #>> '{}') ~ '^-?[0-9]{1,12}(\.[0-9]{1,6})?$' THEN (_v #>> '{}')::numeric END
$$;
CREATE FUNCTION public.company_text(_v jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN jsonb_typeof(_v) IN ('string', 'number') THEN btrim(_v #>> '{}') ELSE '' END
$$;

-- Alles wat een bestelling onvolledig of afwijkend maakt. Leeg = volledig en sluitend.
-- Er wordt niets herrekend of afgerond: de bedragen van de winkel moeten zelf optellen tot het totaal.
CREATE FUNCTION public.company_order_problems(_p jsonb) RETURNS text[]
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  _out text[] := '{}'; _line jsonb; _part jsonb; _i integer := 0; _sums boolean := true;
  _net numeric := 0; _tax numeric := 0; _total numeric := 0; _n numeric; _t numeric; _g numeric;
BEGIN
  IF jsonb_typeof(_p) IS DISTINCT FROM 'object' THEN RETURN ARRAY['De bestelling is geen geldig record']; END IF;
  IF public.company_amount(_p -> 'version') IS DISTINCT FROM 1 THEN _out := _out || 'Onbekende versie van het bestelformaat'::text; END IF;
  IF public.company_text(_p -> 'order_reference') = '' THEN _out := _out || 'Bestelreferentie ontbreekt'::text; END IF;
  IF (_p -> 'confirmed') IS DISTINCT FROM 'true'::jsonb THEN _out := _out || 'De bestelling is niet bevestigd'::text; END IF;
  IF public.company_text(_p -> 'currency') !~ '^[A-Z]{3}$' THEN _out := _out || 'Munteenheid ontbreekt of is ongeldig'::text; END IF;
  IF public.company_text(_p #> '{customer,name}') = '' THEN _out := _out || 'Naam van de klant ontbreekt'::text; END IF;

  IF jsonb_typeof(_p -> 'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(_p -> 'lines') = 0 THEN
    _out := _out || 'Artikelen ontbreken'::text; _sums := false;
  ELSIF jsonb_array_length(_p -> 'lines') > 500 THEN
    _out := _out || 'Te veel artikelen'::text; _sums := false;
  ELSE
    FOR _line IN SELECT value FROM jsonb_array_elements(_p -> 'lines') LOOP
      _i := _i + 1;
      _n := public.company_amount(_line -> 'net'); _t := public.company_amount(_line -> 'tax'); _g := public.company_amount(_line -> 'total');
      IF public.company_text(_line -> 'description') = '' THEN _out := _out || format('Artikel %s: omschrijving ontbreekt', _i); END IF;
      IF coalesce(public.company_amount(_line -> 'quantity'), 0) <= 0 THEN _out := _out || format('Artikel %s: aantal ontbreekt of is niet positief', _i); END IF;
      IF public.company_amount(_line -> 'tax_rate') IS NULL THEN _out := _out || format('Artikel %s: btw-tarief ontbreekt', _i); END IF;
      IF _n IS NULL OR _t IS NULL OR _g IS NULL THEN
        _out := _out || format('Artikel %s: bedrag ontbreekt', _i); _sums := false;
      ELSE
        IF _n + _t <> _g THEN _out := _out || format('Artikel %s: netto en btw geven niet het totaal', _i); END IF;
        IF _n < 0 OR _g < 0 THEN _out := _out || format('Artikel %s: negatief bedrag', _i); END IF;
        _net := _net + _n; _tax := _tax + _t; _total := _total + _g;
      END IF;
    END LOOP;
  END IF;

  _part := _p -> 'shipping';
  IF jsonb_typeof(_part) = 'object' THEN
    _n := public.company_amount(_part -> 'net'); _t := public.company_amount(_part -> 'tax'); _g := public.company_amount(_part -> 'total');
    IF _n IS NULL OR _t IS NULL OR _g IS NULL THEN _out := _out || 'Verzending: bedrag ontbreekt'::text; _sums := false;
    ELSE
      IF _n + _t <> _g THEN _out := _out || 'Verzending: netto en btw geven niet het totaal'::text; END IF;
      IF _n < 0 OR _g < 0 THEN _out := _out || 'Verzending: negatief bedrag'::text; END IF;
      _net := _net + _n; _tax := _tax + _t; _total := _total + _g;
    END IF;
  ELSIF jsonb_typeof(_part) IS NOT NULL AND jsonb_typeof(_part) <> 'null' THEN
    _out := _out || 'Verzending is niet leesbaar'::text; _sums := false;
  END IF;

  -- Korting op de hele bestelling: positieve bedragen die van het totaal afgaan.
  _part := _p -> 'discount';
  IF jsonb_typeof(_part) = 'object' THEN
    _n := public.company_amount(_part -> 'net'); _t := public.company_amount(_part -> 'tax'); _g := public.company_amount(_part -> 'total');
    IF _n IS NULL OR _t IS NULL OR _g IS NULL THEN _out := _out || 'Korting: bedrag ontbreekt'::text; _sums := false;
    ELSE
      IF _n + _t <> _g THEN _out := _out || 'Korting: netto en btw geven niet het totaal'::text; END IF;
      IF _n < 0 OR _g < 0 THEN _out := _out || 'Korting: negatief bedrag'::text; END IF;
      _net := _net - _n; _tax := _tax - _t; _total := _total - _g;
    END IF;
  ELSIF jsonb_typeof(_part) IS NOT NULL AND jsonb_typeof(_part) <> 'null' THEN
    _out := _out || 'Korting is niet leesbaar'::text; _sums := false;
  END IF;

  _n := public.company_amount(_p #> '{totals,net}'); _t := public.company_amount(_p #> '{totals,tax}'); _g := public.company_amount(_p #> '{totals,total}');
  IF _n IS NULL OR _t IS NULL OR _g IS NULL THEN
    _out := _out || 'Totalen ontbreken'::text;
  ELSE
    IF _g < 0 THEN _out := _out || 'Negatief totaal wordt niet automatisch verwerkt'::text; END IF;
    IF _sums THEN
      IF _n <> _net THEN _out := _out || 'Nettototaal wijkt af van de som van de regels'::text; END IF;
      IF _t <> _tax THEN _out := _out || 'Btw-totaal wijkt af van de som van de regels'::text; END IF;
      IF _g <> _total THEN _out := _out || 'Eindtotaal wijkt af van de som van de regels'::text; END IF;
    END IF;
  END IF;
  RETURN _out;
END $$;

-- Interne kern van het inlezen. Eén bewerking: bestelling vastleggen, dubbels herkennen en zo nodig de conceptfactuur maken.
--   * nieuwe, volledige, bevestigde bestelling  -> 'concept_klaar' met precies één conceptfactuur;
--   * onvolledig, afwijkend of niet bevestigd   -> 'te_controleren', geen conceptfactuur;
--   * al elders gefactureerd                    -> 'elders_gefactureerd', geen conceptfactuur;
--   * dezelfde bestelling opnieuw               -> teller omhoog; een bestelling die nog te controleren was neemt de
--     nieuwste melding over (en krijgt dan haar conceptfactuur); een verwerkte bestelling verandert nooit meer,
--     een afwijkende herhaling wordt alleen als opmerking genoteerd.
CREATE FUNCTION public.company_ingest_order(_company uuid, _source uuid, _payload jsonb, _via text, _actor uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  _ext text; _hash text; _problems text[]; _status text; _email text; _customer uuid; _draft uuid;
  _order public.company_shop_orders%ROWTYPE; _duplicate boolean := false;
  _changed constant text := 'Een latere melding van de winkel wijkt af van de bewaarde bestelling';
BEGIN
  IF NOT (SELECT shop_orders_enabled FROM public.companies WHERE id = _company) THEN
    RAISE EXCEPTION 'Webshopbestellingen staan uit voor dit bedrijf' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.company_shop_sources WHERE company_id = _company AND id = _source AND active) THEN
    RAISE EXCEPTION 'Kies een actieve winkel van het eigen bedrijf' USING ERRCODE = '42501';
  END IF;
  IF _payload IS NULL OR jsonb_typeof(_payload) <> 'object' THEN RAISE EXCEPTION 'De bestelling is geen geldig record' USING ERRCODE = '22023'; END IF;
  IF length(_payload::text) > 200000 THEN RAISE EXCEPTION 'De bestelling is te groot' USING ERRCODE = '22023'; END IF;
  -- Zonder het bestelnummer van de winkel is een dubbel niet te herkennen; zo'n melding wordt geweigerd, niet bewaard.
  _ext := public.company_text(_payload -> 'external_order_id');
  IF _ext = '' OR length(_ext) > 200 THEN RAISE EXCEPTION 'Het bestelnummer van de winkel ontbreekt' USING ERRCODE = '22023'; END IF;

  _hash := md5(_payload::text);
  _problems := public.company_order_problems(_payload);
  _status := CASE
    WHEN (_payload -> 'invoiced_elsewhere') = 'true'::jsonb OR public.company_text(_payload -> 'external_invoice_reference') <> '' THEN 'elders_gefactureerd'
    WHEN cardinality(_problems) > 0 THEN 'te_controleren'
    ELSE 'concept_klaar' END;
  _email := public.company_text(_payload #> '{customer,email}');
  -- Koppelen aan een bestaande klant alleen bij precies één klant met hetzelfde e-mailadres.
  IF _email <> '' AND (SELECT count(*) FROM public.company_customers WHERE company_id = _company AND lower(email) = lower(_email)) = 1 THEN
    SELECT id INTO _customer FROM public.company_customers WHERE company_id = _company AND lower(email) = lower(_email);
  END IF;

  INSERT INTO public.company_shop_orders (company_id, source_id, external_order_id, order_reference, status, review_reasons, currency,
         grand_total, customer_name, customer_email, customer_id, payload, payload_hash, received_via, received_by)
  VALUES (_company, _source, _ext, left(public.company_text(_payload -> 'order_reference'), 120), _status, _problems,
          left(public.company_text(_payload -> 'currency'), 10), public.company_amount(_payload #> '{totals,total}'),
          left(public.company_text(_payload #> '{customer,name}'), 160), left(_email, 200), _customer, _payload, _hash, _via, _actor)
  ON CONFLICT (company_id, source_id, external_order_id) DO NOTHING
  RETURNING * INTO _order;

  IF _order.id IS NULL THEN
    _duplicate := true;
    SELECT * INTO _order FROM public.company_shop_orders
     WHERE company_id = _company AND source_id = _source AND external_order_id = _ext FOR UPDATE;
    IF _order.status = 'te_controleren' THEN
      UPDATE public.company_shop_orders SET order_reference = left(public.company_text(_payload -> 'order_reference'), 120), status = _status,
             review_reasons = _problems, currency = left(public.company_text(_payload -> 'currency'), 10),
             grand_total = public.company_amount(_payload #> '{totals,total}'), customer_name = left(public.company_text(_payload #> '{customer,name}'), 160),
             customer_email = left(_email, 200), customer_id = _customer, payload = _payload, payload_hash = _hash,
             duplicate_events = duplicate_events + 1
       WHERE id = _order.id RETURNING * INTO _order;
    ELSE
      UPDATE public.company_shop_orders SET duplicate_events = duplicate_events + 1,
             review_reasons = CASE WHEN payload_hash <> _hash AND NOT (_changed = ANY (review_reasons)) THEN review_reasons || _changed ELSE review_reasons END
       WHERE id = _order.id RETURNING * INTO _order;
      RETURN jsonb_build_object('order', _order.id, 'status', _order.status, 'duplicate', true);
    END IF;
  END IF;

  IF _order.status = 'concept_klaar' THEN
    INSERT INTO public.company_draft_invoices (company_id, shop_order_id, order_reference, currency, customer_id, customer_name, customer_email,
           customer_vat_number, street, house_number, postal_code, city, country,
           shipping_description, shipping_net, shipping_tax_rate, shipping_tax, shipping_total,
           discount_description, discount_net, discount_tax, discount_total, net_total, tax_total, grand_total)
    VALUES (_company, _order.id, _order.order_reference, _order.currency, _order.customer_id, _order.customer_name, _order.customer_email,
           public.company_text(_payload #> '{customer,vat_number}'),
           public.company_text(_payload #> '{shipping_address,street}'), public.company_text(_payload #> '{shipping_address,house_number}'),
           public.company_text(_payload #> '{shipping_address,postal_code}'), public.company_text(_payload #> '{shipping_address,city}'),
           public.company_text(_payload #> '{shipping_address,country}'),
           public.company_text(_payload #> '{shipping,description}'), public.company_amount(_payload #> '{shipping,net}'),
           public.company_amount(_payload #> '{shipping,tax_rate}'), public.company_amount(_payload #> '{shipping,tax}'), public.company_amount(_payload #> '{shipping,total}'),
           public.company_text(_payload #> '{discount,description}'), public.company_amount(_payload #> '{discount,net}'),
           public.company_amount(_payload #> '{discount,tax}'), public.company_amount(_payload #> '{discount,total}'),
           public.company_amount(_payload #> '{totals,net}'), public.company_amount(_payload #> '{totals,tax}'), public.company_amount(_payload #> '{totals,total}'))
    RETURNING id INTO _draft;
    INSERT INTO public.company_draft_invoice_lines (company_id, draft_invoice_id, position, sku, description, quantity, unit_price, discount, tax_rate, net, tax, total)
    SELECT _company, _draft, l.ordinality, public.company_text(l.value -> 'sku'), public.company_text(l.value -> 'description'),
           public.company_amount(l.value -> 'quantity'), public.company_amount(l.value -> 'unit_price'), public.company_amount(l.value -> 'discount'),
           public.company_amount(l.value -> 'tax_rate'), public.company_amount(l.value -> 'net'), public.company_amount(l.value -> 'tax'),
           public.company_amount(l.value -> 'total')
      FROM jsonb_array_elements(_payload -> 'lines') WITH ORDINALITY AS l(value, ordinality);
  END IF;
  INSERT INTO public.company_audit (company_id, actor, action, subject_id) VALUES (_company, _actor, 'bestelling_' || _order.status, _order.id);
  RETURN jsonb_build_object('order', _order.id, 'status', _order.status, 'duplicate', _duplicate);
END $$;
REVOKE ALL ON FUNCTION public.company_amount(jsonb), public.company_text(jsonb), public.company_order_problems(jsonb),
  public.company_ingest_order(uuid, uuid, jsonb, text, uuid) FROM PUBLIC, anon, authenticated;

-- Zaakvoerder: een bevestigde bestelling in het neutrale formaat zelf inlezen (proef en noodgeval).
CREATE FUNCTION public.company_intake_shop_order(_company uuid, _source uuid, _payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM public.company_require(_company, ARRAY['owner']);
  RETURN public.company_ingest_order(_company, _source, _payload, 'handmatig', (SELECT auth.uid()));
END $$;

-- ---------- Leverbonnen ----------

-- Interne controle en opslag van de regels van een leverbon: artikel en aantal, nooit een prijs.
CREATE FUNCTION public.company_put_delivery_lines(_company uuid, _note uuid, _lines jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE _line jsonb; _i integer := 0;
BEGIN
  IF _lines IS NULL OR jsonb_typeof(_lines) <> 'array' OR jsonb_array_length(_lines) = 0 THEN
    RAISE EXCEPTION 'Voeg minstens één artikel toe' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(_lines) > 200 THEN RAISE EXCEPTION 'Te veel artikelen op één leverbon' USING ERRCODE = '22023'; END IF;
  FOR _line IN SELECT value FROM jsonb_array_elements(_lines) LOOP
    _i := _i + 1;
    IF public.company_text(_line -> 'description') = '' OR length(public.company_text(_line -> 'description')) > 400 THEN
      RAISE EXCEPTION 'Vul bij elk artikel een omschrijving in' USING ERRCODE = '22023';
    END IF;
    IF coalesce(public.company_amount(_line -> 'quantity'), 0) <= 0 THEN
      RAISE EXCEPTION 'Vul bij elk artikel een aantal groter dan nul in' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.company_delivery_note_lines (company_id, delivery_note_id, position, sku, description, quantity, unit)
    VALUES (_company, _note, _i, left(public.company_text(_line -> 'sku'), 80), public.company_text(_line -> 'description'),
            public.company_amount(_line -> 'quantity'), coalesce(nullif(left(public.company_text(_line -> 'unit'), 20), ''), 'stuk'));
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.company_put_delivery_lines(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;

-- Interne aanmaak: nummer en leverbon in dezelfde bewerking, eigen reeks per bedrijf.
CREATE FUNCTION public.company_new_delivery_note(_company uuid, _customer uuid, _street text, _house_number text, _postal_code text, _city text,
  _delivery_date date, _order_reference text, _notes text, _lines jsonb, _order uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE _number integer; _out uuid;
BEGIN
  IF (SELECT document_mode FROM public.companies WHERE id = _company) = 'werkbonnen' THEN
    RAISE EXCEPTION 'Dit bedrijf werkt niet met leverbonnen' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.company_customers WHERE company_id = _company AND id = _customer) THEN
    RAISE EXCEPTION 'Kies een klant van het eigen bedrijf' USING ERRCODE = '42501';
  END IF;
  IF length(coalesce(_order_reference, '')) > 120 OR length(coalesce(_notes, '')) > 4000 THEN RAISE EXCEPTION 'De tekst is te lang' USING ERRCODE = '22023'; END IF;
  UPDATE public.company_counters SET next_delivery_note_number = next_delivery_note_number + 1
   WHERE company_id = _company RETURNING next_delivery_note_number - 1 INTO _number;
  IF _number IS NULL THEN RAISE EXCEPTION 'Nummering ontbreekt voor dit bedrijf' USING ERRCODE = '55000'; END IF;
  INSERT INTO public.company_delivery_notes (company_id, number, customer_id, street, house_number, postal_code, city, delivery_date,
         order_reference, notes, shop_order_id, created_by)
  VALUES (_company, _number, _customer, btrim(coalesce(_street, '')), btrim(coalesce(_house_number, '')), btrim(coalesce(_postal_code, '')),
          btrim(coalesce(_city, '')), _delivery_date, btrim(coalesce(_order_reference, '')), btrim(coalesce(_notes, '')), _order, (SELECT auth.uid()))
  RETURNING id INTO _out;
  PERFORM public.company_put_delivery_lines(_company, _out, _lines);
  PERFORM public.company_log(_company, 'leverbon_aangemaakt', _out);
  RETURN _out;
END $$;
REVOKE ALL ON FUNCTION public.company_new_delivery_note(uuid, uuid, text, text, text, text, date, text, text, jsonb, uuid) FROM PUBLIC, anon, authenticated;

-- Zaakvoerder of planner: leverbon aanmaken (_id leeg) of wijzigen zolang hij niet geleverd is. Een planning is niet nodig.
CREATE FUNCTION public.company_save_delivery_note(_company uuid, _id uuid, _customer uuid, _street text, _house_number text, _postal_code text,
  _city text, _delivery_date date, _order_reference text, _notes text, _lines jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE _status text;
BEGIN
  PERFORM public.company_require(_company, ARRAY['owner', 'planner']);
  IF _id IS NULL THEN
    RETURN public.company_new_delivery_note(_company, _customer, _street, _house_number, _postal_code, _city, _delivery_date, _order_reference, _notes, _lines, NULL);
  END IF;
  SELECT status INTO _status FROM public.company_delivery_notes WHERE company_id = _company AND id = _id FOR UPDATE;
  IF _status IS NULL THEN RAISE EXCEPTION 'Deze leverbon hoort niet bij dit bedrijf' USING ERRCODE = '42501'; END IF;
  IF _status = 'geleverd' THEN RAISE EXCEPTION 'Een geleverde leverbon kan niet meer gewijzigd worden' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.company_customers WHERE company_id = _company AND id = _customer) THEN
    RAISE EXCEPTION 'Kies een klant van het eigen bedrijf' USING ERRCODE = '42501';
  END IF;
  IF length(coalesce(_order_reference, '')) > 120 OR length(coalesce(_notes, '')) > 4000 THEN RAISE EXCEPTION 'De tekst is te lang' USING ERRCODE = '22023'; END IF;
  UPDATE public.company_delivery_notes SET customer_id = _customer, street = btrim(coalesce(_street, '')), house_number = btrim(coalesce(_house_number, '')),
         postal_code = btrim(coalesce(_postal_code, '')), city = btrim(coalesce(_city, '')), delivery_date = _delivery_date,
         order_reference = btrim(coalesce(_order_reference, '')), notes = btrim(coalesce(_notes, ''))
   WHERE company_id = _company AND id = _id;
  DELETE FROM public.company_delivery_note_lines WHERE company_id = _company AND delivery_note_id = _id;
  PERFORM public.company_put_delivery_lines(_company, _id, _lines);
  PERFORM public.company_log(_company, 'leverbon_gewijzigd', _id);
  RETURN _id;
END $$;

-- Zaakvoerder of planner: status van een leverbon. 'geleverd' is definitief.
CREATE FUNCTION public.company_set_delivery_note_status(_company uuid, _id uuid, _status text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE _current text;
BEGIN
  PERFORM public.company_require(_company, ARRAY['owner', 'planner']);
  IF _status IS NULL OR _status NOT IN ('concept', 'klaar', 'geleverd') THEN RAISE EXCEPTION 'Onbekende status' USING ERRCODE = '22023'; END IF;
  SELECT status INTO _current FROM public.company_delivery_notes WHERE company_id = _company AND id = _id FOR UPDATE;
  IF _current IS NULL THEN RAISE EXCEPTION 'Deze leverbon hoort niet bij dit bedrijf' USING ERRCODE = '42501'; END IF;
  IF _current = 'geleverd' THEN RAISE EXCEPTION 'Deze leverbon is al geleverd' USING ERRCODE = '22023'; END IF;
  UPDATE public.company_delivery_notes SET status = _status, delivered_at = CASE WHEN _status = 'geleverd' THEN now() END
   WHERE company_id = _company AND id = _id;
  PERFORM public.company_log(_company, 'leverbon_' || _status, _id);
END $$;

-- Zaakvoerder: leverbon uit een verwerkte bestelling (artikelen en aantallen, geen bedragen). Bestaat hij al, dan komt dezelfde terug.
-- Is de bestelling nog niet aan een klant gekoppeld, dan ontstaat de klant uit de gegevens van de bestelling.
CREATE FUNCTION public.company_delivery_note_from_order(_company uuid, _order uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE _o public.company_shop_orders%ROWTYPE; _out uuid; _customer uuid;
BEGIN
  PERFORM public.company_require(_company, ARRAY['owner']);
  SELECT * INTO _o FROM public.company_shop_orders WHERE company_id = _company AND id = _order FOR UPDATE;
  IF _o.id IS NULL THEN RAISE EXCEPTION 'Deze bestelling hoort niet bij dit bedrijf' USING ERRCODE = '42501'; END IF;
  SELECT id INTO _out FROM public.company_delivery_notes WHERE company_id = _company AND shop_order_id = _order;
  IF _out IS NOT NULL THEN RETURN _out; END IF;
  IF _o.status = 'te_controleren' OR cardinality(public.company_order_problems(_o.payload)) > 0 THEN
    RAISE EXCEPTION 'Deze bestelling moet eerst gecontroleerd worden' USING ERRCODE = '22023';
  END IF;
  _customer := _o.customer_id;
  IF _customer IS NULL THEN
    INSERT INTO public.company_customers (company_id, name, street, house_number, postal_code, city, email)
    VALUES (_company, _o.customer_name, public.company_text(_o.payload #> '{shipping_address,street}'),
            public.company_text(_o.payload #> '{shipping_address,house_number}'), public.company_text(_o.payload #> '{shipping_address,postal_code}'),
            public.company_text(_o.payload #> '{shipping_address,city}'), _o.customer_email)
    RETURNING id INTO _customer;
    UPDATE public.company_shop_orders SET customer_id = _customer WHERE id = _o.id;
    UPDATE public.company_draft_invoices SET customer_id = _customer WHERE company_id = _company AND shop_order_id = _o.id;
  END IF;
  RETURN public.company_new_delivery_note(_company, _customer,
    public.company_text(_o.payload #> '{shipping_address,street}'), public.company_text(_o.payload #> '{shipping_address,house_number}'),
    public.company_text(_o.payload #> '{shipping_address,postal_code}'), public.company_text(_o.payload #> '{shipping_address,city}'),
    NULL, _o.order_reference, '',
    (SELECT jsonb_agg(jsonb_build_object('sku', l.value -> 'sku', 'description', l.value -> 'description', 'quantity', l.value -> 'quantity') ORDER BY l.ordinality)
       FROM jsonb_array_elements(_o.payload -> 'lines') WITH ORDINALITY AS l(value, ordinality)),
    _o.id);
END $$;

REVOKE ALL ON FUNCTION
  public.company_set_document_mode(uuid, text, text, boolean),
  public.company_save_shop_source(uuid, uuid, text, text, boolean),
  public.company_intake_shop_order(uuid, uuid, jsonb),
  public.company_save_delivery_note(uuid, uuid, uuid, text, text, text, text, date, text, text, jsonb),
  public.company_set_delivery_note_status(uuid, uuid, text),
  public.company_delivery_note_from_order(uuid, uuid)
FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  public.company_set_document_mode(uuid, text, text, boolean),
  public.company_save_shop_source(uuid, uuid, text, text, boolean),
  public.company_intake_shop_order(uuid, uuid, jsonb),
  public.company_save_delivery_note(uuid, uuid, uuid, text, text, text, text, date, text, text, jsonb),
  public.company_set_delivery_note_status(uuid, uuid, text),
  public.company_delivery_note_from_order(uuid, uuid)
TO authenticated;

-- Ingang voor een latere serverkoppeling per platform (na controle van de handtekening van dat platform).
-- Niet uitvoerbaar voor ingelogde gebruikers of bezoekers; er is in deze versie geen enkele aanroeper.
CREATE FUNCTION public.platform_intake_shop_order(_company uuid, _source uuid, _payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = _company AND active) THEN RAISE EXCEPTION 'Onbekend bedrijf'; END IF;
  RETURN public.company_ingest_order(_company, _source, _payload, 'koppeling', NULL);
END $$;
REVOKE ALL ON FUNCTION public.platform_intake_shop_order(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.platform_intake_shop_order(uuid, uuid, jsonb) TO service_role;
