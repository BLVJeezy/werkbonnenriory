import { describe, expect, it } from "vitest";
import { buildEmailIndex, buildMappingIndex, confirmableContacts, matchCall, matchMail, normalizeEmail, splitEmails, trustedAt, type ContactMapping, type MatchCustomer } from "./communication-match";

const at = new Date("2026-12-01T10:00:00Z");
const customers: MatchCustomer[] = [
  { id: "a", name: "Anna", email: "Anna@Example.be", billing_email: "factuur@anna.be; boekhouder@gedeeld.be", phone: "0470 12 34 56" },
  { id: "b", name: "Bert", email: "bert@example.be", billing_email: "boekhouder@gedeeld.be", phone: "0470 12 34 56", contacts: [{ name: "Werf", phone: "011 22 33 44" }] },
  { id: "v", name: "VME Zon", email: "vme@zon.be", customer_category: "vme", syndicus_email: "beheer@syndic.be", syndicus_phone: "089 11 22 33", phone: "089 11 22 33" },
  { id: "n", name: "Nieuw", email: "nieuw@example.be", phone: "0499 00 00 01" },
  { id: "o", name: "Onbevestigd", email: "onbevestigd@example.be", phone: "0499 00 00 09" },
];
const index = buildEmailIndex(customers, ["info@syndic.be"]);
const map = (id: string, customer: string, kind: "email" | "phone", value: string, from = "2026-01-01T00:00:00Z", until: string | null = null, provenance = "admin_confirmed"): ContactMapping => ({ id, customer_id: customer, kind, value, provenance, valid_from: from, valid_until: until });
const mappings = buildMappingIndex([
  map("m-a", "a", "email", "anna@example.be"), map("m-a2", "a", "email", "factuur@anna.be", "2026-03-01T00:00:00Z", null, "paid_invoice_delivery"), map("m-b", "b", "email", "bert@example.be"),
  map("m-v", "v", "email", "vme@zon.be"), map("m-n", "n", "email", "nieuw@example.be", "2026-12-15T00:00:00Z"),
  map("m-old", "a", "email", "oud@anna.be", "2026-01-01T00:00:00Z", "2026-06-01T00:00:00Z"),
  map("m-x1", "a", "email", "verhuisd@example.be", "2026-01-01T00:00:00Z", "2026-05-01T00:00:00Z"), map("m-x2", "b", "email", "verhuisd@example.be", "2026-05-02T00:00:00Z"),
  map("p-b", "b", "phone", "+3211223344"), map("p-n", "n", "phone", "+32499000001", "2026-12-15T00:00:00Z"), map("p-gone", "a", "phone", "+32499000077", "2026-01-01T00:00:00Z", "2026-06-01T00:00:00Z"),
  map("p-wrong", "a", "phone", "+32499000009"),
]);
const mail = (addresses: string[], when = at) => matchMail(addresses, index, mappings, when);

describe("mail aan een klant koppelen", () => {
  it("normaliseert adressen en splitst meerdere adressen in één veld", () => {
    expect(normalizeEmail("  Anna@Example.BE ")).toBe("anna@example.be");
    expect(normalizeEmail("geen adres")).toBeNull();
    expect(splitEmails("a@x.be; b@x.be, a@x.be")).toEqual(["a@x.be", "b@x.be"]);
  });
  it("koppelt alleen via een bevestigde koppeling en legt vast welke", () => {
    expect(mail(["ANNA@example.be"])).toEqual({ status: "matched", customerId: "a", counterpart: "anna@example.be", source: "mapping:admin_confirmed", mappingId: "m-a" });
    expect(mail(["factuur@anna.be"])).toMatchObject({ customerId: "a", source: "mapping:paid_invoice_delivery", mappingId: "m-a2" });
  });
  it("vertrouwt een adres op de klantfiche niet zonder bevestiging", () => {
    expect(mail(["onbevestigd@example.be"])).toEqual({ status: "skipped", reason: "unverified_contact" });
    expect(matchMail(["anna@example.be"], index, buildMappingIndex([]), at)).toEqual({ status: "skipped", reason: "unverified_contact" });
  });
  it("koppelt niets van vóór het begin of na het einde van de koppeling, ook niet bij ouder ophalen", () => {
    expect(mail(["nieuw@example.be"])).toEqual({ status: "skipped", reason: "unverified_contact" });
    expect(mail(["nieuw@example.be"], new Date("2026-12-20T00:00:00Z"))).toMatchObject({ status: "matched", customerId: "n" });
    expect(mail(["factuur@anna.be"], new Date("2026-02-01T00:00:00Z"))).toEqual({ status: "skipped", reason: "unverified_contact" });
    expect(mail(["oud@anna.be"], new Date("2026-03-01T00:00:00Z"))).toMatchObject({ status: "matched", customerId: "a", mappingId: "m-old" });
    expect(mail(["oud@anna.be"], new Date("2026-06-01T00:00:00Z"))).toEqual({ status: "skipped", reason: "no_match" });
  });
  it("koppelt een adres dat ooit bij een andere klant hoorde nergens meer aan", () => {
    expect(mail(["verhuisd@example.be"])).toEqual({ status: "skipped", reason: "reassigned" });
    expect(mail(["verhuisd@example.be"], new Date("2026-02-01T00:00:00Z"))).toEqual({ status: "skipped", reason: "reassigned" });
    expect(trustedAt(mappings, "email", "verhuisd@example.be", at)).toEqual({ status: "reassigned" });
  });
  it("slaat een adres over dat bij meerdere klanten staat", () => {
    expect(mail(["boekhouder@gedeeld.be"])).toEqual({ status: "skipped", reason: "ambiguous" });
    expect(mail(["anna@example.be", "boekhouder@gedeeld.be"])).toEqual({ status: "skipped", reason: "ambiguous" });
  });
  it("slaat een mail over met ontvangers van twee verschillende klanten, bevestigd of niet", () => {
    expect(mail(["anna@example.be", "bert@example.be"])).toEqual({ status: "skipped", reason: "conflict" });
    expect(mail(["anna@example.be", "onbevestigd@example.be"])).toEqual({ status: "skipped", reason: "conflict" });
  });
  it("koppelt nooit op een syndicusadres, maar wel als de klant zelf ook in de mail staat", () => {
    expect(mail(["beheer@syndic.be"])).toEqual({ status: "skipped", reason: "shared" });
    expect(mail(["info@syndic.be"])).toEqual({ status: "skipped", reason: "shared" });
    expect(mail(["beheer@syndic.be", "vme@zon.be"])).toMatchObject({ status: "matched", customerId: "v" });
  });
  it("raadt niet: onbekend of bijna gelijk adres, of geen afzender", () => {
    expect(mail(["anna@example.com"])).toEqual({ status: "skipped", reason: "no_match" });
    expect(mail([])).toEqual({ status: "skipped", reason: "no_counterpart" });
    expect(mail(["<>"])).toEqual({ status: "skipped", reason: "no_counterpart" });
  });
});

