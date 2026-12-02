import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SERVICE, createBookingDb, lit, pgBookingStore, who, type BookingDb } from "@/test/payroll-booking-db";
import { DEPARTMENTS, DETAILED_LINES, EMPLOYER_VAT, INVOICE, MAPPING_INPUT, invoicePdf, ublXml, type FixDoc, type FixUbl } from "@/test/payroll-booking-fixtures";
import { assess, processAll, processInvoice, sha256Hex } from "./process";

// Wegwerpdatabase in het geheugen met de échte fin_post_entry; alle facturen, bedragen en rekeningen zijn verzonnen.
// De PDF wordt echt gegenereerd, in het Peppol-document ingesloten en er weer uit gelezen.
let p: BookingDb; let files: Map<string, Uint8Array>;
const store = (user: string = who.owner) => pgBookingStore(p, user, files);
const saveSettings = (enabled: boolean, o: { user?: string; mapping?: unknown; company?: string; unattended?: boolean; from?: string | null } = {}) =>
  p.as(o.user ?? who.owner, `SELECT public.payroll_booking_save_settings('${o.company ?? who.company}', ${enabled}, '${EMPLOYER_VAT}', ${lit(o.mapping ?? MAPPING_INPUT)}, ${o.unattended ?? false}, ${lit(o.from ?? null)})`);
/** Time passing: the owner chose a future start date earlier, and that date has now come. Done as the database owner, never through the app. */
const unattendedSince = (date: string) => p.sql(`UPDATE public.payroll_booking_settings SET enabled = true, unattended_enabled = true, unattended_from = '${date}' WHERE company_id = '${who.company}'`);
let seq = 0;
type Add = { number?: string; date?: string; period?: string; doc?: FixDoc; ubl?: FixUbl; embed?: boolean; row?: string };
const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
async function addInvoice(o: Add = {}) {
  seq++;
  const number = o.number ?? INVOICE.number, date = o.date ?? INVOICE.date, ublPath = `peppol/fict-${seq}.xml`;
  const pdf = await invoicePdf({ number, ...(o.number ? { printedNumber: number } : {}), date: dmy(date), ...(o.period ? { period: o.period } : {}), ...o.doc });
  const xml = ublXml({ number, date, ...(o.embed === false ? {} : { attachments: [pdf] }), ...o.ubl });
  files.set(ublPath, new TextEncoder().encode(xml));
  const [row] = await p.sql<{ id: string }>(`INSERT INTO public.purchase_invoices (supplier_name, supplier_vat, invoice_number, invoice_date, net, vat, total, source, kind, peppyrus_message_id, original_ubl_path)
    VALUES ('Fictief Loonkantoor VZW', 'BE0413278990', '${number}', '${date}', ${INVOICE.net}, ${INVOICE.vat}, ${INVOICE.total}, 'peppol', 'factuur', 'msg-${seq}', '${ublPath}') RETURNING id`);
  if (o.row) await p.sql(`UPDATE public.purchase_invoices SET ${o.row} WHERE id = '${row!.id}'`);
  return { id: row!.id, pdf, ublPath, xml };
}
const APRIL: Add = { number: "2031/000050", date: "2031-05-05", period: "april 2031" };
const entries = () => p.sql<{ journal: string; entry_date: string; source: string; source_ref: string; reference: string; debit: number; credit: number; lines: number }>(
  `SELECT e.journal, e.entry_date::text, e.source, e.source_ref, e.reference, sum(l.debit)::float8 AS debit, sum(l.credit)::float8 AS credit, count(*)::int AS lines
   FROM public.fin_journal_entries e JOIN public.fin_journal_lines l ON l.entry_id = e.id GROUP BY e.id ORDER BY e.journal, e.entry_date`);
