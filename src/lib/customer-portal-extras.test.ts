import { describe, expect, it } from "vitest";
import {
  appointmentReminderText,
  brusselsDate,
  portalMaintenanceDue,
  processPortalAutomations,
} from "./customer-portal-extras.server";

function fakeDb(tables: Record<string, unknown[]>) {
  const q = (rows: unknown[]) => {
    const api: any = {
      select: () => api,
      in: () => api,
      eq: () => api,
      is: () => api,
      gte: () => api,
      lt: () => api,
      gt: () => api,
      ilike: () => api,
      limit: () => api,
      order: () => api,
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (res: (v: unknown) => void) => res({ data: rows, error: null }),
    };
    return api;
  };
  return { from: (t: string) => q(tables[t] ?? []) };
}

describe("klantportaal extras", () => {
  it("uses the Brussels calendar day", () => {
    expect(brusselsDate(new Date("2026-12-01T23:30:00Z"))).toBe("2026-12-02");
  });
  it("writes a reminder with the time window", () => {
    const t = appointmentReminderText({ scheduled_date: "2026-12-02", scheduled_from: "08:00:00", scheduled_until: "10:00:00" });
    expect(t).toContain("tussen 08:00 en 10:00");
    expect(t).toContain("klantportaal");
  });
  it("flags maintenance a year after the last rain tank cleaning", async () => {
    const db = fakeDb({ activities: [{ id: "a1", name: "Reiniging van regenput" }] });
    const due = await portalMaintenanceDue(
      db,
      [{ activity_id: "a1", status: "afgetekend", signed_at: "2025-12-10T10:00:00Z" }],
      new Date("2026-12-01T10:00:00Z"),
    );
    expect(due.map((d) => d.service)).toEqual(["regenput"]);
    const none = await portalMaintenanceDue(
      db,
      [{ activity_id: "a1", status: "afgetekend", signed_at: "2026-06-10T10:00:00Z" }],
      new Date("2026-12-01T10:00:00Z"),
    );
    expect(none).toEqual([]);
  });
  it("sends nothing while the switches are off", async () => {
    let sent = 0;
    const db = fakeDb({ settings: [{ id: 1, portal_automations: {} }] });
    const r = await processPortalAutomations(db, async () => {
      sent++;
      return true;
    }, new Date("2026-12-01T17:30:00Z"));
    expect(sent).toBe(0);
    expect(r.reminders + r.reviews + r.maintenance).toBe(0);
  });
});
