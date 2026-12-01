/**
 * Wegwerpdatabase in het geheugen voor de loonfactuurboeking: een minimale kopie van de bestaande
 * boekhoudtabellen, met de échte fin_post_entry en fin_active_control_account uit de toegepaste
 * migraties en daarbovenop het klaargezette (niet toegepaste) databasebestand. Alles is verzonnen.
 */
import { PGlite } from "@electric-sql/pglite";
import core from "../../drizzle/migrations/0075_finance_bookkeeping_core.sql?raw";
import control from "../../drizzle/migrations/0124_use_company_control_accounts_for_bank_linking.sql?raw";
import pending from "../../drizzle/pending/payroll_invoice_booking.sql?raw";
import type { PdfPage } from "../lib/payroll/order-list";
import { extractPages } from "../lib/payroll/pdf-pages.server";
import type { BookingStore } from "../lib/payroll-booking/process";
import { toBookingRow, toStoredInvoice } from "../lib/payroll-booking/store.server";
import { BOOKING_SOURCE, lastDayOf, type Settings } from "../lib/payroll-booking/rules";
import { CHART } from "./payroll-booking-fixtures";

export const who = {
  owner: "00000000-0000-4000-8000-0000000000a0", otherAdmin: "00000000-0000-4000-8000-0000000000a1", crew: "00000000-0000-4000-8000-0000000000a2",
  company: "00000000-0000-4000-8000-0000000000c0", otherCompany: "00000000-0000-4000-8000-0000000000c1",
} as const;
const pick = (sql: string, re: RegExp) => { const m = re.exec(sql); if (!m) throw new Error("bestaande functie niet gevonden in de migratie"); return m[0]; };
const postEntry = pick(core, /CREATE FUNCTION public\.fin_post_entry[\s\S]*?END \$\$;/);
const controlAccount = pick(control, /CREATE OR REPLACE FUNCTION public\.fin_active_control_account[\s\S]*?END \$\$;/);

