import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBookingDb, pgBookingStore, who, type BookingDb } from "@/test/payroll-booking-db";
import { AANKOOP, EMPLOYER_VAT, INVOICE, MAPPING, annexPdf, ublXml, type FixAnnex, type FixUbl } from "@/test/payroll-booking-fixtures";
import { assess, processAll, processInvoice, sha256Hex, storeAnnex } from "./process";

// Wegwerpdatabase in het geheugen met de échte fin_post_entry; alle facturen, bedragen en rekeningen zijn verzonnen.
let p: BookingDb; let files: Map<string, Uint8Array>;
const j = (v: unknown) => `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`;
const store = (user: string = who.owner) => pgBookingStore(p, user, files);
const mapping = MAPPING.map(({ code, label, role, account }) => ({ code, label, role, account }));
const saveSettings = (enabled: boolean, user: string = who.owner, m: unknown = mapping, company: string = who.company) =>
  p.as(user, `SELECT public.payroll_booking_save_settings('${company}', ${enabled}, '${EMPLOYER_VAT}', ${j(m)})`);
let seq = 0;
async function addInvoice(o: { ubl?: FixUbl; annex?: FixAnnex | null; embed?: boolean; row?: string; number?: string } = {}) {
  seq++;
  const number = o.number ?? INVOICE.number, ublPath = `peppol/fict-${seq}.xml`;
  const annex = o.annex === null ? null : await annexPdf({ invoiceNumber: number, ...o.annex });
  files.set(ublPath, new TextEncoder().encode(ublXml({ number, ...(annex && o.embed !== false ? { attachments: [annex] } : {}), ...o.ubl })));
  const [row] = await p.sql<{ id: string }>(`INSERT INTO public.purchase_invoices (supplier_name, supplier_vat, invoice_number, invoice_date, net, vat, total, source, kind, peppyrus_message_id, original_ubl_path)
    VALUES ('Fictief Loonkantoor VZW', 'BE0413278990', '${number}', '${INVOICE.date}', ${INVOICE.net}, ${INVOICE.vat}, ${INVOICE.total}, 'peppol', 'factuur', 'msg-${seq}', '${ublPath}') RETURNING id`);
  if (o.row) await p.sql(`UPDATE public.purchase_invoices SET ${o.row} WHERE id = '${row!.id}'`);
  return { id: row!.id, annex };
}
const entries = () => p.sql<{ journal: string; entry_date: string; source: string; source_ref: string; reference: string; debit: number; credit: number; lines: number }>(
  `SELECT e.journal, e.entry_date::text, e.source, e.source_ref, e.reference, sum(l.debit)::float8 AS debit, sum(l.credit)::float8 AS credit, count(*)::int AS lines
   FROM public.fin_journal_entries e JOIN public.fin_journal_lines l ON l.entry_id = e.id GROUP BY e.id ORDER BY e.journal`);
