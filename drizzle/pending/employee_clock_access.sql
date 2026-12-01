-- 'Mag in- en uittikken' per medewerker — NOG NIET TOEGEPAST.
-- Staat bewust buiten drizzle/migrations en het journaal. Pas toe NA employee_portal.sql,
-- ongewijzigd, als één migratie. Staat los van employee_role_grants.sql: Planning en Marketing
-- geven nooit het recht om te tikken, en dit bestand raakt die rechten niet.
-- Alles is additief; tk_my_clock en tk_my_work worden vervangen door bewaakte versies.

-- 1. Eén rij per medewerker = een uitdrukkelijke beslissing van de beheerder. Geen rij = geen
--    beslissing = niet toegestaan (fail-closed). ends_on is de laatste dag, inbegrepen, in
--    Brusselse tijd; leeg = tot intrekken.
CREATE TABLE public.tk_employee_clock_access (
  employee_id uuid PRIMARY KEY REFERENCES public.tk_employees(id) ON DELETE CASCADE,
  allowed boolean NOT NULL DEFAULT false,
  ends_on date,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT ALL ON public.tk_employee_clock_access TO service_role;
ALTER TABLE public.tk_employee_clock_access ENABLE ROW LEVEL SECURITY;

-- 2. Historiek, alleen toevoegen. Zonder FK zodat ze blijft bestaan.
CREATE TABLE public.tk_clock_access_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid,
  action text NOT NULL CHECK (action IN (
    'granted', 'revoked', 'auto_revoked', 'shift_closed', 'shift_kept_open', 'clock_out_after_end',
    'kiosk_enforced', 'kiosk_released', 'writer_integrated', 'writer_standalone')),
  ends_on date,
  time_entry_id uuid,
  actor uuid,
  detail text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tk_clock_access_events_employee_idx ON public.tk_clock_access_events (employee_id, created_at DESC);
GRANT ALL ON public.tk_clock_access_events TO service_role;
ALTER TABLE public.tk_clock_access_events ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION public.tk_clock_events_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  RAISE EXCEPTION 'Historiek kan niet gewijzigd of verwijderd worden' USING ERRCODE = '42501';
END $$;
REVOKE ALL ON FUNCTION public.tk_clock_events_append_only() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER tk_clock_access_events_append_only BEFORE UPDATE OR DELETE ON public.tk_clock_access_events
  FOR EACH ROW EXECUTE FUNCTION public.tk_clock_events_append_only();

-- 3. Overschakeling in twee uitdrukkelijke stappen, beide standaard UIT:
--    clock_writer   'standalone' = de losse Time Keeper Pro is de enige die tikt; de persoonlijke
--                   login hier kan dan niet tikken (nooit twee schrijvers). 'integrated' = hier.
--    kiosk_enforced false = de PIN-tikklok hier werkt zoals vandaag; true = ook de PIN-tikklok
--                   vraagt 'Mag in- en uittikken'.
CREATE TABLE public.tk_clock_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  clock_writer text NOT NULL DEFAULT 'standalone' CHECK (clock_writer IN ('standalone', 'integrated')),
  kiosk_enforced boolean NOT NULL DEFAULT false,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.tk_clock_settings (id) VALUES (true);
GRANT ALL ON public.tk_clock_settings TO service_role;
ALTER TABLE public.tk_clock_settings ENABLE ROW LEVEL SECURITY;

-- 4. Het enige punt dat beslist of een medewerker NU mag tikken: actief, uitdrukkelijk
--    toegestaan en vandaag (Brussel) niet voorbij de einddag. Databasetijd, nooit de client.
CREATE FUNCTION public.tk_clock_allowed(p_employee_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.tk_employee_clock_access a JOIN public.tk_employees e ON e.id = a.employee_id
    WHERE a.employee_id = p_employee_id AND e.active AND a.allowed
      AND (a.ends_on IS NULL OR (now() AT TIME ZONE 'Europe/Brussels')::date <= a.ends_on)
  )
$$;
REVOKE ALL ON FUNCTION public.tk_clock_allowed(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_clock_allowed(uuid) TO service_role;

-- 5. Bewaakt tikken voor beide kanalen. p_channel: 'personal' (eigen login) of 'kiosk' (PIN).
--    Intikken zonder recht wordt altijd geweigerd. Uittikken van een registratie die al open
--    stond blijft mogelijk nadat het recht is ingetrokken of verlopen, zodat niemand vastzit
--    in een open registratie; dat wordt in de historiek genoteerd.
CREATE FUNCTION public.tk_clock_employee_checked(p_employee_id uuid, p_action text, p_channel text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_settings public.tk_clock_settings%ROWTYPE;
  v_active boolean;
  v_open_id uuid;
  v_must_check boolean;
BEGIN
  IF p_channel IS NULL OR p_channel NOT IN ('personal', 'kiosk') THEN RAISE EXCEPTION 'TK_INVALID_CHANNEL'; END IF;
  IF p_action IS NULL OR p_action NOT IN ('in', 'out') THEN RAISE EXCEPTION 'TK_INVALID_ACTION'; END IF;
  -- Zelfde vergrendeling als tk_clock_employee: beslissing en registratie zijn één geheel.
  SELECT active INTO v_active FROM public.tk_employees WHERE id = p_employee_id FOR UPDATE;
  IF NOT FOUND OR NOT v_active THEN RAISE EXCEPTION 'TK_NOT_ACTIVE'; END IF;
  SELECT * INTO v_settings FROM public.tk_clock_settings WHERE id;
  IF p_channel = 'personal' AND v_settings.clock_writer <> 'integrated' THEN RAISE EXCEPTION 'TK_WRITER_STANDALONE'; END IF;
  v_must_check := p_channel = 'personal' OR v_settings.kiosk_enforced;
  IF v_must_check AND NOT public.tk_clock_allowed(p_employee_id) THEN
    IF p_action = 'in' THEN RAISE EXCEPTION 'TK_CLOCK_NOT_ALLOWED'; END IF;
    SELECT id INTO v_open_id FROM public.tk_time_entries
      WHERE employee_id = p_employee_id AND clock_out IS NULL ORDER BY clock_in DESC LIMIT 1;
    IF v_open_id IS NULL THEN RAISE EXCEPTION 'TK_CLOCK_NOT_ALLOWED'; END IF;
    INSERT INTO public.tk_clock_access_events (employee_id, action, time_entry_id, actor, detail)
      VALUES (p_employee_id, 'clock_out_after_end', v_open_id, auth.uid(), 'Uitgetikt via ' || p_channel || ' na intrekken of verlopen');
  END IF;
  RETURN public.tk_clock_employee(p_employee_id, p_action);
END $$;
REVOKE ALL ON FUNCTION public.tk_clock_employee_checked(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_clock_employee_checked(uuid, text, text) TO service_role;

-- De persoonlijke login tikt voortaan uitsluitend via de bewaakte versie.
CREATE OR REPLACE FUNCTION public.tk_my_clock(p_action text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid := public.tk_my_employee_id();
BEGIN
  IF v_id IS NULL THEN RAISE EXCEPTION 'TK_NO_EMPLOYEE'; END IF;
  RETURN public.tk_clock_employee_checked(v_id, p_action, 'personal');
END $$;

-- Eigen stand voor 'Mijn werk': mag ik tikken, tot wanneer, en kan ik nog uittikken.
CREATE OR REPLACE FUNCTION public.tk_my_work() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'name', e.name,
    'open_clock_in', o.clock_in,
    'clock_checked', true,
    'clock_writer', s.clock_writer,
    'clock_allowed', s.clock_writer = 'integrated' AND public.tk_clock_allowed(e.id),
    'clock_ends_on', (SELECT a.ends_on FROM public.tk_employee_clock_access a WHERE a.employee_id = e.id AND a.allowed),
    'can_clock_out', s.clock_writer = 'integrated' AND o.clock_in IS NOT NULL
  )
  FROM public.tk_employees e
  CROSS JOIN public.tk_clock_settings s
  LEFT JOIN LATERAL (SELECT t.clock_in FROM public.tk_time_entries t
                      WHERE t.employee_id = e.id AND t.clock_out IS NULL ORDER BY t.clock_in DESC LIMIT 1) o ON true
  WHERE e.id = public.tk_my_employee_id() AND s.id
$$;

-- 6. Beheerder: toestaan of intrekken, per persoon. Bij intrekken met een open registratie
--    kiest de beheerder uitdrukkelijk: open laten (de medewerker kan nog één keer uittikken,
--    of de beheerder corrigeert later) of nu afsluiten op een opgegeven tijdstip met reden.
CREATE FUNCTION public.tk_set_clock_access(
  p_employee_id uuid, p_allowed boolean, p_ends_on date, p_note text, p_open_shift text, p_close_at timestamptz
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_emp public.tk_employees%ROWTYPE;
  v_open public.tk_time_entries%ROWTYPE;
  v_has_open boolean;
  v_today date := (now() AT TIME ZONE 'Europe/Brussels')::date;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Alleen de beheerder beslist wie mag tikken' USING ERRCODE = '42501';
  END IF;
  IF p_allowed IS NULL THEN RAISE EXCEPTION 'TKC_INVALID'; END IF;
  SELECT * INTO v_emp FROM public.tk_employees WHERE id = p_employee_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'TKC_NOT_FOUND'; END IF;
  IF p_allowed THEN
    IF NOT v_emp.active THEN RAISE EXCEPTION 'TKC_NOT_ACTIVE'; END IF;
    IF p_ends_on IS NOT NULL AND p_ends_on < v_today THEN RAISE EXCEPTION 'TKC_END_PAST'; END IF;
    INSERT INTO public.tk_employee_clock_access (employee_id, allowed, ends_on, updated_by, updated_at)
      VALUES (v_emp.id, true, p_ends_on, auth.uid(), now())
      ON CONFLICT (employee_id) DO UPDATE SET allowed = true, ends_on = EXCLUDED.ends_on, updated_by = EXCLUDED.updated_by, updated_at = now();
    INSERT INTO public.tk_clock_access_events (employee_id, action, ends_on, actor, detail)
      VALUES (v_emp.id, 'granted', p_ends_on, auth.uid(), v_note);
    RETURN jsonb_build_object('allowed', true, 'open_shift', false);
  END IF;

  IF p_open_shift IS NULL OR p_open_shift NOT IN ('keep', 'close') THEN RAISE EXCEPTION 'TKC_OPEN_SHIFT_CHOICE'; END IF;
  INSERT INTO public.tk_employee_clock_access (employee_id, allowed, ends_on, updated_by, updated_at)
    VALUES (v_emp.id, false, NULL, auth.uid(), now())
    ON CONFLICT (employee_id) DO UPDATE SET allowed = false, ends_on = NULL, updated_by = EXCLUDED.updated_by, updated_at = now();
  INSERT INTO public.tk_clock_access_events (employee_id, action, actor, detail)
    VALUES (v_emp.id, 'revoked', auth.uid(), v_note);
  IF (SELECT count(*) FROM public.tk_time_entries WHERE employee_id = v_emp.id AND clock_out IS NULL) > 1 THEN
    -- Oud probleem (meerdere open registraties): intrekken lukt, afsluiten gebeurt in het urenoverzicht.
    IF p_open_shift = 'close' THEN RAISE EXCEPTION 'TK_MULTIPLE_OPEN'; END IF;
    INSERT INTO public.tk_clock_access_events (employee_id, action, actor, detail)
      VALUES (v_emp.id, 'shift_kept_open', auth.uid(), 'Meerdere open registraties: na te kijken in het urenoverzicht');
    RETURN jsonb_build_object('allowed', false, 'open_shift', true, 'closed', false);
  END IF;
  SELECT * INTO v_open FROM public.tk_time_entries WHERE employee_id = v_emp.id AND clock_out IS NULL;
  v_has_open := FOUND;
  IF NOT v_has_open THEN RETURN jsonb_build_object('allowed', false, 'open_shift', false); END IF;
  IF p_open_shift = 'close' THEN
    IF p_close_at IS NULL OR p_close_at <= v_open.clock_in OR p_close_at > now() THEN RAISE EXCEPTION 'TKC_CLOSE_TIME'; END IF;
    IF v_note IS NULL THEN RAISE EXCEPTION 'TKC_REASON_REQUIRED'; END IF;
    UPDATE public.tk_time_entries SET clock_out = p_close_at WHERE id = v_open.id AND clock_out IS NULL;
    INSERT INTO public.tk_clock_access_events (employee_id, action, time_entry_id, actor, detail)
      VALUES (v_emp.id, 'shift_closed', v_open.id, auth.uid(),
        'Ingetikt ' || to_char(v_open.clock_in AT TIME ZONE 'Europe/Brussels', 'YYYY-MM-DD HH24:MI') ||
        ', afgesloten op ' || to_char(p_close_at AT TIME ZONE 'Europe/Brussels', 'YYYY-MM-DD HH24:MI') || ' — ' || v_note);
    RETURN jsonb_build_object('allowed', false, 'open_shift', true, 'closed', true);
  END IF;
  INSERT INTO public.tk_clock_access_events (employee_id, action, time_entry_id, actor, detail)
    VALUES (v_emp.id, 'shift_kept_open', v_open.id, auth.uid(), 'Open registratie blijft staan; uittikken blijft mogelijk');
  RETURN jsonb_build_object('allowed', false, 'open_shift', true, 'closed', false);
END $$;
REVOKE ALL ON FUNCTION public.tk_set_clock_access(uuid, boolean, date, text, text, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_set_clock_access(uuid, boolean, date, text, text, timestamptz) TO authenticated, service_role;

-- Een medewerker die inactief wordt verliest het recht definitief; een open registratie blijft
-- ongemoeid voor de beheerder.
CREATE FUNCTION public.tk_auto_revoke_clock_access() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF OLD.active AND NOT NEW.active THEN
    UPDATE public.tk_employee_clock_access SET allowed = false, ends_on = NULL, updated_at = now()
      WHERE employee_id = NEW.id AND allowed;
    IF FOUND THEN
      INSERT INTO public.tk_clock_access_events (employee_id, action, actor, detail)
        VALUES (NEW.id, 'auto_revoked', auth.uid(), 'Medewerker inactief gezet');
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.tk_auto_revoke_clock_access() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER tk_auto_revoke_clock_access AFTER UPDATE OF active ON public.tk_employees
  FOR EACH ROW EXECUTE FUNCTION public.tk_auto_revoke_clock_access();

-- 7. Overzicht voor de beheerder. 'suggested' = bestaande, vertrouwde tikker (registratie in de
--    laatste 90 dagen) zonder beslissing: een voorstel om na te kijken, nooit een toekenning.
CREATE FUNCTION public.tk_list_clock_access()
RETURNS TABLE (employee_id uuid, name text, active boolean, has_login boolean, allowed boolean, ends_on date,
  status text, decided boolean, suggested boolean, open_clock_in timestamptz, last_clock_in timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Alleen de beheerder' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT e.id, e.name, e.active, e.user_id IS NOT NULL, coalesce(a.allowed, false), a.ends_on,
    CASE WHEN a.employee_id IS NULL OR NOT a.allowed THEN 'off'
         WHEN NOT e.active THEN 'off'
         WHEN a.ends_on IS NOT NULL AND (now() AT TIME ZONE 'Europe/Brussels')::date > a.ends_on THEN 'expired'
         ELSE 'allowed' END,
    a.employee_id IS NOT NULL,
    a.employee_id IS NULL AND e.active AND coalesce(l.last_in >= now() - interval '90 days', false),
    o.clock_in, l.last_in
  FROM public.tk_employees e
  LEFT JOIN public.tk_employee_clock_access a ON a.employee_id = e.id
  LEFT JOIN LATERAL (SELECT max(t.clock_in) AS last_in FROM public.tk_time_entries t WHERE t.employee_id = e.id) l ON true
  LEFT JOIN LATERAL (SELECT t.clock_in FROM public.tk_time_entries t WHERE t.employee_id = e.id AND t.clock_out IS NULL
                      ORDER BY t.clock_in DESC LIMIT 1) o ON true
  ORDER BY e.active DESC, e.name;
END $$;
REVOKE ALL ON FUNCTION public.tk_list_clock_access() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_list_clock_access() TO authenticated, service_role;

CREATE FUNCTION public.tk_list_clock_access_events(p_employee_id uuid)
RETURNS TABLE (id uuid, employee_id uuid, action text, ends_on date, by_admin boolean, detail text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Alleen de beheerder' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT v.id, v.employee_id, v.action, v.ends_on,
      v.actor IS NOT NULL AND public.has_role(v.actor, 'admin'), v.detail, v.created_at
    FROM public.tk_clock_access_events v
    WHERE (p_employee_id IS NULL AND v.employee_id IS NULL) OR v.employee_id = p_employee_id
    ORDER BY v.created_at DESC, v.id LIMIT 100;
END $$;
REVOKE ALL ON FUNCTION public.tk_list_clock_access_events(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_list_clock_access_events(uuid) TO authenticated, service_role;

-- 8. De twee overschakelingen, elk met een uitdrukkelijke bevestiging.
CREATE FUNCTION public.tk_clock_settings_state() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v public.tk_clock_settings%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Alleen de beheerder' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v FROM public.tk_clock_settings WHERE id;
  RETURN jsonb_build_object(
    'clock_writer', v.clock_writer, 'kiosk_enforced', v.kiosk_enforced,
    'undecided', (SELECT count(*) FROM public.tk_employees e
       WHERE e.active AND NOT EXISTS (SELECT 1 FROM public.tk_employee_clock_access a WHERE a.employee_id = e.id)
         AND EXISTS (SELECT 1 FROM public.tk_time_entries t WHERE t.employee_id = e.id AND t.clock_in >= now() - interval '90 days')),
    'open_shifts', (SELECT count(*) FROM public.tk_time_entries WHERE clock_out IS NULL));
END $$;
REVOKE ALL ON FUNCTION public.tk_clock_settings_state() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_clock_settings_state() TO authenticated, service_role;

-- De PIN-tikklok laten controleren. Kan pas aan wanneer er voor elke bestaande, vertrouwde
-- tikker een beslissing is (p_undecided moet 0 zijn en kloppen): zo verliest niemand
-- ongemerkt toegang. Uitzetten kan altijd.
CREATE FUNCTION public.tk_set_kiosk_clock_enforcement(p_enabled boolean, p_undecided integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_undecided integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Alleen de beheerder' USING ERRCODE = '42501';
  END IF;
  IF p_enabled IS NULL THEN RAISE EXCEPTION 'TKC_INVALID'; END IF;
  PERFORM 1 FROM public.tk_clock_settings WHERE id FOR UPDATE;
  IF p_enabled THEN
    v_undecided := (public.tk_clock_settings_state() ->> 'undecided')::integer;
    IF v_undecided <> 0 OR p_undecided IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'TKC_REVIEW_REQUIRED'; END IF;
  END IF;
  UPDATE public.tk_clock_settings SET kiosk_enforced = p_enabled, updated_by = auth.uid(), updated_at = now()
    WHERE id AND kiosk_enforced IS DISTINCT FROM p_enabled;
  IF FOUND THEN
    INSERT INTO public.tk_clock_access_events (action, actor)
      VALUES (CASE WHEN p_enabled THEN 'kiosk_enforced' ELSE 'kiosk_released' END, auth.uid());
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.tk_set_kiosk_clock_enforcement(boolean, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_set_kiosk_clock_enforcement(boolean, integer) TO authenticated, service_role;

-- Wie tikt: de losse Time Keeper Pro of dit systeem. Naar 'integrated' kan alleen met de
-- letterlijke bevestiging dat de oude tikklok gestopt is; open registraties blijven ongemoeid.
CREATE FUNCTION public.tk_set_clock_writer(p_writer text, p_confirmation text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Alleen de beheerder' USING ERRCODE = '42501';
  END IF;
  IF p_writer IS NULL OR p_writer NOT IN ('standalone', 'integrated') THEN RAISE EXCEPTION 'TKC_INVALID'; END IF;
  IF p_writer = 'integrated' AND p_confirmation IS DISTINCT FROM 'OUDE TIKKLOK GESTOPT' THEN RAISE EXCEPTION 'TKC_CONFIRM_REQUIRED'; END IF;
  UPDATE public.tk_clock_settings SET clock_writer = p_writer, updated_by = auth.uid(), updated_at = now()
    WHERE id AND clock_writer <> p_writer;
  IF FOUND THEN
    INSERT INTO public.tk_clock_access_events (action, actor)
      VALUES (CASE WHEN p_writer = 'integrated' THEN 'writer_integrated' ELSE 'writer_standalone' END, auth.uid());
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.tk_set_clock_writer(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_set_clock_writer(text, text) TO authenticated, service_role;
