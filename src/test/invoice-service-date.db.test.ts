import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import migration from "../../drizzle/migrations/0263_invoice_service_dates.sql?raw";
import issueReview from "../../drizzle/migrations/0264_invoice_issue_review_and_year_series.sql?raw";
import issueReviewFix from "../../drizzle/migrations/0265_invoice_issue_review_fix.sql?raw";
import issueReviewCopy from "../../drizzle/migrations/0266_review_bookkeeping_copy_only.sql?raw";
import salesOrderInvoice from "../../drizzle/migrations/0221_sales_order_invoice.sql?raw";
import deleteUnsent from "../../drizzle/migrations/0208_role_and_tenant_guards.sql?raw";
import { proposedService } from "@/lib/service-date";
import { canRestartYearly, numberOn } from "@/lib/invoice-numbering";

/** De echte migratie op een minimale database; "vandaag" komt uit brussels_today() en wordt per proef op een vast tijdstip gezet. */
const T = "00000000-0000-4000-8000-000000000001", OTHER = "00000000-0000-4000-8000-000000000002";
const ADMIN = "00000000-0000-4000-8000-000000000009", CREW = "00000000-0000-4000-8000-000000000008";
const wo = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
let db: PGlite;
const sys = (sql: string) => db.exec(`RESET ROLE; ${sql}`);
/** Een echt tijdstip in UTC; de database rekent zelf de Brusselse dag uit. */
const clock = (utc: string) => sys(`CREATE OR REPLACE FUNCTION public.brussels_today() RETURNS date LANGUAGE sql STABLE AS $$ SELECT (timestamptz '${utc}' AT TIME ZONE 'Europe/Brussels')::date $$;`);
const login = (uid = ADMIN, tenant = T) => sys(`SELECT set_config('test.uid','${uid}',false),set_config('test.tenant','${tenant}',false); SET ROLE authenticated;`);
type Inv = { id: string; number: string; issue_date: string; due_date: string; service_start: string | null; service_end: string | null; service_dates: { workOrderId: string; number: number; start: string; end: string }[] | null; work_order_id: string | null; extra_work_order_ids: string[]; note: string | null; total: string };
const COLS = "id, number, issue_date::text, due_date::text, service_start::text, service_end::text, service_dates, work_order_id, extra_work_order_ids, note, total";
const create = async (ids: string[], service: unknown = null, days = 14, lines = '[{"description":"Werk","amount":100}]') =>
  (await db.query<Inv>(`SELECT ${COLS} FROM public.create_service_invoice($1::uuid[], $2, '{"name":"Test"}', $3::jsonb, 21, 100, 21, 121, 0, '', ' notitie ', $4::jsonb)`, [ids, days, lines, service == null ? null : JSON.stringify(service)])).rows[0]!;
