-- Tijdelijke extra rollen voor medewerkers (eerste rol: Planning) — NOG NIET TOEGEPAST.
-- Staat bewust buiten drizzle/migrations en het journaal. Pas toe NA employee_portal.sql,
-- ongewijzigd, als één migratie. Alles is additief; alleen de bewakingsfunctie van
-- a0_employee_execution_only wordt vervangen door een versie met één extra, bewaakt pad.

-- 1. Expliciete toekenningen met begin- en einddag (einddag inbegrepen, Brusselse kalenderdag).
--    Geen vrije rolnamen: alleen rollen uit de CHECK bestaan; 'admin', HR of instellingen
--    kunnen hier nooit staan. Uitbreiden = de CHECK en de code bewust aanpassen.
CREATE TABLE public.tk_employee_role_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.tk_employees(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('planning')),
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  granted_by uuid NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  revoked_by uuid,
  revoke_reason text,
  CONSTRAINT tk_role_grant_period CHECK (ends_on >= starts_on AND ends_on - starts_on <= 366)
);
CREATE INDEX tk_employee_role_grants_employee_idx ON public.tk_employee_role_grants (employee_id, role, ends_on DESC);
-- Geen rechten voor ingelogde gebruikers en geen policies: lezen en schrijven kan uitsluitend
-- via de functies hieronder. RLS staat aan zodat ook een latere GRANT niets opent.
GRANT ALL ON public.tk_employee_role_grants TO service_role;
ALTER TABLE public.tk_employee_role_grants ENABLE ROW LEVEL SECURITY;

-- 2. Historiek: wie wat wanneer toekende of introk. Zonder FK, zodat de historiek blijft bestaan.
CREATE TABLE public.tk_employee_role_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grant_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  role text NOT NULL,
  action text NOT NULL CHECK (action IN ('granted', 'revoked', 'auto_revoked')),
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  actor uuid,
  detail text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tk_employee_role_events_employee_idx ON public.tk_employee_role_events (employee_id, created_at DESC);
GRANT ALL ON public.tk_employee_role_events TO service_role;
ALTER TABLE public.tk_employee_role_events ENABLE ROW LEVEL SECURITY;

