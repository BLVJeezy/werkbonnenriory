import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bz, createBzDb, createTestTransport, type BzDb } from "./bedrijven-db";
import * as api from "../lib/bedrijven/api";
import { canOpen, deliveryNoteLabel, moneyText, pagesFor, parseOrderText, parseQuantity } from "../lib/bedrijven/rules";
import { PILOT_RPCS, PILOT_TABLES } from "../lib/bedrijven/transport";

// Alles hier is verzonnen: twee voorbeeldbedrijven, een verzonnen webwinkel en verzonnen bestellingen in een database in het geheugen.
let p: BzDb;
let A: string;
let B: string;
const ids: Record<string, string> = {};

const one = async <T,>(rows: Promise<T[]>) => (await rows)[0]!;
const call = <T = string,>(user: string, sql: string) => one(p.as<{ v: T }>(user, `SELECT ${sql} AS v`)).then((r) => r.v);
const count = async (user: string, table: string, where = "true") => Number((await one(p.as<{ n: string }>(user, `SELECT count(*) AS n FROM public.${table} WHERE ${where}`))).n);
const rootCount = async (table: string, where = "true") => Number((await one(p.root<{ n: string }>(`SELECT count(*) AS n FROM public.${table} WHERE ${where}`))).n);
const json = (value: unknown) => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;
const lines = (...rows: [string, number][]) => json(rows.map(([description, quantity]) => ({ description, quantity, sku: "", unit: "stuk" })));
const note = (company: string, customer: string, l: string, id = "NULL") =>
  `public.company_save_delivery_note('${company}', ${id}, '${customer}', 'Leverstraat', '5', '3000', 'Proefstad', '2031-04-02', 'PO-77', '', ${l})`;
const intake = (user: string, company: string, source: string, payload: unknown) =>
  call<{ order: string; status: string; duplicate: boolean }>(user, `public.company_intake_shop_order('${company}', '${source}', ${json(payload)})`);

/** Een volledige, bevestigde, sluitende bestelling in het neutrale formaat. */
const order = (externalId: string, change: Record<string, unknown> = {}) => ({
  version: 1,
  external_order_id: externalId,
  order_reference: `#${externalId}`,
  confirmed: true,
  ordered_at: "2031-04-01T09:30:00Z",
  currency: "EUR",
  customer: { name: "Webklant Gamma", email: "gamma@klant-voorbeeld.test", vat_number: "" },
  shipping_address: { street: "Winkelstraat", house_number: "12", postal_code: "3500", city: "Voorbeeldstad", country: "BE" },
  lines: [
    { sku: "ART-1", description: "Tuinstoel", quantity: 2, unit_price: "50.00", discount: "10.00", tax_rate: 21, net: "90.00", tax: "18.90", total: "108.90" },
    { sku: "ART-2", description: "Kussen", quantity: 4, unit_price: "5.00", tax_rate: 6, net: "20.00", tax: "1.20", total: "21.20" },
  ],
  shipping: { description: "Pakketdienst", tax_rate: 21, net: "5.00", tax: "1.05", total: "6.05" },
  discount: { description: "Welkomstcode", net: "10.00", tax: "2.10", total: "12.10" },
  totals: { net: "105.00", tax: "19.05", total: "124.05" },
  ...change,
});

beforeAll(async () => {
  p = await createBzDb();
  A = p.companyA;
  B = p.companyB;
  ids["custA"] = await call(bz.ownerA, `public.company_save_customer('${A}', NULL, 'Klant Alfa', 'Voorbeeldstraat', '1', '1000', 'Teststad', '', '', '')`);
  ids["custB"] = await call(bz.ownerB, `public.company_save_customer('${B}', NULL, 'Klant Beta', 'Proeflaan', '2', '2000', 'Testdorp', '', '', '')`);
  await p.as(bz.ownerA, `SELECT public.company_set_document_mode('${A}', 'beide', 'LB', true)`);
  await p.as(bz.ownerB, `SELECT public.company_set_document_mode('${B}', 'leverbonnen', 'LV', true)`);
  ids["shopA"] = await call(bz.ownerA, `public.company_save_shop_source('${A}', NULL, 'Webwinkel Alfa', '', true)`);
  ids["shopA2"] = await call(bz.ownerA, `public.company_save_shop_source('${A}', NULL, 'Tweede winkel', 'onbekend', true)`);
  ids["shopB"] = await call(bz.ownerB, `public.company_save_shop_source('${B}', NULL, 'Webwinkel Beta', '', true)`);
}, 60_000);
afterAll(async () => { await p.close(); });

const NEW_TABLES = ["company_delivery_notes", "company_delivery_note_lines", "company_shop_sources", "company_shop_orders", "company_draft_invoices", "company_draft_invoice_lines"];

