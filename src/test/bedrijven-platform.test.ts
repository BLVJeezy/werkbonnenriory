import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import platformSchema from "../../docs/pending/bedrijven-platform-admin.sql?raw";
import { bz, createBzDb, createPlatformTestTransport, createTestTransport, type BzDb } from "./bedrijven-db";
import { createWorkOrder, myMemberships, saveCustomer, setNewsletterProvider } from "../lib/bedrijven/api";
import { disabledModules } from "../lib/bedrijven/modules";
import { pagesFor } from "../lib/bedrijven/rules";
import { addAccess, companyDetail, createCompany, listCompanies, platformAdmin, setAccess, setCompanyActive, setCompanyModules, toggleModule } from "../lib/bedrijven/platform/api";
import { resolvePlatformConfig } from "../lib/bedrijven/platform/config";
import { PLATFORM_RPCS } from "../lib/bedrijven/platform/transport";

let db: BzDb;
let admin: ReturnType<typeof createPlatformTestTransport>;
let company: ReturnType<typeof createTestTransport>;
beforeAll(async () => {
  db = await createBzDb();
  admin = createPlatformTestTransport(db);
  admin.loginAs(bz.platformAdmin);
  company = createTestTransport(db);
}, 30000);
afterAll(async () => { await db.close(); });

const CUSTOMER = { name: "Proefklant", street: "", house_number: "", postal_code: "", city: "", phone: "", email: "", notes: "" };
const count = async (table: string, companyId: string) =>
  Number((await db.root<{ n: number }>(`SELECT count(*)::int AS n FROM public.${table} WHERE company_id = '${companyId}'`))[0]!.n);

describe("platformbeheer: wie erin mag", () => {
  const calls: Record<(typeof PLATFORM_RPCS)[number], string> = {
    platform_admin_whoami: "public.platform_admin_whoami()",
    platform_admin_overview: "public.platform_admin_overview()",
    platform_admin_company: `public.platform_admin_company('${bz.ownerA}')`,
    platform_admin_create_company: "public.platform_admin_create_company('Indringer bv', NULL, 'zonder-bedrijf@voorbeeld.test', 'X')",
    platform_admin_add_member: `public.platform_admin_add_member('${bz.ownerA}', 'zonder-bedrijf@voorbeeld.test', 'owner', 'X')`,
    platform_admin_set_member: `public.platform_admin_set_member('${bz.ownerA}', '${bz.ownerA}', 'owner', 'X', true)`,
    platform_admin_set_company_active: `public.platform_admin_set_company_active('${bz.ownerA}', false)`,
    platform_admin_set_modules: `public.platform_admin_set_modules('${bz.ownerA}', ARRAY['werkbonnen'])`,
  };
  it.each(Object.entries(calls))("%s is dicht voor zaakvoerders, logins zonder bedrijf en bezoekers", async (_name, call) => {
    for (const user of [bz.ownerA, bz.both, bz.stranger]) await expect(db.as(user, `SELECT ${call}`)).rejects.toThrow(/Geen toegang|permission denied/);
    await expect(db.anon(`SELECT ${call}`)).rejects.toThrow(/permission denied/);
  });
  it("niemand leest of schrijft de beheerderslijst of het beheerlogboek via de app", async () => {
    for (const user of [bz.ownerA, bz.platformAdmin]) {
      await expect(db.as(user, "SELECT * FROM public.platform_admins")).rejects.toThrow(/permission denied/);
      await expect(db.as(user, "SELECT * FROM public.platform_audit")).rejects.toThrow(/permission denied/);
      await expect(db.as(user, `INSERT INTO public.platform_admins (user_id, display_name) VALUES ('${bz.ownerA}', 'X')`)).rejects.toThrow(/permission denied/);
    }
    for (const fn of ["platform_require()", "platform_login_id('zonder-bedrijf@voorbeeld.test')"]) {
      await expect(db.as(bz.ownerA, `SELECT public.${fn}`)).rejects.toThrow(/permission denied/);
    }
  });
  it("een ingetrokken beheerder komt er niet meer in", async () => {
    await db.root(`UPDATE public.platform_admins SET active = false WHERE user_id = '${bz.platformAdmin}'`);
    expect(await platformAdmin(admin)).toBeNull();
    await expect(listCompanies(admin)).rejects.toThrow("Geen toegang");
    await db.root(`UPDATE public.platform_admins SET active = true WHERE user_id = '${bz.platformAdmin}'`);
    expect(await platformAdmin(admin)).toBe("Beheerder Voorbeeld");
  });
  it("een zaakvoerder is geen platformbeheerder en de beheerder is geen lid van een bedrijf", async () => {
    const owner = createPlatformTestTransport(db);
    owner.loginAs(bz.ownerA);
    expect(await platformAdmin(owner)).toBeNull();
    company.loginAs(bz.platformAdmin);
    expect(await myMemberships(company)).toEqual([]);
    expect(await db.as(bz.platformAdmin, "SELECT id FROM public.company_customers")).toEqual([]);
    expect(await db.as(bz.platformAdmin, "SELECT id FROM public.companies")).toEqual([]);
  });
});