const yearly = (tenant: string) => sys(`UPDATE public.settings SET invoice_year_series=true WHERE tenant_id='${tenant}'`);
const count = async () => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM public.invoices")).rows[0]!.n;
const settings = async (tenant = T) => (await db.query<{ next_invoice_number: number; invoice_prefix: string }>("SELECT next_invoice_number, invoice_prefix FROM public.settings WHERE tenant_id=$1", [tenant])).rows[0]!;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
    CREATE FUNCTION public.has_role(u uuid,r text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT u='${ADMIN}'::uuid AND r='admin' $$;
    CREATE FUNCTION public.current_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.tenant',true),'')::uuid $$;
    CREATE FUNCTION public.default_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT public.current_tenant_id() $$;
    CREATE TABLE public.settings(tenant_id uuid, next_invoice_number integer, invoice_prefix text, payment_days integer DEFAULT 14, vat_exempt boolean DEFAULT false);
    CREATE TABLE public.work_orders(id uuid PRIMARY KEY, tenant_id uuid, number integer, signed_at timestamptz, scheduled_date date, subcontract_auto boolean DEFAULT false);
    CREATE TABLE public.time_entries(work_order_id uuid, started_at timestamptz, ended_at timestamptz);
    CREATE TABLE public.contract_billing_queue(work_order_id uuid, contract_id uuid, invoice_id uuid, status text, updated_at timestamptz);
    CREATE TABLE public.invoices(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid, number text, work_order_id uuid, extra_work_order_ids uuid[] NOT NULL DEFAULT '{}', contract_id uuid, issue_date date NOT NULL DEFAULT CURRENT_DATE, due_date date, customer jsonb, lines jsonb,
      vat_rate numeric, net numeric, vat numeric, total numeric, paid_amount numeric, kind text DEFAULT 'factuur', credit_for uuid, contract_reference text, note text, status text DEFAULT 'concept',
      sent_at timestamptz, pdf_sent_at timestamptz, okioki_sent_at timestamptz, peppol_sent_at timestamptz, post_sent_at timestamptz, auto_send_started_at timestamptz, delivery_lock_until timestamptz, sent_via text, send_error text, UNIQUE(tenant_id,number));
    CREATE TABLE public.credit_note_allocations(credit_note_id uuid, invoice_id uuid, reversed_at timestamptz);
    INSERT INTO public.invoices(id,tenant_id,number,issue_date,due_date,status) VALUES ('20000000-0000-4000-8000-000000000001','${T}','OUD','2026-05-01','2026-05-15','verzonden');
    GRANT SELECT,INSERT,UPDATE ON public.invoices TO authenticated; GRANT SELECT ON public.settings TO authenticated;
    ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY; CREATE POLICY t ON public.invoices TO authenticated USING (tenant_id=public.current_tenant_id()) WITH CHECK (tenant_id=public.current_tenant_id());
    CREATE TABLE public.tenants(id uuid PRIMARY KEY, document_mode text); INSERT INTO public.tenants VALUES('${T}','beide'),('${OTHER}','beide');
    CREATE TABLE public.customers(id uuid PRIMARY KEY, tenant_id uuid, payment_term_days integer); INSERT INTO public.customers VALUES('${wo(900)}','${T}',30);
    CREATE TABLE public.sales_orders(id uuid PRIMARY KEY, tenant_id uuid, customer_id uuid, number text, customer jsonb, lines jsonb, net numeric, vat numeric, total numeric, status text, note text, updated_at timestamptz);
    CREATE FUNCTION public.tk_tenant_from_parent() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;`);
  await db.exec(deleteUnsent.slice(deleteUnsent.indexOf("CREATE OR REPLACE FUNCTION public.create_numbered_invoice"), deleteUnsent.indexOf("-- Rechtstreekse wijzigingen")));
  await db.exec(migration);
  await db.exec(issueReview);
  await db.exec(issueReviewFix);
  await db.exec(issueReviewCopy);
  await db.exec(salesOrderInvoice);
});
afterAll(async () => { await db.close(); });
beforeEach(async () => {
  await sys(`DELETE FROM public.sales_orders; DELETE FROM public.invoices WHERE number <> 'OUD'; DELETE FROM public.settings; DELETE FROM public.time_entries; DELETE FROM public.work_orders; DELETE FROM public.contract_billing_queue;
    INSERT INTO public.settings(tenant_id,next_invoice_number,invoice_prefix) VALUES('${T}',20261088,''),('${OTHER}',4,'2026');
    INSERT INTO public.work_orders(id,tenant_id,number,signed_at,scheduled_date) VALUES
      ('${wo(1)}','${T}',301,'2026-12-31T15:00:00Z','2026-12-31'),('${wo(2)}','${T}',302,'2026-12-20T15:00:00Z','2026-12-18'),
      ('${wo(3)}','${T}',303,'2027-01-01T09:00:00Z','2027-01-01'),('${wo(4)}','${T}',304,NULL,NULL),('${wo(9)}','${OTHER}',1,'2026-12-31T10:00:00Z','2026-12-31');`);
});

describe("factuurdatum, nummer en vervaldag rond middernacht in Brussel", () => {
  it("31/12 om 23:59 in Brussel: factuurdatum en nummer van 2026", async () => {
    await clock("2026-12-31T22:59:59Z"); await login();
    expect(await create([wo(1)])).toMatchObject({ number: "20261088", issue_date: "2026-12-31", due_date: "2027-01-14", service_start: "2026-12-31", service_end: "2026-12-31" });
  });
  it("1/1 om 00:00 in Brussel (UTC nog 31/12): prestatie 31/12, factuurdatum en vervaldag vanaf 1/1; zonder keuze loopt het nummer door", async () => {
    await clock("2026-12-31T23:00:00Z"); await login();
    const inv = await create([wo(1)], null, 30);
    expect(inv).toMatchObject({ number: "20261088", issue_date: "2027-01-01", due_date: "2027-01-31", service_start: "2026-12-31", service_end: "2026-12-31", work_order_id: wo(1), note: "notitie" });
    expect((await create([wo(3)])).number).toBe("20261089");
  });
  it("jaarreeks gekozen: 2026 blijft doorlopen, de eerste factuur van 2027 is 20270001 en daarna 20270002", async () => {
    await yearly(T);
    await clock("2026-12-31T22:59:59Z"); await login(); expect((await create([wo(1)])).number).toBe("20261088");
    await clock("2026-12-31T23:00:00Z"); await login(); expect((await create([wo(2)])).number).toBe("20270001"); expect((await create([wo(3)])).number).toBe("20270002");
  });
  it("teller zelf al op 2027 gezet: de jaarreeks begint niet nog eens opnieuw", async () => {
    await yearly(T); await sys(`UPDATE public.settings SET next_invoice_number=20270005 WHERE tenant_id='${T}'`);
    await clock("2027-01-02T10:00:00Z"); await login(); expect((await create([wo(1)])).number).toBe("20270005");
  });
  it("de keuze van één bedrijf raakt een ander bedrijf niet, ook al lijkt daar een jaartal in te staan", async () => {
    await yearly(T);
    await clock("2027-01-02T10:00:00Z"); await login(ADMIN, OTHER);
    expect((await create([wo(9)])).number).toBe("20264");
    expect(await settings(OTHER)).toEqual({ next_invoice_number: 5, invoice_prefix: "2026" });
    await sys(""); expect(await settings(T)).toEqual({ next_invoice_number: 20261088, invoice_prefix: "" });
  });
  it.each([[20261088, "", false], [20261088, "", true], [4, "2026", true], [4, "2026-", true], [4, "2026-", false], [88, "F-", true], [2026, "", true], [20260, "", false], [7, "A2020", false], [12, "F2026/", true]] as [number, string, boolean][])("instelling %s met voorvoegsel '%s', jaarreeks %s: het scherm voorspelt exact het nummer uit de database", async (next, prefix, on) => {
    await sys(`UPDATE public.settings SET next_invoice_number=${next}, invoice_prefix='${prefix}', invoice_year_series=${on} WHERE tenant_id='${T}'`);
    await clock("2027-01-02T10:00:00Z"); await login();
    const expected = numberOn({ next, prefix, yearly: on }, "2027-01-02");
    expect((await create([wo(1)])).number).toBe(expected);
    if (!on) expect(expected).toBe(`${prefix}${next}`);
  });
  it("biedt de jaarreeks alleen aan bij een nummering met jaartal", () => {
    expect(canRestartYearly({ next: 20261088, prefix: "" })).toBe(true); expect(canRestartYearly({ next: 4, prefix: "2026-" })).toBe(true); expect(canRestartYearly({ next: 88, prefix: "F-" })).toBe(false);
  });
  it("bestaande weg: een meegestuurde oude of nieuwe factuurdatum wordt nooit overgenomen; termijn blijft", async () => {
    await clock("2027-01-01T08:00:00Z"); await login();
    const r = (await db.query<Inv>(`SELECT ${COLS} FROM public.create_numbered_invoice(NULL,'2026-12-31','2027-01-30','{}','[]',21,-1,0,-1,0,'creditnota',NULL,'x')`)).rows[0]!;
    expect(r).toMatchObject({ number: "20261088", issue_date: "2027-01-01", due_date: "2027-01-31", service_start: null });
  });
  it("bestelbon factureren krijgt de echte datum, het volgende nummer en de termijn van de klant, zonder verzonnen prestatiedatum", async () => {
    await sys(`INSERT INTO public.sales_orders(id,tenant_id,customer_id,number,customer,lines,net,vat,total,status) VALUES('${wo(700)}','${T}','${wo(900)}','B-1','{"name":"x"}','[{"vatRate":21}]',10,2.1,12.1,'concept')`);
    await clock("2026-12-31T23:30:00Z"); await login();
    // De functie leest zelf now() alleen voor het aantal dagen; de factuurdatum komt uit brussels_today().
    const { id } = (await db.query<{ id: string }>(`SELECT id FROM public.invoice_sales_order('${wo(700)}')`)).rows[0]!;
    expect((await db.query<Inv>(`SELECT ${COLS} FROM public.invoices WHERE id=$1`, [id])).rows[0]).toMatchObject({ number: "20261088", issue_date: "2027-01-01", due_date: "2027-01-31", service_start: null });
  });
});

describe("prestatiedatum bewaren", () => {
  it("houdt bij een verzamelfactuur elke werkbon zijn eigen datum en legt alles in één keer vast", async () => {
    await clock("2027-01-05T10:00:00Z"); await login();
    const inv = await create([wo(1), wo(2), wo(3)], [{ workOrderId: wo(2), start: "2026-12-18", end: "2026-12-19" }]);
    expect(inv).toMatchObject({ work_order_id: wo(1), extra_work_order_ids: [wo(2), wo(3)], service_start: "2026-12-18", service_end: "2027-01-01", issue_date: "2027-01-05" });
    expect(inv.service_dates).toEqual([
      { workOrderId: wo(1), number: 301, start: "2026-12-31", end: "2026-12-31" },
      { workOrderId: wo(2), number: 302, start: "2026-12-18", end: "2026-12-19" },
      { workOrderId: wo(3), number: 303, start: "2027-01-01", end: "2027-01-01" }]);
  });
  it("losse factuur: gekozen datum bewaard, onbekende datum blijft leeg", async () => {
    await clock("2027-01-01T10:00:00Z"); await login();
    expect(await create([], [{ start: "2026-12-31", end: "2026-12-31" }])).toMatchObject({ service_start: "2026-12-31", service_dates: null, work_order_id: null, issue_date: "2027-01-01" });
    expect(await create([])).toMatchObject({ service_start: null, service_end: null, service_dates: null });
  });
  it.each([
    ["toekomst", [{ workOrderId: wo(1), start: "2027-01-02", end: "2027-01-02" }], /toekomst/],
    ["onbestaande dag", [{ workOrderId: wo(1), start: "2026-02-30", end: "2026-02-30" }], /out of range/],
    ["geen datum", [{ workOrderId: wo(1), start: "morgen", end: "morgen" }], /Ongeldige prestatiedatum/],
    ["einde vóór begin", [{ workOrderId: wo(1), start: "2026-12-31", end: "2026-12-30" }], /eindigt vóór/],
    ["andere werkbon", [{ workOrderId: wo(2), start: "2026-12-31", end: "2026-12-31" }], /hoort niet bij/],
  ])("weigert %s zonder factuur of nummer te verbruiken", async (_n, service, error) => {
    await clock("2027-01-01T10:00:00Z"); await login();
    await expect(create([wo(1)], service)).rejects.toThrow(error);
    await sys(""); expect(await count()).toBe(1); expect((await settings()).next_invoice_number).toBe(20261088);
  });
  it("vraagt een datum als de uitvoering nergens geregistreerd is", async () => {
    await clock("2027-01-01T10:00:00Z"); await login();
    await expect(create([wo(4)])).rejects.toThrow(/Kies de prestatiedatum van werkbon 304/);
  });
  it("maakt nooit twee facturen voor dezelfde werkbon, ook niet als extra bon", async () => {
    await clock("2027-01-01T10:00:00Z"); await login(); await create([wo(1), wo(2)]);
    await expect(create([wo(2)])).rejects.toThrow(/al gefactureerd/); await expect(create([wo(1)])).rejects.toThrow(/al gefactureerd/);
    await expect(create([wo(3), wo(3)])).rejects.toThrow(/dubbel/);
    await sys(""); expect(await count()).toBe(2);
  });
  it("weigert een ploeg en een werkbon van een ander bedrijf", async () => {
    await clock("2027-01-01T10:00:00Z"); await login(CREW); await expect(create([wo(1)])).rejects.toThrow(/forbidden/);
    await login(); await expect(create([wo(9)])).rejects.toThrow(/Werkbon niet gevonden/); await expect(create([wo(1), wo(9)])).rejects.toThrow(/Werkbon niet gevonden/);
    await create([wo(1)]); await login(ADMIN, OTHER); expect((await db.query("SELECT * FROM public.invoices")).rows).toHaveLength(0);
  });
  it("contractbeurt: uitvoering in december, factuur in januari, maar één keer", async () => {
    await sys(`INSERT INTO public.contract_billing_queue VALUES('${wo(2)}','${wo(800)}',NULL,'pending',now())`);
    await clock("2027-01-01T10:00:00Z"); await sys("SELECT set_config('test.uid','',false)");
    const run = async () => (await db.query<{ id: string }>(`SELECT public.create_contract_completion_invoice('${wo(2)}','{}','[]',1,0,1,0,'c') AS id`)).rows[0]!.id;
    const id = await run(); expect(await run()).toBe(id);
    expect((await db.query<Inv>(`SELECT ${COLS} FROM public.invoices WHERE id=$1`, [id])).rows[0]).toMatchObject({ number: "20261088", issue_date: "2027-01-01", due_date: "2027-01-15", service_start: "2026-12-20", service_end: "2026-12-20" });
  });
});

describe("bestaande en uitgereikte documenten", () => {
  it("vult oude facturen niet aan en laat gewone wijzigingen eraan door", async () => {
    await clock("2027-01-01T10:00:00Z"); await login();
    await db.exec("UPDATE public.invoices SET paid_amount=5 WHERE number='OUD'");
    expect((await db.query<Inv>(`SELECT ${COLS} FROM public.invoices WHERE number='OUD'`)).rows[0]).toMatchObject({ issue_date: "2026-05-01", service_start: null });
    await expect(db.exec("UPDATE public.invoices SET service_start='2026-04-30', service_end='2026-04-30' WHERE number='OUD'")).rejects.toThrow(/uitgereikt document/);
  });
  it("laat een factuurdatum niet rechtstreeks kiezen of verschuiven, een concept wel zijn prestatiedatum verbeteren", async () => {
    await clock("2027-01-01T10:00:00Z"); await login(); const inv = await create([wo(1)]);
    await expect(db.exec(`UPDATE public.invoices SET issue_date='2026-12-31' WHERE id='${inv.id}'`)).rejects.toThrow(/factuurdatum/);
    await expect(db.exec(`INSERT INTO public.invoices(tenant_id,number,issue_date) VALUES('${T}','X','2026-12-31')`)).rejects.toThrow(/factuurdatum/);
    await db.exec(`UPDATE public.invoices SET service_start='2026-12-30' WHERE id='${inv.id}'`);
    await expect(db.exec(`UPDATE public.invoices SET service_end='2027-01-02' WHERE id='${inv.id}'`)).rejects.toThrow(/toekomst/);
  });
  it("blokkeert de rechtstreekse hulpfuncties voor de app", async () => {
    await login(); await expect(db.exec(`SELECT public.take_invoice_number('${T}','2026-12-31')`)).rejects.toThrow(/permission denied/);
    await expect(db.exec(`SELECT * FROM public.work_order_service_days('${wo(1)}')`)).rejects.toThrow(/permission denied/);
  });
});

describe("scherm en database stellen dezelfde werkelijke uitvoering voor", () => {
  it.each([
    ["uren gaan voor op de aftekening", [["2026-12-30T08:00:00Z", "2026-12-30T10:00:00Z"]], "2027-01-02T10:00:00Z", null, false],
    ["over middernacht in Brussel", [["2026-12-31T22:30:00Z", "2026-12-31T23:30:00Z"]], null, null, false],
    ["exact tot middernacht blijft één dag", [["2026-12-31T20:00:00Z", "2026-12-31T23:00:00Z"]], null, null, false],
    ["vergeten, nog open uren tellen niet", [["2026-12-29T08:00:00Z", null]], "2026-12-29T16:00:00Z", null, false],
    ["aftekening na UTC-middernacht", [], "2026-12-31T23:10:00Z", "2026-12-31", false],
    ["onderaannemer: opdrachtdag, niet het automatisch afsluiten", [], "2026-12-31T23:10:00Z", "2026-12-31", true],
    ["alleen gepland in de toekomst", [], null, "2027-02-01", false],
  ] as [string, [string, string | null][], string | null, string | null, boolean][])("%s", async (_n, entries, signed, planned, auto) => {
    await clock("2027-01-03T10:00:00Z");
    await sys(`UPDATE public.work_orders SET signed_at=${signed ? `'${signed}'` : "NULL"}, scheduled_date=${planned ? `'${planned}'` : "NULL"}, subcontract_auto=${auto} WHERE id='${wo(4)}';
      ${entries.map(([s, e]) => `INSERT INTO public.time_entries VALUES('${wo(4)}','${s}',${e ? `'${e}'` : "NULL"});`).join("")}`);
    const row = (await db.query<{ a: string; b: string }>(`SELECT day_from::text AS a, day_to::text AS b FROM public.work_order_service_days('${wo(4)}')`)).rows[0] ?? null;
    const ts = proposedService({ signed_at: signed, scheduled_date: planned, subcontract_auto: auto, time_entries: entries.map(([started_at, ended_at]) => ({ started_at, ended_at })) }, "2027-01-03");
    expect(row?.a ? { start: row.a, end: row.b } : null).toEqual(ts ? { start: ts.start, end: ts.end } : null);
  });
});

describe("uitreiking nakijken", () => {
  const row = async (id: string) => (await db.query<{ status: string; number: string; issue_date: string; issue_review: string | null; issue_review_by: string | null; auto_send_started_at: string | null; sent_via: string | null; sent_at: string | null; total: string }>(`SELECT status, number, issue_date::text, issue_review, issue_review_by, auto_send_started_at, sent_via, sent_at, total FROM public.invoices WHERE id='${id}'`)).rows[0];
  const review = (id: string, issued: boolean, note = "Nagekeken in Verzonden items") => db.query("SELECT public.review_invoice_issue($1,$2,$3)", [id, issued, note]);
  const old = async () => { await clock("2026-12-31T10:00:00Z"); await login(); const inv = await create([wo(1)]); await clock("2027-01-01T10:00:00Z"); await login(); return inv.id; };
  it("bewezen uitreiking behoudt datum, nummer en bedrag en verzint geen verzendmoment", async () => {
    const id = await old(); await review(id, true);
    expect(await row(id)).toMatchObject({ status: "verzonden", number: "20261088", issue_date: "2026-12-31", total: "121", issue_review: "uitgereikt", issue_review_by: ADMIN, sent_via: "bevestigd", sent_at: null });
    await expect(review(id, false)).rejects.toThrow(/al aan de klant uitgereikt/); await expect(db.exec(`SELECT public.delete_unsent_invoice('${id}')`)).rejects.toThrow(/niet verzonden/);
  });
  it("een ouder concept verdwijnt nooit vóór de controle; daarna alleen door de beheerder zelf", async () => {
    const id = await old();
    await expect(db.exec(`SELECT public.delete_unsent_invoice('${id}')`)).rejects.toThrow(/Controleer eerst of de factuur al aan de klant uitgereikt werd/);
    await review(id, false); expect(await row(id)).toMatchObject({ status: "concept", issue_date: "2026-12-31", number: "20261088", issue_review: "niet_uitgereikt" });
    await db.exec(`SELECT public.delete_unsent_invoice('${id}')`); expect(await row(id)).toBeUndefined();
    expect(await create([wo(1)])).toMatchObject({ number: "20261088", issue_date: "2027-01-01", service_start: "2026-12-31" });
  });
  it("een onzekere verzending van vandaag blijft staan tot ze is nagekeken; een kopie bij OkiOki blokkeert verwijderen", async () => {
    await clock("2026-12-31T10:00:00Z"); await login(); const { id } = await create([wo(1)]);
    await sys(`UPDATE public.invoices SET auto_send_started_at=now(), status='fout' WHERE id='${id}'`); await login();
    await expect(db.exec(`SELECT public.delete_unsent_invoice('${id}')`)).rejects.toThrow();
    await review(id, false); expect(await row(id)).toMatchObject({ status: "concept", auto_send_started_at: null });
    await sys(`UPDATE public.invoices SET okioki_sent_at=now() WHERE id='${id}'`); await login();
    await expect(db.exec(`SELECT public.delete_unsent_invoice('${id}')`)).rejects.toThrow(/niet verzonden/);
  });
  it.each([true, false])("status verzonden met alleen een boekhoudkopie: nakijken kan, de kopie blijft (uitgereikt: %s)", async (issued) => {
    const id = await old(); await sys(`UPDATE public.invoices SET status='verzonden', sent_via='okioki', sent_at='2026-12-31T10:00Z', okioki_sent_at='2026-12-31T10:00Z' WHERE id='${id}'`);
    await login(CREW); await expect(review(id, issued)).rejects.toThrow(/forbidden/);
    await login(ADMIN, OTHER); await expect(review(id, issued)).rejects.toThrow(/niet gevonden/);
    await login(); await review(id, issued);
    expect(await row(id)).toMatchObject({ status: issued ? "verzonden" : "concept", issue_review: issued ? "uitgereikt" : "niet_uitgereikt", number: "20261088", issue_date: "2026-12-31", total: "121" });
    expect((await db.query<{ k: boolean }>(`SELECT okioki_sent_at='2026-12-31T10:00Z' AS k FROM public.invoices WHERE id='${id}'`)).rows[0]!.k).toBe(true);
    await expect(db.exec(`SELECT public.delete_unsent_invoice('${id}')`)).rejects.toThrow(/niet verzonden/);
    if (issued) await expect(review(id, false)).rejects.toThrow(/al aan de klant uitgereikt/);
  });
  it.each(["pdf_sent_at", "peppol_sent_at", "post_sent_at", "geen"])("echt verzonden blijft gesloten voor nazicht: %s", async (col) => {
    const id = await old(); await sys(`UPDATE public.invoices SET status='verzonden'${col === "geen" ? "" : `, okioki_sent_at=now(), ${col}=now()`} WHERE id='${id}'`); await login();
    await expect(review(id, false)).rejects.toThrow(/al aan de klant uitgereikt/);
  });
  it("vraagt uitleg, een beheerder van het eigen bedrijf en geen lopende verzending", async () => {
    const id = await old();
    await expect(review(id, true, " ok ")).rejects.toThrow(/Noteer kort/);
    await login(ADMIN, OTHER); await expect(review(id, true)).rejects.toThrow(/niet gevonden/);
    await login(CREW); await expect(review(id, true)).rejects.toThrow(/forbidden/);
    await sys(`UPDATE public.invoices SET delivery_lock_until=now()+interval '5 minutes' WHERE id='${id}'`); await login(); await expect(review(id, true)).rejects.toThrow(/net verzonden/);
  });
});