const count = async (table: string) => Number((await p.sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.${table}`))[0]?.n);
const events = async (id: string) => (await p.sql<{ action: string }>(`SELECT action FROM public.payroll_invoice_booking_events WHERE purchase_invoice_id = '${id}' ORDER BY created_at, action`)).map((e) => e.action);
const otherEntry = (journal: string, date: string, source: string, ref: string, debit: string, credit: string, reference = "X") => p.sql(`
  WITH e AS (INSERT INTO public.fin_journal_entries (user_id, company_id, journal, entry_date, reference, source, source_ref) VALUES ('${who.owner}', '${who.company}', '${journal}', '${date}', '${reference}', '${source}', '${ref}') RETURNING id)
  INSERT INTO public.fin_journal_lines (user_id, company_id, entry_id, account, debit, credit) SELECT '${who.owner}', '${who.company}', e.id, x.a, x.d, x.c FROM e, (VALUES ('${debit}', 100, 0), ('${credit}', 0, 100)) x(a, d, c)`);

beforeEach(async () => { p = await createBookingDb(); files = new Map(); seq = 0; });
afterEach(async () => { await p.close(); });

describe("staat standaard uit", () => {
  it("zonder instellingen of uitgeschakeld gebeurt er niets, ook geen bijlage of status", async () => {
    const inv = await addInvoice();
    expect(await processInvoice(store(), inv.id)).toEqual({ status: "uitgeschakeld" });
    await saveSettings(false);
    expect(await processAll(store())).toEqual({ status: "uitgeschakeld" });
    expect([await count("fin_journal_entries"), await count("payroll_invoice_bookings")]).toEqual([0, 0]);
    expect([...files.keys()].some((k) => k.startsWith("loonbijlage/"))).toBe(false);
  });
  it("de databank weigert boeken zolang het uit staat, ook bij een rechtstreekse aanroep", async () => {
    const inv = await addInvoice();
    await saveSettings(false);
    await storeAnnex(store(), who.company, inv.id, inv.annex!);
    await expect(p.as(who.owner, `SELECT public.payroll_booking_post('${who.company}', '${inv.id}', '[]'::jsonb, '[]'::jsonb)`)).rejects.toThrow("staat uit");
  });
  it("inschakelen vraagt een bevestigde koppeling", async () => { await expect(saveSettings(true, who.owner, [])).rejects.toThrow("bevestigde koppeling"); });
});

describe("gewone loonfactuur", () => {
  beforeEach(async () => { await saveSettings(true); });

  it("boekt beide dagboeken één keer, met bijlage uit het Peppol-document, en raakt factuur, bank en betaling niet aan", async () => {
    const inv = await addInvoice();
    const before = await p.sql(`SELECT * FROM public.purchase_invoices WHERE id = '${inv.id}'`);
    expect(await processInvoice(store(), inv.id)).toEqual({ status: "geboekt", replay: false });
    expect(await entries()).toEqual([
      { journal: "aankoop", entry_date: "2031-04-05", source: "loonfactuur", source_ref: inv.id, reference: INVOICE.number, debit: 5781.5, credit: 5781.5, lines: AANKOOP.length },
      { journal: "divers", entry_date: "2031-03-31", source: "loonfactuur", source_ref: `${inv.id}:divers`, reference: INVOICE.documentId, debit: 12400, credit: 12400, lines: 14 },
    ]);
    const supplier = await p.sql<{ account: string; credit: number }>(`SELECT account, credit::float8 AS credit FROM public.fin_journal_lines WHERE credit > 0 AND account LIKE '440%'`);
    expect(supplier).toEqual([{ account: "440110", credit: 5781.5 }]);
    const sha = await sha256Hex(inv.annex!);
    expect(files.get(`loonbijlage/${sha}.pdf`)).toEqual(inv.annex);
    expect(await p.sql(`SELECT status, to_char(payroll_period, 'YYYY-MM') AS period, annex_document_id, annex_sha256, posted_by::text FROM public.payroll_invoice_bookings`))
      .toEqual([{ status: "geboekt", period: "2031-03", annex_document_id: INVOICE.documentId, annex_sha256: sha, posted_by: who.owner }]);
    expect(await events(inv.id)).toEqual(expect.arrayContaining(["bijlage", "geboekt"]));
    expect(await p.sql(`SELECT * FROM public.purchase_invoices WHERE id = '${inv.id}'`)).toEqual(before); // geen status, betaling of lijnen gewijzigd
    expect(await count("fin_bank_tx")).toBe(0);
  });

  it("herhalen en gelijktijdig opnieuw proberen geeft dezelfde boeking, nooit een tweede", async () => {
    const inv = await addInvoice();
    const results = await Promise.all([processInvoice(store(), inv.id), processInvoice(store(), inv.id), processInvoice(store(), inv.id)]);
    expect(results.filter((r) => r.status === "geboekt")).toHaveLength(3);
    expect(results.filter((r) => r.status === "geboekt" && !r.replay)).toHaveLength(1);
    expect(await processInvoice(store(), inv.id)).toEqual({ status: "geboekt", replay: true });
    const a = await assess(store(), inv.id, { attachEmbedded: false });
    expect(await p.as(who.owner, `SELECT public.payroll_booking_post('${who.company}', '${inv.id}', ${j(a.evaluation.status === "klaar" ? a.evaluation.divers : [])}, '[]'::jsonb) AS r`)).toMatchObject([{ r: { status: "geboekt", replay: true } }]);
    expect(await count("fin_journal_entries")).toBe(2);
    expect((await processAll(store()))).toEqual({ status: "klaar", booked: 0, review: 0, errors: [] });
  });

  it("bijlage met de hand toegevoegd wanneer het Peppol-document ze niet bevat", async () => {
    const inv = await addInvoice({ embed: false });
    expect(await processInvoice(store(), inv.id)).toMatchObject({ status: "te_controleren", reasons: [expect.objectContaining({ code: "bijlage_ontbreekt" })] });
    expect(await count("fin_journal_entries")).toBe(0);
    expect(await storeAnnex(store(), who.company, inv.id, new TextEncoder().encode("geen pdf"))).toMatchObject({ ok: false });
    expect(await storeAnnex(store(), who.company, inv.id, await annexPdf({ omitAankoop: true }))).toMatchObject({ ok: false });
    expect(await storeAnnex(store(), who.company, inv.id, inv.annex!)).toMatchObject({ ok: true });
    expect(await processInvoice(store(), inv.id)).toEqual({ status: "geboekt", replay: false });
  });

  it("alleen een Peppol-factuur zonder bijlage, twee bijlagen of een beschadigde bewaarde bijlage: controle, geen boeking", async () => {
    const none = await addInvoice({ annex: null });
    expect((await processInvoice(store(), none.id)).status).toBe("te_controleren");
    const two = await addInvoice({ number: "FICT-2031-0043", ubl: { attachments: [await annexPdf({ invoiceNumber: "FICT-2031-0043" }), await annexPdf({ invoiceNumber: "FICT-2031-0043", documentId: "BK-2031-000778" })] } });
    expect(await processInvoice(store(), two.id)).toMatchObject({ status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ code: "bijlage_meerdere" })]) });
    const broken = await addInvoice({ number: "FICT-2031-0044", embed: false, annex: { documentId: "BK-2031-000779" } });
    await storeAnnex(store(), who.company, broken.id, broken.annex!);
    files.set(`loonbijlage/${await sha256Hex(broken.annex!)}.pdf`, await annexPdf({ invoiceNumber: "FICT-2031-0044", diversTotal: ["1,00", "1,00"] }));
    expect(await processInvoice(store(), broken.id)).toMatchObject({ status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ code: "bijlage_gewijzigd" })]) });
    expect(await count("fin_journal_entries")).toBe(0);
    expect(await events(none.id)).toEqual(["controle"]);
  });

  it("tweede gewone factuur voor dezelfde loonperiode gaat naar controle, ook rechtstreeks in de databank", async () => {
    const first = await addInvoice();
    expect((await processInvoice(store(), first.id)).status).toBe("geboekt");
    const second = await addInvoice({ number: "FICT-2031-0050", annex: { documentId: "BK-2031-000900" } });
    expect(await processInvoice(store(), second.id)).toMatchObject({ status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ code: "tweede_factuur_periode" })]) });
    const a = await assess(store(), first.id, { attachEmbedded: false });
    await storeAnnex(store(), who.company, second.id, second.annex!);
    const lines = await p.sql<{ journal: string; l: unknown }>(`SELECT e.journal, jsonb_agg(jsonb_build_object('account', l.account, 'debit', l.debit, 'credit', l.credit)) AS l FROM public.fin_journal_entries e JOIN public.fin_journal_lines l ON l.entry_id = e.id GROUP BY e.journal`);
    const of = (jn: string) => lines.find((x) => x.journal === jn)?.l;
    expect(a.booking?.status).toBe("geboekt");
    expect(await p.as(who.owner, `SELECT public.payroll_booking_post('${who.company}', '${second.id}', ${j(of("divers"))}, ${j(of("aankoop"))}) AS r`))
      .toMatchObject([{ r: { status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ message: expect.stringContaining("al een loonfactuur geboekt") })]) } }]);
    expect(await count("fin_journal_entries")).toBe(2);
  });

  it("bestaande loonboeking uit een andere bron of dezelfde factuur al in het aankoopdagboek: controle", async () => {
    const inv = await addInvoice();
    await otherEntry("divers", "2031-03-31", "handmatig", "h1", "620300", "455000");
    expect(await processInvoice(store(), inv.id)).toMatchObject({ status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ code: "bestaande_loonboeking" })]) });
    await p.sql(`DELETE FROM public.fin_journal_entries`);
    await otherEntry("aankoop", "2031-04-05", "factuur", "fin-1", "613500", "440110", INVOICE.number);
    expect(await processInvoice(store(), inv.id)).toMatchObject({ status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ code: "al_geboekt" })]) });
    expect(await count("fin_journal_entries")).toBe(1);
  });

  it("betaling van vorige lonen via de bank of een andere aankoopfactuur in dezelfde maand blokkeert niet", async () => {
    const inv = await addInvoice();
    await otherEntry("bank", "2031-03-05", "bank", "b1", "455000", "550200");
    await otherEntry("aankoop", "2031-03-10", "factuur", "fin-2", "623000", "440110", "ANDERE-1");
    expect(await processInvoice(store(), inv.id)).toEqual({ status: "geboekt", replay: false });
  });

  it("afgesloten jaar of afgesloten kostenmaand: controle", async () => {
    const inv = await addInvoice();
    await p.sql(`INSERT INTO public.fin_months (user_id, company_id, month, costs_complete) VALUES ('${who.owner}', '${who.company}', '2031-03-01', true)`);
    expect(await processInvoice(store(), inv.id)).toMatchObject({ status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ code: "periode_afgesloten" })]) });
    await p.sql(`DELETE FROM public.fin_months`);
    await otherEntry("divers", "2031-12-31", "jaarafsluiting", "2031", "700000", "550200");
    expect((await processInvoice(store(), inv.id)).status).toBe("te_controleren");
    expect(await count("fin_journal_entries")).toBe(1);
  });

  it("creditnota, afwijkend bedrag, gemengde btw en verkeerde afzender worden niet geboekt", async () => {
    const credit = await addInvoice({ row: "kind = 'creditnota'", ubl: { root: "CreditNote" } });
    const mismatch = await addInvoice({ number: "FICT-2031-0060", row: "total = 5791.50", annex: { documentId: "D-60" } });
    const mixed = await addInvoice({ number: "FICT-2031-0061", annex: { documentId: "D-61" }, ubl: { subtotals: [{ taxable: "5600.00", tax: "0.00", percent: "0" }, { taxable: "150.00", tax: "9.00", percent: "6" }] } });
    for (const x of [credit, mismatch, mixed]) expect((await processInvoice(store(), x.id)).status).toBe("te_controleren");
    const other = await addInvoice({ number: "FICT-2031-0062", row: "supplier_vat = 'BE0999999999'" });
    await expect(processInvoice(store(), other.id)).rejects.toThrow("vertrouwde sociaal secretariaat");
    expect(await processAll(store())).toMatchObject({ status: "klaar", booked: 0 });
    expect(await count("fin_journal_entries")).toBe(0);
  });

  it("de databank controleert zelf: vreemde rekening, verkeerd totaal of gewijzigd rekeningschema boekt niet", async () => {
    const inv = await addInvoice();
    const a = await assess(store(), inv.id, { attachEmbedded: true });
    if (a.evaluation.status !== "klaar") throw new Error("verwacht klaar");
    const post = (d: unknown, k: unknown) => p.as<{ r: { status: string; reasons?: { message: string }[] } }>(who.owner, `SELECT public.payroll_booking_post('${who.company}', '${inv.id}', ${j(d)}, ${j(k)}) AS r`);
    const foreign = a.evaluation.divers.map((l, i) => (i === 0 ? { ...l, account: "700000" } : l));
    expect((await post(foreign, a.evaluation.aankoop))[0]?.r).toMatchObject({ status: "te_controleren" });
    const inflated = a.evaluation.aankoop.map((l) => (l.account === "613500" ? { ...l, debit: 250 } : l.account === "440110" ? { ...l, credit: 5881.5 } : l));
    expect((await post(a.evaluation.divers, inflated))[0]?.r.reasons?.map((r) => r.message).join(" ")).toContain("excl., btw en totaal");
    await p.sql(`UPDATE public.fin_accounts SET name = 'Hernoemd' WHERE number = '621000'`);
    expect((await post(a.evaluation.divers, a.evaluation.aankoop))[0]?.r.reasons?.map((r) => r.message).join(" ")).toContain("621000");
    expect(await processInvoice(store(), inv.id)).toMatchObject({ status: "te_controleren", reasons: expect.arrayContaining([expect.objectContaining({ code: "rekening_hernoemd" })]) });
    expect([await count("fin_journal_entries"), await count("fin_accounts")]).toEqual([0, 15]); // niets geboekt, geen rekening aangemaakt of hersteld
  });
});

describe("toegang", () => {
  it("ploegaccount, andere beheerder en ander bedrijf kunnen niets lezen, instellen of boeken", async () => {
    await saveSettings(true);
    const inv = await addInvoice();
    for (const user of [who.crew, who.otherAdmin]) {
      await expect(saveSettings(true, user)).rejects.toThrow("Geen toegang");
      await expect(p.as(user, `SELECT public.payroll_booking_post('${who.company}', '${inv.id}', '[]'::jsonb, '[]'::jsonb)`)).rejects.toThrow("Geen toegang");
      await expect(p.as(user, `SELECT public.payroll_booking_mark_review('${who.company}', '${inv.id}', '[{"code":"x","message":"y"}]'::jsonb)`)).rejects.toThrow("Geen toegang");
      await expect(p.as(user, `SELECT public.payroll_booking_attach_annex('${who.company}', '${inv.id}', '${"a".repeat(64)}', 'loonbijlage/${"a".repeat(64)}.pdf', 'D', '2031-03-01')`)).rejects.toThrow("Geen toegang");
      expect(await p.as(user, `SELECT * FROM public.payroll_booking_settings`)).toEqual([]);
      await expect(processInvoice(store(user), inv.id)).rejects.toThrow("Geen toegang");
    }
    // Een beheerder van een ander bedrijf kan de functie niet op zijn eigen bedrijf richten: aankoopfacturen horen bij Riory BV.
    await expect(saveSettings(true, who.otherAdmin, [], who.otherCompany)).rejects.toThrow("Geen toegang");
    await expect(p.as(who.owner, `INSERT INTO public.payroll_invoice_bookings (company_id, purchase_invoice_id, supplier_vat, status) VALUES ('${who.company}', '${inv.id}', 'BE0413278990', 'te_controleren')`)).rejects.toThrow(/permission denied/);
    await expect(p.as(who.owner, `UPDATE public.payroll_booking_settings SET enabled = true`)).rejects.toThrow(/permission denied/);
    expect(await count("fin_journal_entries")).toBe(0);
  });
  it("de koppeling legt de naam van elke rekening vast en maakt nooit een rekening aan", async () => {
    await expect(saveSettings(false, who.owner, [...mapping, { code: "699999", label: "Onbekend", role: "kost", account: "620999" }])).rejects.toThrow("bestaat niet");
    await expect(saveSettings(false, who.owner, mapping.map((m) => (m.role === "leverancier" ? { ...m, account: "440000" } : m)))).rejects.toThrow("bestaat niet");
    await expect(saveSettings(false, who.owner, mapping.map((m) => (m.code === "453110" ? { ...m, account: "455000" } : m)))).rejects.toThrow("past niet");
    await saveSettings(false);
    const s = await store().settings(who.company);
    expect(s.mapping.find((m) => m.code === "621000")).toMatchObject({ account: "621000", accountName: "Werkgeversbijdragen sociale verzekeringen" });
    expect(await count("fin_accounts")).toBe(15);
  });
});
