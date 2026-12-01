import { describe, expect, it, vi } from "vitest";
import { employeePathAllowed, portalSections } from "./employee-portal";
import {
  ENTITLEMENT_ROLES,
  END_DAY_NOTE,
  brusselsDay,
  formatGrantPeriod,
  grantErrorMessage,
  grantInputSchema,
  grantPeriodProblem,
  grantStatusAt,
  isEntitlementRole,
  planningErrorMessage,
  planningMoveSchema,
  planningWindow,
  planningWindowSchema,
  ROLE_GRANTS_NOT_READY,
  PLANNING_NOT_ALLOWED,
} from "./role-grants";
import { asGrantClient, grantRole, listRoleGrants, loadPlanningBoard, movePlanningTask, revokeRole } from "./role-grants.server";

const EMP = "00000000-0000-4000-8000-0000000000e1";
const WO = "00000000-0000-4000-8000-0000000000f1";
const CREW = "00000000-0000-4000-8000-0000000000c1";

describe("rolcatalogus", () => {
  it("bevat alleen Planning: geen beheerder, HR of vrije rol", () => {
    expect(Object.keys(ENTITLEMENT_ROLES)).toEqual(["planning"]);
    for (const role of ["admin", "hr", "marketing", "technician", "toString", "__proto__", ""]) expect(isEntitlementRole(role)).toBe(false);
  });

  it("weigert in de invoer elke andere rol en elk extra veld", () => {
    const ok = { employeeId: EMP, role: "planning", startsOn: "2026-07-20", endsOn: "2026-08-03" };
    expect(grantInputSchema.safeParse(ok).success).toBe(true);
    expect(grantInputSchema.safeParse({ ...ok, role: "admin" }).success).toBe(false);
    expect(grantInputSchema.safeParse({ ...ok, isAdmin: true }).success).toBe(false);
    expect(grantInputSchema.safeParse({ ...ok, endsOn: "2026-07-19" }).success).toBe(false);
    expect(grantInputSchema.safeParse({ ...ok, endsOn: "2026-02-30" }).success).toBe(false);
    expect(grantInputSchema.safeParse({ ...ok, endsOn: "2028-01-01" }).success).toBe(false);
    expect(grantInputSchema.safeParse({ ...ok, employeeId: "x" }).success).toBe(false);
  });
});

describe("periode en status in Brusselse tijd", () => {
  const g = { starts_on: "2026-07-20", ends_on: "2026-08-03", revoked_at: null };

  it("bepaalt de dag in Brussel, niet op het toestel", () => {
    expect(brusselsDay(new Date("2026-08-03T21:59:59Z"))).toBe("2026-08-03");
    expect(brusselsDay(new Date("2026-08-03T22:00:00Z"))).toBe("2026-08-04");
    expect(brusselsDay(new Date("2026-12-31T22:59:59Z"))).toBe("2026-12-31");
    expect(brusselsDay(new Date("2026-12-31T23:00:00Z"))).toBe("2027-01-01");
  });

  it("is gepland vóór de begindag, actief tot en met de einddag en daarna verlopen", () => {
    expect(grantStatusAt(g, new Date("2026-07-19T21:59:59Z"))).toBe("scheduled");
    expect(grantStatusAt(g, new Date("2026-07-19T22:00:00Z"))).toBe("active");
    expect(grantStatusAt(g, new Date("2026-08-03T21:59:59Z"))).toBe("active");
    expect(grantStatusAt(g, new Date("2026-08-03T22:00:00Z"))).toBe("expired");
  });

  it("volgt zomer- en winteruur op de einddag", () => {
    const autumn = { starts_on: "2026-10-20", ends_on: "2026-10-25", revoked_at: null };
    expect(grantStatusAt(autumn, new Date("2026-10-25T22:59:59Z"))).toBe("active");
    expect(grantStatusAt(autumn, new Date("2026-10-25T23:00:00Z"))).toBe("expired");
    const spring = { starts_on: "2026-03-20", ends_on: "2026-03-29", revoked_at: null };
    expect(grantStatusAt(spring, new Date("2026-03-29T21:59:59Z"))).toBe("active");
    expect(grantStatusAt(spring, new Date("2026-03-29T22:00:00Z"))).toBe("expired");
  });

  it("blijft ingetrokken", () => {
    expect(grantStatusAt({ ...g, revoked_at: "2026-07-22T08:00:00Z" }, new Date("2026-07-25T10:00:00Z"))).toBe("revoked");
  });

  it("toont de einddag altijd als inbegrepen", () => {
    expect(formatGrantPeriod("2026-07-20", "2026-08-03")).toBe("van maandag 20 juli 2026 tot en met maandag 3 augustus 2026");
    expect(formatGrantPeriod("2026-07-20", "2026-07-20")).toBe("alleen op maandag 20 juli 2026");
    expect(END_DAY_NOTE).toMatch(/telt volledig mee/);
  });

  it("meldt een foute periode in het formulier", () => {
    expect(grantPeriodProblem("2026-07-20", "2026-08-03", "2026-07-01")).toBeNull();
    expect(grantPeriodProblem("2026-07-20", "2026-07-20", "2026-07-20")).toBeNull();
    expect(grantPeriodProblem("2026-07-20", "2026-07-19", "2026-07-01")).toMatch(/vóór de begindatum/);
    expect(grantPeriodProblem("2026-06-01", "2026-06-30", "2026-07-01")).toMatch(/verleden/);
    expect(grantPeriodProblem("2026-07-20", "", "2026-07-01")).toMatch(/Kies/);
    expect(grantPeriodProblem("2026-07-20", "2027-12-01", "2026-07-01")).toMatch(/één jaar/);
  });
});

