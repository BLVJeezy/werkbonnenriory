import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bz, createBzDb, createTestTransport, type BzDb } from "./bedrijven-db";
import { setNewsletterProvider } from "../lib/bedrijven/api";

let db: BzDb;
beforeAll(async () => { db = await createBzDb(); }, 30000);
afterAll(async () => { await db.close(); });

describe("Nieuwsbriefdienst per bedrijf", () => {
  it("zaakvoerders kiezen elk hun eigen dienst zonder de andere keuze te wijzigen", async () => {
    const transport = createTestTransport(db);
    transport.loginAs(bz.ownerA);
    await setNewsletterProvider(transport, db.companyA, "brevo");
    transport.loginAs(bz.ownerB);
    await setNewsletterProvider(transport, db.companyB, "mailchimp");
    expect(await db.root(`SELECT newsletter_provider FROM public.companies WHERE id = '${db.companyA}'`)).toEqual([{ newsletter_provider: "brevo" }]);
    expect(await db.root(`SELECT newsletter_provider FROM public.companies WHERE id = '${db.companyB}'`)).toEqual([{ newsletter_provider: "mailchimp" }]);
  });
  it("planner en ander bedrijf kunnen de keuze niet wijzigen", async () => {
    await expect(db.as(bz.plannerA, `SELECT public.company_set_newsletter_provider('${db.companyA}', 'anders')`)).rejects.toThrow("Geen toegang");
    await expect(db.as(bz.ownerB, `SELECT public.company_set_newsletter_provider('${db.companyA}', 'anders')`)).rejects.toThrow("Geen toegang");
  });
  it("onbekende diensten worden ook rechtstreeks geweigerd", async () => {
    await expect(db.as(bz.ownerA, `SELECT public.company_set_newsletter_provider('${db.companyA}', 'onbekend')`)).rejects.toThrow("Onbekende nieuwsbriefdienst");
  });
});