describe("documentkeuze per bedrijf", () => {
  it("een nieuw bedrijf werkt alleen met werkbonnen en heeft geen webshop", async () => {
    const id = await one(p.platform<{ v: string }>(`SELECT public.platform_create_company('Nieuw Voorbeeld', NULL, '${bz.stranger}', 'Nieuw') AS v`)).then((r) => r.v);
    expect(await p.root(`SELECT document_mode, delivery_note_prefix, shop_orders_enabled FROM public.companies WHERE id = '${id}'`))
      .toEqual([{ document_mode: "werkbonnen", delivery_note_prefix: "LB", shop_orders_enabled: false }]);
    const customer = await call(bz.stranger, `public.company_save_customer('${id}', NULL, 'Klant', '', '', '', '', '', '', '')`);
    await expect(p.as(bz.stranger, `SELECT ${note(id, customer, lines(["Doos", 1]))}`)).rejects.toThrow(/werkt niet met leverbonnen/);
    const shop = await call(bz.stranger, `public.company_save_shop_source('${id}', NULL, 'Winkel', '', true)`);
    await expect(intake(bz.stranger, id, shop, order("1"))).rejects.toThrow(/staan uit/);
    // Het werkbonpad blijft zoals het was.
    await call(bz.stranger, `public.company_create_work_order('${id}', '${customer}', NULL, 'Werk', NULL, NULL)`);
    await p.root(`DELETE FROM public.companies WHERE id = '${id}'`);
  });
  it("alleen de zaakvoerder wijzigt de keuze, en alleen naar een bekende waarde", async () => {
    await expect(p.as(bz.plannerA, `SELECT public.company_set_document_mode('${A}', 'leverbonnen', 'LB', true)`)).rejects.toThrow(/Geen toegang/);
    await expect(p.as(bz.ownerB, `SELECT public.company_set_document_mode('${A}', 'leverbonnen', 'LB', true)`)).rejects.toThrow(/Geen toegang/);
    await expect(p.as(bz.ownerA, `SELECT public.company_set_document_mode('${A}', 'alles', 'LB', true)`)).rejects.toThrow(/Onbekende documentkeuze/);
    await expect(p.as(bz.ownerA, `SELECT public.company_set_document_mode('${A}', 'beide', 'te-lang-voorvoegsel', true)`)).rejects.toThrow(/voorvoegsel/);
  });
  it("alleen leverbonnen: geen nieuwe werkbon; beide: werkbon en leverbon naast elkaar", async () => {
    await expect(p.as(bz.ownerB, `SELECT public.company_create_work_order('${B}', '${ids["custB"]}', NULL, 'x', NULL, NULL)`)).rejects.toThrow(/alleen met leverbonnen/);
    ids["woA"] = await call(bz.plannerA, `public.company_create_work_order('${A}', '${ids["custA"]}', NULL, 'Werk', NULL, NULL)`);
    ids["lbA1"] = await call(bz.plannerA, note(A, ids["custA"]!, lines(["Dakpan rood", 120], ["Nokvorst", 8.5])));
    expect(ids["woA"]).not.toBe(ids["lbA1"]);
  });
  it("de schermen volgen de keuze: menu per rol en per bedrijf", () => {
    const werk = { document_mode: "werkbonnen", shop_orders_enabled: false } as const;
    const lever = { document_mode: "leverbonnen", shop_orders_enabled: true } as const;
    const beide = { document_mode: "beide", shop_orders_enabled: false } as const;
    expect(pagesFor("owner")).toEqual(pagesFor("owner", werk));
    expect(pagesFor("owner", werk)).toEqual(["planning", "mijn-werk", "klanten", "activiteiten", "team", "instellingen"]);
    expect(pagesFor("owner", lever)).toEqual(["leverbonnen", "bestellingen", "klanten", "team", "instellingen"]);
    expect(pagesFor("planner", lever)).toEqual(["leverbonnen", "klanten"]);
    expect(pagesFor("planner", beide)).toEqual(["planning", "mijn-werk", "leverbonnen", "klanten"]);
    expect(pagesFor("technician", lever)).toEqual([]);
    expect(pagesFor("technician", beide)).toEqual(["mijn-werk"]);
    expect(canOpen("planner", "bestellingen", lever)).toBe(false);
    expect(canOpen("owner", "bestellingen", beide)).toBe(false);
  });
});

