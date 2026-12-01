import { PGlite } from "@electric-sql/pglite";
import migration from "../../drizzle/pending/employee_portal.sql?raw";

/**
 * Geïsoleerde testdatabase in het geheugen: een minimale kopie van de bestaande tabellen,
 * policies en functies waar het medewerkersportaal op steunt, met daarbovenop het nog niet
 * toegepaste databasebestand. Alle personen en documenten zijn verzonnen.
 */
export const ids = {
  admin: "00000000-0000-4000-8000-0000000000a0",
  userA: "00000000-0000-4000-8000-0000000000a1",
  userB: "00000000-0000-4000-8000-0000000000a2",
  userInactive: "00000000-0000-4000-8000-0000000000a3",
  userMarketingEmployee: "00000000-0000-4000-8000-0000000000a4",
  userCrew: "00000000-0000-4000-8000-0000000000a5",
  userMarketingOnly: "00000000-0000-4000-8000-0000000000a6",
  stranger: "00000000-0000-4000-8000-0000000000a7",
  empA: "00000000-0000-4000-8000-0000000000e1",
  empB: "00000000-0000-4000-8000-0000000000e2",
  empInactive: "00000000-0000-4000-8000-0000000000e3",
  empMarketing: "00000000-0000-4000-8000-0000000000e4",
  crew1: "00000000-0000-4000-8000-0000000000c1",
  crew2: "00000000-0000-4000-8000-0000000000c2",
  crewAccount: "00000000-0000-4000-8000-0000000000c3",
  docA1: "00000000-0000-4000-8000-0000000000d1",
  docA2: "00000000-0000-4000-8000-0000000000d2",
  docB1: "00000000-0000-4000-8000-0000000000d3",
  docInactive: "00000000-0000-4000-8000-0000000000d4",
  contractA: "00000000-0000-4000-8000-0000000000b1",
  contractB: "00000000-0000-4000-8000-0000000000b2",
  woCrew1: "00000000-0000-4000-8000-0000000000f1",
  woCrew2: "00000000-0000-4000-8000-0000000000f2",
  woCrew1Signed: "00000000-0000-4000-8000-0000000000f3",
  woCrewAccount: "00000000-0000-4000-8000-0000000000f4",
} as const;

