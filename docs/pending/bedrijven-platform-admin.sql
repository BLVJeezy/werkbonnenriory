-- =====================================================================================
-- Platformbeheer voor de aparte bedrijvenbackend — NIET TOEGEPAST.
-- Volgorde: bedrijven_pilot.sql, bedrijven-newsletter-provider.sql, daarna dit bestand.
-- Nooit uitvoeren op de bestaande werkbonnendatabase; het eerste blok weigert dat zelf.
--
--   * platformbeheerders staan in een eigen tabel die niemand via de app kan lezen of schrijven;
--     een beheerder toevoegen kan alleen in de databaseconsole van de bedrijvenbackend;
--   * elke platformfunctie kijkt zelf na of de aanvrager een actieve platformbeheerder is;
--   * het beheer ziet bedrijven, toegangen en onderdelen, nooit klanten, werkbonnen of documenten;
--   * een onderdeel uitschakelen verbergt het en blokkeert wijzigingen; er wordt niets gewist.
-- =====================================================================================
DO $$ BEGIN
  IF to_regclass('public.work_orders') IS NOT NULL OR to_regclass('public.user_roles') IS NOT NULL
     OR to_regclass('public.company_members') IS NULL THEN
    RAISE EXCEPTION 'Dit bestand hoort alleen in de aparte bedrijvenbackend';
  END IF;
END $$;

CREATE TABLE public.platform_admins (
  user_id uuid PRIMARY KEY,
  display_name text NOT NULL CHECK (display_name = btrim(display_name) AND length(display_name) BETWEEN 1 AND 80),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.platform_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor uuid NOT NULL,
  action text NOT NULL,
  company_id uuid,
  subject_id uuid,
  detail text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_audit_company_idx ON public.platform_audit (company_id, created_at DESC);
REVOKE ALL ON public.platform_admins, public.platform_audit FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.platform_admins, public.platform_audit TO service_role;
ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_audit ENABLE ROW LEVEL SECURITY;
-- Bewust geen leesregels: alleen de functies hieronder komen aan deze tabellen.

-- ---------- Onderdelen per bedrijf ----------
ALTER TABLE public.companies ADD COLUMN modules_off text[] NOT NULL DEFAULT '{}'
  CHECK (modules_off <@ ARRAY['werkbonnen', 'leverbonnen', 'bestellingen', 'nieuwsbrief']);

-- Geldt voor elke schrijfweg, ook voor de functies van het bedrijf zelf en de serverkoppeling.
CREATE FUNCTION public.company_module_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.companies c WHERE c.id = NEW.company_id AND TG_ARGV[0] = ANY (c.modules_off)) THEN
    RAISE EXCEPTION 'Dit onderdeel is uitgeschakeld voor uw bedrijf' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION public.company_newsletter_module_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.newsletter_provider IS DISTINCT FROM OLD.newsletter_provider AND 'nieuwsbrief' = ANY (NEW.modules_off) THEN
    RAISE EXCEPTION 'Dit onderdeel is uitgeschakeld voor uw bedrijf' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.company_module_guard(), public.company_newsletter_module_guard() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER module_werkbonnen BEFORE INSERT OR UPDATE ON public.company_work_orders
  FOR EACH ROW EXECUTE FUNCTION public.company_module_guard('werkbonnen');
CREATE TRIGGER module_leverbonnen BEFORE INSERT OR UPDATE ON public.company_delivery_notes
  FOR EACH ROW EXECUTE FUNCTION public.company_module_guard('leverbonnen');
CREATE TRIGGER module_leverbonnen BEFORE INSERT OR UPDATE ON public.company_delivery_note_lines
  FOR EACH ROW EXECUTE FUNCTION public.company_module_guard('leverbonnen');
CREATE TRIGGER module_bestellingen BEFORE INSERT OR UPDATE ON public.company_shop_sources
  FOR EACH ROW EXECUTE FUNCTION public.company_module_guard('bestellingen');
CREATE TRIGGER module_bestellingen BEFORE INSERT OR UPDATE ON public.company_shop_orders
  FOR EACH ROW EXECUTE FUNCTION public.company_module_guard('bestellingen');
CREATE TRIGGER module_bestellingen BEFORE INSERT OR UPDATE ON public.company_draft_invoices
  FOR EACH ROW EXECUTE FUNCTION public.company_module_guard('bestellingen');
CREATE TRIGGER module_nieuwsbrief BEFORE UPDATE ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.company_newsletter_module_guard();

-- ---------- Interne controle ----------
-- Dezelfde melding als elders, zodat niemand kan raden of dit beheer bestaat.
CREATE FUNCTION public.platform_require() RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE _me uuid := (SELECT auth.uid());
BEGIN
  IF _me IS NULL OR NOT EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = _me AND a.active) THEN
    RAISE EXCEPTION 'Geen toegang' USING ERRCODE = '42501';
  END IF;
  RETURN _me;