describe("planning — toegestane velden", () => {
  it("laat alleen dag, tijdsvak en ploeg door", () => {
    const ok = { workOrderId: WO, patch: { scheduled_date: "2026-07-21", scheduled_from: "08:00", scheduled_until: "12:00", technician_id: CREW } };
    expect(planningMoveSchema.safeParse(ok).success).toBe(true);
    expect(planningMoveSchema.safeParse({ workOrderId: WO, patch: { scheduled_date: null } }).success).toBe(true);
    for (const extra of ["status", "customer_name", "paid_amount", "vat_rate", "not_needed", "sort_order", "description", "number", "signature"]) {
      expect(planningMoveSchema.safeParse({ workOrderId: WO, patch: { scheduled_date: "2026-07-21", [extra]: "x" } }).success).toBe(false);
    }
    expect(planningMoveSchema.safeParse({ workOrderId: WO, patch: {} }).success).toBe(false);
    expect(planningMoveSchema.safeParse({ workOrderId: WO, patch: { technician_id: null } }).success).toBe(false);
    expect(planningMoveSchema.safeParse({ workOrderId: WO, patch: { scheduled_from: "25:00" } }).success).toBe(false);
    expect(planningMoveSchema.safeParse({ ...ok, employeeId: EMP }).success).toBe(false);
  });

  it("begrenst het venster", () => {
    expect(planningWindow("2026-07-20")).toEqual({ from: "2026-07-20", to: "2026-08-02" });
    expect(planningWindowSchema.safeParse({ from: "2026-07-20", to: "2026-08-02" }).success).toBe(true);
    expect(planningWindowSchema.safeParse({ from: "2026-07-20", to: "2026-12-31" }).success).toBe(false);
    expect(planningWindowSchema.safeParse({ from: "2026-07-20", to: "2026-07-19" }).success).toBe(false);
  });
});

describe("menu", () => {
  const base = { role: "technician" as const, isEmployee: true, marketing: false, crewCount: 1 };

  it("toont Planning alleen aan een actieve medewerker met een nu geldige rol", () => {
    expect(portalSections(base).planning).toBe(false);
    expect(portalSections({ ...base, planning: true }).planning).toBe(true);
    expect(portalSections({ ...base, isEmployee: false, planning: true }).planning).toBe(false);
    expect(portalSections({ ...base, role: "marketing", planning: true }).planning).toBe(false);
    expect(portalSections({ role: "admin", isEmployee: false, marketing: false, crewCount: 0, planning: true }).planning).toBe(false);
  });

  it("combineert marketing, planning en eigen pagina's zonder beheerpagina's", () => {
    const all = portalSections({ ...base, crewCount: 0, marketing: true, planning: true });
    expect(all).toEqual({ personal: true, tasks: false, marketing: true, planning: true });
    for (const path of ["/planning", "/mijn-werk", "/mijn-uren", "/mijn-documenten", "/nieuwsbrieven"]) expect(employeePathAllowed(path, all, false)).toBe(true);
    for (const path of ["/kalender", "/facturen", "/medewerkers", "/tikklok-beheer", "/instellingen", "/dashboard-x"]) expect(employeePathAllowed(path, all, false)).toBe(false);
    expect(employeePathAllowed("/planning", portalSections(base), false)).toBe(false);
  });
});