describe("leverbonnen: eigen document met eigen nummering, zonder prijzen", () => {
  it("heeft klant, leveradres, leverdatum, bestelreferentie, artikelen met aantallen en een status", async () => {
    const row = await one(p.as<Record<string, unknown>>(bz.plannerA, `SELECT number, customer_id, street, house_number, postal_code, city, delivery_date::text AS delivery_date, order_reference, status, shop_order_id FROM public.company_delivery_notes WHERE id = '${ids["lbA1"]}'`));
    expect(row).toEqual({ number: 1, customer_id: ids["custA"], street: "Leverstraat", house_number: "5", postal_code: "3000", city: "Proefstad", delivery_date: "2031-04-02", order_reference: "PO-77", status: "concept", shop_order_id: null });
    expect(await p.as(bz.plannerA, `SELECT position, description, quantity::text AS quantity, unit FROM public.company_delivery_note_lines WHERE delivery_note_id = '${ids["lbA1"]}' ORDER BY position`))
      .toEqual([{ position: 1, description: "Dakpan rood", quantity: "120", unit: "stuk" }, { position: 2, description: "Nokvorst", quantity: "8.5", unit: "stuk" }]);
  });
  it("geen enkele kolom van een leverbon kan een bedrag dragen", async () => {
    const columns = await p.root<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN ('company_delivery_notes', 'company_delivery_note_lines')`);
    expect(columns.map((c) => c.column_name).filter((c) => /price|prijs|net|tax|btw|total|amount|bedrag|rate|discount|currency/.test(c))).toEqual([]);
    // Een meegestuurde prijs wordt niet bewaard.
    const id = await call(bz.ownerA, note(A, ids["custA"]!, json([{ description: "Met prijs", quantity: 1, unit_price: "99.00", total: "99.00" }])));
    expect(await p.root(`SELECT to_jsonb(l) - 'id' - 'company_id' - 'delivery_note_id' AS v FROM public.company_delivery_note_lines l WHERE delivery_note_id = '${id}'`))
      .toEqual([{ v: { position: 1, sku: "", description: "Met prijs", quantity: 1, unit: "stuk" } }]);
  });
  it("leverbonnen en werkbonnen nummeren los van elkaar, en elk bedrijf heeft zijn eigen reeks", async () => {
    const numbers = async (table: string, company: string) => (await p.root<{ number: number }>(`SELECT number FROM public.${table} WHERE company_id = '${company}' ORDER BY number`)).map((r) => r.number);
    ids["lbB1"] = await call(bz.ownerB, note(B, ids["custB"]!, lines(["Potgrond 40 l", 10])));
    expect(await numbers("company_delivery_notes", A)).toEqual([1, 2]);
    expect(await numbers("company_delivery_notes", B)).toEqual([1]);
    expect(await numbers("company_work_orders", A)).toEqual([1]);
    await call(bz.ownerA, `public.company_create_work_order('${A}', '${ids["custA"]}', NULL, 'Tweede', NULL, NULL)`);
    expect(await numbers("company_work_orders", A)).toEqual([1, 2]);
    expect(await numbers("company_delivery_notes", A)).toEqual([1, 2]);
    // Een geweigerde leverbon verbruikt geen nummer.
    await expect(p.as(bz.ownerA, `SELECT ${note(A, ids["custA"]!, "'[]'::jsonb")}`)).rejects.toThrow(/minstens één artikel/);
    await expect(p.as(bz.ownerA, `SELECT ${note(A, ids["custA"]!, lines(["Niets", 0]))}`)).rejects.toThrow(/aantal groter dan nul/);
    await expect(p.as(bz.ownerA, `SELECT ${note(A, ids["custA"]!, lines(["  ", 1]))}`)).rejects.toThrow(/omschrijving/);
    await call(bz.ownerA, note(A, ids["custA"]!, lines(["Derde", 1])));
    expect(await numbers("company_delivery_notes", A)).toEqual([1, 2, 3]);
    expect(deliveryNoteLabel("LB", 3)).toBe("LB-0003");
  });
  it("status loopt van concept over klaar naar geleverd; geleverd ligt vast", async () => {
    await p.as(bz.plannerA, `SELECT public.company_set_delivery_note_status('${A}', '${ids["lbA1"]}', 'klaar')`);
    await p.as(bz.plannerA, `SELECT ${note(A, ids["custA"]!, lines(["Dakpan rood", 100]), `'${ids["lbA1"]}'`)}`);
    expect(await rootCount("company_delivery_note_lines", `delivery_note_id = '${ids["lbA1"]}'`)).toBe(1);
    await expect(p.as(bz.plannerA, `SELECT public.company_set_delivery_note_status('${A}', '${ids["lbA1"]}', 'weg')`)).rejects.toThrow(/Onbekende status/);
    await p.as(bz.ownerA, `SELECT public.company_set_delivery_note_status('${A}', '${ids["lbA1"]}', 'geleverd')`);
    await expect(p.as(bz.ownerA, `SELECT public.company_set_delivery_note_status('${A}', '${ids["lbA1"]}', 'concept')`)).rejects.toThrow(/al geleverd/);
    await expect(p.as(bz.ownerA, `SELECT ${note(A, ids["custA"]!, lines(["Anders", 1]), `'${ids["lbA1"]}'`)}`)).rejects.toThrow(/niet meer gewijzigd/);
    expect(await p.root(`SELECT status, delivered_at IS NOT NULL AS stamped, number FROM public.company_delivery_notes WHERE id = '${ids["lbA1"]}'`)).toEqual([{ status: "geleverd", stamped: true, number: 1 }]);
  });
});

describe("toegang per bedrijf en per rol", () => {
  it("bezoekers en een login zonder lidmaatschap krijgen niets", async () => {
    for (const table of NEW_TABLES) {
      await expect(p.anon(`SELECT * FROM public.${table}`)).rejects.toThrow(/permission denied/);
      expect(await count(bz.stranger, table)).toBe(0);
    }
    await expect(p.anon(`SELECT public.company_intake_shop_order('${A}', '${ids["shopA"]}', ${json(order("x"))})`)).rejects.toThrow(/permission denied/);
    await expect(p.anon(`SELECT public.platform_intake_shop_order('${A}', '${ids["shopA"]}', ${json(order("x"))})`)).rejects.toThrow(/permission denied/);
    await expect(p.anon(`SELECT ${note(A, ids["custA"]!, lines(["x", 1]))}`)).rejects.toThrow(/permission denied/);
    await expect(intake(bz.stranger, A, ids["shopA"]!, order("x"))).rejects.toThrow(/Geen toegang/);
  });
  it("niemand schrijft rechtstreeks en de interne functies zijn onbereikbaar", async () => {
    await expect(p.as(bz.ownerA, `UPDATE public.company_delivery_notes SET status = 'concept' WHERE company_id = '${A}'`)).rejects.toThrow(/permission denied/);
    await expect(p.as(bz.ownerA, `INSERT INTO public.company_draft_invoices (company_id, shop_order_id, order_reference, currency, customer_name, net_total, tax_total, grand_total) VALUES ('${A}', gen_random_uuid(), 'x', 'EUR', 'x', 1, 1, 2)`)).rejects.toThrow(/permission denied/);
    await expect(p.as(bz.ownerA, `DELETE FROM public.company_shop_orders`)).rejects.toThrow(/permission denied/);
    await expect(p.as(bz.ownerA, `SELECT public.company_ingest_order('${A}', '${ids["shopA"]}', ${json(order("x"))}, 'koppeling', NULL)`)).rejects.toThrow(/permission denied/);
    await expect(p.as(bz.ownerA, `SELECT public.platform_intake_shop_order('${A}', '${ids["shopA"]}', ${json(order("x"))})`)).rejects.toThrow(/permission denied/);
    await expect(p.as(bz.ownerA, `SELECT public.company_new_delivery_note('${A}', '${ids["custA"]}', '', '', '', '', NULL, '', '', ${lines(["x", 1])}, NULL)`)).rejects.toThrow(/permission denied/);
  });
  it("uitvoerders zien geen leverbonnen; planners wel, maar geen winkels, bestellingen of conceptfacturen", async () => {
    await intake(bz.ownerA, A, ids["shopA"]!, order("rol-1"));
    for (const table of NEW_TABLES) expect(await count(bz.techA1, table)).toBe(0);
    expect(await count(bz.plannerA, "company_delivery_notes")).toBeGreaterThan(0);
    expect(await count(bz.plannerA, "company_delivery_note_lines")).toBeGreaterThan(0);
    for (const table of ["company_shop_sources", "company_shop_orders", "company_draft_invoices", "company_draft_invoice_lines"]) {
      expect(await count(bz.plannerA, table)).toBe(0);
      expect(await count(bz.ownerA, table)).toBeGreaterThan(0);
    }
    await expect(p.as(bz.techA1, `SELECT ${note(A, ids["custA"]!, lines(["x", 1]))}`)).rejects.toThrow(/Geen toegang/);
    await expect(p.as(bz.techA1, `SELECT public.company_set_delivery_note_status('${A}', '${ids["lbA1"]}', 'klaar')`)).rejects.toThrow(/Geen toegang/);
    await expect(intake(bz.plannerA, A, ids["shopA"]!, order("rol-2"))).rejects.toThrow(/Geen toegang/);
    await expect(p.as(bz.plannerA, `SELECT public.company_save_shop_source('${A}', NULL, 'Van planner', '', true)`)).rejects.toThrow(/Geen toegang/);
  });
  it("twee bedrijven blijven gescheiden, ook met het nummer of de winkel van het andere bedrijf", async () => {
    await intake(bz.ownerB, B, ids["shopB"]!, order("b-1"));
    for (const table of NEW_TABLES) {
      expect(await count(bz.ownerA, table, `company_id = '${B}'`)).toBe(0);
      expect(await count(bz.ownerB, table, `company_id = '${A}'`)).toBe(0);
      expect(await count(bz.ownerB, table)).toBeGreaterThan(0);
    }
    await expect(p.as(bz.ownerA, `SELECT ${note(A, ids["custB"]!, lines(["x", 1]))}`)).rejects.toThrow(/klant van het eigen bedrijf/);
    await expect(p.as(bz.ownerA, `SELECT ${note(B, ids["custB"]!, lines(["x", 1]))}`)).rejects.toThrow(/Geen toegang/);
    await expect(p.as(bz.ownerA, `SELECT ${note(A, ids["custA"]!, lines(["x", 1]), `'${ids["lbB1"]}'`)}`)).rejects.toThrow(/hoort niet bij dit bedrijf/);
    await expect(p.as(bz.ownerA, `SELECT public.company_set_delivery_note_status('${A}', '${ids["lbB1"]}', 'geleverd')`)).rejects.toThrow(/hoort niet bij dit bedrijf/);
    await expect(intake(bz.ownerA, A, ids["shopB"]!, order("kaap"))).rejects.toThrow(/winkel van het eigen bedrijf/);
    await expect(intake(bz.ownerA, B, ids["shopB"]!, order("kaap"))).rejects.toThrow(/Geen toegang/);
    await expect(p.as(bz.ownerA, `SELECT public.company_save_shop_source('${A}', '${ids["shopB"]}', 'Gekaapt', '', true)`)).rejects.toThrow(/hoort niet bij dit bedrijf/);
    const orderB = (await one(p.root<{ id: string }>(`SELECT id FROM public.company_shop_orders WHERE company_id = '${B}'`))).id;
    await expect(p.as(bz.ownerA, `SELECT public.company_delivery_note_from_order('${A}', '${orderB}')`)).rejects.toThrow(/hoort niet bij dit bedrijf/);
    expect(await rootCount("company_shop_orders", `external_order_id = 'kaap'`)).toBe(0);
  });
  it("zelfs de databasebeheerder kan niets over bedrijven heen koppelen (samengestelde sleutels)", async () => {
    await expect(p.root(`INSERT INTO public.company_delivery_notes (company_id, number, customer_id, created_by) VALUES ('${A}', 900, '${ids["custB"]}', '${bz.ownerA}')`)).rejects.toThrow(/foreign key/);
    await expect(p.root(`INSERT INTO public.company_delivery_note_lines (company_id, delivery_note_id, position, description, quantity) VALUES ('${A}', '${ids["lbB1"]}', 9, 'x', 1)`)).rejects.toThrow(/foreign key/);
    await expect(p.root(`INSERT INTO public.company_shop_orders (company_id, source_id, external_order_id, status, payload, payload_hash, received_via) VALUES ('${A}', '${ids["shopB"]}', 'z', 'te_controleren', '{}', 'x', 'koppeling')`)).rejects.toThrow(/foreign key/);
    const orderB = (await one(p.root<{ id: string }>(`SELECT id FROM public.company_shop_orders WHERE company_id = '${B}'`))).id;
    await expect(p.root(`INSERT INTO public.company_draft_invoices (company_id, shop_order_id, order_reference, currency, customer_name, net_total, tax_total, grand_total) VALUES ('${A}', '${orderB}', 'x', 'EUR', 'x', 1, 1, 2)`)).rejects.toThrow(/foreign key/);
    await expect(p.root(`UPDATE public.company_delivery_notes SET shop_order_id = '${orderB}' WHERE id = '${ids["lbA1"]}'`)).rejects.toThrow(/foreign key/);
  });
});

describe("bestelling uit de webwinkel wordt een conceptfactuur", () => {
  it("een volledige bevestigde bestelling geeft één conceptfactuur met de bedragen van de winkel, ongewijzigd", async () => {
    const result = await intake(bz.ownerA, A, ids["shopA"]!, order("1001"));
    expect(result).toMatchObject({ status: "concept_klaar", duplicate: false });
    ids["order1001"] = result.order;
    const draft = await one(p.as<Record<string, string>>(bz.ownerA, `SELECT id, status, order_reference, currency, customer_name, customer_email, street, house_number, postal_code, city, country,
      shipping_description, shipping_net::text, shipping_tax::text, shipping_total::text, discount_description, discount_net::text, discount_tax::text, discount_total::text,
      net_total::text, tax_total::text, grand_total::text FROM public.company_draft_invoices WHERE shop_order_id = '${result.order}'`));
    ids["draft1001"] = draft["id"]!;
    expect({ ...draft, id: "" }).toEqual({
      id: "", status: "concept", order_reference: "#1001", currency: "EUR", customer_name: "Webklant Gamma", customer_email: "gamma@klant-voorbeeld.test",
      street: "Winkelstraat", house_number: "12", postal_code: "3500", city: "Voorbeeldstad", country: "BE",
      shipping_description: "Pakketdienst", shipping_net: "5.00", shipping_tax: "1.05", shipping_total: "6.05",
      discount_description: "Welkomstcode", discount_net: "10.00", discount_tax: "2.10", discount_total: "12.10",
      net_total: "105.00", tax_total: "19.05", grand_total: "124.05",
    });
    expect(await p.as(bz.ownerA, `SELECT position, sku, description, quantity::text, unit_price::text, discount::text, tax_rate::text, net::text, tax::text, total::text
      FROM public.company_draft_invoice_lines WHERE draft_invoice_id = '${draft["id"]}' ORDER BY position`)).toEqual([
      { position: 1, sku: "ART-1", description: "Tuinstoel", quantity: "2", unit_price: "50.00", discount: "10.00", tax_rate: "21", net: "90.00", tax: "18.90", total: "108.90" },
      { position: 2, sku: "ART-2", description: "Kussen", quantity: "4", unit_price: "5.00", discount: null, tax_rate: "6", net: "20.00", tax: "1.20", total: "21.20" },
    ]);
    // De bestelling zelf blijft bewaard zoals ze binnenkwam.
    expect((await one(p.root<{ payload: unknown }>(`SELECT payload FROM public.company_shop_orders WHERE id = '${result.order}'`))).payload).toEqual(JSON.parse(JSON.stringify(order("1001"))));
  });
  it("een andere munteenheid wordt niet omgerekend", async () => {
    const result = await intake(bz.ownerA, A, ids["shopA"]!, order("usd-1", { currency: "USD" }));
    expect(await p.root(`SELECT currency, grand_total::text FROM public.company_draft_invoices WHERE shop_order_id = '${result.order}'`)).toEqual([{ currency: "USD", grand_total: "124.05" }]);
  });
  it("er ontstaat nooit een echte factuur: alleen de status concept bestaat", async () => {
    await expect(p.root(`UPDATE public.company_draft_invoices SET status = 'verzonden' WHERE id = '${ids["draft1001"]}'`)).rejects.toThrow(/check constraint/);
    const columns = await p.root<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'company_draft_invoices'`);
    expect(columns.map((c) => c.column_name).filter((c) => /^(invoice_)?number$|nummer|peppol|sent|verzonden|paid|betaald/.test(c))).toEqual([]);
  });

  it.each([
    ["niet bevestigd", { confirmed: false }, /niet bevestigd/],
    ["zonder bestelreferentie", { order_reference: "" }, /Bestelreferentie ontbreekt/],
    ["zonder munteenheid", { currency: "euro" }, /Munteenheid/],
    ["zonder klantnaam", { customer: { email: "x@klant-voorbeeld.test" } }, /Naam van de klant/],
    ["zonder artikelen", { lines: [] }, /Artikelen ontbreken/],
    ["met een artikel zonder bedrag", { lines: [{ description: "Los", quantity: 1, tax_rate: 21 }] }, /Artikel 1: bedrag ontbreekt/],
    ["met een artikel zonder btw-tarief", { lines: [{ description: "Los", quantity: 1, net: "105.00", tax: "19.05", total: "124.05" }], shipping: null, discount: null }, /btw-tarief ontbreekt/],
    ["met aantal nul", { lines: [{ description: "Los", quantity: 0, tax_rate: 21, net: "105.00", tax: "19.05", total: "124.05" }], shipping: null, discount: null }, /aantal ontbreekt/],
    ["met een afwijkend eindtotaal", { totals: { net: "105.00", tax: "19.05", total: "124.00" } }, /Eindtotaal wijkt af/],
    ["met een afwijkend btw-totaal", { totals: { net: "105.00", tax: "19.00", total: "124.05" } }, /Btw-totaal wijkt af/],
    ["waar de korting niet verrekend is", { discount: null }, /Nettototaal wijkt af/],
    ["waar de verzending ontbreekt in de som", { shipping: null }, /Eindtotaal wijkt af/],
    ["met een regel waarvan netto en btw niet het totaal geven", { lines: [{ description: "Los", quantity: 1, tax_rate: 21, net: "100.00", tax: "21.00", total: "120.00" }] }, /Artikel 1: netto en btw/],
    ["zonder totalen", { totals: null }, /Totalen ontbreken/],
    ["met een negatief totaal", { lines: [{ description: "Retour", quantity: 1, tax_rate: 21, net: "-10.00", tax: "-2.10", total: "-12.10" }], shipping: null, discount: null, totals: { net: "-10.00", tax: "-2.10", total: "-12.10" } }, /[Nn]egatief/],
    ["met een bedrag als tekst met komma", { totals: { net: "105,00", tax: "19.05", total: "124.05" } }, /Totalen ontbreken/],
    ["in een onbekende versie", { version: 2 }, /Onbekende versie/],
  ])("een bestelling %s komt in Te controleren, zonder conceptfactuur", async (name, change, reason) => {
    const result = await intake(bz.ownerA, A, ids["shopA"]!, order(`fout ${name}`, change));
    expect(result.status).toBe("te_controleren");
    const row = await one(p.as<{ status: string; review_reasons: string[] }>(bz.ownerA, `SELECT status, review_reasons FROM public.company_shop_orders WHERE id = '${result.order}'`));
    expect(row.status).toBe("te_controleren");
    expect(row.review_reasons.join(" | ")).toMatch(reason);
    expect(await rootCount("company_draft_invoices", `shop_order_id = '${result.order}'`)).toBe(0);
  });

  it("zonder bestelnummer van de winkel of zonder record wordt de melding geweigerd, niet bewaard", async () => {
    const before = await rootCount("company_shop_orders");
    await expect(intake(bz.ownerA, A, ids["shopA"]!, order("", {}))).rejects.toThrow(/bestelnummer van de winkel ontbreekt/);
    await expect(intake(bz.ownerA, A, ids["shopA"]!, [order("lijst")])).rejects.toThrow(/geen geldig record/);
    expect(await rootCount("company_shop_orders")).toBe(before);
  });
  it("een bestelling die al elders gefactureerd is, krijgt geen conceptfactuur", async () => {
    const a = await intake(bz.ownerA, A, ids["shopA"]!, order("elders-1", { invoiced_elsewhere: true }));
    const b = await intake(bz.ownerA, A, ids["shopA"]!, order("elders-2", { external_invoice_reference: "WINKEL-2031-88" }));
    expect([a.status, b.status]).toEqual(["elders_gefactureerd", "elders_gefactureerd"]);
    expect(await rootCount("company_draft_invoices", `shop_order_id IN ('${a.order}', '${b.order}')`)).toBe(0);
  });
});