export const fixtureSchema = `
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth; CREATE SCHEMA storage;
GRANT USAGE ON SCHEMA public, auth, storage TO anon, authenticated, service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;

CREATE TYPE public.app_role AS ENUM ('admin', 'technician', 'marketing', 'customer');
CREATE TABLE public.user_roles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, role public.app_role NOT NULL, UNIQUE (user_id, role));
GRANT SELECT ON public.user_roles TO authenticated; GRANT ALL ON public.user_roles TO service_role;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role) $$;
CREATE POLICY "own roles readable" ON public.user_roles FOR SELECT TO authenticated USING (user_id = auth.uid());

CREATE TABLE public.technicians (id uuid PRIMARY KEY, name text NOT NULL, user_id uuid, show_signed boolean NOT NULL DEFAULT false, external_planning boolean NOT NULL DEFAULT false, can_payment boolean NOT NULL DEFAULT false,
  color text, show_prices boolean NOT NULL DEFAULT false, show_contact boolean NOT NULL DEFAULT false, large_text boolean NOT NULL DEFAULT false);
GRANT SELECT ON public.technicians TO authenticated; GRANT ALL ON public.technicians TO service_role;
CREATE TABLE public.tk_employees (id uuid PRIMARY KEY, name text NOT NULL, pin text NOT NULL DEFAULT 'x', active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), user_id uuid UNIQUE, current_technician_id uuid REFERENCES public.technicians(id) ON DELETE SET NULL);
GRANT SELECT(id,name,active,created_at,user_id,current_technician_id) ON public.tk_employees TO authenticated; GRANT ALL ON public.tk_employees TO service_role;
ALTER TABLE public.tk_employees ENABLE ROW LEVEL SECURITY;
CREATE POLICY tk_admin_read ON public.tk_employees FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "employee read own record" ON public.tk_employees FOR SELECT TO authenticated USING (user_id = auth.uid());

CREATE TABLE public.tk_time_entries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employee_id uuid NOT NULL REFERENCES public.tk_employees(id) ON DELETE CASCADE,
  clock_in timestamptz NOT NULL DEFAULT now(), clock_out timestamptz, created_at timestamptz NOT NULL DEFAULT now());
GRANT SELECT ON public.tk_time_entries TO authenticated; GRANT ALL ON public.tk_time_entries TO service_role;
ALTER TABLE public.tk_time_entries ENABLE ROW LEVEL SECURITY;
CREATE POLICY tk_admin_read ON public.tk_time_entries FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'));

CREATE TABLE public.tk_employee_documents (id uuid PRIMARY KEY, employee_id uuid NOT NULL REFERENCES public.tk_employees(id) ON DELETE CASCADE, title text NOT NULL,
  document_type text NOT NULL DEFAULT 'other', storage_path text NOT NULL, file_name text NOT NULL, mime_type text NOT NULL DEFAULT 'application/pdf',
  file_size bigint NOT NULL DEFAULT 1, expires_on date, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tk_employee_documents TO authenticated; GRANT ALL ON public.tk_employee_documents TO service_role;
ALTER TABLE public.tk_employee_documents ENABLE ROW LEVEL SECURITY;
CREATE POLICY tk_admin_manage ON public.tk_employee_documents FOR ALL TO authenticated USING (public.has_role(auth.uid(), 'admin')) WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE TABLE public.tk_employment_contracts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employee_id uuid NOT NULL REFERENCES public.tk_employees(id) ON DELETE CASCADE,
  contract_type text NOT NULL DEFAULT 'indefinite', status text NOT NULL DEFAULT 'draft', job_title text, starts_on date, ends_on date, wage_amount numeric, body text NOT NULL DEFAULT '',
  employer_signed_name text, employer_signed_at timestamptz, employee_signed_name text, employee_signed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());
GRANT SELECT ON public.tk_employment_contracts TO authenticated; GRANT ALL ON public.tk_employment_contracts TO service_role;
ALTER TABLE public.tk_employment_contracts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tk_admin_read ON public.tk_employment_contracts FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'));

CREATE TABLE public.tk_employee_crews (employee_id uuid NOT NULL REFERENCES public.tk_employees(id) ON DELETE CASCADE, technician_id uuid NOT NULL REFERENCES public.technicians(id) ON DELETE CASCADE, PRIMARY KEY (employee_id, technician_id));
CREATE TABLE public.tk_employee_crew_assignments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employee_id uuid NOT NULL REFERENCES public.tk_employees(id) ON DELETE CASCADE,
  technician_id uuid NOT NULL REFERENCES public.technicians(id) ON DELETE CASCADE, started_at timestamptz NOT NULL DEFAULT now(), ended_at timestamptz, assigned_by uuid, note text);
GRANT ALL ON public.tk_employee_crews, public.tk_employee_crew_assignments TO service_role;
ALTER TABLE public.tk_employee_crews ENABLE ROW LEVEL SECURITY; ALTER TABLE public.tk_employee_crew_assignments ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.tk_employee_crews TO authenticated;
CREATE POLICY "employee read own allowed crews" ON public.tk_employee_crews FOR SELECT TO authenticated USING (
  EXISTS(SELECT 1 FROM public.tk_employees e WHERE e.id=tk_employee_crews.employee_id AND e.user_id=auth.uid())
);
ALTER TABLE public.technicians ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tech own" ON public.technicians FOR SELECT TO authenticated USING(user_id=auth.uid());
CREATE POLICY "admin technician read" ON public.technicians FOR SELECT TO authenticated USING(public.has_role(auth.uid(),'admin'));
CREATE POLICY "employee read allowed technicians" ON public.technicians FOR SELECT TO authenticated USING(
  EXISTS(SELECT 1 FROM public.tk_employee_crews ec JOIN public.tk_employees e ON e.id=ec.employee_id
    WHERE ec.technician_id=technicians.id AND e.user_id=auth.uid() AND e.active)
);

CREATE FUNCTION public.my_technician_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE((SELECT id FROM public.technicians WHERE user_id = auth.uid() LIMIT 1),
                  (SELECT current_technician_id FROM public.tk_employees WHERE user_id = auth.uid() AND active = true LIMIT 1)) $$;
CREATE FUNCTION public.my_crew_sees_signed() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE((SELECT show_signed FROM public.technicians WHERE id = public.my_technician_id() LIMIT 1), false) $$;

CREATE TABLE public.work_orders (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), technician_id uuid REFERENCES public.technicians(id), status text NOT NULL DEFAULT 'toegewezen',
  customer_name text NOT NULL DEFAULT '', description text NOT NULL DEFAULT '', scheduled_date date, sort_order integer, urgent boolean NOT NULL DEFAULT false,
  work_notes text, warranty boolean NOT NULL DEFAULT false, signature text, signed_name text, signed_at timestamptz, paid_amount numeric, paid_method text, paid_at timestamptz,
  number integer, distance_km numeric, not_needed boolean NOT NULL DEFAULT false, no_intervention boolean DEFAULT false, no_answer_at timestamptz);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.work_orders TO authenticated; GRANT ALL ON public.work_orders TO service_role;
ALTER TABLE public.work_orders ENABLE ROW LEVEL SECURITY;
CREATE POLICY "admin all" ON public.work_orders FOR ALL TO authenticated USING (public.has_role(auth.uid(), 'admin')) WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "tech read" ON public.work_orders FOR SELECT TO authenticated USING (technician_id = public.my_technician_id() AND (status <> 'afgetekend' OR public.my_crew_sees_signed()));
CREATE POLICY "tech update" ON public.work_orders FOR UPDATE TO authenticated USING (technician_id = public.my_technician_id() AND status <> 'afgetekend') WITH CHECK (technician_id = public.my_technician_id());
-- Bestaand gedrag: het werkbonnummer wordt door een latere trigger toegekend bij afronden.
CREATE FUNCTION public.assign_work_order_number_on_complete() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN IF NEW.status = 'afgetekend' AND NEW.number IS NULL THEN NEW.number := 1001; END IF; RETURN NEW; END $$;
CREATE TRIGGER assign_work_order_number_on_complete BEFORE UPDATE ON public.work_orders FOR EACH ROW EXECUTE FUNCTION public.assign_work_order_number_on_complete();

CREATE TABLE public.invoices (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), work_order_id uuid);
GRANT ALL ON public.invoices TO service_role;
CREATE FUNCTION public.tech_reopen_work_order(_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.work_orders WHERE id = _id AND technician_id = public.my_technician_id()) THEN RAISE EXCEPTION 'Geen toegang tot deze bon'; END IF;
  IF EXISTS (SELECT 1 FROM public.work_orders WHERE id = _id AND paid_at IS NOT NULL) THEN RAISE EXCEPTION 'Afgerekende bonnen kunnen niet heropend worden'; END IF;
  IF EXISTS (SELECT 1 FROM public.invoices WHERE work_order_id = _id) THEN RAISE EXCEPTION 'Er is al een factuur voor deze bon'; END IF;
  UPDATE public.work_orders SET status = 'toegewezen', signature = NULL, signed_name = NULL, signed_at = NULL WHERE id = _id AND status = 'afgetekend';
END $$;
REVOKE ALL ON FUNCTION public.tech_reopen_work_order(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tech_reopen_work_order(uuid) TO authenticated;
CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text NOT NULL, name text NOT NULL);
GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO authenticated; GRANT ALL ON storage.objects TO service_role;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tk_admin_storage_read" ON storage.objects FOR SELECT TO authenticated USING (bucket_id = 'tikklok-documents' AND public.has_role(auth.uid(), 'admin'));
`;