describe("serverhulpen", () => {
  const client = (impl: (fn: string, args?: Record<string, unknown>) => { data: unknown; error: { message: string; code?: string } | null }) => {
    const rpc = vi.fn((fn: string, args?: Record<string, unknown>) => Promise.resolve(impl(fn, args)));
    return { rpc, client: asGrantClient({ rpc }) };
  };

  it("stuurt bij verplaatsen alleen het taak-ID en de toegestane velden door, nooit een medewerker of tijdstip", async () => {
    const c = client(() => ({ data: null, error: null }));
    await movePlanningTask(c.client, { workOrderId: WO, patch: { scheduled_date: "2026-07-21", technician_id: CREW } });
    expect(c.rpc).toHaveBeenCalledWith("tk_planning_move", { p_work_order_id: WO, p_patch: { scheduled_date: "2026-07-21", technician_id: CREW } });
  });

  it("vertaalt een weigering van de database", async () => {
    const denied = client(() => ({ data: null, error: { message: "TKP_NOT_ALLOWED", code: "42501" } }));
    await expect(movePlanningTask(denied.client, { workOrderId: WO, patch: { scheduled_date: null } })).rejects.toThrow(PLANNING_NOT_ALLOWED);
    await expect(loadPlanningBoard(denied.client, { from: "2026-07-20", to: "2026-08-02" })).rejects.toThrow(PLANNING_NOT_ALLOWED);
    expect(planningErrorMessage({ message: "TKP_LOCKED_CUSTOMER_APPOINTMENT" })).toMatch(/uitnodiging/);
    expect(planningErrorMessage({ message: "TKP_FIELD_NOT_ALLOWED" })).toMatch(/alleen dag, tijdsvak en ploeg/);
    expect(grantErrorMessage({ message: "TKR_OVERLAP" })).toMatch(/loopt of staat al/);
    expect(grantErrorMessage({ message: "Alleen de beheerder kan rollen toekennen" })).toMatch(/Alleen de beheerder/);
  });

  it("geeft toekennen en intrekken door aan de database, die de beheerder zelf controleert", async () => {
    const c = client((fn) => ({ data: fn === "tk_grant_employee_role" ? "grant-1" : null, error: null }));
    expect(await grantRole(c.client, { employeeId: EMP, role: "planning", startsOn: "2026-07-20", endsOn: "2026-08-03" })).toEqual({ ok: true, grantId: "grant-1" });
    expect(c.rpc).toHaveBeenCalledWith("tk_grant_employee_role", { p_employee_id: EMP, p_role: "planning", p_starts_on: "2026-07-20", p_ends_on: "2026-08-03" });
    await revokeRole(c.client, "grant-1");
    expect(c.rpc).toHaveBeenLastCalledWith("tk_revoke_employee_role", { p_grant_id: "grant-1" });
    const refused = client(() => ({ data: null, error: { message: "Alleen de beheerder kan rollen toekennen", code: "42501" } }));
    await expect(grantRole(refused.client, { employeeId: EMP, role: "planning", startsOn: "2026-07-20", endsOn: "2026-08-03" })).rejects.toThrow(/Alleen de beheerder/);
  });

  it("meldt eerlijk dat de database nog niet klaar is in plaats van rechten te veronderstellen", async () => {
    const missing = client(() => ({ data: null, error: { message: "Could not find the function public.tk_list_employee_role_grants", code: "PGRST202" } }));
    expect(await listRoleGrants(missing.client, null)).toEqual({ ready: false, grants: [] });
    await expect(loadPlanningBoard(missing.client, { from: "2026-07-20", to: "2026-08-02" })).rejects.toThrow(ROLE_GRANTS_NOT_READY);
  });

  it("negeert een onbekende rol uit de database", async () => {
    const c = client(() => ({ data: [{ id: "1", employee_id: EMP, role: "admin", status: "active" }, { id: "2", employee_id: EMP, role: "planning", status: "active" }], error: null }));
    expect((await listRoleGrants(c.client, EMP)).grants.map((g) => g.id)).toEqual(["2"]);
  });
});
