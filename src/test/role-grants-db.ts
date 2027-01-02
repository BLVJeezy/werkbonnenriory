import grants from "../../drizzle/pending/employee_role_grants.sql?raw";
import { createPortalDb, ids } from "./employee-portal-db";

/** Extra verzonnen personen, ploegen en taken voor de tijdelijke Planning-rol. */
export const pids = {
  userPlanner: "00000000-0000-4000-8000-0000000001a1",
  empPlanner: "00000000-0000-4000-8000-0000000001e1",
  crewExternal: "00000000-0000-4000-8000-0000000001c1",
  woNew: "00000000-0000-4000-8000-0000000001f1",
  woInvited: "00000000-0000-4000-8000-0000000001f2",
  woExternal: "00000000-0000-4000-8000-0000000001f3",
  woNotNeeded: "00000000-0000-4000-8000-0000000001f4",
  woQuote: "00000000-0000-4000-8000-0000000001f5",
  woOther: "00000000-0000-4000-8000-0000000001f6",
  crewOther: "00000000-0000-4000-8000-0000000001c2",
  otherTenant: "00000000-0000-4000-8000-0000000001b2",
} as const;

// Kolommen en tabellen die de echte database al heeft en die de planning leest.
const schema = `
-- Eén bedrijf voor elke login in deze test; het andere bedrijf bestaat alleen in de gegevens.
CREATE FUNCTION public.current_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT '00000000-0000-4000-8000-0000000001b1'::uuid $$;
ALTER TABLE public.technicians ADD COLUMN tenant_id uuid NOT NULL DEFAULT '00000000-0000-4000-8000-0000000001b1';
ALTER TABLE public.work_orders ADD COLUMN tenant_id uuid NOT NULL DEFAULT '00000000-0000-4000-8000-0000000001b1';
ALTER TABLE public.work_orders ADD COLUMN IF NOT EXISTS received_at timestamptz, ADD COLUMN IF NOT EXISTS source_message_id text,
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.work_orders
  ADD COLUMN scheduled_from time, ADD COLUMN scheduled_until time,
  ADD COLUMN quote_pending boolean NOT NULL DEFAULT false, ADD COLUMN subcontract_auto boolean NOT NULL DEFAULT false,
  ADD COLUMN first_customer boolean NOT NULL DEFAULT false, ADD COLUMN use_site_address boolean NOT NULL DEFAULT false,
  ADD COLUMN street text, ADD COLUMN house_number text, ADD COLUMN postal_code text, ADD COLUMN city text,
  ADD COLUMN site_street text, ADD COLUMN site_house_number text, ADD COLUMN site_postal_code text, ADD COLUMN site_city text,
  ADD COLUMN phone text, ADD COLUMN email text, ADD COLUMN vat_rate numeric NOT NULL DEFAULT 21;
ALTER TABLE public.work_orders ALTER COLUMN sort_order SET DEFAULT 0;
UPDATE public.work_orders SET sort_order = 0 WHERE sort_order IS NULL;
CREATE TABLE public.appointment_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), work_order_id uuid NOT NULL, status text NOT NULL DEFAULT 'customer_pending');
GRANT ALL ON public.appointment_requests TO service_role;
ALTER TABLE public.appointment_requests ENABLE ROW LEVEL SECURITY;
`;

const seed = `
INSERT INTO public.user_roles (user_id, role) VALUES ('${pids.userPlanner}', 'technician');
INSERT INTO public.technicians (id, name, external_planning) VALUES ('${pids.crewExternal}', 'Externe testploeg', true);
INSERT INTO public.tk_employees (id, name, active, user_id, current_technician_id) VALUES
  ('${pids.empPlanner}', 'Testpersoon Planner', true, '${pids.userPlanner}', NULL);
UPDATE public.work_orders SET street = 'Teststraat', house_number = '1', postal_code = '3740', city = 'Bilzen',
  phone = '0470 00 00 00', email = 'klant@example.com' WHERE id = '${ids.woCrew1}';
INSERT INTO public.work_orders (id, technician_id, status, customer_name, description, scheduled_date) VALUES
  ('${pids.woNew}', NULL, 'nieuw', 'Klant nieuw', 'Nog in te plannen', NULL),
  ('${pids.woInvited}', '${ids.crew1}', 'toegewezen', 'Klant uitgenodigd', 'Wacht op klant', '2030-01-11'),
  ('${pids.woExternal}', '${pids.crewExternal}', 'toegewezen', 'Klant extern', 'Onderaannemer', '2030-01-11'),
  ('${pids.woQuote}', NULL, 'offerte', 'Klant offerte', 'Offerte', NULL);
INSERT INTO public.work_orders (id, technician_id, status, customer_name, description, scheduled_date, not_needed) VALUES
  ('${pids.woNotNeeded}', '${ids.crew1}', 'toegewezen', 'Klant weg', 'Niet meer nodig', '2030-01-11', true);
INSERT INTO public.appointment_requests (work_order_id) VALUES ('${pids.woInvited}');
INSERT INTO public.technicians (id, name, tenant_id) VALUES ('${pids.crewOther}', 'Ploeg ander bedrijf', '${pids.otherTenant}');
INSERT INTO public.work_orders (id, technician_id, status, customer_name, description, tenant_id) VALUES
  ('${pids.woOther}', NULL, 'nieuw', 'Klant ander bedrijf', 'Niet zichtbaar', '${pids.otherTenant}');
`;

export const roleGrantSeed = seed;
export const createRoleGrantDb = () => createPortalDb({ schema, migration: grants, seed });
export { ids };