END $$;
CREATE FUNCTION public.platform_log(_actor uuid, _action text, _company uuid, _subject uuid, _detail text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.platform_audit (actor, action, company_id, subject_id, detail) VALUES (_actor, _action, _company, _subject, coalesce(_detail, ''))
$$;
CREATE FUNCTION public.platform_login_id(_email text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE _id uuid;
BEGIN
  SELECT u.id INTO _id FROM auth.users u WHERE lower(u.email) = lower(btrim(coalesce(_email, ''))) LIMIT 1;
  IF _id IS NULL THEN RAISE EXCEPTION 'Er bestaat nog geen login met dit e-mailadres' USING ERRCODE = '22023'; END IF;
  RETURN _id;
END $$;
REVOKE ALL ON FUNCTION public.platform_require(), public.platform_log(uuid, text, uuid, uuid, text), public.platform_login_id(text) FROM PUBLIC, anon, authenticated;

-- ---------- Lezen ----------
CREATE FUNCTION public.platform_admin_whoami() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE _me uuid := public.platform_require();
BEGIN
  RETURN (SELECT jsonb_build_object('display_name', a.display_name) FROM public.platform_admins a WHERE a.user_id = _me);
END $$;

-- Alleen bedrijf, status, onderdelen en aantallen logins; geen gegevens uit de werking van het bedrijf.
CREATE FUNCTION public.platform_admin_overview() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM public.platform_require();
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id, 'name', c.name, 'org_number', c.org_number, 'active', c.active, 'created_at', c.created_at,
      'modules_off', to_jsonb(c.modules_off),
      'members', (SELECT count(*) FROM public.company_members m WHERE m.company_id = c.id AND m.active),
      'owners', (SELECT count(*) FROM public.company_members m WHERE m.company_id = c.id AND m.active AND m.role = 'owner')
    ) ORDER BY lower(c.name)), '[]'::jsonb) FROM public.companies c);
END $$;

CREATE FUNCTION public.platform_admin_company(_company uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE _out jsonb;
BEGIN
  PERFORM public.platform_require();
  SELECT jsonb_build_object(
    'company', jsonb_build_object('id', c.id, 'name', c.name, 'org_number', c.org_number, 'active', c.active,
      'created_at', c.created_at, 'modules_off', to_jsonb(c.modules_off)),
    'members', (SELECT coalesce(jsonb_agg(jsonb_build_object('user_id', m.user_id, 'email', coalesce(u.email, ''),
        'display_name', m.display_name, 'role', m.role, 'active', m.active) ORDER BY lower(m.display_name)), '[]'::jsonb)
      FROM public.company_members m LEFT JOIN auth.users u ON u.id = m.user_id WHERE m.company_id = c.id),
    'log', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'action', l.action, 'detail', l.detail, 'created_at', l.created_at) ORDER BY l.id DESC), '[]'::jsonb)
      FROM (SELECT * FROM public.platform_audit p WHERE p.company_id = c.id ORDER BY p.id DESC LIMIT 20) l)
  ) INTO _out FROM public.companies c WHERE c.id = _company;
  IF _out IS NULL THEN RAISE EXCEPTION 'Onbekend bedrijf' USING ERRCODE = '22023'; END IF;
  RETURN _out;
END $$;

