import grants from "../../drizzle/pending/employee_role_grants.sql?raw";
import clockAccess from "../../drizzle/pending/employee_clock_access.sql?raw";
import reminders from "../../drizzle/pending/employee_agenda_reminders.sql?raw";
import parity from "../../drizzle/pending/timekeeper_parity.sql?raw";
import { createPortalDb, ids } from "./employee-portal-db";

/**
 * Losse testdatabank in het geheugen met alle klaargezette databasebestanden, in de volgorde
 * van de release. Alle personen en agenda-items zijn verzonnen.
 */
export const tids = {
  event: "00000000-0000-4000-8000-0000000002a1",
  eventPersonal: "00000000-0000-4000-8000-0000000002a2",
} as const;

// Bestaande tabellen waar de nieuwe bestanden op steunen (minimale kopie van de echte structuur).
const schema = `
ALTER TABLE public.work_orders ADD COLUMN scheduled_from time, ADD COLUMN scheduled_until time,
  ADD COLUMN quote_pending boolean NOT NULL DEFAULT false, ADD COLUMN subcontract_auto boolean NOT NULL DEFAULT false,
  ADD COLUMN first_customer boolean NOT NULL DEFAULT false, ADD COLUMN use_site_address boolean NOT NULL DEFAULT false,
  ADD COLUMN street text, ADD COLUMN house_number text, ADD COLUMN postal_code text, ADD COLUMN city text,
  ADD COLUMN site_street text, ADD COLUMN site_house_number text, ADD COLUMN site_postal_code text, ADD COLUMN site_city text,
  ADD COLUMN phone text, ADD COLUMN email text, ADD COLUMN vat_rate numeric NOT NULL DEFAULT 21;
ALTER TABLE public.work_orders ALTER COLUMN sort_order SET DEFAULT 0;
CREATE TABLE public.appointment_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), work_order_id uuid NOT NULL, status text NOT NULL DEFAULT 'customer_pending');
GRANT ALL ON public.appointment_requests TO service_role;
ALTER TABLE public.appointment_requests ENABLE ROW LEVEL SECURITY;

CREATE TABLE public.tk_calendar_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text NOT NULL, body text NOT NULL DEFAULT '', event_date date NOT NULL,
  employee_id uuid REFERENCES public.tk_employees(id) ON DELETE CASCADE, notify_all boolean NOT NULL DEFAULT false, popup_enabled boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), recurrence_unit text NOT NULL DEFAULT 'none', recurrence_interval integer NOT NULL DEFAULT 1, recurrence_until date);
GRANT SELECT ON public.tk_calendar_events TO authenticated; GRANT ALL ON public.tk_calendar_events TO service_role;
ALTER TABLE public.tk_calendar_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY tk_admin_read ON public.tk_calendar_events FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'));
CREATE TABLE public.tk_calendar_notification_reads(employee_id uuid NOT NULL REFERENCES public.tk_employees(id) ON DELETE CASCADE, notification_key text NOT NULL,
  occurrence_date date NOT NULL, read_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (employee_id, notification_key, occurrence_date));
GRANT SELECT ON public.tk_calendar_notification_reads TO authenticated; GRANT ALL ON public.tk_calendar_notification_reads TO service_role;
ALTER TABLE public.tk_calendar_notification_reads ENABLE ROW LEVEL SECURITY;
CREATE POLICY tk_admin_read ON public.tk_calendar_notification_reads FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'));

CREATE TABLE public.tk_employee_profiles(employee_id uuid PRIMARY KEY REFERENCES public.tk_employees(id) ON DELETE CASCADE, overtime_calculation_mode text NOT NULL DEFAULT 'daily');
GRANT ALL ON public.tk_employee_profiles TO service_role; ALTER TABLE public.tk_employee_profiles ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.tk_payroll_profiles(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employee_id uuid NOT NULL UNIQUE REFERENCES public.tk_employees(id) ON DELETE CASCADE, status text NOT NULL DEFAULT 'employee');
GRANT ALL ON public.tk_payroll_profiles TO service_role; ALTER TABLE public.tk_payroll_profiles ENABLE ROW LEVEL SECURITY;
`;

const seed = `
INSERT INTO public.tk_calendar_events (id, title, body, event_date, employee_id, notify_all, created_by) VALUES
  ('${tids.event}', 'Toolboxmeeting', 'Voor iedereen', '2030-01-10', NULL, true, '${ids.admin}'),
  ('${tids.eventPersonal}', 'Gesprek', 'Alleen voor A', '2030-01-10', '${ids.empA}', false, '${ids.admin}');
INSERT INTO public.tk_employee_profiles (employee_id, overtime_calculation_mode) VALUES ('${ids.empA}', 'daily');
INSERT INTO public.tk_payroll_profiles (employee_id) VALUES ('${ids.empA}');
`;

const migration = [grants, clockAccess, reminders, parity].join("\n");
/** For the browser fixture, which adds the Planning test people on top. */
export const timekeeperParts = { schema, migration, seed };
export const createTimekeeperDb = () => createPortalDb(timekeeperParts);
export { ids };