describe("dubbele meldingen", () => {
  it("dezelfde bestelling opnieuw geeft dezelfde bestelling terug en nooit een tweede conceptfactuur", async () => {
    for (let i = 0; i < 3; i++) {
      const again = await intake(bz.ownerA, A, ids["shopA"]!, order("1001"));
      expect(again).toEqual({ order: ids["order1001"], status: "concept_klaar", duplicate: true });
    }
    expect(await rootCount("company_shop_orders", `company_id = '${A}' AND external_order_id = '1001'`)).toBe(1);
    expect(await rootCount("company_draft_invoices", `shop_order_id = '${ids["order1001"]}'`)).toBe(1);
    expect(await rootCount("company_draft_invoice_lines", `draft_invoice_id = '${ids["draft1001"]}'`)).toBe(2);
    expect(await p.root(`SELECT duplicate_events, review_reasons FROM public.company_shop_orders WHERE id = '${ids["order1001"]}'`)).toEqual([{ duplicate_events: 3, review_reasons: [] }]);
  });
  it("een afwijkende herhaling verandert de conceptfactuur niet en wordt als opmerking genoteerd", async () => {
    const changed = order("1001", { totals: { net: "1.00", tax: "0.21", total: "1.21" }, lines: [{ description: "Anders", quantity: 1, tax_rate: 21, net: "1.00", tax: "0.21", total: "1.21" }], shipping: null, discount: null });
    await intake(bz.ownerA, A, ids["shopA"]!, changed);
    await intake(bz.ownerA, A, ids["shopA"]!, changed);
    expect(await p.root(`SELECT grand_total::text FROM public.company_draft_invoices WHERE shop_order_id = '${ids["order1001"]}'`)).toEqual([{ grand_total: "124.05" }]);
    const row = await one(p.root<{ status: string; review_reasons: string[]; total: string }>(`SELECT status, review_reasons, payload #>> '{totals,total}' AS total FROM public.company_shop_orders WHERE id = '${ids["order1001"]}'`));
    expect(row).toEqual({ status: "concept_klaar", review_reasons: ["Een latere melding van de winkel wijkt af van de bewaarde bestelling"], total: "124.05" });
  });
  it("hetzelfde bestelnummer bij een andere winkel of een ander bedrijf is een andere bestelling", async () => {
    const other = await intake(bz.ownerA, A, ids["shopA2"]!, order("1001"));
    const otherCompany = await intake(bz.ownerB, B, ids["shopB"]!, order("1001"));
    expect(other).toMatchObject({ status: "concept_klaar", duplicate: false });
    expect(otherCompany).toMatchObject({ status: "concept_klaar", duplicate: false });
    expect(new Set([ids["order1001"], other.order, otherCompany.order]).size).toBe(3);
    expect(await rootCount("company_draft_invoices", `shop_order_id IN ('${ids["order1001"]}', '${other.order}', '${otherCompany.order}')`)).toBe(3);
  });
  it("een bestelling die te controleren was, krijgt haar conceptfactuur zodra de volledige melding volgt, precies één keer", async () => {
    const first = await intake(bz.ownerA, A, ids["shopA"]!, order("2002", { confirmed: false }));
    expect(first.status).toBe("te_controleren");
    const second = await intake(bz.ownerA, A, ids["shopA"]!, order("2002"));
    expect(second).toEqual({ order: first.order, status: "concept_klaar", duplicate: true });
    await intake(bz.ownerA, A, ids["shopA"]!, order("2002"));
    expect(await rootCount("company_draft_invoices", `shop_order_id = '${first.order}'`)).toBe(1);
    expect(await p.root(`SELECT status, review_reasons FROM public.company_shop_orders WHERE id = '${first.order}'`)).toEqual([{ status: "concept_klaar", review_reasons: [] }]);
  });
  it("de serverkoppeling van later gebruikt dezelfde sleutel als handmatig inlezen", async () => {
    const viaLink = await one(p.platform<{ v: { order: string; duplicate: boolean } }>(`SELECT public.platform_intake_shop_order('${A}', '${ids["shopA"]}', ${json(order("1001"))}) AS v`));
    expect(viaLink.v).toMatchObject({ order: ids["order1001"], duplicate: true });
    const fresh = await one(p.platform<{ v: { order: string; status: string } }>(`SELECT public.platform_intake_shop_order('${A}', '${ids["shopA"]}', ${json(order("3003"))}) AS v`));
    expect(fresh.v.status).toBe("concept_klaar");
    expect(await p.root(`SELECT received_via, received_by FROM public.company_shop_orders WHERE id = '${fresh.v.order}'`)).toEqual([{ received_via: "koppeling", received_by: null }]);
    await expect(p.platform(`SELECT public.platform_intake_shop_order('${A}', '${ids["shopB"]}', ${json(order("4004"))})`)).rejects.toThrow(/winkel van het eigen bedrijf/);
  });
  it("de databasesleutel zelf weigert een tweede rij of een tweede conceptfactuur", async () => {
    await expect(p.root(`INSERT INTO public.company_shop_orders (company_id, source_id, external_order_id, status, payload, payload_hash, received_via) VALUES ('${A}', '${ids["shopA"]}', '1001', 'te_controleren', '{}', 'x', 'koppeling')`)).rejects.toThrow(/duplicate key/);
    await expect(p.root(`INSERT INTO public.company_draft_invoices (company_id, shop_order_id, order_reference, currency, customer_name, net_total, tax_total, grand_total) VALUES ('${A}', '${ids["order1001"]}', 'x', 'EUR', 'x', 1, 1, 2)`)).rejects.toThrow(/duplicate key/);
  });
});

