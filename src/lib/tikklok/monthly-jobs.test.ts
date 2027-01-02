/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getDocumentProxy } from "unpdf";
import { fakeDb } from "@/test/tikklok-fake-db";

// Nooit een echte mailbox: alleen wat er verstuurd zóu worden, wordt onderschept.
vi.mock("./mailbox.server", () => ({ verifiedTikklokMailbox: async () => ({ headers: {}, gateway: "https://mail.invalid" }) }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: new Proxy({}, { get: (_t, key) => (db as any)[key] }) }));
import { processMonthlyTimesheets } from "./monthly-jobs.server";
import { buildTimesheetPdf } from "./monthly-reports.server";

let db: ReturnType<typeof fakeDb>;
const sent: any[] = [];
const EIGHT = { mon: 8, tue: 8, wed: 8, thu: 8, fri: 8, sat: 0, sun: 0 };
const person = (id: string, name: string, over = {}) => ({
  employee: { id, name, active: true },
  profile: { id, employee_id: id, email: `${id}@example.com`, monthly_report_enabled: true, split_special_hours: false, is_contractor: false, weekly_hours: 40, daily_schedule: EIGHT, employment_start_date: "2026-01-01", overtime_calculation_mode: "weekly", employment_status: "active", ...over },
});
const people = [person("werknemer", "Test Een"), person("aannemer", "Test Aannemer", { is_contractor: true, weekly_hours: null, daily_schedule: null }), person("uit", "Geen Mail", { monthly_report_enabled: false }), person("klaar", "Al Verstuurd")];
const entry = (id: string, employee_id: string, clock_in: string, clock_out: string) => ({ id, employee_id, clock_in, clock_out });
const text = async (content: string | Uint8Array) => {
  const pdf = await getDocumentProxy(typeof content === "string" ? new Uint8Array(Buffer.from(content, "base64")) : content);
  const pages = [];
  for (let p = 1; p <= pdf.numPages; p++) pages.push((await (await pdf.getPage(p)).getTextContent()).items.map((i) => ("str" in i ? i.str : "")).join(" "));
  return pages;
};
beforeEach(() => {
  sent.length = 0;
  vi.useFakeTimers({ now: new Date("2027-03-01T05:00:00Z"), toFake: ["Date"] });
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { body: string }) => { sent.push(JSON.parse(init.body)); return new Response(null, { status: 202 }); }));
  db = fakeDb({
    tk_employees: people.map((p) => p.employee), tk_employee_profiles: people.map((p) => p.profile),
    tk_monthly_report_jobs: [{ id: "j", employee_id: "klaar", report_month: "2027-02-01", status: "sent", attempts: 1 }],
    tk_time_entries: [
      entry("1", "werknemer", "2027-02-02T07:00:00Z", "2027-02-02T15:00:00Z"), entry("2", "werknemer", "2027-02-02T14:00:00Z", "2027-02-02T16:00:00Z"),
      // 23:55 op 31 januari tot 00:20 op 1 februari: 20 minuten in deze maand.
      entry("3", "werknemer", "2027-01-31T22:55:00Z", "2027-01-31T23:20:00Z"),
      entry("4", "aannemer", "2027-02-03T07:00:00Z", "2027-02-03T15:00:00Z"),
    ],
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("stuurt het maandrooster met dezelfde cijfers naar dezelfde ontvangers, één keer per maand", async () => {
  expect(await (await processMonthlyTimesheets()).json()).toMatchObject({ success: true, sent: 2, failed: 0 });
  expect(sent.map((m) => m.message.toRecipients[0].emailAddress.address)).toEqual(["werknemer@example.com", "aannemer@example.com"]);
  const pages = await text(sent[0].message.attachments[0].contentBytes);
  const all = pages.join(" ");
  // 8 uur + 1 uur extra + 20 minuten na middernacht; het dubbele uur telt niet mee.
  expect(all).toContain("Uittreksel februari 2027");
  expect(all).toContain("9,33 u · 9u20");
  expect(all).toContain("Totaal gewerkte uren: 9u 20m");
  expect(all).toContain("NA TE KIJKEN: 02/02/2027 - Overlapping");
  // De onderaannemer krijgt zijn rooster, met daarachter exact de bestaande urenstaat.
  const plain = await buildTimesheetPdf({ employeeName: "Test Aannemer", reportMonth: new Date("2027-02-01T00:00:00Z"), entries: [db.tables["tk_time_entries"]!.at(-1) as any] });
  const [grid, ...rest] = await text(sent[1].message.attachments[0].contentBytes);
  expect(rest).toEqual(await text(plain.bytes));
  expect(grid).toContain("8u00 · 8,00 u");
  expect(grid).toContain("vanaf 2 januari 2027");
  expect(grid).not.toMatch(/te werken|overuren|te weinig|gedekt/i);
  // Nooit iets anders dan het verzendlogboek geschreven, en een tweede keer verstuurt niets.
  expect(new Set(db.writes.map((w) => w.table))).toEqual(new Set(["tk_monthly_report_jobs"]));
  expect(await (await processMonthlyTimesheets()).json()).toMatchObject({ sent: 0 });
  expect(sent).toHaveLength(2);
});
it("verstuurt alleen op de eerste dag van de maand", async () => {
  vi.setSystemTime(new Date("2027-03-02T05:00:00Z"));
  expect(await (await processMonthlyTimesheets()).json()).toMatchObject({ skipped: true });
  expect(sent).toEqual([]);
});
