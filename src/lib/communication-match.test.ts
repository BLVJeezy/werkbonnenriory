import { describe, expect, it } from "vitest";
import { buildEmailIndex, matchCall, matchMail, normalizeEmail, splitEmails, type MatchCustomer } from "./communication-match";

const at = new Date("2026-12-01T10:00:00Z");
const base = { created_at: "2026-01-01T00:00:00Z" };
const customers: MatchCustomer[] = [
  { id: "a", name: "Anna", email: "Anna@Example.be", billing_email: "factuur@anna.be; boekhouder@gedeeld.be", phone: "0470 12 34 56", ...base },
  { id: "b", name: "Bert", email: "bert@example.be", billing_email: "boekhouder@gedeeld.be", phone: "0470 12 34 56", contacts: [{ name: "Werf", phone: "011 22 33 44" }], ...base },
  { id: "v", name: "VME Zon", email: "vme@zon.be", customer_category: "vme", syndicus_email: "beheer@syndic.be", syndicus_phone: "089 11 22 33", phone: "089 11 22 33", ...base },
  { id: "n", name: "Nieuw", email: "nieuw@example.be", phone: "0499 00 00 01", created_at: "2026-12-15T00:00:00Z" },
];
const index = buildEmailIndex(customers, ["info@syndic.be"]);

describe("mail aan een klant koppelen", () => {
  it("normaliseert adressen en splitst meerdere adressen in één veld", () => {
    expect(normalizeEmail("  Anna@Example.BE ")).toBe("anna@example.be");
    expect(normalizeEmail("geen adres")).toBeNull();
    expect(splitEmails("a@x.be; b@x.be, a@x.be")).toEqual(["a@x.be", "b@x.be"]);
  });
  it("koppelt op één exact, uniek adres en legt vast welk veld de koppeling gaf", () => {
    expect(matchMail(["ANNA@example.be"], index, at)).toEqual({ status: "matched", customerId: "a", counterpart: "anna@example.be", source: "customer.email" });
    expect(matchMail(["factuur@anna.be"], index, at)).toMatchObject({ customerId: "a", source: "customer.billing_email" });
  });
  it("slaat een adres over dat bij meerdere klanten staat", () => {
    expect(matchMail(["boekhouder@gedeeld.be"], index, at)).toEqual({ status: "skipped", reason: "ambiguous" });
    expect(matchMail(["anna@example.be", "boekhouder@gedeeld.be"], index, at)).toEqual({ status: "skipped", reason: "ambiguous" });
  });
  it("slaat een mail over met ontvangers van twee verschillende klanten", () => {
    expect(matchMail(["anna@example.be", "bert@example.be"], index, at)).toEqual({ status: "skipped", reason: "conflict" });
  });
  it("koppelt nooit op een syndicusadres, maar wel als de klant zelf ook in de mail staat", () => {
    expect(matchMail(["beheer@syndic.be"], index, at)).toEqual({ status: "skipped", reason: "shared" });
    expect(matchMail(["info@syndic.be"], index, at)).toEqual({ status: "skipped", reason: "shared" });
    expect(matchMail(["beheer@syndic.be", "vme@zon.be"], index, at)).toMatchObject({ status: "matched", customerId: "v" });
  });
  it("raadt niet: onbekend of bijna gelijk adres, of geen afzender", () => {
    expect(matchMail(["anna@example.com"], index, at)).toEqual({ status: "skipped", reason: "no_match" });
    expect(matchMail([], index, at)).toEqual({ status: "skipped", reason: "no_counterpart" });
    expect(matchMail(["<>"], index, at)).toEqual({ status: "skipped", reason: "no_counterpart" });
  });
  it("koppelt geen mail van vóór de klantfiche bestond, en maakt nooit zelf een klant aan", () => {
    expect(matchMail(["nieuw@example.be"], index, at)).toEqual({ status: "skipped", reason: "predates_customer" });
    expect(matchMail(["nieuw@example.be"], index, new Date("2026-12-20T00:00:00Z"))).toMatchObject({ status: "matched", customerId: "n" });
    expect(matchMail(["anna@example.be"], buildEmailIndex([{ id: "a", name: "Anna", email: "anna@example.be" }]), at)).toEqual({ status: "skipped", reason: "predates_customer" });
  });
});

describe("gesprek aan een klant koppelen", () => {
  const call = (phone: string | null, direction: "inbound" | "outbound" = "inbound", when = at) => matchCall({ direction, phone, occurredAt: when }, customers, ["089 11 22 33"], index.createdAt, new Set(["+3289123456"]));
  it("koppelt op één uniek extern nummer in internationaal formaat", () => {
    expect(call("011/22.33.44")).toEqual({ status: "matched", customerId: "b", counterpart: "+3211223344", source: "contact:Werf" });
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
  it("koppelt geen gesprek van vóór de klantfiche", () => {
    expect(call("0499 00 00 01")).toEqual({ status: "skipped", reason: "predates_customer" });
    expect(call("0499 00 00 02")).toEqual({ status: "skipped", reason: "no_match" });
  });
});