describe("platformbeheer: bedrijven en toegangen", () => {
  it("toont elk bedrijf met status en aantallen, zonder gegevens uit de werking van het bedrijf", async () => {
    const list = await listCompanies(admin);
    expect(list.map((c) => c.name)).toEqual(["Dakwerken Voorbeeld", "Tuinaanleg Voorbeeld"]);
    expect(list[0]).toMatchObject({ active: true, members: 5, owners: 2, disabled: [] });
    const raw = await db.as<{ v: unknown }>(bz.platformAdmin, `SELECT public.platform_admin_company('${db.companyA}') AS v`);
    expect(JSON.stringify(raw)).not.toMatch(/customer|work_order|hourly_rate|delivery/);
    const detail = await companyDetail(admin, db.companyA);
    expect(detail.members.find((m) => m.user_id === bz.plannerA)).toMatchObject({ email: "planner@dakwerken-voorbeeld.test", role: "planner", active: true });
  });
  it("maakt een leeg bedrijf aan voor een bestaande login en weigert een onbekend adres", async () => {
    await expect(createCompany(admin, { name: "Nieuw bv", orgNumber: "", ownerEmail: "bestaat-niet@voorbeeld.test", ownerName: "X" })).rejects.toThrow("Er bestaat nog geen login met dit e-mailadres");
    const id = await createCompany(admin, { name: "Schilderwerken Voorbeeld", orgNumber: "", ownerEmail: "Zonder-Bedrijf@voorbeeld.test", ownerName: "Nieuwe Zaakvoerder" });
    company.loginAs(bz.stranger);
    const mine = await myMemberships(company);
    expect(mine.map((m) => [m.company.id, m.role])).toEqual([[id, "owner"]]);
    expect(await count("company_customers", id)).toBe(0);
    // De nieuwe zaakvoerder ziet nog steeds niets van de andere bedrijven.
    expect(await db.as(bz.stranger, "SELECT name FROM public.companies")).toEqual([{ name: "Schilderwerken Voorbeeld" }]);
    expect((await companyDetail(admin, id)).log.map((l) => l.action)).toEqual(["bedrijf_aangemaakt"]);
  });
  it("voegt een toegang toe, wijzigt ze en laat nooit een bedrijf zonder actieve zaakvoerder achter", async () => {
    await addAccess(admin, db.companyB, { email: "uitvoerder2@dakwerken-voorbeeld.test", role: "planner", displayName: "Planner B" });
    await expect(addAccess(admin, db.companyB, { email: "uitvoerder2@dakwerken-voorbeeld.test", role: "planner", displayName: "Nog eens" })).rejects.toThrow("al aan dit bedrijf gekoppeld");
    company.loginAs(bz.techA2);
    expect((await myMemberships(company)).map((m) => m.role).sort()).toEqual(["planner", "technician"]);
    await setAccess(admin, db.companyB, { user_id: bz.techA2, role: "planner", display_name: "Planner B", active: false });
    expect((await myMemberships(company)).map((m) => m.company.id)).toEqual([db.companyA]);
    await expect(setAccess(admin, db.companyB, { user_id: bz.ownerB, role: "owner", display_name: "Zaakvoerder B", active: false })).rejects.toThrow("minstens één actieve zaakvoerder");
    await expect(setAccess(admin, db.companyB, { user_id: bz.ownerA, role: "owner", display_name: "X", active: true })).rejects.toThrow("hoort niet bij dit bedrijf");
  });
  it("deactiveren sluit het bedrijf af zonder iets te wissen; activeren geeft alles terug", async () => {
    company.loginAs(bz.ownerB);
    await saveCustomer(company, db.companyB, CUSTOMER);
    const before = { customers: await count("company_customers", db.companyB), members: await count("company_members", db.companyB) };
    await setCompanyActive(admin, db.companyB, false);
    expect(await myMemberships(company)).toEqual([]);
    await expect(saveCustomer(company, db.companyB, CUSTOMER)).rejects.toThrow("Geen toegang");
    expect({ customers: await count("company_customers", db.companyB), members: await count("company_members", db.companyB) }).toEqual(before);
    await setCompanyActive(admin, db.companyB, true);
    expect((await myMemberships(company)).map((m) => m.company.id)).toEqual([db.companyB]);
    expect(await count("company_customers", db.companyB)).toBe(before.customers);
  });
});