const count = async (table: string, where = "true") => Number((await p.sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.${table} WHERE ${where}`))[0]?.n);
const events = async (id: string) => (await p.sql<{ a: string }>(`SELECT actor_kind || ':' || action AS a FROM public.payroll_invoice_booking_events WHERE purchase_invoice_id = '${id}' ORDER BY created_at, action`)).map((e) => e.a);
/** An entry of another origin (bank, manual, imported); returns its id. */
async function otherEntry(journal: string, date: string, source: string, ref: string, debit: string, credit: string, reference = "X") {
  const [e] = await p.sql<{ id: string }>(`INSERT INTO public.fin_journal_entries (user_id, company_id, journal, entry_date, reference, source, source_ref) VALUES ('${who.owner}', '${who.company}', '${journal}', '${date}', '${reference}', '${source}', '${ref}') RETURNING id`);
  await p.sql(`INSERT INTO public.fin_journal_lines (user_id, company_id, entry_id, account, debit, credit) VALUES ('${who.owner}', '${who.company}', '${e!.id}', '${debit}', 100, 0), ('${who.owner}', '${who.company}', '${e!.id}', '${credit}', 0, 100)`);
  return e!.id;
}
const bankSnapshot = () => p.sql(`SELECT e.id, e.entry_date::text, e.source, e.source_ref, l.account, l.debit::float8, l.credit::float8 FROM public.fin_journal_entries e JOIN public.fin_journal_lines l ON l.entry_id = e.id WHERE e.journal = 'bank' ORDER BY e.id, l.account`);
/** The lines the app would send for this invoice, to call the database directly and prove it checks by itself. */
async function ready(id: string) {
  const a = await assess(store(), id);
  if (a.evaluation.status !== "klaar" || !a.source) throw new Error(`niet klaar: ${JSON.stringify(a.evaluation)}`);
  return { source: a.source, divers: a.evaluation.divers, aankoop: a.evaluation.aankoop };
}
const post = (user: string, id: string, r: { source: unknown; divers: unknown; aankoop: unknown }, company: string = who.company) =>
  p.as<{ r: { status: string; replay?: boolean; reasons?: { message: string }[] } }>(user, `SELECT public.payroll_booking_post('${company}', '${id}', ${lit(r.source)}, ${lit(r.divers)}, ${lit(r.aankoop)}) AS r`);
const servicePost = (user: string, id: string, r: { source: unknown; divers: unknown; aankoop: unknown }) =>
  p.as<{ r: { status: string; replay?: boolean; reasons?: { message: string }[] } }>(user, `SELECT public.payroll_booking_service_post('${id}', ${lit(r.source)}, ${lit(r.divers)}, ${lit(r.aankoop)}) AS r`);

beforeEach(async () => { p = await createBookingDb(); files = new Map(); seq = 0; });
afterEach(async () => { await p.close(); });

describe("staat standaard uit", () => {
  it("zonder instellingen of uitgeschakeld gebeurt er niets: geen boeking, geen status, geen bestand", async () => {
    const inv = await addInvoice();
    expect(await processInvoice(store(), inv.id)).toEqual({ status: "uitgeschakeld" });
    await saveSettings(false);
    expect(await processAll(store())).toEqual({ status: "uitgeschakeld" });
    expect(await processAll(store(SERVICE))).toEqual({ status: "uitgeschakeld" });
    expect([await count("fin_journal_entries"), await count("payroll_invoice_bookings"), files.size]).toEqual([0, 0, 1]);
  });
  it("de databank weigert boeken zolang het uit staat, ook bij een rechtstreekse aanroep", async () => {
    const inv = await addInvoice();
    await saveSettings(false);
    await expect(post(who.owner, inv.id, await ready(inv.id))).rejects.toThrow("staat uit");
  });
  it("inschakelen vraagt een bevestigde koppeling", async () => { await expect(saveSettings(true, { mapping: [] })).rejects.toThrow("bevestigde koppeling"); });
});

describe("gewone loonfactuur (eigenaar)", () => {
  beforeEach(async () => { await saveSettings(true); });

  it("boekt beide dagboeken één keer uit de ingesloten originele PDF en raakt factuur, bank, betaling en bestanden niet aan", async () => {
    const inv = await addInvoice();
    const before = await p.sql(`SELECT * FROM public.purchase_invoices WHERE id = '${inv.id}'`);
    expect(await processInvoice(store(), inv.id)).toEqual({ status: "geboekt", replay: false });
    expect(await entries()).toEqual([
      { journal: "aankoop", entry_date: "2031-04-05", source: "loonfactuur", source_ref: inv.id, reference: INVOICE.number, debit: 5721.5, credit: 5721.5, lines: 5 },
      { journal: "divers", entry_date: "2031-03-31", source: "loonfactuur", source_ref: `${inv.id}:divers`, reference: INVOICE.number, debit: 12400, credit: 12400, lines: 14 },
    ]);
    expect(await p.sql(`SELECT account, credit::float8 AS credit FROM public.fin_journal_lines WHERE credit > 0 AND account LIKE '440%'`)).toEqual([{ account: "440110", credit: 5721.5 }]);
    expect(await count("fin_journal_lines", "account = '621200'")).toBe(0); // de eigen 621200 is niet de 621200 van het sociaal secretariaat
    expect(await p.sql(`SELECT status, to_char(payroll_period, 'YYYY-MM') AS period, ubl_sha256, annex_sha256, annex_pages, peppol_message_id, posted_by::text, posted_mode FROM public.payroll_invoice_bookings`))
      .toEqual([{ status: "geboekt", period: "2031-03", ubl_sha256: await sha256Hex(files.get(inv.ublPath)!), annex_sha256: await sha256Hex(inv.pdf), annex_pages: 6, peppol_message_id: "msg-1", posted_by: who.owner, posted_mode: "eigenaar" }]);
    expect(await events(inv.id)).toEqual(["eigenaar:geboekt"]);
    expect(await p.sql(`SELECT * FROM public.purchase_invoices WHERE id = '${inv.id}'`)).toEqual(before); // geen status, betaling of lijnen gewijzigd
    expect([await count("fin_bank_tx"), await count("fin_bank_allocations"), files.size]).toEqual([0, 0, 1]);
  });

  it("van begin tot eind met drie én met vijf factuurlijnen: dezelfde twee boekingen; een gewijzigde vijflijnsfactuur boekt niets", async () => {
    const lineSums = () => p.sql(`SELECT e.journal, l.account, sum(l.debit)::float8 AS debit, sum(l.credit)::float8 AS credit FROM public.fin_journal_entries e JOIN public.fin_journal_lines l ON l.entry_id = e.id GROUP BY 1, 2 ORDER BY 1, 2`);
    const compact = await addInvoice();
    expect(await processInvoice(store(), compact.id)).toEqual({ status: "geboekt", replay: false });
    const fromThree = await lineSums();
    await p.db.exec(`DELETE FROM public.payroll_invoice_booking_events; DELETE FROM public.payroll_invoice_bookings; DELETE FROM public.fin_journal_lines; DELETE FROM public.fin_journal_entries; DELETE FROM public.purchase_invoices`);
    // Dezelfde verzonnen factuur, sociale bijdragen gesplitst over drie lijnen: werknemer, werkgever, sectorfonds.
    for (const [lines, reason] of [
      [DETAILED_LINES.map((l, i) => (i === 2 ? { ...l, name: "Diverse kosten" } : l)), "niet herkend"],
      [[...DETAILED_LINES.map((l, i) => (i === 0 ? { ...l, net: "1050.00" } : l)), { net: "-10.00", percent: "0", name: "RSZ" }], "nul-, negatief"],
    ] as const) {
      const bad = await addInvoice({ ubl: { lines: [...lines] } });
      expect(await processInvoice(store(), bad.id)).toMatchObject({ status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ message: expect.stringContaining(reason) })]) });
      await p.db.exec(`DELETE FROM public.payroll_invoice_booking_events; DELETE FROM public.payroll_invoice_bookings; DELETE FROM public.purchase_invoices`);
    }
    expect(await count("fin_journal_entries")).toBe(0);
    const detailed = await addInvoice({ ubl: { lines: DETAILED_LINES } });
    expect(new TextDecoder().decode(files.get(detailed.ublPath)!).match(/<cac:InvoiceLine>/g)).toHaveLength(5);
    expect(await processInvoice(store(), detailed.id)).toEqual({ status: "geboekt", replay: false });
    expect(await lineSums()).toEqual(fromThree);
    expect(await processInvoice(store(), detailed.id)).toEqual({ status: "geboekt", replay: true });
  });

  it("herhalen en gelijktijdig opnieuw proberen geeft dezelfde boeking, nooit een tweede", async () => {
    const inv = await addInvoice();
    const lines = await ready(inv.id);
    const results = await Promise.all([processInvoice(store(), inv.id), processInvoice(store(), inv.id), processInvoice(store(), inv.id)]);
    expect(results.filter((r) => r.status === "geboekt")).toHaveLength(3);
    expect(results.filter((r) => r.status === "geboekt" && !r.replay)).toHaveLength(1);
    expect(await processInvoice(store(), inv.id)).toEqual({ status: "geboekt", replay: true });
    expect(await post(who.owner, inv.id, lines)).toMatchObject([{ r: { status: "geboekt", replay: true } }]);
    expect(await count("fin_journal_entries")).toBe(2);
    expect(await processAll(store())).toEqual({ status: "klaar", booked: 0, review: 0, skipped: 0, errors: [] });
  });

  it("elk Peppol-origineel apart: twee facturen voor twee loonperiodes worden elk één keer geboekt", async () => {
    const march = await addInvoice(), april = await addInvoice(APRIL);
    expect(await processAll(store())).toEqual({ status: "klaar", booked: 2, review: 0, skipped: 0, errors: [] });
    expect((await entries()).map((e) => `${e.journal} ${e.entry_date} ${e.reference}`)).toEqual([`aankoop 2031-04-05 ${INVOICE.number}`, "aankoop 2031-05-05 2031/000050", `divers 2031-03-31 ${INVOICE.number}`, "divers 2031-04-30 2031/000050"]);
    expect([await events(march.id), await events(april.id)]).toEqual([["eigenaar:geboekt"], ["eigenaar:geboekt"]]);
  });

  it("alleen de ingesloten PDF telt: geen PDF, twee PDF's of een later vervangen bestand gaan naar controle", async () => {
    const none = await addInvoice({ embed: false });
    expect(await processInvoice(store(), none.id)).toMatchObject({ status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ code: "bijlage_ontbreekt" }), expect.objectContaining({ code: "afwijkende_bijlagen" })]) });
    const two = await addInvoice({ number: "2031/000043", ubl: { attachments: [await invoicePdf({ number: "2031/000043", printedNumber: "43" }), await invoicePdf({ number: "2031/000043", printedNumber: "43", directDebit: true })] } });
    expect(await processInvoice(store(), two.id)).toMatchObject({ status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ code: "afwijkende_bijlagen" })]) });
    // Eerst ter controle (bank), daarna wordt het bewaarde Peppol-bestand vervangen door een ander: de vastgelegde hash klopt niet meer.
    const swapped = await addInvoice(APRIL);
    const bank = await otherEntry("bank", "2031-04-10", "bank", "tx-9", "620300", "550200");
    expect((await processInvoice(store(), swapped.id)).status).toBe("te_controleren");
    await p.sql(`DELETE FROM public.fin_journal_entries WHERE id = '${bank}'`);
    files.set(swapped.ublPath, new TextEncoder().encode(ublXml({ number: APRIL.number!, date: APRIL.date!, attachments: [await invoicePdf({ number: APRIL.number!, printedNumber: APRIL.number!, date: "05/05/2031", period: "april 2031", directDebit: true })] })));
    expect(await processInvoice(store(), swapped.id)).toMatchObject({ status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ code: "bron_gewijzigd" })]) });
    expect(await count("fin_journal_entries")).toBe(0);
    expect(await events(none.id)).toEqual(["eigenaar:controle"]);
  });

  it("geknoeide of afwijkende PDF: bedrag verschoven, totaal gewijzigd, ander factuurnummer — niets geboekt", async () => {
    const a = DEPARTMENTS[0]!.aankoop;
    const docs: FixDoc[] = [
      { departments: DEPARTMENTS.map((d, i) => (i === 0 ? { ...d, aankoop: a.map((r, n) => (n === 3 ? { ...r, dx: -30 } : r)) } : d)) },
      { aggregate: { diversTotal: ["12.400,00", "12.300,00"] } },
      { journalNumber: "2031/000099" },
    ];
    for (const [i, doc] of docs.entries()) {
      const inv = await addInvoice({ number: `2031/00006${i}`, doc });
      expect((await processInvoice(store(), inv.id)).status).toBe("te_controleren");
    }
    expect([await count("fin_journal_entries"), await count("payroll_invoice_bookings", "status = 'te_controleren'")]).toEqual([0, 3]);
  });

  it("tweede gewone factuur voor dezelfde loonperiode gaat naar controle, ook rechtstreeks in de databank", async () => {
    const first = await addInvoice();
    const second = await addInvoice({ number: "2031/000044", doc: { directDebit: true } });
    const lines = await ready(second.id); // vóór de eerste geboekt is, slagen alle controles
    expect((await processInvoice(store(), first.id)).status).toBe("geboekt");
    expect(await processInvoice(store(), second.id)).toMatchObject({ status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ code: "tweede_factuur_periode" })]) });
    expect((await post(who.owner, second.id, lines))[0]?.r).toMatchObject({ status: "te_controleren", reasons: [expect.objectContaining({ message: expect.stringContaining("al een loonfactuur geboekt") })] });
    expect(await count("fin_journal_entries")).toBe(2);
    // Dezelfde PDF onder een ander Peppol-bericht: ook nooit een tweede keer.
    const copy = await addInvoice({ number: "2031/000045" });
    files.set(copy.ublPath, files.get(first.ublPath)!);
    await p.sql(`UPDATE public.purchase_invoices SET invoice_number = '${INVOICE.number}' WHERE id = '${copy.id}'`);
    expect(await processInvoice(store(), copy.id)).toMatchObject({ status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ code: "bijlage_al_gebruikt" })]) });
  });

  it("loon of voorschot al als kost in het bankdagboek: controle in de app én in de databank, en de bank blijft onaangeroerd", async () => {
    const inv = await addInvoice();
    const lines = await ready(inv.id);
    await otherEntry("bank", "2031-03-28", "bank", "tx-1", "620300", "550200"); // voorschot rechtstreeks op loonkost
    const bank = await bankSnapshot();
    expect(await processInvoice(store(), inv.id)).toMatchObject({ status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ code: "bank_loonkost" })]) });
    expect((await post(who.owner, inv.id, lines))[0]?.r).toMatchObject({ status: "te_controleren", reasons: [expect.objectContaining({ message: expect.stringContaining("bankdagboek") })] });
    expect(await bankSnapshot()).toEqual(bank);
    expect([await count("fin_journal_entries"), await count("fin_bank_tx")]).toEqual([1, 0]);
  });
  it("bankvenster: nettoloon betaald vóór de factuurdatum telt mee; een gewone betaling op 455 of een bankkost na de factuurdatum niet", async () => {
    const blocked = await addInvoice();
    await otherEntry("bank", "2031-04-03", "bank", "tx-2", "618001", "550200"); // na de loonmaand, vóór de factuurdatum
    expect(await processInvoice(store(), blocked.id)).toMatchObject({ status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ code: "bank_loonkost" })]) });
    await p.sql(`DELETE FROM public.fin_journal_entries WHERE source_ref = 'tx-2'`);
    await otherEntry("bank", "2031-03-30", "bank", "tx-3", "455000", "550200"); // nettolonen betaald via de schuldrekening: geen dubbele kost
    await otherEntry("bank", "2031-04-06", "bank", "tx-4", "620300", "550200"); // na de factuurdatum: hoort bij een volgende periode
    await otherEntry("bank", "2031-03-15", "bank", "tx-5", "610000", "550200"); // andere kost
    expect(await processInvoice(store(), blocked.id)).toEqual({ status: "geboekt", replay: false });
  });

  it("bankkoppeling aan deze factuur: alleen een gewone betaling van de leveranciersrekening is eenduidig", async () => {
    const plain = await addInvoice(), odd = await addInvoice(APRIL);
    const payment = await otherEntry("bank", "2031-04-20", "bank", "tx-6", "440110", "550200");
    await p.sql(`INSERT INTO public.fin_bank_allocations (transaction_id, company_id, purchase_invoice_id, entry_id) VALUES (gen_random_uuid(), '${who.company}', '${plain.id}', '${payment}')`);
    expect(await processInvoice(store(), plain.id)).toEqual({ status: "geboekt", replay: false });
    const lines = await ready(odd.id);
    const strange = await otherEntry("bank", "2031-06-02", "bank", "tx-7", "613310", "550200");
    await p.sql(`INSERT INTO public.fin_bank_tx (company_id, amount, entry_id, matched_purchase_invoice_id) VALUES ('${who.company}', -100, '${strange}', '${odd.id}')`);
    const bank = await bankSnapshot();
    expect(await processInvoice(store(), odd.id)).toMatchObject({ status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ code: "bankkoppeling_onduidelijk" })]) });
    expect((await post(who.owner, odd.id, lines))[0]?.r).toMatchObject({ status: "te_controleren", reasons: [expect.objectContaining({ message: expect.stringContaining("bankboeking") })] });
    expect(await bankSnapshot()).toEqual(bank);
  });

  it("bestaande boeking uit een andere bron (handmatig, ingevoerd): controle, geen dubbele boeking", async () => {
    const manual = await addInvoice();
    const lines = await ready(manual.id);
    await otherEntry("divers", "2031-03-31", "handmatig", "m-1", "620300", "455000");
    expect(await processInvoice(store(), manual.id)).toMatchObject({ status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ code: "bestaande_loonboeking" })]) });
    expect((await post(who.owner, manual.id, lines))[0]?.r.status).toBe("te_controleren");
    const purchase = await addInvoice(APRIL);
    await otherEntry("aankoop", "2031-05-05", "factuur", purchase.id, "613310", "440110", "ANDERS");
    expect(await processInvoice(store(), purchase.id)).toMatchObject({ status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ code: "al_geboekt" })]) });
    expect(await count("fin_journal_entries", "source = 'loonfactuur'")).toBe(0);
  });

  it("mislukt de tweede boeking, dan blijft ook de eerste weg: alles of niets", async () => {
    const inv = await addInvoice();
    // Een vreemde rij met dezelfde bron en sleutel als de aankoopboeking laat de tweede boeking botsen, nadat de eerste al geschreven is.
    await p.sql(`INSERT INTO public.fin_journal_entries (user_id, company_id, journal, entry_date, source, source_ref) VALUES ('${who.owner}', '${who.company}', 'opening', '2031-01-01', 'loonfactuur', '${inv.id}')`);
    await expect(processInvoice(store(), inv.id)).rejects.toThrow();
    expect([await count("fin_journal_entries"), await count("fin_journal_lines"), await count("payroll_invoice_bookings"), await count("payroll_invoice_booking_events", "purchase_invoice_id IS NOT NULL")]).toEqual([1, 0, 0, 0]);
  });

  it("de databank controleert zelf: andere bedragen, onbevestigde rekening, verkeerde zijde, 453/454 ongelijk, onvolledige bron", async () => {
    const inv = await addInvoice();
    const ok = await ready(inv.id);
    const edit = (lines: typeof ok.divers, account: string, patch: object, nth = 0) => { let n = -1; return lines.map((l) => (l.account === account && ++n === nth ? { ...l, ...patch } : l)); };
    const refused = async (r: typeof ok, text: string) => expect((await post(who.owner, inv.id, r))[0]?.r).toMatchObject({ status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ message: expect.stringContaining(text) })]) });
    await refused({ ...ok, aankoop: edit(edit(ok.aankoop, "613310", { debit: 160 }), "440110", { credit: 5731.5 }) }, "excl., btw en totaal");
    await refused({ ...ok, divers: edit(ok.divers, "621210", { account: "621200" }) }, "621200 is niet bevestigd");
    await refused({ ...ok, divers: edit(ok.divers, "623030", { debit: 0, credit: 100 }) }, "verkeerde zijde");
    await refused({ ...ok, aankoop: edit(edit(ok.aankoop, "454000", { debit: 3440 }), "453110", { debit: 2100 }) }, "niet gelijk tussen het Divers dagboek en het Aankoopdagboek");
    await refused({ ...ok, divers: [...ok.divers, { account: "700000", debit: 0, credit: 0, description: "x" }] }, "700000 is niet bevestigd");
    await expect(post(who.owner, inv.id, { ...ok, source: { ...ok.source, annexSha256: "kort" } })).rejects.toThrow("bron");
    await expect(post(who.owner, inv.id, { ...ok, source: null })).rejects.toThrow("bron");
    expect(await count("fin_journal_entries")).toBe(0);
    await p.sql(`UPDATE public.fin_accounts SET name = 'Hernoemd' WHERE number = '621210' AND company_id = '${who.company}'`);
    await refused(ok, "621210 is gewijzigd");
    await p.sql(`UPDATE public.fin_accounts SET name = 'Werkgeversbijdragen sociale zekerheid' WHERE number = '621210' AND company_id = '${who.company}'`);
    await p.sql(`INSERT INTO public.fin_months (user_id, company_id, month, costs_complete) VALUES ('${who.owner}', '${who.company}', '2031-03-01', true)`);
    await refused(ok, "afgesloten");
    await p.sql(`DELETE FROM public.fin_months`);
    expect((await post(who.owner, inv.id, ok))[0]?.r).toMatchObject({ status: "geboekt", replay: false });
  });

  it("na boeking kan dezelfde factuur niet nog eens langs een andere weg in het aankoopdagboek", async () => {
    const inv = await addInvoice();
    expect((await processInvoice(store(), inv.id)).status).toBe("geboekt");
    const lines = lit([{ account: "613310", debit: 10, credit: 0 }, { account: "440110", debit: 0, credit: 10 }]);
    await expect(p.as(who.owner, `SELECT public.fin_post_entry('${who.company}', 'aankoop', '2031-04-05', 'dubbel', 'X', 'factuur', '${inv.id}', ${lines})`)).rejects.toThrow("al geboekt via Loonfacturen boeken");
    await p.as(who.owner, `SELECT public.fin_post_entry('${who.company}', 'aankoop', '2031-04-05', 'andere factuur', 'Y', 'factuur', gen_random_uuid()::text, ${lines})`);
    expect(await count("fin_journal_entries")).toBe(3);
  });
  describe("zelfde factuurnummer in het aankoopdagboek: alleen dezelfde factuur wordt tegengehouden", () => {
    const small = lit([{ account: "613310", debit: 10, credit: 0 }, { account: "440110", debit: 0, credit: 10 }]);
    const full = lit([{ account: "613310", debit: INVOICE.total, credit: 0 }, { account: "440110", debit: 0, credit: INVOICE.total }]);
    const payable = lit([{ account: "454000", debit: 10, credit: 0 }, { account: "440110", debit: 0, credit: 10 }]);
    const REFUSED = "al geboekt via Loonfacturen boeken";
    const manual = (reference: string | null, o: { journal?: string; lines?: string; description?: string; source?: string; ref?: string | null } = {}) =>
      p.as(who.owner, `SELECT public.fin_post_entry('${who.company}', '${o.journal ?? "aankoop"}', '2031-04-05', '${o.description ?? "met de hand"}', ${lit(reference)}, '${o.source ?? "handmatig"}', ${lit(o.ref ?? null)}, ${o.lines ?? small})`);
    const financeDoc = async (counterparty: string, number: string) => (await p.sql<{ id: string }>(`INSERT INTO public.fin_invoices (user_id, company_id, direction, counterparty, number, invoice_date) VALUES ('${who.owner}', '${who.company}', 'aankoop', '${counterparty}', '${number}', '2031-04-05') RETURNING id`))[0]!.id;
    const otherPurchase = async (vat: string | null, name: string, number: string) => (await p.sql<{ id: string }>(`INSERT INTO public.purchase_invoices (supplier_name, supplier_vat, invoice_number, invoice_date, total) VALUES ('${name}', ${lit(vat)}, '${number}', '2031-04-05', 10) RETURNING id`))[0]!.id;

    it("na boeking: een andere leverancier met toevallig hetzelfde nummer kan gewoon geboekt worden", async () => {
      const inv = await addInvoice();
      expect((await processInvoice(store(), inv.id)).status).toBe("geboekt");
      await manual(INVOICE.number); // handmatig, ander bedrag, geen naam: niet deze factuur
      await manual(INVOICE.number, { source: "factuur", ref: await financeDoc("Andere Leverancier NV", INVOICE.number), description: "Factuur Andere Leverancier NV" });
      await manual(INVOICE.number, { source: "aankoopfactuur", ref: await otherPurchase("BE0999999922", "Andere Leverancier NV", INVOICE.number), lines: full, description: "Factuur Fictief Loonkantoor" }); // uitdrukkelijk een factuur van een andere leverancier: de koppeling beslist
      await manual(INVOICE.printed, { lines: full }); // het korte nummer is geen referentie naar deze factuur
      await manual(`${INVOICE.number}1`, { lines: full });
      await manual(null, { lines: full });
      await manual(INVOICE.number, { journal: "divers", lines: full }); // alleen het aankoopdagboek
      expect(await count("fin_journal_entries", "source <> 'loonfactuur'")).toBe(7);
    });
    it("na boeking: dezelfde factuur wordt geweigerd, hoe ze ook herkend wordt, en er blijft niets van de poging achter", async () => {
      const inv = await addInvoice();
      expect((await processInvoice(store(), inv.id)).status).toBe("geboekt");
      const before = [await count("fin_journal_entries"), await count("fin_journal_lines"), await count("fin_audit")];
      // 1. uitdrukkelijke koppeling met de factuur, welke referentie ook
      await expect(manual("X", { source: "factuur", ref: inv.id })).rejects.toThrow(REFUSED);
      // 2. zelfde nummer (elke schrijfwijze) en het totaal van de factuur op de leveranciersrekening
      for (const reference of [INVOICE.number, ` ${INVOICE.number} `, `${INVOICE.number.slice(0, 4)} ${INVOICE.number.slice(4)}`]) await expect(manual(reference, { lines: full })).rejects.toThrow(REFUSED);
      // 3. zelfde nummer en een debet op 453/454
      await expect(manual(INVOICE.number, { lines: payable })).rejects.toThrow(REFUSED);
      // 4. zelfde nummer en de naam van de leverancier in de omschrijving
      await expect(manual(INVOICE.number, { description: "Factuur Fictief Loonkantoor maart" })).rejects.toThrow(REFUSED);
      // 5. de gewone route uit Finance: ingevoerde factuur van dezelfde tegenpartij
      await expect(manual(INVOICE.number, { source: "factuur", ref: await financeDoc("FICTIEF LOONKANTOOR", INVOICE.number), description: "Factuur" })).rejects.toThrow(REFUSED);
      // 6. een tweede aankoopfactuur van dezelfde leverancier met hetzelfde nummer (dubbel ingelezen)
      await expect(manual(INVOICE.number, { source: "aankoopfactuur", ref: await otherPurchase("BE 0413.278.990", "Onbekend", INVOICE.number) })).rejects.toThrow(REFUSED);
      expect([await count("fin_journal_entries"), await count("fin_journal_lines"), await count("fin_audit")]).toEqual(before);
      // Een bestaande vrije boeking alsnog dit nummer geven: alleen geweigerd wanneer ze daarmee deze factuur wordt.
      await manual("VRIJ", { lines: full }); await manual("VRIJ2");
      const id = async (reference: string) => (await p.sql<{ id: string }>(`SELECT id FROM public.fin_journal_entries WHERE reference = '${reference}'`))[0]!.id;
      await expect(p.sql(`UPDATE public.fin_journal_entries SET reference = '${INVOICE.number}' WHERE id = '${await id("VRIJ")}'`)).rejects.toThrow(REFUSED);
      await p.sql(`UPDATE public.fin_journal_entries SET reference = '${INVOICE.number}' WHERE id = '${await id("VRIJ2")}'`);
      await p.sql(`UPDATE public.fin_journal_entries SET description = 'andere omschrijving' WHERE id = '${await id("VRIJ")}'`);
    });
    it("vóór de boeking: dezelfde factuur al geboekt → controle en niets gewijzigd; alleen hetzelfde nummer van een andere leverancier → gewoon boeken", async () => {
      const early = await addInvoice(APRIL);
      await manual(` ${APRIL.number!.toLowerCase()} `, { lines: full });
      const before = await entries();
      expect(await processInvoice(store(), early.id)).toMatchObject({ status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ code: "al_geboekt" })]) });
      await p.sql(`DELETE FROM public.payroll_invoice_bookings`); // de databank beslist ook zelf, zonder de voorcontrole van de app
      const lines = await ready((await addInvoice({ number: "2031/000051", date: "2031-06-05", period: "mei 2031" })).id).catch(() => null);
      expect(lines).not.toBeNull();
      const direct = await p.sql<{ r: { status: string; reasons?: { message: string }[] } }>(`SELECT public.payroll_booking_same_invoice(e.id, '${early.id}', '${APRIL.number}') AS r FROM public.fin_journal_entries e`);
      expect(direct.map((d) => d.r)).toEqual([true]);
      expect(await entries()).toEqual(before);
      const inv = await addInvoice();
      await manual(INVOICE.number, { source: "factuur", ref: await financeDoc("Andere Leverancier NV", INVOICE.number), description: "Factuur Andere Leverancier NV" });
      await manual(INVOICE.number);
      expect((await processInvoice(store(), inv.id)).status).toBe("geboekt");
    });
    it("de databank weigert zelf bij een rechtstreekse aanroep wanneer dezelfde factuur al in het aankoopdagboek staat", async () => {
      const inv = await addInvoice();
      const r = await ready(inv.id);
      await manual(INVOICE.number, { lines: payable });
      expect((await post(who.owner, inv.id, r))[0]?.r).toMatchObject({ status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ message: "Deze factuur staat al in het aankoopdagboek." })]) });
      expect(await count("fin_journal_entries", "source = 'loonfactuur'")).toBe(0);
    });
  });
  it("kleine tweede factuur met gemengde lijnen voor dezelfde loonperiode: naar controle, niets bijgeboekt", async () => {
    const first = await addInvoice();
    expect((await processInvoice(store(), first.id)).status).toBe("geboekt");
    const booked = await entries();
    const small = await addInvoice({ number: "2031005199", row: "net = 720, vat = 4.2, total = 724.2", doc: { departments: [DEPARTMENTS[2]!] },
      ubl: { lines: [{ net: "700.00", percent: "0" }, { net: "20.00", percent: "21" }], subtotals: [{ taxable: "700.00", tax: "0.00", percent: "0", category: "E" }, { taxable: "20.00", tax: "4.20", percent: "21", category: "S" }], excl: "720.00", tax: "4.20", incl: "724.20" } });
    expect(await processInvoice(store(), small.id)).toMatchObject({ status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ code: "tweede_factuur_periode" })]) });
    expect(await entries()).toEqual(booked);
    expect(await count("payroll_invoice_bookings", "status = 'geboekt'")).toBe(1);
  });
});

describe("koppeling bewaren", () => {
  const withRow = (code: string, label: string, patch: object) => MAPPING_INPUT.map((m) => (m.code === code && m.label === label ? { ...m, ...patch } : m));
  it("een soort aanvaardt alleen haar eigen rekeningfamilie en de leverancier alleen de centralisatierekening", async () => {
    await expect(saveSettings(true, { mapping: withRow("613500", "Beheerskost", { account: "610000" }) })).rejects.toThrow("past niet bij de soort");
    await expect(saveSettings(true, { mapping: withRow("620030", "Bezoldigingen arbeiders", { account: "700000" }) })).rejects.toThrow("past niet bij de soort");
    await expect(saveSettings(true, { mapping: withRow("454000", "RSZ", { account: "455000" }) })).rejects.toThrow();
    await expect(saveSettings(true, { mapping: withRow("455000", "Nettolonen", { role: "admin" }) })).rejects.toThrow("Onbekende soort");
    await expect(saveSettings(true, { mapping: withRow("620030", "Bezoldigingen arbeiders", { account: "620999" }) })).rejects.toThrow("bestaat niet");
    await expect(saveSettings(true, { mapping: [...MAPPING_INPUT, MAPPING_INPUT[0]] })).rejects.toThrow("twee keer");
    await p.sql(`INSERT INTO public.fin_accounts (user_id, company_id, number, name) VALUES ('${who.owner}', '${who.company}', '440200', 'Te ontvangen facturen')`);
    await expect(saveSettings(true, { mapping: withRow("440000", "Leveranciers", { account: "440200" }) })).rejects.toThrow("centralisatierekening 440110");
    expect([await count("payroll_booking_settings"), await count("fin_accounts", `company_id = '${who.company}' AND number = '620999'`)]).toEqual([0, 0]);
    await saveSettings(true);
    expect(await p.sql(`SELECT m->>'account' AS account, m->>'accountName' AS name FROM public.payroll_booking_settings, jsonb_array_elements(mapping) m WHERE m->>'code' = '621200'`)).toEqual([{ account: "621210", name: "Werkgeversbijdragen sociale zekerheid" }]);
  });
});

describe("rechten", () => {
  it("alleen de eigenaar-beheerder van Riory BV: andere beheerder, ploeg en ander bedrijf worden geweigerd", async () => {
    await saveSettings(true);
    const inv = await addInvoice();
    const lines = await ready(inv.id);
    for (const user of [who.otherAdmin, who.crew]) {
      await expect(post(user, inv.id, lines)).rejects.toThrow("Geen toegang");
      await expect(saveSettings(true, { user })).rejects.toThrow("Geen toegang");
      await expect(p.as(user, `SELECT public.payroll_booking_mark_review('${who.company}', '${inv.id}', NULL, '[{"code":"x","message":"y"}]'::jsonb)`)).rejects.toThrow("Geen toegang");
      expect(await p.as(user, `SELECT 1 FROM public.payroll_booking_settings UNION ALL SELECT 1 FROM public.payroll_invoice_bookings UNION ALL SELECT 1 FROM public.payroll_invoice_booking_events`)).toEqual([]);
      await expect(processInvoice(store(user), inv.id)).rejects.toThrow("Geen toegang");
    }
    // Een andere beheerder met een eigen bedrijf: dat bedrijf is niet Riory BV en komt er dus nooit in.
    await expect(saveSettings(true, { user: who.otherAdmin, company: who.otherCompany })).rejects.toThrow("Geen toegang");
    await expect(post(who.otherAdmin, inv.id, lines, who.otherCompany)).rejects.toThrow("Geen toegang");
    await expect(post(who.owner, inv.id, lines, who.otherCompany)).rejects.toThrow("Geen toegang");
    expect(await count("fin_journal_entries")).toBe(0);
  });
  it("de onbewaakte functies en de interne bouwstenen zijn voor geen enkele gebruiker uitvoerbaar; de eigenaarsfuncties niet voor de onbewaakte rol", async () => {
    await saveSettings(true);
    await unattendedSince("2026-01-01");
    const inv = await addInvoice();
    const lines = await ready(inv.id);
    for (const user of [who.owner, who.otherAdmin, who.crew]) {
      await expect(servicePost(user, inv.id, lines)).rejects.toThrow(/permission denied/);
      await expect(p.as(user, `SELECT public.payroll_booking_service_review('${inv.id}', NULL, '[{"code":"x","message":"y"}]'::jsonb)`)).rejects.toThrow(/permission denied/);
      await expect(p.as(user, `SELECT public.payroll_booking_post_impl('${who.company}', '${inv.id}', NULL, ${lit(lines.source)}, ${lit(lines.divers)}, ${lit(lines.aankoop)})`)).rejects.toThrow(/permission denied/);
      await expect(p.as(user, `SELECT public.payroll_booking_write_entry('${who.company}', '${who.owner}', 'divers', '2031-03-31', 'x', 'x', 'x', ${lit(lines.divers)})`)).rejects.toThrow(/permission denied/);
      await expect(p.as(user, `INSERT INTO public.payroll_invoice_bookings (company_id, purchase_invoice_id, supplier_vat) VALUES ('${who.company}', '${inv.id}', 'BE0413278990')`)).rejects.toThrow(/permission denied/);
    }
    await expect(post(SERVICE, inv.id, lines)).rejects.toThrow(/permission denied/);
    await expect(p.as(SERVICE, `SELECT public.payroll_booking_write_entry('${who.company}', '${who.owner}', 'divers', '2031-03-31', 'x', 'x', 'x', ${lit(lines.divers)})`)).rejects.toThrow(/permission denied/);
    await expect(p.as(SERVICE, `SELECT public.payroll_booking_post_impl('${who.company}', '${inv.id}', NULL, ${lit(lines.source)}, ${lit(lines.divers)}, ${lit(lines.aankoop)})`)).rejects.toThrow(/permission denied/);
    await expect(p.as(SERVICE, `SELECT public.payroll_booking_save_settings('${who.company}', true, '${EMPLOYER_VAT}', ${lit(MAPPING_INPUT)}, true, '2099-01-01')`)).rejects.toThrow(/permission denied/);
    expect(await count("fin_journal_entries")).toBe(0);
  });
});

describe("onbewaakte verwerking", () => {
  it("staat uit tot de eigenaar ze aanzet, met een startdatum in de toekomst; vóór die datum gebeurt er niets", async () => {
    await saveSettings(true);
    const inv = await addInvoice();
    const lines = await ready(inv.id);
    expect(await processAll(store(SERVICE))).toEqual({ status: "uitgeschakeld" });
    await expect(servicePost(SERVICE, inv.id, lines)).rejects.toThrow("staat uit");
    const today = new Date().toISOString().slice(0, 10);
    await expect(saveSettings(true, { unattended: true, from: null })).rejects.toThrow("startdatum");
    await expect(saveSettings(true, { unattended: true, from: "2020-01-01" })).rejects.toThrow("toekomst");
    await expect(saveSettings(true, { unattended: true, from: today })).rejects.toThrow("toekomst");
    await expect(saveSettings(false, { unattended: true, from: "2099-01-01" })).rejects.toThrow("samen met inschakelen");
    await saveSettings(true, { unattended: true, from: "2099-01-01" });
    expect(await processAll(store(SERVICE))).toEqual({ status: "uitgeschakeld" });
    await expect(servicePost(SERVICE, inv.id, lines)).rejects.toThrow("staat uit");
    await saveSettings(true, { unattended: true, from: "2099-01-01" }); // ongewijzigd opnieuw bewaren mag
    await saveSettings(true); // en uitzetten kan altijd
    expect(await p.sql(`SELECT unattended_enabled, unattended_from FROM public.payroll_booking_settings`)).toEqual([{ unattended_enabled: false, unattended_from: null }]);
    expect(await count("fin_journal_entries")).toBe(0);
  });

  it("boekt nieuwe facturen zonder gebruiker, op naam van de eigenaar, met eigen spoor; een herhaling doet niets", async () => {
    await saveSettings(true);
    await unattendedSince("2026-01-01");
    const inv = await addInvoice();
    expect(await processAll(store(SERVICE))).toEqual({ status: "klaar", booked: 1, review: 0, skipped: 0, errors: [] });
    expect(await processAll(store(SERVICE))).toEqual({ status: "klaar", booked: 0, review: 0, skipped: 0, errors: [] });
    expect(await processInvoice(store(SERVICE), inv.id)).toEqual({ status: "geboekt", replay: true });
    expect((await entries()).map((e) => `${e.journal} ${e.debit} ${e.lines}`)).toEqual(["aankoop 5721.5 5", "divers 12400 14"]);
    expect(await p.sql(`SELECT DISTINCT user_id::text, source FROM public.fin_journal_entries`)).toEqual([{ user_id: who.owner, source: "loonfactuur" }]);
    expect(await p.sql(`SELECT status, posted_by, posted_mode FROM public.payroll_invoice_bookings`)).toEqual([{ status: "geboekt", posted_by: null, posted_mode: "automaat" }]);
    expect(await events(inv.id)).toEqual(["automaat:geboekt"]);
    expect(await count("fin_audit", "detail->>'onbewaakt' = 'true' AND action = 'geboekt'")).toBe(2);
    // De eigenaar ziet de boeking gewoon in zijn boekhouding; een andere beheerder niet.
    expect((await p.as(who.owner, `SELECT 1 FROM public.fin_journal_entries`)).length).toBe(2);
    expect((await p.as(who.otherAdmin, `SELECT 1 FROM public.fin_journal_entries`)).length).toBe(0);
    expect(await processInvoice(store(), inv.id)).toEqual({ status: "geboekt", replay: true });
  });

  it("oude facturen (gedateerd of ontvangen vóór de startdatum) blijven voor de eigenaar, ook bij een rechtstreekse aanroep", async () => {
    await saveSettings(true);
    const received = await addInvoice({ row: `created_at = '2025-11-20T10:00:00Z'` });
    const dated = await addInvoice({ number: "2025/000900", date: "2025-12-05", period: "november 2025" });
    const lines = await ready(received.id);
    await unattendedSince("2026-01-01");
    expect(await processAll(store(SERVICE))).toEqual({ status: "klaar", booked: 0, review: 0, skipped: 1, errors: [] });
    expect(await processInvoice(store(SERVICE), dated.id)).toEqual({ status: "overgeslagen" });
    await expect(servicePost(SERVICE, received.id, lines)).rejects.toThrow("buiten de onbewaakte verwerking");
    await expect(p.as(SERVICE, `SELECT public.payroll_booking_service_review('${dated.id}', NULL, '[{"code":"x","message":"y"}]'::jsonb)`)).rejects.toThrow("buiten de onbewaakte verwerking");
    expect([await count("fin_journal_entries"), await count("payroll_invoice_bookings")]).toEqual([0, 0]);
    expect(await processInvoice(store(), received.id)).toEqual({ status: "geboekt", replay: false }); // de eigenaar kan ze zelf wel boeken
  });

  it("bij twijfel boekt ze niet: de factuur komt één keer ter controle en wacht dan op de eigenaar", async () => {
    await saveSettings(true);
    await unattendedSince("2026-01-01");
    const inv = await addInvoice();
    const lines = await ready(inv.id);
    await otherEntry("bank", "2031-03-29", "bank", "tx-1", "620200", "550200");
    const bank = await bankSnapshot();
    expect(await processAll(store(SERVICE))).toEqual({ status: "klaar", booked: 0, review: 1, skipped: 0, errors: [] });
    expect(await processAll(store(SERVICE))).toEqual({ status: "klaar", booked: 0, review: 0, skipped: 0, errors: [] });
    expect((await servicePost(SERVICE, inv.id, lines))[0]?.r.status).toBe("te_controleren");
    expect(await events(inv.id)).toEqual(["automaat:controle", "automaat:controle"]);
    expect(await bankSnapshot()).toEqual(bank);
    expect(await count("fin_journal_entries", "source = 'loonfactuur'")).toBe(0);
    const peppolOnly = await addInvoice({ ...APRIL, embed: false });
    expect(await processInvoice(store(SERVICE), peppolOnly.id)).toMatchObject({ status: "te_controleren" });
    expect(await count("fin_journal_entries", "source = 'loonfactuur'")).toBe(0);
  });

  it("de onbewaakte functie controleert bedragen en rekeningen even streng als die van de eigenaar", async () => {
    await saveSettings(true);
    await unattendedSince("2026-01-01");
    const inv = await addInvoice();
    const ok = await ready(inv.id);
    const bad = { ...ok, aankoop: ok.aankoop.map((l) => (l.account === "440110" ? { ...l, credit: 9999 } : l)) };
    expect((await servicePost(SERVICE, inv.id, bad))[0]?.r.status).toBe("te_controleren");
    await expect(servicePost(SERVICE, inv.id, { ...ok, divers: ok.divers.slice(0, 1) })).resolves.toMatchObject([{ r: { status: "te_controleren" } }]);
    expect(await count("fin_journal_entries")).toBe(0);
    expect((await servicePost(SERVICE, inv.id, ok))[0]?.r).toMatchObject({ status: "geboekt", replay: false });
  });
});
