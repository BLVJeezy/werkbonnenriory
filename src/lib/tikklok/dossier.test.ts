/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "@/test/tikklok-fake-db";

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: new Proxy({}, { get: (_t, key) => (db as any)[key] }) }));

import { hourRequestSchema, ownDocumentSchema, signContractSchema } from "./dossier";
import { loadHourRequests, loadMyDossier, requirePerson, signOwnContract, storeOwnDocument, submitHourRequest } from "./dossier.server";
import { plannedWork } from "./leave.server";
import { requireStaff } from "./my-portal.server";
import { acknowledgeMessagesOf, messagesForEmployee } from "./notices.server";

// Twee bedrijven met elk twee medewerkers, plus een onderaannemer, een inactieve medewerker en een gedeelde ploeglogin. Alles verzonnen.
const HOME = "11111111-1111-4111-8111-111111111111", OTHER = "22222222-2222-4222-8222-222222222222";
const id = (n: number) => `${String(n).padStart(8, "0")}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
const [A, A2, B, B2, C, GONE] = [1, 2, 3, 4, 5, 6].map(id) as [string, string, string, string, string, string];
const PEOPLE: [string, string, string, string, boolean?][] = [[A, HOME, "a", "Test Een"], [A2, HOME, "a2", "Test Twee"], [B, OTHER, "b", "Ander Een"], [B2, OTHER, "b2", "Ander Twee"], [C, HOME, "c", "Test Aannemer"], [GONE, HOME, "weg", "Test Weg", false]];
let db: any, stored: Map<string, unknown>;
const me = (userId: string) => ({ userId, supabase: db });
const contract = (n: number, employee_id: string, tenant_id: string, over = {}) => ({ id: id(100 + n), employee_id, tenant_id, contract_type: "indefinite", status: "awaiting_signature", body: `tekst ${n}`, job_title: null, employee_signed_at: null, created_at: `2026-12-0${n}`, updated_at: "v1", ...over });
beforeEach(() => {
  db = fakeDb({
    tenants: [{ id: HOME, status: "open", is_home: true }, { id: OTHER, status: "open", is_home: false }],
    user_roles: [...PEOPLE.map(([, tenant_id, user_id]) => ({ user_id, role: "technician", tenant_id })), { user_id: "ploeg", role: "technician", tenant_id: HOME }],
    tk_employees: PEOPLE.map(([eid, tenant_id, user_id, name, active = true]) => ({ id: eid, tenant_id, user_id, name, active })),
    tk_employee_profiles: PEOPLE.map(([employee_id, tenant_id]) => ({ employee_id, tenant_id, is_contractor: employee_id === C, weekly_hours: 40, daily_schedule: null, employment_start_date: "2026-11-30", overtime_calculation_mode: "weekly", job_title: `functie ${employee_id}`, emergency_note: "intern" })),
    tk_payroll_settings: [{ tenant_id: HOME, disclaimer: "Enkel ter informatie." }],
  });
  stored = new Map();
  db.storage = { from: () => ({ upload: async (p: string, b: unknown) => { stored.set(p, b); return { error: null }; }, remove: async (ps: string[]) => { ps.forEach((p) => stored.delete(p)); return { error: null }; } }) };
});

const hours = (day: string, start: string, end: string, n = 900) => hourRequestSchema.parse({ id: id(n), day, start, end, note: "vergeten" });
const NOW = Date.parse("2027-01-10T12:00:00Z");

describe("vergeten uren", () => {
  it("rekent in Belgische tijd, ook over middernacht en rond de uurwissel", () => {
    expect(hours("2027-01-04", "08:00", "16:30")).toMatchObject({ clockIn: "2027-01-04T07:00:00.000Z", clockOut: "2027-01-04T15:30:00.000Z" });
    expect(hours("2026-12-31", "23:55", "00:20")).toMatchObject({ clockIn: "2026-12-31T22:55:00.000Z", clockOut: "2026-12-31T23:20:00.000Z" });
    expect(hours("2027-03-27", "22:00", "06:00")).toMatchObject({ clockIn: "2027-03-27T21:00:00.000Z", clockOut: "2027-03-28T04:00:00.000Z" });
    const bad = (day: string, start: string, end: string) => hourRequestSchema.safeParse({ id: id(1), day, start, end }).success;
    expect([bad("2027-03-28", "02:30", "08:00"), bad("2027-02-30", "08:00", "09:00"), bad("2027-01-04", "08:00", "08:00"), bad("2027-01-04", "25:00", "09:00")]).toEqual([false, false, false, false]);
  });
  it("vraagt enkel aan: geen registratie, niet dubbel, niet in de toekomst en niet vóór de startdatum", async () => {
    const staff = await requirePerson(me("a"));
    expect(await submitHourRequest(staff, hours("2027-01-04", "08:00", "16:00"), NOW)).toEqual({ stored: true, overlaps: false });
    expect(await submitHourRequest(staff, hours("2027-01-04", "08:00", "16:00", 901), NOW)).toEqual({ stored: false, overlaps: false });
    await expect(submitHourRequest(staff, hours("2027-01-04", "15:00", "17:00", 902), NOW)).rejects.toThrow("loopt al een aanvraag");
    await expect(submitHourRequest(staff, hours("2027-01-10", "12:00", "14:00", 903), NOW)).rejects.toThrow("al voorbij");
    await expect(submitHourRequest(staff, hours("2026-11-29", "08:00", "09:00", 904), NOW)).rejects.toThrow("startdatum");
    expect(db.tables["tk_time_entry_requests"]).toHaveLength(1);
    expect(db.tables["tk_time_entries"] ?? []).toHaveLength(0);
    Object.assign(db.tables["tk_time_entry_requests"][0], { status: "rejected", review_note: "Je was vrij", created_at: "1" });
    expect((await loadHourRequests(staff.db, A))[0]).toMatchObject({ status: "rejected", reply: "Je was vrij" });
    expect(await loadHourRequests(staff.db, A2)).toEqual([]);
  });
  it("verwittigt wanneer er al een registratie staat, ook een vergeten uittik", async () => {
    db.tables["tk_time_entries"] = [{ id: "open", tenant_id: HOME, employee_id: A, clock_in: "2027-01-04T07:00:00Z", clock_out: null }];
    expect(await submitHourRequest(await requirePerson(me("a")), hours("2027-01-04", "08:00", "16:00"), NOW)).toEqual({ stored: true, overlaps: true });
  });
  it("blijft er voor een onderaannemer, niet voor een ploeglogin of inactieve medewerker", async () => {
    expect((await submitHourRequest(await requirePerson(me("c")), hours("2027-01-04", "08:00", "16:00"), NOW)).stored).toBe(true);
    for (const user of ["ploeg", "weg", "onbekend"]) await expect(requirePerson(me(user))).rejects.toThrow();
  });
});

describe("berichten van de beheerder", () => {
  const message = (n: number, over = {}) => ({ id: `m${n}`, tenant_id: HOME, employee_id: null, title: `bericht ${n}`, body: "", active: true, expires_on: null, created_at: `2026-12-0${n}`, ...over });
  it("toont alleen eigen en algemene berichten en bevestigt alleen die, per medewerker", async () => {
    db.tables["tk_employee_messages"] = [message(1), message(2, { employee_id: A }), message(3, { employee_id: A2, title: "ziek" }), message(4, { active: false }), message(5, { expires_on: "2020-01-01" }), message(6, { tenant_id: OTHER })];
    const own = (await requirePerson(me("a"))).db, colleague = (await requirePerson(me("a2"))).db;
    const unread = async (c: any, e: string) => (await messagesForEmployee(c, e)).unread.map((m) => m.id).sort();
    expect(await unread(own, A)).toEqual(["m1", "m2"]);
    expect(await acknowledgeMessagesOf(own, A, ["m2", "m3", "m5", "m6"])).toEqual({ acknowledged: 1 });
    expect(await unread(own, A)).toEqual(["m1"]);
    expect((await messagesForEmployee(own, A)).history.map((m) => m.id)).toEqual(["m2"]);
    expect(await unread(colleague, A2)).toEqual(["m1", "m3"]);
  });
});

describe("dossier", () => {
  it("geeft alleen het eigen dossier: gegevens, contracten waar recht op is en bewaarde berekeningen", async () => {
    db.tables["tk_employment_contracts"] = [contract(1, A, HOME), contract(2, A, HOME, { status: "draft" }), contract(3, A, HOME, { status: "signed" }), contract(4, A, HOME, { status: "signed", employee_signed_at: "x" }), contract(5, A, HOME, { status: "signed" }), contract(6, A2, HOME), contract(7, B, OTHER)];
    db.tables["tk_employee_contract_shares"] = [{ contract_id: id(105), tenant_id: HOME }];
    const run = (employee_id: string, tenant_id: string, period_month: string, gross: number) => ({ employee_id, tenant_id, period_month, gross, rsz_employee: 130.7, bv: 10, net: 859.3, worked_minutes: 2460, paid_at: null, snapshot: { breakdown: { payable: 759.3, advances: 100 }, bankedOvertimeMinutes: 60, settings: { employer_rsz_pct: 25 } } });
    db.tables["tk_payroll_runs"] = [run(A, HOME, "2026-12-01", 1000), run(A2, HOME, "2026-12-01", 2222), run(B, OTHER, "2026-12-01", 3333)];
    const mine = await loadMyDossier(me("a"));
    if (mine.kind !== "employee") throw new Error(mine.kind);
    expect(mine.contracts.map((c) => c.body)).toEqual(["tekst 5", "tekst 4", "tekst 1"]);
    expect(mine.calculations).toEqual({ disclaimer: "Enkel ter informatie.", rows: [{ month: "2026-12", paid: false, workedMinutes: 2460, gross: 1000, rsz: 130.7, tax: 10, net: 859.3, payable: 759.3, advances: 100, savedMinutes: 60 }] });
    expect(mine.profile?.jobTitle).toBe(`functie ${A}`);
    expect(JSON.stringify(mine)).not.toMatch(/intern|employer_rsz|2222|3333/);
    expect((await loadMyDossier(me("c"))).kind).toBe("contractor");
    for (const user of ["ploeg", "weg"]) expect((await loadMyDossier(me(user)).catch(() => ({ kind: "none" }))).kind).toBe("none");
  });

  const png = `data:image/png;base64,iVBORw0KGgo${"A".repeat(400)}`;
  const sign = (over = {}) => signContractSchema.parse({ id: id(101), version: "v1", agreed: true, fullName: "Test Een", signatureImage: png, ...over });
  it("tekent alleen het eigen openstaande contract, in de gelezen versie en één keer", async () => {
    db.tables["tk_employment_contracts"] = [contract(1, A, HOME), contract(6, A2, HOME), contract(7, B, OTHER)];
    const staff = await requireStaff(me("a"));
    for (const other of [106, 107]) await expect(signOwnContract(staff, sign({ id: id(other) }))).rejects.toThrow("gewijzigd of al ondertekend");
    await expect(signOwnContract(staff, sign({ version: "v0" }))).rejects.toThrow("gewijzigd");
    expect(db.tables["tk_employment_contracts"].every((c: any) => c.status === "awaiting_signature")).toBe(true);
    await signOwnContract(staff, sign());
    expect(db.tables["tk_employment_contracts"][0]).toMatchObject({ status: "signed", employee_signed_name: "Test Een", employee_signature_image: png, employee_signed_device: "Mijn werk", body: "tekst 1" });
    await expect(signOwnContract(staff, sign({ fullName: "Iemand Anders" }))).rejects.toThrow("al ondertekend");
    await expect(requireStaff(me("c"))).rejects.toThrow("onderaanneming");
  });
  it("tekent nooit zonder akkoord, volledige naam en echte handtekening", () => {
    const ok = (over: object) => signContractSchema.safeParse({ id: id(1), version: "v1", agreed: true, fullName: "Test Een", signatureImage: png, ...over }).success;
    expect([ok({}), ok({ agreed: false }), ok({ fullName: " T " }), ok({ signatureImage: "" }), ok({ signatureImage: `data:image/png;base64,${"A".repeat(400)}` }), ok({ signatureImage: "data:text/html;base64,".padEnd(400, "A") })]).toEqual([true, false, false, false, false, false]);
  });
  it("bewaart een eigen document privé en deelt het alleen met de eigenaar; opnieuw versturen maakt niets dubbel", async () => {
    const input = (over = {}) => ownDocumentSchema.parse({ id: id(500), documentType: "drivers_license", title: "Rijbewijs B", fileName: "../../x.pdf", expiresOn: "2030-01-01", contentBase64: Buffer.from("%PDF-1.4\n%%EOF").toString("base64"), ...over });
    const staff = await requireStaff(me("a"));
    expect((await storeOwnDocument(staff.db, A, "a", input())).stored).toBe(true);
    expect((await storeOwnDocument(staff.db, A, "a", input())).stored).toBe(false);
    expect([...stored.keys()]).toEqual([expect.stringMatching(new RegExp(`^${A}/eigen/[0-9a-f-]{36}\\.pdf$`))]);
    expect(db.tables["tk_employee_documents"]).toMatchObject([{ employee_id: A, title: "Rijbewijs B", document_type: "drivers_license", expires_on: "2030-01-01", mime_type: "application/pdf" }]);
    expect(db.tables["tk_employee_document_shares"]).toMatchObject([{ document_id: id(500), shared_by: "a" }]);
    const colleague = await requireStaff(me("a2"));
    await expect(storeOwnDocument(colleague.db, A2, "a2", input())).rejects.toThrow("mislukt");
    await expect(storeOwnDocument(staff.db, A, "a", input({ id: id(501), contentBase64: Buffer.from("MZ programma").toString("base64") }))).rejects.toThrow("Alleen een foto");
    expect(() => input({ documentType: "contract" })).toThrow(); expect(() => input({ documentType: "sick_note" })).toThrow();
    expect(stored.size).toBe(1);
  });
});

it("telt voor een ziekteperiode van vrijdag tot maandag alleen de geplande werkdagen, zonder feestdag en zonder te gokken", async () => {
  const planned = await plannedWork(db, [A]);
  expect(planned(A, "2027-01-08", "2027-01-11")).toEqual(["2027-01-08", "2027-01-11"]);
  db.tables["tk_payroll_profiles"] = [{ employee_id: A, tenant_id: HOME, holiday_parameters: [] }];
  db.tables["tk_employee_hours_history"] = [{ id: "h", employee_id: A, tenant_id: HOME, weekly_hours: 40, daily_schedule: null, effective_from: "2027-01-11", created_at: "1" }];
  expect((await plannedWork(db, [A]))(A, "2027-01-08", "2027-01-11")).toBeNull();
  expect(planned(A2, "2027-01-08", "2027-01-11")).toBeNull();
});