const schema = `
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth; GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
CREATE TYPE public.app_role AS ENUM ('admin', 'technician', 'marketing', 'customer');
CREATE TABLE public.user_roles (user_id uuid NOT NULL, role public.app_role NOT NULL, UNIQUE (user_id, role));
CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role) $$;
CREATE TABLE public.companies (id uuid PRIMARY KEY, user_id uuid NOT NULL, name text NOT NULL);
CREATE FUNCTION public.owns_company(_company uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$ SELECT public.has_role(auth.uid(),'admin') AND EXISTS(SELECT 1 FROM public.companies WHERE id=_company AND user_id=auth.uid()) $$;
CREATE TABLE public.fin_accounts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, company_id uuid NOT NULL REFERENCES public.companies(id), number text NOT NULL, name text NOT NULL, active boolean NOT NULL DEFAULT true, UNIQUE(company_id, number));
CREATE TABLE public.fin_months (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, company_id uuid NOT NULL, month date NOT NULL, costs_complete boolean NOT NULL DEFAULT false, UNIQUE(company_id, month));
CREATE TABLE public.fin_audit (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, company_id uuid, entity text NOT NULL, entity_id uuid, action text NOT NULL, detail jsonb, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.fin_journal_entries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, company_id uuid NOT NULL REFERENCES public.companies(id), journal text NOT NULL CHECK(journal IN('aankoop','verkoop','bank','divers','opening')), entry_date date NOT NULL, description text, reference text, source text NOT NULL, source_ref text, created_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX fin_journal_entries_source ON public.fin_journal_entries(company_id,source,source_ref) WHERE source_ref IS NOT NULL;
CREATE TABLE public.fin_journal_lines (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, company_id uuid NOT NULL, entry_id uuid NOT NULL REFERENCES public.fin_journal_entries(id) ON DELETE CASCADE, account text NOT NULL, debit numeric NOT NULL DEFAULT 0 CHECK(debit>=0), credit numeric NOT NULL DEFAULT 0 CHECK(credit>=0), vat_grid text, description text);
CREATE TABLE public.fin_bank_tx (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, amount numeric NOT NULL, entry_id uuid);
CREATE TABLE public.purchase_invoices (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), supplier_name text NOT NULL DEFAULT 'Onbekend', supplier_vat text, invoice_number text, invoice_date date, lines jsonb NOT NULL DEFAULT '[]'::jsonb,
  net numeric(10,2) NOT NULL DEFAULT 0, vat numeric(10,2) NOT NULL DEFAULT 0, total numeric(10,2) NOT NULL DEFAULT 0, source text NOT NULL DEFAULT 'mail', status text NOT NULL DEFAULT 'te_controleren',
  kind text NOT NULL DEFAULT 'factuur', peppyrus_message_id text, original_ubl_path text, booked_at timestamptz, paid_at timestamptz, payment_file_at timestamptz, bank_transaction_key text);
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated; GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
ALTER TABLE public.purchase_invoices ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins beheren aankoopfacturen" ON public.purchase_invoices FOR ALL TO authenticated USING (public.has_role(auth.uid(), 'admin')) WITH CHECK (public.has_role(auth.uid(), 'admin'));
ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY;
CREATE POLICY finance_company_owner ON public.companies FOR ALL TO authenticated USING(user_id=auth.uid() AND public.has_role(auth.uid(),'admin'));
ALTER TABLE public.fin_accounts ENABLE ROW LEVEL SECURITY; ALTER TABLE public.fin_journal_entries ENABLE ROW LEVEL SECURITY; ALTER TABLE public.fin_journal_lines ENABLE ROW LEVEL SECURITY; ALTER TABLE public.fin_months ENABLE ROW LEVEL SECURITY;
CREATE POLICY o ON public.fin_accounts FOR ALL TO authenticated USING(user_id=auth.uid() AND public.owns_company(company_id));
CREATE POLICY o ON public.fin_months FOR ALL TO authenticated USING(user_id=auth.uid() AND public.owns_company(company_id));
REVOKE INSERT, UPDATE ON public.fin_journal_entries, public.fin_journal_lines FROM authenticated;
CREATE POLICY finance_journal_read ON public.fin_journal_entries FOR SELECT TO authenticated USING(user_id=auth.uid() AND public.owns_company(company_id));
CREATE POLICY finance_posted_read ON public.fin_journal_lines FOR SELECT TO authenticated USING(user_id=auth.uid() AND public.owns_company(company_id));
${postEntry}
${controlAccount}
`;
const seed = `
INSERT INTO public.user_roles VALUES ('${who.owner}', 'admin'), ('${who.otherAdmin}', 'admin'), ('${who.crew}', 'technician');
INSERT INTO public.companies VALUES ('${who.company}', '${who.owner}', 'Riory BV'), ('${who.otherCompany}', '${who.otherAdmin}', 'Ander Bedrijf BV');
${CHART.map((a) => `INSERT INTO public.fin_accounts (user_id, company_id, number, name) VALUES ('${who.owner}', '${who.company}', '${a.number}', '${a.name}');`).join("\n")}
INSERT INTO public.fin_accounts (user_id, company_id, number, name) VALUES ('${who.otherAdmin}', '${who.otherCompany}', '440000', 'Leveranciers');
`;