describe("koppeling bestelling, leverbon en conceptfactuur", () => {
  it("een leverbon uit een bestelling neemt artikelen en aantallen over, zonder bedragen, en bestaat één keer", async () => {
    const id = await call(bz.ownerA, `public.company_delivery_note_from_order('${A}', '${ids["order1001"]}')`);
    expect(await call(bz.ownerA, `public.company_delivery_note_from_order('${A}', '${ids["order1001"]}')`)).toBe(id);
    const row = await one(p.as<Record<string, unknown>>(bz.plannerA, `SELECT shop_order_id, order_reference, street, house_number, postal_code, city, status FROM public.company_delivery_notes WHERE id = '${id}'`));
    expect(row).toEqual({ shop_order_id: ids["order1001"], order_reference: "#1001", street: "Winkelstraat", house_number: "12", postal_code: "3500", city: "Voorbeeldstad", status: "concept" });
    expect(await p.as(bz.plannerA, `SELECT sku, description, quantity::text FROM public.company_delivery_note_lines WHERE delivery_note_id = '${id}' ORDER BY position`))
      .toEqual([{ sku: "ART-1", description: "Tuinstoel", quantity: "2" }, { sku: "ART-2", description: "Kussen", quantity: "4" }]);
    // De klant ontstond uit de bestelling en hangt nu aan bestelling, leverbon en conceptfactuur.
    const linked = await one(p.root<{ a: string; b: string; c: string; name: string }>(`SELECT o.customer_id AS a, n.customer_id AS b, d.customer_id AS c, k.name
      FROM public.company_shop_orders o JOIN public.company_delivery_notes n ON n.shop_order_id = o.id JOIN public.company_draft_invoices d ON d.shop_order_id = o.id
      JOIN public.company_customers k ON k.id = o.customer_id WHERE o.id = '${ids["order1001"]}'`));
    expect(linked.a).toBe(linked.b);
    expect(linked.a).toBe(linked.c);
    expect(linked.name).toBe("Webklant Gamma");
  });
  it("een volgende bestelling van hetzelfde e-mailadres hangt aan dezelfde klant", async () => {
    const next = await intake(bz.ownerA, A, ids["shopA"]!, order("5005"));
    const rows = await p.root<{ customer_id: string }>(`SELECT customer_id FROM public.company_shop_orders WHERE id IN ('${next.order}', '${ids["order1001"]}')`);
    expect(rows[0]!.customer_id).toBe(rows[1]!.customer_id);
    expect(rows[0]!.customer_id).not.toBeNull();
  });
  it("geen leverbon uit een bestelling die nog te controleren is, van een planner, of in een bedrijf zonder leverbonnen", async () => {
    const bad = await intake(bz.ownerA, A, ids["shopA"]!, order("6006", { confirmed: false }));
    await expect(p.as(bz.ownerA, `SELECT public.company_delivery_note_from_order('${A}', '${bad.order}')`)).rejects.toThrow(/eerst gecontroleerd/);
    await expect(p.as(bz.plannerA, `SELECT public.company_delivery_note_from_order('${A}', '${ids["order1001"]}')`)).rejects.toThrow(/Geen toegang/);
    const good = await intake(bz.ownerA, A, ids["shopA"]!, order("7007"));
    await p.as(bz.ownerA, `SELECT public.company_set_document_mode('${A}', 'werkbonnen', 'LB', true)`);
    await expect(p.as(bz.ownerA, `SELECT public.company_delivery_note_from_order('${A}', '${good.order}')`)).rejects.toThrow(/werkt niet met leverbonnen/);
    // Bestaande leverbonnen blijven leesbaar nadat de keuze wijzigt.
    expect(await count(bz.plannerA, "company_delivery_notes")).toBeGreaterThan(0);
    await p.as(bz.ownerA, `SELECT public.company_set_document_mode('${A}', 'beide', 'LB', true)`);
  });
});