export const fixtureSeed = `
INSERT INTO public.user_roles (user_id, role) VALUES
  ('${ids.admin}', 'admin'), ('${ids.userA}', 'technician'), ('${ids.userB}', 'technician'), ('${ids.userInactive}', 'technician'),
  ('${ids.userMarketingEmployee}', 'technician'), ('${ids.userMarketingEmployee}', 'marketing'),
  ('${ids.userCrew}', 'technician'), ('${ids.userMarketingOnly}', 'marketing');
INSERT INTO public.technicians (id, name, user_id) VALUES
  ('${ids.crew1}', 'Testploeg 1', NULL), ('${ids.crew2}', 'Testploeg 2', NULL), ('${ids.crewAccount}', 'Ploeglogin', '${ids.userCrew}');
INSERT INTO public.tk_employees (id, name, active, user_id, current_technician_id) VALUES
  ('${ids.empA}', 'Testpersoon A', true, '${ids.userA}', '${ids.crew1}'),
  ('${ids.empB}', 'Testpersoon B', true, '${ids.userB}', '${ids.crew2}'),
  ('${ids.empInactive}', 'Testpersoon Inactief', false, '${ids.userInactive}', '${ids.crew1}'),
  ('${ids.empMarketing}', 'Testpersoon Marketing', true, '${ids.userMarketingEmployee}', NULL);
INSERT INTO public.tk_employee_crews VALUES ('${ids.empA}', '${ids.crew1}'), ('${ids.empB}', '${ids.crew2}'), ('${ids.empInactive}', '${ids.crew1}');
INSERT INTO public.tk_employee_documents (id, employee_id, title, storage_path, file_name) VALUES
  ('${ids.docA1}', '${ids.empA}', 'Gedeeld attest A', '${ids.empA}/attest.pdf', 'attest.pdf'),
  ('${ids.docA2}', '${ids.empA}', 'Interne evaluatie A', '${ids.empA}/evaluatie.pdf', 'evaluatie.pdf'),
  ('${ids.docB1}', '${ids.empB}', 'Gedeeld attest B', '${ids.empB}/attest.pdf', 'attest.pdf'),
  ('${ids.docInactive}', '${ids.empInactive}', 'Gedeeld attest inactief', '${ids.empInactive}/attest.pdf', 'attest.pdf');
INSERT INTO storage.objects (bucket_id, name) VALUES
  ('tikklok-documents', '${ids.empA}/attest.pdf'), ('tikklok-documents', '${ids.empA}/evaluatie.pdf'),
  ('tikklok-documents', '${ids.empB}/attest.pdf'), ('tikklok-documents', '${ids.empInactive}/attest.pdf'),
  ('andere-bucket', '${ids.empA}/attest.pdf');
INSERT INTO public.tk_employee_document_shares (document_id, shared_by) VALUES
  ('${ids.docA1}', '${ids.admin}'), ('${ids.docB1}', '${ids.admin}'), ('${ids.docInactive}', '${ids.admin}');
INSERT INTO public.tk_employment_contracts (id, employee_id, status, job_title, body) VALUES
  (gen_random_uuid(), '${ids.empA}', 'draft', 'Concept A', 'concept'), ('${ids.contractA}', '${ids.empA}', 'awaiting_signature', 'Te tekenen A', 'tekst'),
  (gen_random_uuid(), '${ids.empA}', 'signed', 'Getekend A', 'tekst'), (gen_random_uuid(), '${ids.empA}', 'archived', 'Archief A', 'oud'),
  ('${ids.contractB}', '${ids.empB}', 'signed', 'Getekend B', 'tekst');
INSERT INTO public.tk_employee_contract_shares (contract_id, shared_by)
  SELECT id, '${ids.admin}' FROM public.tk_employment_contracts WHERE status <> 'archived';
INSERT INTO public.work_orders (id, technician_id, status, customer_name, description, scheduled_date) VALUES
  ('${ids.woCrew1}', '${ids.crew1}', 'toegewezen', 'Klant één', 'Ontstoppen', '2030-01-10'),
  ('${ids.woCrew2}', '${ids.crew2}', 'toegewezen', 'Klant twee', 'Camera-inspectie', '2030-01-10'),
  ('${ids.woCrew1Signed}', '${ids.crew1}', 'afgetekend', 'Klant drie', 'Afgewerkt', '2030-01-09'),
  ('${ids.woCrewAccount}', '${ids.crewAccount}', 'toegewezen', 'Klant vier', 'Ruimen', '2030-01-10');
`;

