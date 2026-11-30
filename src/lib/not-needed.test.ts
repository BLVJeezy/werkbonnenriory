import { describe, expect, it } from "vitest";
import { markNotNeededPatch, normalizeNotNeededReason, notNeededListRows, restoreNotNeededPatch, NO_REASON_LABEL } from "./not-needed";
import { taskListRows } from "./task-list";

const row = (o: Partial<Parameters<typeof notNeededListRows>[0][number]> & { id: string }) => ({
  number: null, customer_name: "Klant", scheduled_date: null, not_needed: true, not_needed_reason: null, not_needed_at: null, ...o,
});

describe("niet meer nodig: reden", () => {
  it("weigert lege invoer en enkel witruimte", () => {
    for (const raw of ["", "   ", "\n\t ", "\u00a0", null, undefined]) {
      expect(normalizeNotNeededReason(raw)).toBeNull();
      expect(() => markNotNeededPatch(raw)).toThrow("Geef een reden op");
    }
  });
  it("bewaart de getrimde reden samen met de markering in één wijziging", () => {
    expect(markNotNeededPatch("  Klant heeft afgebeld \n")).toEqual({ not_needed: true, not_needed_reason: "Klant heeft afgebeld" });
  });
  it("herstellen wijzigt alleen de markering, niet de planning of ploeg", () => {
    expect(restoreNotNeededPatch()).toEqual({ not_needed: false });
  });
});

describe("niet meer nodig: aparte lijst", () => {
  it("toont oude markeringen zonder reden als 'Geen reden vastgelegd' en verzint geen datum", () => {
    const [old] = notNeededListRows([row({ id: "oud", scheduled_date: "2026-10-01" })]);
    expect(old?.reasonLabel).toBe(NO_REASON_LABEL);
    expect(old?.hasReason).toBe(false);
    expect(old?.not_needed_at).toBeNull();
    expect(old?.scheduled_date).toBe("2026-10-01");
  });
  it("toont alleen weggezette taken, nieuwste eerst, oude zonder datum onderaan", () => {
    const rows = notNeededListRows([
      row({ id: "oud" }),
      row({ id: "actief", not_needed: false }),
      row({ id: "a", not_needed_reason: "Dubbel", not_needed_at: "2026-11-01T10:00:00Z" }),
      row({ id: "b", not_needed_reason: "Opgelost", not_needed_at: "2026-11-20T10:00:00Z" }),
    ]);
    expect(rows.map((r) => r.id)).toEqual(["b", "a", "oud"]);
    expect(rows[0]?.reasonLabel).toBe("Opgelost");
  });
  it("weggezette taken blijven uit de gewone takenlijst en komen na herstellen terug", () => {
    const task = { id: "t", status: "toegewezen", ...markNotNeededPatch("Niet meer nodig volgens klant") };
    expect(taskListRows([task])).toEqual([]);
    expect(taskListRows([{ ...task, ...restoreNotNeededPatch() }]).map((r) => r.id)).toEqual(["t"]);
  });
});

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

describe("niet meer nodig: reden blijft intern", () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
  it("alleen de kalender, de interne lijst en de helper gebruiken de reden; portaal, sms en mail niet", () => {
    const users = files("src").filter((f) => !f.includes("integrations/supabase/types") && !f.endsWith(".test.ts") && !f.endsWith(".test.tsx") && /not_needed_(reason|at|by)/.test(readFileSync(f, "utf8")));
    expect(users.sort()).toEqual(["src/lib/not-needed.ts", "src/routes/_authenticated/niet-meer-nodig.tsx"]);
  });
  it("het klantportaal blijft weggezette taken uitsluiten", () => {
    const portal = readFileSync("src/lib/customer-portal.server.ts", "utf8");
    expect(portal.match(/!w\.not_needed/g)?.length).toBe(3);
  });
});