describe("via de schermlaag", () => {
  it("de schermen bereiken alleen de toegelaten tabellen en functies", () => {
    expect(PILOT_TABLES).toEqual(expect.arrayContaining(NEW_TABLES));
    expect((PILOT_RPCS as readonly string[]).filter((f) => f.startsWith("platform_") || f.includes("ingest") || f.includes("_new_") || f.includes("_put_"))).toEqual([]);
  });
  it("zaakvoerder leest in, ziet de conceptfactuur met exacte bedragen en maakt de leverbon", async () => {
    const t = createTestTransport(p);
    t.loginAs(bz.ownerB);
    const company = (await api.myMemberships(t))[0]!.company;
    expect([company.document_mode, company.delivery_note_prefix, company.shop_orders_enabled]).toEqual(["leverbonnen", "LV", true]);
    const sources = await api.listShopSources(t, B);
    const result = await api.intakeShopOrder(t, B, sources[0]!.id, order("scherm-1"));
    expect(result).toMatchObject({ status: "concept_klaar", duplicate: false });
    expect((await api.intakeShopOrder(t, B, sources[0]!.id, order("scherm-1"))).duplicate).toBe(true);
    const drafts = await api.listDraftInvoices(t, B);
    const draft = drafts.find((d) => d.shop_order_id === result.order)!;
    expect([draft.net_total, draft.tax_total, draft.grand_total, draft.shipping_total, draft.discount_total, draft.currency]).toEqual(["105.00", "19.05", "124.05", "6.05", "12.10", "EUR"]);
    const draftLines = await api.listDraftInvoiceLines(t, B, draft.id);
    expect(draftLines.map((l) => [l.description, l.quantity, l.unit_price, l.discount, l.tax_rate, l.total])).toEqual([["Tuinstoel", "2", "50.00", "10.00", "21", "108.90"], ["Kussen", "4", "5.00", null, "6", "21.20"]]);
    const noteId = await api.deliveryNoteFromOrder(t, B, result.order);
    const notes = await api.listDeliveryNotes(t, B);
    expect(notes.find((n) => n.id === noteId)).toMatchObject({ shop_order_id: result.order, order_reference: "#scherm-1", status: "concept" });
    expect(await api.listDeliveryLines(t, B, noteId)).toEqual([
      { position: 1, sku: "ART-1", description: "Tuinstoel", quantity: 2, unit: "stuk" }, { position: 2, sku: "ART-2", description: "Kussen", quantity: 4, unit: "stuk" },
    ]);
    const orders = await api.listShopOrders(t, B);
    expect(orders.find((o) => o.id === result.order)).toMatchObject({ status: "concept_klaar", grand_total: "124.05", duplicate_events: 1, review_reasons: [] });
  });
  it("planner maakt en wijzigt een leverbon los van de planning; uitvoerder krijgt lege lijsten", async () => {
    const t = createTestTransport(p);
    t.loginAs(bz.plannerA);
    const id = await api.saveDeliveryNote(t, A, { id: null, customerId: ids["custA"]!, street: "Kade", house_number: "3", postal_code: "2000", city: "Haven", deliveryDate: null, orderReference: "", notes: "Achterdeur", lines: [{ sku: "", description: "Pallet stenen", quantity: 2, unit: "pallet" }] });
    await api.setDeliveryNoteStatus(t, A, id, "klaar");
    const found = (await api.listDeliveryNotes(t, A)).find((n) => n.id === id)!;
    expect(found).toMatchObject({ status: "klaar", delivery_date: null, notes: "Achterdeur", shop_order_id: null });
    expect(await api.listShopOrders(t, A)).toEqual([]);
    expect(await api.listDraftInvoices(t, A)).toEqual([]);
    await expect(api.intakeShopOrder(t, A, ids["shopA"]!, order("planner"))).rejects.toThrow(/Geen toegang/);
    t.loginAs(bz.techA1);
    expect(await api.listDeliveryNotes(t, A)).toEqual([]);
    expect(await api.listDeliveryLines(t, A, id)).toEqual([]);
  });
  it("hulpregels: aantal, bedragweergave zonder afronding en geplakte bestelling", () => {
    expect([parseQuantity("2"), parseQuantity("1,5"), parseQuantity("0"), parseQuantity("-1"), parseQuantity("twee")]).toEqual([2, 1.5, null, null, null]);
    expect([moneyText("124.05", "EUR"), moneyText("12.5", "EUR"), moneyText("7", "USD"), moneyText("0.125", "EUR"), moneyText(null, "EUR")]).toEqual(["124,05 EUR", "12,50 EUR", "7,00 USD", "0,125 EUR", ""]);
    expect(parseOrderText('{"version":1}')).toEqual({ version: 1 });
    expect([parseOrderText("[1]"), parseOrderText("geen record"), parseOrderText("null")]).toEqual([null, null, null]);
  });
});