export type PortalDb = {
  db: PGlite;
  /** Voert uit als ingelogde gebruiker (rol authenticated, RLS actief). */
  as: <T = Record<string, unknown>>(userId: string, sql: string) => Promise<T[]>;
  /** Voert uit als servertaak zonder gebruiker (service role, zoals de PIN-tikklok). */
  server: <T = Record<string, unknown>>(sql: string) => Promise<T[]>;
  /** Voert uit als niet-ingelogde bezoeker. */
  anon: <T = Record<string, unknown>>(sql: string) => Promise<T[]>;
  close: () => Promise<void>;
};

/** `extra`: bijkomende fixturetabellen, een volgend klaargezet databasebestand en eigen testrijen. */
export async function createPortalDb(extra?: { schema?: string; migration?: string; seed?: string }): Promise<PortalDb> {
  const db = new PGlite();
  await db.exec(fixtureSchema);
  if (extra?.schema) await db.exec(extra.schema);
  await db.exec(migration);
  if (extra?.migration) await db.exec(extra.migration);
  await db.exec(fixtureSeed);
  if (extra?.seed) await db.exec(extra.seed);
  const run = async <T>(role: string, userId: string, sql: string) => {
    await db.exec(`SET ROLE ${role}; SELECT set_config('request.jwt.claim.sub', '${userId}', false);`);
    try {
      return (await db.query<T>(sql)).rows;
    } finally {
      await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`);
    }
  };
  return {
    db,
    as: (userId, sql) => run("authenticated", userId, sql),
    server: (sql) => run("service_role", "", sql),
    anon: (sql) => run("anon", "", sql),
    close: () => db.close(),
  };
}