-- ---------- Schrijven ----------
-- De login moet al bestaan; het beheer maakt geen logins of wachtwoorden aan.
CREATE FUNCTION public.platform_admin_create_company(_name text, _org_number text, _owner_email text, _owner_name text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE _me uuid := public.platform_require(); _owner uuid; _out uuid;
BEGIN
  IF length(btrim(coalesce(_name, ''))) NOT BETWEEN 2 AND 120 THEN RAISE EXCEPTION 'Vul de naam van het bedrijf in' USING ERRCODE = '22023'; END IF;
  IF length(btrim(coalesce(_owner_name, ''))) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'Vul de naam van de zaakvoerder in' USING ERRCODE = '22023'; END IF;
  IF length(btrim(coalesce(_org_number, ''))) > 40 THEN RAISE EXCEPTION 'Het ondernemingsnummer is te lang' USING ERRCODE = '22023'; END IF;
  _owner := public.platform_login_id(_owner_email);
  INSERT INTO public.companies (name, org_number) VALUES (btrim(_name), nullif(btrim(coalesce(_org_number, '')), '')) RETURNING id INTO _out;
  INSERT INTO public.company_counters (company_id) VALUES (_out);
  INSERT INTO public.company_members (company_id, user_id, role, display_name) VALUES (_out, _owner, 'owner', btrim(_owner_name));
  INSERT INTO public.company_audit (company_id, actor, action, subject_id) VALUES (_out, NULL, 'platform_teamlid_toegevoegd', _owner);
  PERFORM public.platform_log(_me, 'bedrijf_aangemaakt', _out, _owner, btrim(_name));
  RETURN _out;
END $$;

CREATE FUNCTION public.platform_admin_add_member(_company uuid, _email text, _role text, _display_name text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE _me uuid := public.platform_require(); _user uuid;
BEGIN
  PERFORM 1 FROM public.companies WHERE id = _company FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Onbekend bedrijf' USING ERRCODE = '22023'; END IF;
  IF _role IS NULL OR _role NOT IN ('owner', 'planner', 'technician') THEN RAISE EXCEPTION 'Onbekende rol' USING ERRCODE = '22023'; END IF;
  IF length(btrim(coalesce(_display_name, ''))) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'Vul een naam in' USING ERRCODE = '22023'; END IF;
  _user := public.platform_login_id(_email);
  IF EXISTS (SELECT 1 FROM public.company_members WHERE company_id = _company AND user_id = _user) THEN
    RAISE EXCEPTION 'Deze login is al aan dit bedrijf gekoppeld' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.company_members (company_id, user_id, role, display_name) VALUES (_company, _user, _role, btrim(_display_name));
  INSERT INTO public.company_audit (company_id, actor, action, subject_id) VALUES (_company, NULL, 'platform_teamlid_toegevoegd', _user);
  PERFORM public.platform_log(_me, 'toegang_toegevoegd', _company, _user, _role);
  RETURN _user;
END $$;

CREATE FUNCTION public.platform_admin_set_member(_company uuid, _user uuid, _role text, _display_name text, _active boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE _me uuid := public.platform_require();
BEGIN
  PERFORM 1 FROM public.companies WHERE id = _company FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Onbekend bedrijf' USING ERRCODE = '22023'; END IF;
  IF _role IS NULL OR _role NOT IN ('owner', 'planner', 'technician') THEN RAISE EXCEPTION 'Onbekende rol' USING ERRCODE = '22023'; END IF;
  IF length(btrim(coalesce(_display_name, ''))) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'Vul een naam in' USING ERRCODE = '22023'; END IF;
  UPDATE public.company_members SET role = _role, display_name = btrim(_display_name), active = coalesce(_active, true)
   WHERE company_id = _company AND user_id = _user;
  IF NOT FOUND THEN RAISE EXCEPTION 'Deze login hoort niet bij dit bedrijf' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.company_members WHERE company_id = _company AND role = 'owner' AND active) THEN
    RAISE EXCEPTION 'Er moet minstens één actieve zaakvoerder blijven' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.company_audit (company_id, actor, action, subject_id) VALUES (_company, NULL, 'platform_teamlid_gewijzigd', _user);
  PERFORM public.platform_log(_me, 'toegang_gewijzigd', _company, _user, _role || CASE WHEN coalesce(_active, true) THEN '' ELSE ' (niet actief)' END);
END $$;

-- Deactiveren sluit alle logins van het bedrijf af; alle gegevens blijven staan.
CREATE FUNCTION public.platform_admin_set_company_active(_company uuid, _active boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE _me uuid := public.platform_require();
BEGIN
  IF _active IS NULL THEN RAISE EXCEPTION 'Kies actief of niet actief' USING ERRCODE = '22023'; END IF;
  UPDATE public.companies SET active = _active WHERE id = _company;
  IF NOT FOUND THEN RAISE EXCEPTION 'Onbekend bedrijf' USING ERRCODE = '22023'; END IF;
  PERFORM public.platform_log(_me, CASE WHEN _active THEN 'bedrijf_geactiveerd' ELSE 'bedrijf_gedeactiveerd' END, _company, NULL, '');
END $$;

CREATE FUNCTION public.platform_admin_set_modules(_company uuid, _disabled text[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE _me uuid := public.platform_require(); _list text[];
BEGIN
  SELECT coalesce(array_agg(DISTINCT m ORDER BY m), '{}') INTO _list FROM unnest(coalesce(_disabled, '{}')) m;
  IF NOT (_list <@ ARRAY['werkbonnen', 'leverbonnen', 'bestellingen', 'nieuwsbrief']) THEN
    RAISE EXCEPTION 'Onbekend onderdeel' USING ERRCODE = '22023';
  END IF;
  UPDATE public.companies SET modules_off = _list WHERE id = _company;
  IF NOT FOUND THEN RAISE EXCEPTION 'Onbekend bedrijf' USING ERRCODE = '22023'; END IF;
  PERFORM public.platform_log(_me, 'onderdelen_gewijzigd', _company, NULL, CASE WHEN cardinality(_list) = 0 THEN 'alles aan' ELSE 'uit: ' || array_to_string(_list, ', ') END);
END $$;

REVOKE ALL ON FUNCTION
  public.platform_admin_whoami(), public.platform_admin_overview(), public.platform_admin_company(uuid),
  public.platform_admin_create_company(text, text, text, text), public.platform_admin_add_member(uuid, text, text, text),
  public.platform_admin_set_member(uuid, uuid, text, text, boolean), public.platform_admin_set_company_active(uuid, boolean),
  public.platform_admin_set_modules(uuid, text[])
FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  public.platform_admin_whoami(), public.platform_admin_overview(), public.platform_admin_company(uuid),
  public.platform_admin_create_company(text, text, text, text), public.platform_admin_add_member(uuid, text, text, text),
  public.platform_admin_set_member(uuid, uuid, text, text, boolean), public.platform_admin_set_company_active(uuid, boolean),
  public.platform_admin_set_modules(uuid, text[])
TO authenticated;
