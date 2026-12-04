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
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Teller per bedrijf; niemand leest of schrijft dit rechtstreeks.
CREATE TABLE public.company_counters (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  next_work_order_number integer NOT NULL DEFAULT 1 CHECK (next_work_order_number >= 1)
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