export type BookingDb = { db: PGlite; as: <T = Record<string, unknown>>(user: string, sql: string) => Promise<T[]>; sql: <T = Record<string, unknown>>(sql: string) => Promise<T[]>; close: () => Promise<void> };
export async function createBookingDb(): Promise<BookingDb> {
  const db = new PGlite();
  await db.exec(schema); await db.exec(pending); await db.exec(seed);
  return {
    db, close: () => db.close(), sql: async <T,>(sql: string) => (await db.query<T>(sql)).rows,
    async as<T>(user: string, sql: string) {
      await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${user}', false);`);
      try { return (await db.query<T>(sql)).rows; } finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`); }
    },
  };
}

const lit = (v: unknown): string => v === null || v === undefined ? "NULL" : typeof v === "object" ? `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb` : typeof v === "boolean" || typeof v === "number" ? String(v) : `'${String(v).replaceAll("'", "''")}'`;
const iso = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : (v as string | null));

/** The same BookingStore contract as the live one, on the in-memory database, as the given fictional user. */
export function pgBookingStore(p: BookingDb, user: string, files: Map<string, Uint8Array>, pages?: (b: Uint8Array) => Promise<PdfPage[]>): BookingStore {
  const q = <T,>(sql: string) => p.as<T>(user, sql);
  return {
    async company() { const r = await q<{ id: string }>(`SELECT id FROM public.companies WHERE lower(trim(name)) = 'riory bv'`); return r.length === 1 && r[0] ? { id: r[0].id } : null; },
    async settings(c): Promise<Settings> {
      const r = (await q<{ enabled: boolean; employer_vat: string | null; mapping: Settings["mapping"] }>(`SELECT enabled, employer_vat, mapping FROM public.payroll_booking_settings WHERE company_id = '${c}'`))[0];
      return { enabled: r?.enabled === true, employerVat: r?.employer_vat ?? null, mapping: r?.mapping ?? [] };
    },
    chart: (c) => q(`SELECT number, name, active FROM public.fin_accounts WHERE company_id = '${c}' ORDER BY number`),
    async invoice(id) {
      const r = (await q<Record<string, unknown>>(`SELECT id, source, kind, supplier_name, supplier_vat, invoice_number, invoice_date, net::float8 AS net, vat::float8 AS vat, total::float8 AS total, peppyrus_message_id, original_ubl_path FROM public.purchase_invoices WHERE id = '${id}'`))[0];
      return r ? toStoredInvoice({ ...(r as never as Parameters<typeof toStoredInvoice>[0]), invoice_date: iso(r["invoice_date"]) }) : null;
    },
    async candidates(c) {
      return (await q<{ id: string }>(`SELECT p.id FROM public.purchase_invoices p WHERE p.source = 'peppol' AND p.kind = 'factuur' AND public.payroll_booking_vat(p.supplier_vat) = 'BE0413278990'
        AND NOT EXISTS (SELECT 1 FROM public.payroll_invoice_bookings b WHERE b.purchase_invoice_id = p.id AND b.company_id = '${c}' AND b.status = 'geboekt') ORDER BY p.invoice_date`)).map((r) => r.id);
    },
    async booking(id) {
      const r = (await q<Record<string, unknown>>(`SELECT status, payroll_period, annex_document_id, annex_sha256, annex_path, reasons FROM public.payroll_invoice_bookings WHERE purchase_invoice_id = '${id}'`))[0];
      return r ? toBookingRow({ ...(r as never as Parameters<typeof toBookingRow>[0]), payroll_period: iso(r["payroll_period"]) }) : null;
    },
    async ledger(c, inv, period) {
      const booked = await q<{ purchase_invoice_id: string; payroll_period: unknown; annex_document_id: string | null }>(`SELECT purchase_invoice_id, payroll_period, annex_document_id FROM public.payroll_invoice_bookings WHERE company_id = '${c}' AND status = 'geboekt'`);
      const own = await q(`SELECT 1 FROM public.fin_journal_entries WHERE company_id = '${c}' AND journal = 'aankoop' AND (source_ref = '${inv.id}' OR reference = ${lit(inv.invoiceNumber)})`);
      const other = period ? await q(`SELECT 1 FROM public.fin_journal_lines l JOIN public.fin_journal_entries e ON e.id = l.entry_id WHERE e.company_id = '${c}' AND e.journal NOT IN ('bank','aankoop','verkoop') AND e.source <> '${BOOKING_SOURCE}'
        AND e.entry_date BETWEEN '${period}-01' AND '${lastDayOf(period)}' AND ((l.credit > 0 AND l.account ~ '^45[345]') OR (l.debit > 0 AND l.account ~ '^(618|62)'))`) : [];
      const closed = await q<{ y: string }>(`SELECT DISTINCT to_char(entry_date, 'YYYY') AS y FROM public.fin_journal_entries WHERE company_id = '${c}' AND source = 'jaarafsluiting'`);
      const months = await q<{ m: string }>(`SELECT to_char(month, 'YYYY-MM') AS m FROM public.fin_months WHERE company_id = '${c}' AND costs_complete`);
      return { booked: booked.map((b) => ({ invoiceId: b.purchase_invoice_id, period: String(iso(b.payroll_period)).slice(0, 7), documentId: b.annex_document_id })),
        invoiceBookedElsewhere: own.length > 0, otherPayrollLines: other.length, closedYears: closed.map((r) => r.y), lockedMonths: months.map((r) => r.m) };
    },
    async readFile(path) { return files.get(path) ?? null; },
    async writeFile(path, bytes) { if (!files.has(path)) files.set(path, bytes); },
    async rpc(name, args) {
      const rows = await q<Record<string, unknown>>(`SELECT public.${name}(${Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}`).join(", ")}) AS r`);
      return rows[0]?.["r"];
    },
    pdfPages: pages ?? extractPages,
  };
}