describe("platformbeheer: onderdelen per bedrijf", () => {
  it("uitschakelen verbergt en blokkeert, wist niets, raakt geen ander bedrijf en is omkeerbaar", async () => {
    company.loginAs(bz.ownerA);
    const customerId = await saveCustomer(company, db.companyA, CUSTOMER);
    const order = { customerId, activityId: null, description: "Proef", scheduledDate: null, assigneeId: null };
    await createWorkOrder(company, db.companyA, order);
    const before = await count("company_work_orders", db.companyA);

    await setCompanyModules(admin, db.companyA, ["werkbonnen"]);
    const off = (await myMemberships(company)).find((m) => m.company.id === db.companyA)!;
    expect(pagesFor("owner", off.company)).toEqual(["klanten", "team", "instellingen"]);
    await expect(createWorkOrder(company, db.companyA, order)).rejects.toThrow("Dit onderdeel is uitgeschakeld voor uw bedrijf");
    expect(await count("company_work_orders", db.companyA)).toBe(before);
    // Wat niet bij het onderdeel hoort, blijft werken; het andere bedrijf merkt niets.
    await saveCustomer(company, db.companyA, { ...CUSTOMER, name: "Tweede proefklant" });
    expect((await listCompanies(admin)).find((c) => c.id === db.companyB)!.disabled).toEqual([]);

    await setCompanyModules(admin, db.companyA, []);
    const on = (await myMemberships(company)).find((m) => m.company.id === db.companyA)!;
    expect(pagesFor("owner", on.company)).toContain("planning");
    await createWorkOrder(company, db.companyA, order);
    expect(await count("company_work_orders", db.companyA)).toBe(before + 1);
  });
  it("blokkeert de nieuwsbriefkeuze wanneer dat onderdeel uit staat en bewaart de eerdere keuze", async () => {
    company.loginAs(bz.ownerA);
    await setNewsletterProvider(company, db.companyA, "brevo");
    await setCompanyModules(admin, db.companyA, ["nieuwsbrief"]);
    await expect(setNewsletterProvider(company, db.companyA, "mailchimp")).rejects.toThrow("Dit onderdeel is uitgeschakeld voor uw bedrijf");
    expect(await db.root(`SELECT newsletter_provider FROM public.companies WHERE id = '${db.companyA}'`)).toEqual([{ newsletter_provider: "brevo" }]);
    await setCompanyModules(admin, db.companyA, []);
  });
  it("weigert een onbekend onderdeel en een zaakvoerder kan de eigen onderdelen niet wijzigen", async () => {
    await expect(db.as(bz.platformAdmin, `SELECT public.platform_admin_set_modules('${db.companyA}', ARRAY['boekhouding'])`)).rejects.toThrow("Onbekend onderdeel");
    await expect(db.as(bz.ownerA, `UPDATE public.companies SET modules_off = '{}' WHERE id = '${db.companyA}'`)).rejects.toThrow(/permission denied/);
  });
  it("standaard staat alles aan; onbekende waarden schakelen niets uit", () => {
    expect(disabledModules(undefined)).toEqual([]);
    expect(disabledModules(["onbekend"])).toEqual([]);
    expect(disabledModules("{leverbonnen,werkbonnen}")).toEqual(["werkbonnen", "leverbonnen"]);
    expect(toggleModule(["werkbonnen"], "leverbonnen", false)).toEqual(["werkbonnen", "leverbonnen"]);
    expect(toggleModule(["werkbonnen", "leverbonnen"], "werkbonnen", true)).toEqual(["leverbonnen"]);
  });
});

describe("platformbeheer: eigen adres en eigen backend", () => {
  const env = {
    pilotUrl: "https://pilotbackend.voorbeeld.test", pilotKey: "sb_publishable_pilot123",
    pilotOrigins: "https://app.voorbeeld.test", adminOrigins: "https://beheer.voorbeeld.test",
    legacyUrl: "https://bestaand.voorbeeld.test", legacyKey: "sb_publishable_bestaand", legacyProjectId: "bestaandref",
  };
  const reason = (e: typeof env | Partial<typeof env>, origin: string) => {
    const result = resolvePlatformConfig(e, origin);
    return result.ok ? "ok" : result.reason;
  };
  it("opent alleen op het eigen beheeradres, met een eigen sessieopslag", () => {
    const result = resolvePlatformConfig(env, "https://beheer.voorbeeld.test");
    expect(result.ok && result.storageKey).toMatch(/-beheer$/);
    expect(reason(env, "https://app.voorbeeld.test")).toBe("origin_not_allowed");
    expect(reason({ ...env, adminOrigins: "" }, "https://beheer.voorbeeld.test")).toBe("missing");
  });
  it("blijft dicht op een adres van de bedrijven, van de bestaande app of met de bestaande backend", () => {
    expect(reason({ ...env, adminOrigins: "https://app.voorbeeld.test" }, "https://app.voorbeeld.test")).toBe("origin_not_allowed");
    expect(reason({ ...env, adminOrigins: "https://werkbonnen.riory.be" }, "https://werkbonnen.riory.be")).toBe("legacy_origin");
    expect(reason({ ...env, pilotUrl: env.legacyUrl }, "https://beheer.voorbeeld.test")).toBe("legacy_backend");
  });
  it("het databasebestand weigert de bestaande werkbonnendatabase", async () => {
    const legacy = new PGlite();
    await legacy.exec("CREATE TABLE public.work_orders (id int); CREATE TABLE public.company_members (id int);");
    await expect(legacy.exec(platformSchema)).rejects.toThrow("hoort alleen in de aparte bedrijvenbackend");
    await legacy.close();
  });
});