-- Verplaatsingen door een planner: wie welke bestaande taak waarheen verplaatste.
CREATE TABLE public.tk_planning_moves (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  actor uuid NOT NULL,
  before jsonb NOT NULL,
  after jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tk_planning_moves_employee_idx ON public.tk_planning_moves (employee_id, created_at DESC);
GRANT ALL ON public.tk_planning_moves TO service_role;
ALTER TABLE public.tk_planning_moves ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION public.tk_audit_is_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  RAISE EXCEPTION 'Historiek kan niet gewijzigd of verwijderd worden' USING ERRCODE = '42501';
END $$;
REVOKE ALL ON FUNCTION public.tk_audit_is_append_only() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER tk_employee_role_events_append_only BEFORE UPDATE OR DELETE ON public.tk_employee_role_events
  FOR EACH ROW EXECUTE FUNCTION public.tk_audit_is_append_only();
CREATE TRIGGER tk_planning_moves_append_only BEFORE UPDATE OR DELETE ON public.tk_planning_moves
  FOR EACH ROW EXECUTE FUNCTION public.tk_audit_is_append_only();

-- 3. Status op een gegeven moment. De dag wordt in Brussel bepaald (ook bij zomer-/winteruur);
--    de einddag telt volledig mee, tot middernacht Brusselse tijd.
CREATE FUNCTION public.tk_grant_status(p_starts_on date, p_ends_on date, p_revoked_at timestamptz, p_at timestamptz)
RETURNS text LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT CASE
    WHEN p_revoked_at IS NOT NULL THEN 'revoked'
    WHEN (p_at AT TIME ZONE 'Europe/Brussels')::date < p_starts_on THEN 'scheduled'
    WHEN (p_at AT TIME ZONE 'Europe/Brussels')::date > p_ends_on THEN 'expired'
    ELSE 'active'
  END
$$;
REVOKE ALL ON FUNCTION public.tk_grant_status(date, date, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_grant_status(date, date, timestamptz, timestamptz) TO service_role;

-- Het enige punt dat beslist of een login NU een extra rol heeft: actieve medewerker, eigen
-- login, niet ingetrokken, vandaag binnen de periode. Servertijd, nooit een waarde van de client.
CREATE FUNCTION public.tk_has_entitlement(p_user_id uuid, p_role text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_user_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.tk_employee_role_grants g
    JOIN public.tk_employees e ON e.id = g.employee_id
    WHERE e.user_id = p_user_id AND e.active AND g.role = p_role
      AND public.tk_grant_status(g.starts_on, g.ends_on, g.revoked_at, now()) = 'active'
  )
$$;
REVOKE ALL ON FUNCTION public.tk_has_entitlement(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_has_entitlement(uuid, text) TO service_role;

-- Voor het eigen menu: welke extra rollen heb ik vandaag, en tot en met welke dag.
CREATE FUNCTION public.tk_my_entitlements() RETURNS TABLE (role text, starts_on date, ends_on date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT g.role, g.starts_on, g.ends_on FROM public.tk_employee_role_grants g
  JOIN public.tk_employees e ON e.id = g.employee_id
  WHERE e.user_id = auth.uid() AND e.active
    AND public.tk_grant_status(g.starts_on, g.ends_on, g.revoked_at, now()) = 'active'
$$;
REVOKE ALL ON FUNCTION public.tk_my_entitlements() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_my_entitlements() TO authenticated, service_role;

-- 4. Toekennen en intrekken: alleen de beheerder, één transactie, vergrendelde medewerkerrij.
--    Raakt user_roles niet aan: een toekenning kan dus nooit beheerder of HR-rechten opleveren.
CREATE FUNCTION public.tk_grant_employee_role(p_employee_id uuid, p_role text, p_starts_on date, p_ends_on date) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_emp public.tk_employees%ROWTYPE;
  v_today date := (now() AT TIME ZONE 'Europe/Brussels')::date;
  v_id uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Alleen de beheerder kan rollen toekennen' USING ERRCODE = '42501';
  END IF;
  IF p_role IS NULL OR p_role NOT IN ('planning') THEN RAISE EXCEPTION 'TKR_UNKNOWN_ROLE'; END IF;
  IF p_starts_on IS NULL OR p_ends_on IS NULL OR p_ends_on < p_starts_on THEN RAISE EXCEPTION 'TKR_INVALID_PERIOD'; END IF;
  IF p_ends_on < v_today THEN RAISE EXCEPTION 'TKR_PERIOD_PAST'; END IF;
  IF p_ends_on - p_starts_on > 366 THEN RAISE EXCEPTION 'TKR_PERIOD_TOO_LONG'; END IF;
  SELECT * INTO v_emp FROM public.tk_employees WHERE id = p_employee_id FOR UPDATE;
  IF NOT FOUND OR NOT v_emp.active THEN RAISE EXCEPTION 'TKR_NOT_ACTIVE'; END IF;
  IF v_emp.user_id IS NULL THEN RAISE EXCEPTION 'TKR_NO_LOGIN'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.tk_employee_role_grants g
    WHERE g.employee_id = v_emp.id AND g.role = p_role AND g.revoked_at IS NULL
      AND g.ends_on >= v_today AND g.starts_on <= p_ends_on AND g.ends_on >= p_starts_on
  ) THEN RAISE EXCEPTION 'TKR_OVERLAP'; END IF;
  INSERT INTO public.tk_employee_role_grants (employee_id, role, starts_on, ends_on, granted_by)
    VALUES (v_emp.id, p_role, p_starts_on, p_ends_on, auth.uid()) RETURNING id INTO v_id;
  INSERT INTO public.tk_employee_role_events (grant_id, employee_id, role, action, starts_on, ends_on, actor)
    VALUES (v_id, v_emp.id, p_role, 'granted', p_starts_on, p_ends_on, auth.uid());
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION public.tk_grant_employee_role(uuid, text, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_grant_employee_role(uuid, text, date, date) TO authenticated, service_role;

CREATE FUNCTION public.tk_revoke_employee_role(p_grant_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_grant public.tk_employee_role_grants%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Alleen de beheerder kan rollen intrekken' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_grant FROM public.tk_employee_role_grants WHERE id = p_grant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'TKR_NOT_FOUND'; END IF;
  IF v_grant.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'TKR_ALREADY_REVOKED'; END IF;
  IF public.tk_grant_status(v_grant.starts_on, v_grant.ends_on, NULL, now()) = 'expired' THEN RAISE EXCEPTION 'TKR_ALREADY_EXPIRED'; END IF;
  UPDATE public.tk_employee_role_grants SET revoked_at = now(), revoked_by = auth.uid() WHERE id = v_grant.id;
  INSERT INTO public.tk_employee_role_events (grant_id, employee_id, role, action, starts_on, ends_on, actor)
    VALUES (v_grant.id, v_grant.employee_id, v_grant.role, 'revoked', v_grant.starts_on, v_grant.ends_on, auth.uid());
END $$;
REVOKE ALL ON FUNCTION public.tk_revoke_employee_role(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_revoke_employee_role(uuid) TO authenticated, service_role;

-- Overzicht voor de beheerder; p_employee_id NULL = alle medewerkers. Status volgens servertijd.
CREATE FUNCTION public.tk_list_employee_role_grants(p_employee_id uuid)
RETURNS TABLE (id uuid, employee_id uuid, role text, starts_on date, ends_on date, status text, granted_at timestamptz, revoked_at timestamptz, revoke_reason text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Alleen de beheerder' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT g.id, g.employee_id, g.role, g.starts_on, g.ends_on,
      public.tk_grant_status(g.starts_on, g.ends_on, g.revoked_at, now()), g.granted_at, g.revoked_at, g.revoke_reason
    FROM public.tk_employee_role_grants g
    WHERE p_employee_id IS NULL OR g.employee_id = p_employee_id
    ORDER BY g.starts_on DESC, g.granted_at DESC;
END $$;
REVOKE ALL ON FUNCTION public.tk_list_employee_role_grants(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_list_employee_role_grants(uuid) TO authenticated, service_role;

CREATE FUNCTION public.tk_list_employee_role_events(p_employee_id uuid)
RETURNS TABLE (id uuid, grant_id uuid, role text, action text, starts_on date, ends_on date, by_admin boolean, detail text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Alleen de beheerder' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT e.id, e.grant_id, e.role, e.action, e.starts_on, e.ends_on, e.actor IS NOT NULL, e.detail, e.created_at
    FROM public.tk_employee_role_events e WHERE e.employee_id = p_employee_id
    ORDER BY e.created_at DESC, e.id LIMIT 200;
END $$;
REVOKE ALL ON FUNCTION public.tk_list_employee_role_events(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_list_employee_role_events(uuid) TO authenticated, service_role;

CREATE FUNCTION public.tk_list_planning_moves(p_employee_id uuid)
RETURNS TABLE (id uuid, work_order_id uuid, customer_name text, before jsonb, after jsonb, before_crew text, after_crew text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Alleen de beheerder' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT m.id, m.work_order_id, w.customer_name, m.before, m.after,
      (SELECT t.name FROM public.technicians t WHERE t.id = (m.before->>'technician_id')::uuid),
      (SELECT t.name FROM public.technicians t WHERE t.id = (m.after->>'technician_id')::uuid), m.created_at
    FROM public.tk_planning_moves m LEFT JOIN public.work_orders w ON w.id = m.work_order_id
    WHERE m.employee_id = p_employee_id ORDER BY m.created_at DESC, m.id LIMIT 50;
END $$;
REVOKE ALL ON FUNCTION public.tk_list_planning_moves(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_list_planning_moves(uuid) TO authenticated, service_role;

-- 5. Een medewerker die inactief wordt, zijn login verliest of verwijderd wordt, verliest elke
--    lopende of geplande toekenning definitief: opnieuw activeren brengt ze niet terug.
CREATE FUNCTION public.tk_revoke_employee_grants() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_today date := (now() AT TIME ZONE 'Europe/Brussels')::date;
BEGIN
  IF TG_OP = 'DELETE' OR NEW.active = false OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    INSERT INTO public.tk_employee_role_events (grant_id, employee_id, role, action, starts_on, ends_on, actor, detail)
      SELECT g.id, g.employee_id, g.role, 'auto_revoked', g.starts_on, g.ends_on, NULL,
             CASE WHEN TG_OP = 'DELETE' THEN 'Medewerker verwijderd' ELSE 'Medewerker inactief of login gewijzigd' END
      FROM public.tk_employee_role_grants g
      WHERE g.employee_id = OLD.id AND g.revoked_at IS NULL AND g.ends_on >= v_today;
    IF TG_OP = 'UPDATE' THEN
      UPDATE public.tk_employee_role_grants SET revoked_at = now(), revoke_reason = 'Medewerker inactief of login gewijzigd'
        WHERE employee_id = OLD.id AND revoked_at IS NULL AND ends_on >= v_today;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.tk_revoke_employee_grants() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER tk_revoke_employee_grants_update AFTER UPDATE OF active, user_id ON public.tk_employees
  FOR EACH ROW EXECUTE FUNCTION public.tk_revoke_employee_grants();
CREATE TRIGGER tk_revoke_employee_grants_delete BEFORE DELETE ON public.tk_employees
  FOR EACH ROW EXECUTE FUNCTION public.tk_revoke_employee_grants();

-- 6. Planning lezen: alleen wat nodig is om te plannen. Geen prijzen, betalingen, telefoon,
--    e-mail, facturen, interne redenen of HR. Er komt GEEN bredere RLS op work_orders.
CREATE FUNCTION public.tk_planning_crews() RETURNS TABLE (id uuid, name text, color text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.tk_has_entitlement(auth.uid(), 'planning') THEN
    RAISE EXCEPTION 'TKP_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT t.id, t.name, t.color FROM public.technicians t WHERE t.tenant_id = public.current_tenant_id() AND NOT t.external_planning ORDER BY t.name;
END $$;
REVOKE ALL ON FUNCTION public.tk_planning_crews() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_planning_crews() TO authenticated, service_role;

-- Waarom een taak niet door een planner verplaatst mag worden (NULL = verplaatsbaar).
CREATE FUNCTION public.tk_planning_lock_reason(p_work_order public.work_orders) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN (p_work_order).status IN ('afgetekend', 'offerte') OR (p_work_order).not_needed
      OR (p_work_order).quote_pending OR (p_work_order).subcontract_auto THEN 'closed'
    WHEN EXISTS (SELECT 1 FROM public.appointment_requests a WHERE a.work_order_id = (p_work_order).id) THEN 'customer_appointment'
    WHEN EXISTS (SELECT 1 FROM public.technicians t WHERE t.id = (p_work_order).technician_id AND t.external_planning) THEN 'external_crew'
    ELSE NULL
  END
$$;
REVOKE ALL ON FUNCTION public.tk_planning_lock_reason(public.work_orders) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tk_planning_lock_reason(public.work_orders) TO service_role;

CREATE FUNCTION public.tk_planning_tasks(p_from date, p_to date)
RETURNS TABLE (id uuid, number integer, customer_name text, street text, house_number text, postal_code text, city text,
               description text, scheduled_date date, scheduled_from time, scheduled_until time, technician_id uuid,
               status text, urgent boolean, first_customer boolean, sort_order integer, lock_reason text,
               received_at timestamptz, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.tk_has_entitlement(auth.uid(), 'planning') THEN
    RAISE EXCEPTION 'TKP_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 62 THEN RAISE EXCEPTION 'TKP_INVALID_WINDOW'; END IF;
  RETURN QUERY SELECT w.id, w.number, w.customer_name,
      CASE WHEN w.use_site_address THEN w.site_street ELSE w.street END,
      CASE WHEN w.use_site_address THEN w.site_house_number ELSE w.house_number END,
      CASE WHEN w.use_site_address THEN w.site_postal_code ELSE w.postal_code END,
      CASE WHEN w.use_site_address THEN w.site_city ELSE w.city END,
      w.description, w.scheduled_date, w.scheduled_from, w.scheduled_until, w.technician_id,
      w.status, w.urgent, w.first_customer, w.sort_order, public.tk_planning_lock_reason(w),
      -- Datum van de aanvraag. De aanmaakdatum alleen bij een taak die hier gemaakt is; bij een ingelezen mail zegt die niets.
      w.received_at, CASE WHEN w.received_at IS NULL AND w.source_message_id IS NULL THEN w.created_at END
    FROM public.work_orders w
    WHERE w.tenant_id = public.current_tenant_id() AND w.status NOT IN ('afgetekend', 'offerte') AND NOT w.not_needed AND NOT w.quote_pending AND NOT w.subcontract_auto
      AND (w.scheduled_date IS NULL OR w.scheduled_date BETWEEN p_from AND p_to)
    ORDER BY w.scheduled_date NULLS FIRST, w.sort_order, w.id;
END $$;
REVOKE ALL ON FUNCTION public.tk_planning_tasks(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_planning_tasks(date, date) TO authenticated, service_role;

-- 7. Een BESTAANDE taak verplaatsen: dag, tijdsvak en ploeg — niets anders. Geen aanmaken,
--    verwijderen, klant-, prijs- of factuurvelden. Elke aanroep controleert de rol opnieuw.
CREATE FUNCTION public.tk_planning_move(p_work_order_id uuid, p_patch jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_old public.work_orders%ROWTYPE;
  v_allowed text[] := ARRAY['scheduled_date', 'scheduled_from', 'scheduled_until', 'technician_id'];
  v_today date := (now() AT TIME ZONE 'Europe/Brussels')::date;
  v_date date; v_from time; v_until time; v_crew uuid; v_sort integer; v_status text; v_lock text;
BEGIN
  IF NOT public.tk_has_entitlement(auth.uid(), 'planning') THEN
    RAISE EXCEPTION 'TKP_NOT_ALLOWED' USING ERRCODE = '42501';
  END IF;
  IF p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object' OR p_patch = '{}'::jsonb OR EXISTS (
    SELECT 1 FROM jsonb_object_keys(p_patch) k WHERE NOT k = ANY (v_allowed)
  ) THEN RAISE EXCEPTION 'TKP_FIELD_NOT_ALLOWED' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_old FROM public.work_orders WHERE id = p_work_order_id AND tenant_id = public.current_tenant_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'TKP_NOT_FOUND'; END IF;
  v_lock := public.tk_planning_lock_reason(v_old);
  IF v_lock IS NOT NULL THEN RAISE EXCEPTION 'TKP_LOCKED_%', upper(v_lock) USING ERRCODE = '42501'; END IF;

  v_date := CASE WHEN p_patch ? 'scheduled_date' THEN (p_patch->>'scheduled_date')::date ELSE v_old.scheduled_date END;
  v_from := CASE WHEN p_patch ? 'scheduled_from' THEN (p_patch->>'scheduled_from')::time ELSE v_old.scheduled_from END;
  v_until := CASE WHEN p_patch ? 'scheduled_until' THEN (p_patch->>'scheduled_until')::time ELSE v_old.scheduled_until END;
  v_crew := CASE WHEN p_patch ? 'technician_id' THEN (p_patch->>'technician_id')::uuid ELSE v_old.technician_id END;

  IF v_date IS DISTINCT FROM v_old.scheduled_date AND v_date IS NOT NULL AND v_date < v_today THEN RAISE EXCEPTION 'TKP_DATE_PAST'; END IF;
  IF v_from IS NOT NULL AND v_until IS NOT NULL AND v_until <= v_from THEN RAISE EXCEPTION 'TKP_INVALID_TIME'; END IF;
  IF p_patch ? 'technician_id' THEN
    IF v_crew IS NULL OR NOT EXISTS (SELECT 1 FROM public.technicians t WHERE t.id = v_crew AND t.tenant_id = public.current_tenant_id() AND NOT t.external_planning) THEN
      RAISE EXCEPTION 'TKP_INVALID_CREW';
    END IF;
  END IF;

  v_sort := v_old.sort_order;
  IF v_date IS DISTINCT FROM v_old.scheduled_date AND v_date IS NOT NULL THEN
    SELECT coalesce(max(w.sort_order), 0) + 1 INTO v_sort FROM public.work_orders w WHERE w.scheduled_date = v_date AND w.id <> v_old.id;
  END IF;
  v_status := CASE WHEN v_old.status = 'nieuw' AND v_crew IS NOT NULL THEN 'toegewezen' ELSE v_old.status END;

  -- Transactielokale markering: de bewaking laat planningsvelden alleen via deze functie door,
  -- zodat elke verplaatsing gecontroleerd en gelogd is (de rol wordt daar nogmaals nagekeken).
  PERFORM set_config('tk.planning_move', v_old.id::text, true);
  UPDATE public.work_orders SET scheduled_date = v_date, scheduled_from = v_from, scheduled_until = v_until,
    technician_id = v_crew, sort_order = v_sort, status = v_status WHERE id = v_old.id;
  PERFORM set_config('tk.planning_move', '', true);
  INSERT INTO public.tk_planning_moves (work_order_id, employee_id, actor, before, after)
    SELECT v_old.id, e.id, auth.uid(),
      jsonb_build_object('scheduled_date', v_old.scheduled_date, 'scheduled_from', v_old.scheduled_from, 'scheduled_until', v_old.scheduled_until, 'technician_id', v_old.technician_id),
      jsonb_build_object('scheduled_date', v_date, 'scheduled_from', v_from, 'scheduled_until', v_until, 'technician_id', v_crew)
    FROM public.tk_employees e WHERE e.user_id = auth.uid() AND e.active;
END $$;
REVOKE ALL ON FUNCTION public.tk_planning_move(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tk_planning_move(uuid, jsonb) TO authenticated, service_role;

-- 8. De bestaande bewaking op work_orders krijgt één extra pad: een persoonlijke login met een
--    NU geldige planningrol mag uitsluitend planningsvelden wijzigen. Al het andere blijft
--    zoals in employee_portal.sql (uitvoering door de eigen ploeg; geen aanmaken/verwijderen).
CREATE OR REPLACE FUNCTION public.tk_guard_employee_work_order() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_crew uuid;
  v_payment boolean;
  v_allowed text[] := ARRAY[
    'status', 'work_notes', 'warranty', 'no_intervention', 'no_answer_at',
    'signature', 'signed_name', 'signed_at', 'paid_amount', 'paid_method', 'paid_at'
  ];
  v_planning text[] := ARRAY['scheduled_date', 'scheduled_from', 'scheduled_until', 'technician_id', 'sort_order', 'status'];
BEGIN
  IF v_uid IS NOT NULL AND NOT public.has_role(v_uid, 'admin')
     AND EXISTS (SELECT 1 FROM public.tk_employees e WHERE e.user_id = v_uid)
     AND NOT EXISTS (SELECT 1 FROM public.technicians t WHERE t.user_id = v_uid) THEN
    IF TG_OP <> 'UPDATE' THEN
      RAISE EXCEPTION 'Alleen de beheerder kan taken aanmaken of verwijderen' USING ERRCODE = '42501';
    END IF;
    -- Planningspad: alleen wanneer er iets anders dan uitvoeringsvelden wijzigt.
    IF (to_jsonb(NEW) - v_allowed) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed) THEN
      IF public.tk_has_entitlement(v_uid, 'planning')
         AND current_setting('tk.planning_move', true) = OLD.id::text
         AND (to_jsonb(NEW) - v_planning) IS NOT DISTINCT FROM (to_jsonb(OLD) - v_planning)
         AND public.tk_planning_lock_reason(OLD) IS NULL
         AND (NEW.technician_id IS NOT DISTINCT FROM OLD.technician_id OR EXISTS (
               SELECT 1 FROM public.technicians t WHERE t.id = NEW.technician_id AND NOT t.external_planning))
         AND (NEW.status IS NOT DISTINCT FROM OLD.status
              OR (OLD.status = 'nieuw' AND NEW.status = 'toegewezen' AND NEW.technician_id IS NOT NULL)) THEN
        RETURN NEW;
      END IF;
    END IF;
    v_crew := public.my_technician_id();
    IF public.tk_my_employee_id() IS NULL OR v_crew IS NULL OR OLD.technician_id IS DISTINCT FROM v_crew THEN
      RAISE EXCEPTION 'Geen actieve goedgekeurde ploeg voor deze taak' USING ERRCODE = '42501';
    END IF;
    IF (to_jsonb(NEW) - v_allowed) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed) THEN
      RAISE EXCEPTION 'Medewerkers kunnen alleen de uitvoering van een taak bijwerken' USING ERRCODE = '42501';
    END IF;
    IF OLD.status = 'afgetekend' THEN
      -- Uitsluitend de bestaande beperkte heropeningsactie: zichtbaar, niet betaald, niet gefactureerd.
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