describe("gesprek aan een klant koppelen", () => {
  const call = (phone: string | null, direction: "inbound" | "outbound" = "inbound", when = at) => matchCall({ direction, phone, occurredAt: when }, customers, ["089 11 22 33"], mappings, new Set(["+3289123456"]));
  it("koppelt op één bevestigd extern nummer in internationaal formaat", () => {
    expect(call("011/22.33.44")).toEqual({ status: "matched", customerId: "b", counterpart: "+3211223344", source: "mapping:admin_confirmed", mappingId: "p-b" });
    expect(call("+32 11 22 33 44", "outbound")).toMatchObject({ status: "matched", customerId: "b" });
  });
  it("slaat een gedeeld nummer, een afgeschermd nummer en een intern toestel over", () => {
    expect(call("0470123456")).toEqual({ status: "skipped", reason: "ambiguous" });
    expect(call("anonymous")).toEqual({ status: "skipped", reason: "withheld" });
    expect(call(null)).toEqual({ status: "skipped", reason: "withheld" });
    expect(call("204")).toEqual({ status: "skipped", reason: "invalid" });
    expect(call("+32 89 12 34 56")).toEqual({ status: "skipped", reason: "internal" });
  });
  it("koppelt het nummer van een syndicus nooit aan één gebouw", () => {
    expect(call("089 11 22 33")).toEqual({ status: "skipped", reason: "syndicus_excluded" });
  });
  it("koppelt geen onbevestigd nummer, niets buiten de geldigheid en niets dat met de fiche botst", () => {
    expect(call("0499 00 00 01")).toEqual({ status: "skipped", reason: "unverified_contact" });
    expect(call("0499 00 00 01", "inbound", new Date("2026-12-20T00:00:00Z"))).toMatchObject({ status: "matched", customerId: "n" });
    expect(call("0499 00 00 02")).toEqual({ status: "skipped", reason: "no_match" });
    expect(call("0499 00 00 77", "inbound", new Date("2026-03-01T00:00:00Z"))).toMatchObject({ status: "matched", customerId: "a", mappingId: "p-gone" });
    expect(call("0499 00 00 77")).toEqual({ status: "skipped", reason: "no_match" });
    expect(call("0499 00 00 09")).toEqual({ status: "skipped", reason: "conflict" });
  });
});

describe("wat een beheerder mag bevestigen", () => {
  const dir = { emails: ["info@syndic.be"], phones: ["089 11 22 33"] };
  it("biedt alleen de eigen, unieke gegevens van de klant aan en blokkeert gedeelde en syndicusgegevens", () => {
    expect(confirmableContacts(customers[0]!, customers, dir)).toEqual([
      { kind: "email", value: "anna@example.be", blocked: null }, { kind: "email", value: "factuur@anna.be", blocked: null }, { kind: "email", value: "boekhouder@gedeeld.be", blocked: "ambiguous" },
      { kind: "phone", value: "+32470123456", blocked: "ambiguous" },
    ]);
    expect(confirmableContacts(customers[1]!, customers, dir).filter((c) => c.blocked === null)).toEqual([{ kind: "email", value: "bert@example.be", blocked: null }, { kind: "phone", value: "+3211223344", blocked: null }]);
    expect(confirmableContacts(customers[2]!, customers, dir)).toEqual([{ kind: "email", value: "vme@zon.be", blocked: null }]);
    expect(confirmableContacts({ id: "s", name: "Via syndicus", email: "beheer@syndic.be" }, [...customers, { id: "s", name: "Via syndicus", email: "beheer@syndic.be" }], dir)).toEqual([{ kind: "email", value: "beheer@syndic.be", blocked: "shared" }]);
  });
});
