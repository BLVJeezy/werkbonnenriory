import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pending, schema, seed, who } from "@/test/payroll-booking-db";
import { CHART, EMPLOYER_VAT, INVOICE, MAPPING, MAPPING_INPUT, invoicePdf, ublXml, type FixDoc } from "@/test/payroll-booking-fixtures";
import { parseAnnex } from "./annex";
import { extractAnnexPages } from "./annex-pdf.server";
import { sha256Hex } from "./process";
import { evaluate } from "./rules";
import { ublFacts } from "./ubl";

/**
 * Real, separate database sessions against a throw-away PostgreSQL server (never the app's
 * database). Runs only when PAYROLL_BOOKING_PG_URL points at an empty local test server:
 *   PAYROLL_BOOKING_PG_URL=postgres://postgres@127.0.0.1:54329/postgres bunx vitest run src/lib/payroll-booking/booking.concurrency.pg.test.ts
 * Everything is fictional.
 */
const url = process.env["PAYROLL_BOOKING_PG_URL"];
const local = !!url && /@(127\.0\.0\.1|localhost)[:/]/.test(url);
type Sql = ReturnType<typeof postgres>;
const j = (v: unknown) => `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`;

describe.skipIf(!local)("gelijktijdige, onafhankelijke databasesessies (echte PostgreSQL)", () => {
  let root: Sql; const sessions: Sql[] = []; let n = 0;
  const session = async (user: string | null) => {
    const s = postgres(url!, { max: 1, ssl: false, onnotice: () => {} }); sessions.push(s);
    await s.unsafe(user ? `SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${user}', false)` : `SET ROLE service_role`);
    return s;
  };
  async function invoice(number: string, doc: FixDoc = {}) {
    n++;
    const pdf = await invoicePdf({ number, printedNumber: number, ...doc });
    const xml = ublXml({ number, attachments: [pdf] });
    const [row] = await root.unsafe(`INSERT INTO public.purchase_invoices (supplier_name, supplier_vat, invoice_number, invoice_date, net, vat, total, source, kind, peppyrus_message_id, original_ubl_path)
      VALUES ('Fictief Loonkantoor VZW', 'BE0413278990', '${number}', '${INVOICE.date}', ${INVOICE.net}, ${INVOICE.vat}, ${INVOICE.total}, 'peppol', 'factuur', 'pg-${n}', 'peppol/pg-${n}.xml') RETURNING id`);
    const annex = parseAnnex(await extractAnnexPages(pdf));
    const e = evaluate({ invoice: { id: row!["id"], source: "peppol", kind: "factuur", supplierVat: "BE0413278990", invoiceNumber: number, invoiceDate: INVOICE.date, netCents: 569000, vatCents: 3150, totalCents: 572150, peppolMessageId: `pg-${n}` },
      ubl: ublFacts(xml), annex, settings: { enabled: true, employerVat: EMPLOYER_VAT, mapping: MAPPING, unattended: false, unattendedFrom: null }, chart: CHART,
      ledger: { booked: [], invoiceBookedElsewhere: false, otherPayrollLines: 0, bankPayrollLines: 0, settlementConflicts: 0, closedYears: [], lockedMonths: [] } });
    if (e.status !== "klaar") throw new Error(JSON.stringify(e));
    const source = { ublSha256: await sha256Hex(new TextEncoder().encode(xml)), annexSha256: await sha256Hex(pdf), period: e.period, pages: annex.pageCount };
    return { id: row!["id"] as string, owner: `SELECT public.payroll_booking_post('${who.company}', '${row!["id"]}', ${j(source)}, ${j(e.divers)}, ${j(e.aankoop)}) AS r`,
      service: `SELECT public.payroll_booking_service_post('${row!["id"]}', ${j(source)}, ${j(e.divers)}, ${j(e.aankoop)}) AS r` };
  }
  /** Session A posts inside an open transaction and holds its locks; session B posts meanwhile and must wait until A commits. */
  async function race(a: Sql, sqlA: string, b: Sql, sqlB: string) {
    await a.unsafe("BEGIN");
    const first = (await a.unsafe(sqlA))[0]!["r"] as { status: string; replay?: boolean };
    let done = false;
    const second = b.unsafe(sqlB).then((r) => { done = true; return r[0]!["r"] as { status: string; replay?: boolean; reasons?: { message: string }[] }; });
    await new Promise((r) => setTimeout(r, 400));
    const waited = !done;
    await a.unsafe("COMMIT");
    return { first, second: await second, waited };
  }
  const entries = async () => Number((await root.unsafe(`SELECT count(*)::int AS n FROM public.fin_journal_entries`))[0]!["n"]);
  const reset = () => root.unsafe(`DELETE FROM public.payroll_invoice_booking_events; DELETE FROM public.payroll_invoice_bookings; DELETE FROM public.fin_journal_lines; DELETE FROM public.fin_journal_entries; DELETE FROM public.purchase_invoices`);

  beforeAll(async () => {
    root = postgres(url!, { max: 1, ssl: false, onnotice: () => {} });
    await root.unsafe(`DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS auth CASCADE; CREATE SCHEMA public; DROP ROLE IF EXISTS anon; DROP ROLE IF EXISTS authenticated; DROP ROLE IF EXISTS service_role`);
    await root.unsafe(schema); await root.unsafe(pending); await root.unsafe(seed);
    const owner = await session(who.owner);
    await owner.unsafe(`SELECT public.payroll_booking_save_settings('${who.company}', true, '${EMPLOYER_VAT}', ${j(MAPPING_INPUT)})`);
  }, 60000);
  afterAll(async () => { for (const s of [...sessions, root]) await s?.end({ timeout: 2 }); });

  it("dezelfde factuur in twee sessies tegelijk: de tweede wacht en krijgt de bestaande boeking terug", async () => {
    await reset();
    const inv = await invoice("2031/000042");
    const r = await race(await session(who.owner), inv.owner, await session(who.owner), inv.owner);
    expect(r).toMatchObject({ waited: true, first: { status: "geboekt", replay: false }, second: { status: "geboekt", replay: true } });
    expect(await entries()).toBe(2);
  });
  it("twee verschillende facturen voor dezelfde loonperiode tegelijk: één geboekt, de andere ter controle", async () => {
    await reset();
    const a = await invoice("2031/000042"), b = await invoice("2031/000044", { directDebit: true });
    const r = await race(await session(who.owner), a.owner, await session(who.owner), b.owner);
    expect(r).toMatchObject({ waited: true, first: { status: "geboekt", replay: false }, second: { status: "te_controleren" } });
    expect(r.second.reasons?.[0]?.message).toContain("al een loonfactuur geboekt");
    expect(await entries()).toBe(2);
  });
  it("eigenaar en onbewaakte verwerking tegelijk op dezelfde factuur: precies één boeking", async () => {
    await reset();
    await root.unsafe(`UPDATE public.payroll_booking_settings SET unattended_enabled = true, unattended_from = '2026-01-01'`);
    const inv = await invoice("2031/000042");
    const r = await race(await session(null), inv.service, await session(who.owner), inv.owner);
    expect(r).toMatchObject({ waited: true, first: { status: "geboekt", replay: false }, second: { status: "geboekt", replay: true } });
    expect(await root.unsafe(`SELECT posted_mode FROM public.payroll_invoice_bookings`)).toMatchObject([{ posted_mode: "automaat" }]);
    expect(await entries()).toBe(2);
  });
  describe("loonfactuur en een gewone aankoopboeking van dezelfde factuur tegelijk: nooit allebei", () => {
    const number = "2031/000042";
    const generic = (lines: unknown) => `SELECT public.fin_post_entry('${who.company}', 'aankoop', '${INVOICE.date}', 'met de hand', '${number}', 'handmatig', NULL, ${j(lines)}) AS r`;
    const same = [{ account: "613310", debit: INVOICE.total, credit: 0 }, { account: "440110", debit: 0, credit: INVOICE.total }];
    const unrelated = [{ account: "613310", debit: 10, credit: 0 }, { account: "440110", debit: 0, credit: 10 }];
    const sources = async () => (await root.unsafe(`SELECT source FROM public.fin_journal_entries ORDER BY source`)).map((r) => r["source"]);
    it("de loonfactuur is bezig: de gewone boeking wacht tot die klaar is en wordt dan geweigerd", async () => {
      await reset();
      const inv = await invoice(number);
      const a = await session(who.owner), b = await session(who.owner);
      await a.unsafe("BEGIN");
      expect((await a.unsafe(inv.owner))[0]!["r"]).toMatchObject({ status: "geboekt", replay: false });
      let done = false;
      const second = b.unsafe(generic(same)).then(() => "geboekt", (e: Error) => e.message).finally(() => { done = true; });
      await new Promise((r) => setTimeout(r, 400));
      const waited = !done;
      await a.unsafe("COMMIT");
      expect([waited, await second]).toEqual([true, expect.stringContaining("al geboekt via Loonfacturen boeken")]);
      expect(await sources()).toEqual(["loonfactuur", "loonfactuur"]);
    });
    it("de gewone boeking is nog niet vastgelegd: de loonfactuur boekt, en de gewone boeking mislukt bij het vastleggen", async () => {
      await reset();
      const inv = await invoice(number);
      const a = await session(who.owner), b = await session(who.owner);
      await a.unsafe("BEGIN"); await a.unsafe(generic(same));
      expect((await b.unsafe(inv.owner))[0]!["r"]).toMatchObject({ status: "geboekt", replay: false });
      await expect(a.unsafe("COMMIT")).rejects.toThrow("al geboekt via Loonfacturen boeken");
      await a.unsafe("ROLLBACK");
      expect(await sources()).toEqual(["loonfactuur", "loonfactuur"]);
    });
    it("de gewone boeking is vastgelegd terwijl de loonfactuur wacht: de loonfactuur gaat naar controle", async () => {
      await reset();
      const inv = await invoice(number);
      const a = await session(who.owner), b = await session(who.owner);
      // A holds the key of this invoice number the way a committing purchase entry does, then writes its entry.
      await a.unsafe("BEGIN"); await a.unsafe(`SET CONSTRAINTS ALL IMMEDIATE`); await a.unsafe(generic(same));
      let done = false;
      const second = b.unsafe(inv.owner).then((r) => { done = true; return r[0]!["r"] as { status: string; reasons?: { message: string }[] }; });
      await new Promise((r) => setTimeout(r, 400));
      const waited = !done;
      await a.unsafe("COMMIT");
      expect([waited, (await second).status, (await second).reasons?.map((x) => x.message)]).toEqual([true, "te_controleren", ["Deze factuur staat al in het aankoopdagboek."]]);
      expect(await sources()).toEqual(["handmatig"]);
    });
    it("een andere leverancier met hetzelfde nummer en de loonfactuur tegelijk: allebei geboekt", async () => {
      await reset();
      const inv = await invoice(number);
      const a = await session(who.owner), b = await session(who.owner);
      await a.unsafe("BEGIN"); await a.unsafe(generic(unrelated));
      expect((await b.unsafe(inv.owner))[0]!["r"]).toMatchObject({ status: "geboekt", replay: false });
      await a.unsafe("COMMIT");
      expect(await sources()).toEqual(["handmatig", "loonfactuur", "loonfactuur"]);
    });
  });
  it("een afgebroken transactie laat niets achter en de andere sessie boekt daarna gewoon", async () => {
    await reset();
    const inv = await invoice("2031/000042");
    const a = await session(who.owner), b = await session(who.owner);
    await a.unsafe("BEGIN"); await a.unsafe(inv.owner); await a.unsafe("ROLLBACK");
    expect(await entries()).toBe(0);
    expect((await b.unsafe(inv.owner))[0]!["r"]).toMatchObject({ status: "geboekt", replay: false });
    expect(await entries()).toBe(2);
  });
});
