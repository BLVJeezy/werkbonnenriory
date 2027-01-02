import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PortalDb } from "@/test/employee-portal-db";
import { createRoleGrantDb, ids, pids } from "@/test/role-grants-db";
import { requestedOn } from "./requested-on";

let p: PortalDb;
let today: string;
beforeAll(async () => {
  p = await createRoleGrantDb();
  today = (await p.server<{ d: string }>("SELECT ((now() AT TIME ZONE 'Europe/Brussels')::date)::text AS d"))[0]!.d;
}, 60_000);
afterAll(async () => {
  await p.close();
});
beforeEach(async () => {
  await p.server("DELETE FROM public.tk_employee_role_grants");
  await p.server(`UPDATE public.tk_employees SET active = (id <> '${ids.empInactive}')`);
  await p.server("DELETE FROM public.tk_employee_role_grants");
  // Vaste uitgangspositie voor de taken, met een dag binnen het getoonde venster.
  await p.server(`UPDATE public.work_orders SET scheduled_date = '${today}'::date + 3, scheduled_from = NULL, scheduled_until = NULL WHERE id IN ('${ids.woCrew1}', '${ids.woCrew2}', '${pids.woInvited}', '${pids.woExternal}', '${pids.woNotNeeded}')`);
  await p.server(`UPDATE public.work_orders SET technician_id = '${ids.crew1}', status = 'toegewezen' WHERE id = '${ids.woCrew1}'`);
  await p.server(`UPDATE public.work_orders SET technician_id = NULL, status = 'nieuw', scheduled_date = NULL WHERE id = '${pids.woNew}'`);
});

const day = (offset: number) => `('${today}'::date + ${offset})`;
const grant = (employee: string, from = 0, to = 0, role = "planning", as: string = ids.admin) =>
  p.as<{ id: string }>(as, `SELECT public.tk_grant_employee_role('${employee}', '${role}', ${day(from)}, ${day(to)}) AS id`).then((r) => r[0]!.id);
const tasks = (user: string) => p.as<Record<string, unknown>>(user, `SELECT * FROM public.tk_planning_tasks(${day(-5)}, ${day(40)})`);
const move = (user: string, id: string, patch: Record<string, unknown>) =>
  p.as(user, `SELECT public.tk_planning_move('${id}', '${JSON.stringify(patch)}'::jsonb)`);
const row = async (id: string) => (await p.server<Record<string, unknown>>(`SELECT * FROM public.work_orders WHERE id = '${id}'`))[0]!;
const statusAt = async (starts: string, ends: string, at: string, revoked = "NULL") =>
  (await p.server<{ s: string }>(`SELECT public.tk_grant_status('${starts}', '${ends}', ${revoked}, '${at}'::timestamptz) AS s`))[0]!.s;
const plus = (n: number) => {
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

describe("Tijdelijke rollen — standaard geen toegang", () => {
  it("geeft niemand rechtstreekse toegang tot toekenningen, historiek of verplaatsingen", async () => {
    await grant(pids.empPlanner);
    for (const user of [pids.userPlanner, ids.userA, ids.admin, ids.userMarketingOnly]) {
      for (const table of ["tk_employee_role_grants", "tk_employee_role_events", "tk_planning_moves"]) {
        await expect(p.as(user, `SELECT * FROM public.${table}`)).rejects.toThrow(/permission denied/);
        await expect(p.as(user, `DELETE FROM public.${table}`)).rejects.toThrow(/permission denied/);
      }
      await expect(p.as(user, `INSERT INTO public.tk_employee_role_grants (employee_id, role, starts_on, ends_on, granted_by) VALUES ('${pids.empPlanner}', 'planning', ${day(0)}, ${day(9)}, '${user}')`)).rejects.toThrow(/permission denied/);
    }
  });

  it("weigert niet-ingelogde bezoekers op elke functie", async () => {
    for (const call of ["tk_my_entitlements()", "tk_planning_crews()", `tk_planning_tasks(${day(0)}, ${day(1)})`, `tk_planning_move('${ids.woCrew1}', '{}'::jsonb)`,
      `tk_grant_employee_role('${pids.empPlanner}', 'planning', ${day(0)}, ${day(1)})`, `tk_revoke_employee_role('${ids.woCrew1}')`,
      "tk_list_employee_role_grants(NULL)", `tk_list_employee_role_events('${pids.empPlanner}')`, `tk_list_planning_moves('${pids.empPlanner}')`]) {
      await expect(p.anon(`SELECT * FROM public.${call}`)).rejects.toThrow(/permission denied/);
    }
  });

  it("laat de interne beslisfuncties niet rechtstreeks aanroepen", async () => {
    await expect(p.as(pids.userPlanner, `SELECT public.tk_has_entitlement('${ids.admin}', 'planning')`)).rejects.toThrow(/permission denied/);
    await expect(p.as(pids.userPlanner, `SELECT public.tk_grant_status(${day(0)}, ${day(0)}, NULL, now())`)).rejects.toThrow(/permission denied/);
  });

  it("geeft een gewone medewerker, ploeglogin, marketinglogin en beheerder geen planningrol", async () => {
    for (const user of [ids.userA, ids.userB, ids.userCrew, ids.userMarketingOnly, ids.stranger, ids.admin, pids.userPlanner]) {
      expect(await p.as(user, "SELECT * FROM public.tk_my_entitlements()")).toHaveLength(0);
      await expect(tasks(user)).rejects.toThrow(/TKP_NOT_ALLOWED/);
      await expect(p.as(user, "SELECT * FROM public.tk_planning_crews()")).rejects.toThrow(/TKP_NOT_ALLOWED/);
      await expect(move(user, ids.woCrew1, { scheduled_date: plus(3) })).rejects.toThrow(/TKP_NOT_ALLOWED/);
    }
  });
});

describe("Toekennen en intrekken — alleen de beheerder", () => {
  it("weigert elke niet-beheerder, ook een planner die zichzelf of een ander wil verlengen", async () => {
    const id = await grant(pids.empPlanner);
    for (const user of [pids.userPlanner, ids.userA, ids.userCrew, ids.userMarketingOnly, ids.userMarketingEmployee, ids.stranger]) {
      await expect(grant(pids.empPlanner, 20, 30, "planning", user)).rejects.toThrow(/Alleen de beheerder/);
      await expect(grant(ids.empA, 0, 5, "planning", user)).rejects.toThrow(/Alleen de beheerder/);
      await expect(p.as(user, `SELECT public.tk_revoke_employee_role('${id}')`)).rejects.toThrow(/Alleen de beheerder/);
      await expect(p.as(user, "SELECT * FROM public.tk_list_employee_role_grants(NULL)")).rejects.toThrow(/Alleen de beheerder/);
      await expect(p.as(user, `SELECT * FROM public.tk_list_employee_role_events('${pids.empPlanner}')`)).rejects.toThrow(/Alleen de beheerder/);
      await expect(p.as(user, `SELECT * FROM public.tk_list_planning_moves('${pids.empPlanner}')`)).rejects.toThrow(/Alleen de beheerder/);
    }
    await expect(p.server(`SELECT public.tk_grant_employee_role('${pids.empPlanner}', 'planning', ${day(20)}, ${day(30)})`)).rejects.toThrow(/Alleen de beheerder/);
  });

  it("kent alleen bestaande rollen toe: geen beheerder, HR of vrije rolnaam", async () => {
    for (const role of ["admin", "hr", "marketing", "technician", "", "PLANNING"]) {
      await expect(grant(pids.empPlanner, 0, 5, role)).rejects.toThrow(/TKR_UNKNOWN_ROLE/);
    }
    await expect(p.server(`INSERT INTO public.tk_employee_role_grants (employee_id, role, starts_on, ends_on, granted_by) VALUES ('${pids.empPlanner}', 'admin', ${day(0)}, ${day(1)}, '${ids.admin}')`)).rejects.toThrow(/check constraint/);
  });

  it("maakt van een planner nooit een beheerder en geeft geen HR-toegang", async () => {
    const before = await p.server("SELECT user_id, role::text FROM public.user_roles ORDER BY 1, 2");
    await grant(pids.empPlanner);
    expect(await p.server("SELECT user_id, role::text FROM public.user_roles ORDER BY 1, 2")).toEqual(before);
    expect((await p.as<{ a: boolean }>(pids.userPlanner, `SELECT public.has_role('${pids.userPlanner}', 'admin') AS a`))[0]!.a).toBe(false);
    for (const table of ["tk_time_entries", "tk_employee_documents", "tk_employment_contracts", "tk_employee_document_shares", "tk_employee_contract_shares"]) {
      expect(Number((await p.as<{ n: string }>(pids.userPlanner, `SELECT count(*)::text AS n FROM public.${table}`))[0]!.n)).toBe(0);
    }
    await expect(p.as(pids.userPlanner, `INSERT INTO public.tk_employee_document_shares (document_id) VALUES ('${ids.docA2}')`)).rejects.toThrow(/row-level security/);
    await expect(p.as(pids.userPlanner, `SELECT public.tk_set_employee_marketing('${pids.empPlanner}', true)`)).rejects.toThrow(/Alleen de beheerder/);
    await expect(p.as(pids.userPlanner, `INSERT INTO public.user_roles (user_id, role) VALUES ('${pids.userPlanner}', 'admin')`)).rejects.toThrow(/permission denied/);
  });

  it("weigert een ongeldige, voorbije, te lange of overlappende periode", async () => {
    await expect(grant(pids.empPlanner, 5, 4)).rejects.toThrow(/TKR_INVALID_PERIOD/);
    await expect(grant(pids.empPlanner, -10, -1)).rejects.toThrow(/TKR_PERIOD_PAST/);
    await expect(grant(pids.empPlanner, 0, 400)).rejects.toThrow(/TKR_PERIOD_TOO_LONG/);
    await expect(p.as(ids.admin, `SELECT public.tk_grant_employee_role('${pids.empPlanner}', 'planning', NULL, ${day(1)})`)).rejects.toThrow(/TKR_INVALID_PERIOD/);
    await grant(pids.empPlanner, 2, 6);
    await expect(grant(pids.empPlanner, 6, 9)).rejects.toThrow(/TKR_OVERLAP/);
    await expect(grant(pids.empPlanner, 0, 2)).rejects.toThrow(/TKR_OVERLAP/);
    await grant(pids.empPlanner, 7, 9); // aansluitend mag
    await grant(pids.empPlanner, -3, 1); // al begonnen mag, zolang de einddag niet voorbij is
  });

  it("weigert een inactieve medewerker, een medewerker zonder login en een onbekende", async () => {
    await expect(grant(ids.empInactive)).rejects.toThrow(/TKR_NOT_ACTIVE/);
    await expect(grant("00000000-0000-4000-8000-00000000dead")).rejects.toThrow(/TKR_NOT_ACTIVE/);
    await p.server(`INSERT INTO public.tk_employees (id, name) VALUES ('00000000-0000-4000-8000-0000000001e9', 'Zonder login') ON CONFLICT DO NOTHING`);
    await expect(grant("00000000-0000-4000-8000-0000000001e9")).rejects.toThrow(/TKR_NO_LOGIN/);
  });

  it("toont gepland, actief, verlopen en ingetrokken en bewaart de historiek", async () => {
    const future = await grant(pids.empPlanner, 3, 9);
    const active = await grant(pids.empPlanner, 0, 2);
    await p.server(`INSERT INTO public.tk_employee_role_grants (employee_id, role, starts_on, ends_on, granted_by) VALUES ('${pids.empPlanner}', 'planning', ${day(-9)}, ${day(-1)}, '${ids.admin}')`);
    await p.as(ids.admin, `SELECT public.tk_revoke_employee_role('${future}')`);
    const list = await p.as<{ id: string; status: string; ends_on: string }>(ids.admin, `SELECT id, status FROM public.tk_list_employee_role_grants('${pids.empPlanner}')`);
    expect(list.map((g) => g.status).sort()).toEqual(["active", "expired", "revoked"]);
    expect(list.find((g) => g.id === active)?.status).toBe("active");
    await expect(p.as(ids.admin, `SELECT public.tk_revoke_employee_role('${future}')`)).rejects.toThrow(/TKR_ALREADY_REVOKED/);
    const expired = (await p.as<{ id: string }>(ids.admin, `SELECT id FROM public.tk_list_employee_role_grants('${pids.empPlanner}') WHERE status = 'expired'`))[0]!.id;
    await expect(p.as(ids.admin, `SELECT public.tk_revoke_employee_role('${expired}')`)).rejects.toThrow(/TKR_ALREADY_EXPIRED/);
    const events = await p.as<{ action: string; grant_id: string; by_admin: boolean }>(ids.admin, `SELECT action, grant_id, by_admin FROM public.tk_list_employee_role_events('${pids.empPlanner}')`);
    expect(events.filter((e) => e.grant_id === future).map((e) => e.action).sort()).toEqual(["granted", "revoked"]);
    expect(events.every((e) => e.by_admin)).toBe(true);
    expect(await p.as(ids.admin, `SELECT * FROM public.tk_list_employee_role_grants('${ids.empA}')`)).toHaveLength(0);
  });

  it("houdt de historiek onveranderlijk, ook voor servertaken", async () => {
    await grant(pids.empPlanner);
    await expect(p.server("UPDATE public.tk_employee_role_events SET action = 'revoked'")).rejects.toThrow(/Historiek/);
    await expect(p.server("DELETE FROM public.tk_employee_role_events")).rejects.toThrow(/Historiek/);
  });
});

describe("Tijdsgrenzen in Brusselse tijd", () => {
  it("is nog niet geldig vóór de begindag en geldig vanaf middernacht in Brussel", async () => {
    expect(await statusAt("2026-07-20", "2026-08-03", "2026-07-19T21:59:59Z")).toBe("scheduled");
    expect(await statusAt("2026-07-20", "2026-08-03", "2026-07-19T22:00:00Z")).toBe("active");
  });

  it("telt de einddag volledig mee, tot middernacht in Brussel (zomertijd)", async () => {
    expect(await statusAt("2026-07-20", "2026-08-03", "2026-08-03T21:59:59Z")).toBe("active");
    expect(await statusAt("2026-07-20", "2026-08-03", "2026-08-03T22:00:00Z")).toBe("expired");
  });

  it("volgt de overgang naar wintertijd: de einddag duurt dan 25 uur", async () => {
    expect(await statusAt("2026-10-20", "2026-10-25", "2026-10-25T00:30:00Z")).toBe("active"); // 02:30 zomertijd
    expect(await statusAt("2026-10-20", "2026-10-25", "2026-10-25T01:30:00Z")).toBe("active"); // 02:30 wintertijd
    expect(await statusAt("2026-10-20", "2026-10-25", "2026-10-25T22:59:59Z")).toBe("active");
    expect(await statusAt("2026-10-20", "2026-10-25", "2026-10-25T23:00:00Z")).toBe("expired");
    expect(await statusAt("2026-10-25", "2026-10-30", "2026-10-24T21:59:59Z")).toBe("scheduled");
    expect(await statusAt("2026-10-25", "2026-10-30", "2026-10-24T22:00:00Z")).toBe("active");
  });

  it("volgt de overgang naar zomertijd: de einddag duurt dan 23 uur", async () => {
    expect(await statusAt("2026-03-20", "2026-03-29", "2026-03-29T21:59:59Z")).toBe("active");
    expect(await statusAt("2026-03-20", "2026-03-29", "2026-03-29T22:00:00Z")).toBe("expired");
    expect(await statusAt("2026-03-29", "2026-04-02", "2026-03-28T22:59:59Z")).toBe("scheduled");
    expect(await statusAt("2026-03-29", "2026-04-02", "2026-03-28T23:00:00Z")).toBe("active");
  });

  it("blijft ingetrokken, ook midden in de periode", async () => {
    expect(await statusAt("2026-07-20", "2026-08-03", "2026-07-25T10:00:00Z", "'2026-07-24T08:00:00Z'::timestamptz")).toBe("revoked");
  });

  it("laat een toekomstige toekenning niets doen en een toekenning van één dag vandaag wel", async () => {
    await grant(pids.empPlanner, 1, 5);
    expect(await p.as(pids.userPlanner, "SELECT * FROM public.tk_my_entitlements()")).toHaveLength(0);
    await expect(tasks(pids.userPlanner)).rejects.toThrow(/TKP_NOT_ALLOWED/);
    await expect(move(pids.userPlanner, ids.woCrew1, { scheduled_date: plus(3) })).rejects.toThrow(/TKP_NOT_ALLOWED/);
    await p.server("DELETE FROM public.tk_employee_role_grants");
    await grant(pids.empPlanner, 0, 0);
    expect(await p.as(pids.userPlanner, "SELECT role, ends_on::text FROM public.tk_my_entitlements()")).toEqual([{ role: "planning", ends_on: today }]);
    expect((await tasks(pids.userPlanner)).length).toBeGreaterThan(0);
  });

  it("stopt midden in een lopende sessie zodra de einddag voorbij is", async () => {
    await grant(pids.empPlanner, 0, 3);
    await move(pids.userPlanner, ids.woCrew1, { scheduled_date: plus(2) });
    // De tijd schuift op: dezelfde toekenning is nu gisteren geëindigd.
    await p.server(`UPDATE public.tk_employee_role_grants SET starts_on = ${day(-4)}, ends_on = ${day(-1)}`);
    await expect(move(pids.userPlanner, ids.woCrew1, { scheduled_date: plus(4) })).rejects.toThrow(/TKP_NOT_ALLOWED/);
    await expect(tasks(pids.userPlanner)).rejects.toThrow(/TKP_NOT_ALLOWED/);
    expect(await p.as(pids.userPlanner, "SELECT * FROM public.tk_my_entitlements()")).toHaveLength(0);
    expect(String((await row(ids.woCrew1))["scheduled_date"])).not.toContain(plus(4));
  });

  it("stopt meteen na intrekken en komt niet terug", async () => {
    const id = await grant(pids.empPlanner, 0, 9);
    expect((await tasks(pids.userPlanner)).length).toBeGreaterThan(0);
    await p.as(ids.admin, `SELECT public.tk_revoke_employee_role('${id}')`);
    await expect(tasks(pids.userPlanner)).rejects.toThrow(/TKP_NOT_ALLOWED/);
    await expect(move(pids.userPlanner, ids.woCrew1, { technician_id: ids.crew2 })).rejects.toThrow(/TKP_NOT_ALLOWED/);
  });

  it("vervalt definitief wanneer de medewerker inactief wordt", async () => {
    const id = await grant(pids.empPlanner, 0, 9);
    await p.server(`UPDATE public.tk_employees SET active = false WHERE id = '${pids.empPlanner}'`);
    await expect(tasks(pids.userPlanner)).rejects.toThrow(/TKP_NOT_ALLOWED/);
    await p.server(`UPDATE public.tk_employees SET active = true WHERE id = '${pids.empPlanner}'`);
    await expect(tasks(pids.userPlanner)).rejects.toThrow(/TKP_NOT_ALLOWED/);
    const list = await p.as<{ id: string; status: string }>(ids.admin, `SELECT id, status FROM public.tk_list_employee_role_grants('${pids.empPlanner}')`);
    expect(list.find((g) => g.id === id)?.status).toBe("revoked");
    const events = await p.as<{ action: string; by_admin: boolean }>(ids.admin, `SELECT action, by_admin FROM public.tk_list_employee_role_events('${pids.empPlanner}') WHERE grant_id = '${id}'`);
    expect(events.map((e) => `${e.action}:${e.by_admin}`).sort()).toEqual(["auto_revoked:false", "granted:true"]);
  });
});

describe("Planning — alleen bestaande taken verplaatsen", () => {
  const planningKeys = ["scheduled_date", "scheduled_from", "scheduled_until", "technician_id", "sort_order", "status"];
  const rest = (r: Record<string, unknown>) => Object.fromEntries(Object.entries(r).filter(([k]) => !planningKeys.includes(k)));

  it("toont de planning zonder prijzen, betalingen of contactgegevens", async () => {
    await grant(pids.empPlanner);
    const list = await tasks(pids.userPlanner);
    expect(Object.keys(list[0]!).sort()).toEqual(["city", "created_at", "customer_name", "description", "first_customer", "house_number", "id", "lock_reason", "number", "postal_code", "received_at", "scheduled_date", "scheduled_from", "scheduled_until", "sort_order", "status", "street", "technician_id", "urgent"]);
    const byId = new Map(list.map((t) => [t["id"], t]));
    expect(byId.get(ids.woCrew1)).toMatchObject({ customer_name: "Klant één", street: "Teststraat", city: "Bilzen", lock_reason: null });
    expect(byId.get(pids.woNew)).toMatchObject({ lock_reason: null, technician_id: null });
    expect(byId.get(pids.woInvited)).toMatchObject({ lock_reason: "customer_appointment" });
    expect(byId.get(pids.woExternal)).toMatchObject({ lock_reason: "external_crew" });
    for (const hidden of [ids.woCrew1Signed, pids.woNotNeeded, pids.woQuote]) expect(byId.has(hidden)).toBe(false);
    expect((await p.as<{ id: string }>(pids.userPlanner, "SELECT id FROM public.tk_planning_crews()")).map((c) => c.id).sort()).toEqual([ids.crew1, ids.crew2, ids.crewAccount].sort());
    await expect(p.as(pids.userPlanner, `SELECT * FROM public.tk_planning_tasks(${day(0)}, ${day(90)})`)).rejects.toThrow(/TKP_INVALID_WINDOW/);
  });

  it("toont de aanvraagdatum los van de geplande dag en verandert ze niet bij verplaatsen", async () => {
    await p.server(`UPDATE public.work_orders SET created_at = '2026-12-10T09:00:00Z'`);
    await p.server(`UPDATE public.work_orders SET received_at = '2026-12-04T23:30:00Z', source_message_id = 'mail-1' WHERE id = '${ids.woCrew1}'`);
    await p.server(`UPDATE public.work_orders SET source_message_id = 'mail-2' WHERE id = '${ids.woCrew2}'`);
    await grant(pids.empPlanner);
    const labels = async () => new Map((await tasks(pids.userPlanner)).map((t) => [t["id"], requestedOn(JSON.parse(JSON.stringify(t)))]));
    const before = await labels();
    // 4 december 23:30 UTC is in België al 5 december; de aanmaakdatum van het inlezen telt niet.
    expect(before.get(ids.woCrew1)).toBe("Aangevraagd op 05/12/2026");
    expect(before.get(ids.woCrew2)).toBe("Aanvraagdatum onbekend");
    expect(before.get(pids.woNew)).toBe("Aangemaakt op 10/12/2026");
    await move(pids.userPlanner, ids.woCrew1, { scheduled_date: plus(6), technician_id: ids.crew2 });
    await move(pids.userPlanner, pids.woNew, { scheduled_date: plus(6), technician_id: ids.crew2 });
    expect(await labels()).toEqual(before);
  });

  it("toont en verplaatst nooit taken of ploegen van een ander bedrijf", async () => {
    await grant(pids.empPlanner);
    expect((await tasks(pids.userPlanner)).map((t) => t["id"])).not.toContain(pids.woOther);
    expect((await p.as<{ id: string }>(pids.userPlanner, "SELECT id FROM public.tk_planning_crews()")).map((c) => c.id)).not.toContain(pids.crewOther);
    await expect(move(pids.userPlanner, pids.woOther, { scheduled_date: plus(3) })).rejects.toThrow(/TKP_NOT_FOUND/);
    await expect(move(pids.userPlanner, ids.woCrew1, { technician_id: pids.crewOther })).rejects.toThrow(/TKP_INVALID_CREW/);
  });

  it("geeft geen bredere rechtstreekse leestoegang tot taken", async () => {
    await grant(pids.empPlanner);
    expect(await p.as(pids.userPlanner, "SELECT id FROM public.work_orders")).toHaveLength(0);
  });

  it("verplaatst dag, tijdsvak en ploeg en laat alle andere velden ongemoeid", async () => {
    await grant(pids.empPlanner);
    const before = await row(ids.woCrew1);
    await move(pids.userPlanner, ids.woCrew1, { scheduled_date: plus(5), scheduled_from: "08:00", scheduled_until: "12:00", technician_id: ids.crew2 });
    const after = await row(ids.woCrew1);
    expect(after["technician_id"]).toBe(ids.crew2);
    expect(after["scheduled_from"]).toBe("08:00:00");
    expect(after["scheduled_until"]).toBe("12:00:00");
    expect(after["status"]).toBe("toegewezen");
    expect(rest(after)).toEqual(rest(before));
    const moves = await p.as<{ work_order_id: string; customer_name: string; after: { technician_id: string } }>(ids.admin, `SELECT work_order_id, customer_name, after FROM public.tk_list_planning_moves('${pids.empPlanner}')`);
    expect(moves[0]).toMatchObject({ work_order_id: ids.woCrew1, customer_name: "Klant één", after: { technician_id: ids.crew2 } });
  });

  it("plant een nieuwe taak in en zet ze dan op toegewezen", async () => {
    await grant(pids.empPlanner);
    await move(pids.userPlanner, pids.woNew, { scheduled_date: plus(1), technician_id: ids.crew1 });
    expect(await row(pids.woNew)).toMatchObject({ status: "toegewezen", technician_id: ids.crew1 });
    await move(pids.userPlanner, pids.woNew, { scheduled_date: null });
    expect((await row(pids.woNew))["scheduled_date"]).toBeNull();
  });

  it("weigert elk ander veld, ook samen met een toegestaan veld", async () => {
    await grant(pids.empPlanner);
    const before = await row(ids.woCrew1);
    for (const field of ["customer_name", "description", "status", "sort_order", "paid_amount", "paid_at", "vat_rate", "not_needed", "not_needed_reason", "urgent", "number", "signature", "work_notes", "id", "email"]) {
      await expect(move(pids.userPlanner, ids.woCrew1, { scheduled_date: plus(2), [field]: "x" })).rejects.toThrow(/TKP_FIELD_NOT_ALLOWED/);
    }
    await expect(move(pids.userPlanner, ids.woCrew1, {})).rejects.toThrow(/TKP_FIELD_NOT_ALLOWED/);
    await expect(p.as(pids.userPlanner, `SELECT public.tk_planning_move('${ids.woCrew1}', '[]'::jsonb)`)).rejects.toThrow(/TKP_FIELD_NOT_ALLOWED/);
    await expect(p.as(pids.userPlanner, `SELECT public.tk_planning_move('${ids.woCrew1}', NULL)`)).rejects.toThrow(/TKP_FIELD_NOT_ALLOWED/);
    expect(await row(ids.woCrew1)).toEqual(before);
  });

  it("weigert een ongeldige dag, tijd of ploeg", async () => {
    await grant(pids.empPlanner);
    await expect(move(pids.userPlanner, ids.woCrew1, { scheduled_date: plus(-1) })).rejects.toThrow(/TKP_DATE_PAST/);
    await expect(move(pids.userPlanner, ids.woCrew1, { scheduled_from: "12:00", scheduled_until: "08:00" })).rejects.toThrow(/TKP_INVALID_TIME/);
    await expect(move(pids.userPlanner, ids.woCrew1, { technician_id: null })).rejects.toThrow(/TKP_INVALID_CREW/);
    await expect(move(pids.userPlanner, ids.woCrew1, { technician_id: pids.crewExternal })).rejects.toThrow(/TKP_INVALID_CREW/);
    await expect(move(pids.userPlanner, ids.woCrew1, { technician_id: "00000000-0000-4000-8000-00000000dead" })).rejects.toThrow(/TKP_INVALID_CREW/);
    await expect(move(pids.userPlanner, "00000000-0000-4000-8000-00000000dead", { scheduled_date: plus(2) })).rejects.toThrow(/TKP_NOT_FOUND/);
  });

  it("blijft af van afgewerkte, weggezette, offerte-, klantuitnodigings- en onderaannemerstaken", async () => {
    await grant(pids.empPlanner);
    for (const [id, reason] of [[ids.woCrew1Signed, "CLOSED"], [pids.woNotNeeded, "CLOSED"], [pids.woQuote, "CLOSED"], [pids.woInvited, "CUSTOMER_APPOINTMENT"], [pids.woExternal, "EXTERNAL_CREW"]] as const) {
      await expect(move(pids.userPlanner, id, { scheduled_date: plus(2) })).rejects.toThrow(new RegExp(`TKP_LOCKED_${reason}`));
    }
    expect(Number((await p.server<{ n: string }>("SELECT count(*)::text AS n FROM public.appointment_requests"))[0]!.n)).toBe(1);
  });

  it("laat een planner geen taken aanmaken of verwijderen en niets rechtstreeks in de tabel wijzigen", async () => {
    await grant(pids.empPlanner);
    await expect(p.as(pids.userPlanner, `INSERT INTO public.work_orders (customer_name) VALUES ('Zelf gemaakt')`)).rejects.toThrow(/row-level security|Alleen de beheerder/);
    await p.as(pids.userPlanner, `DELETE FROM public.work_orders WHERE id = '${ids.woCrew1}'`);
    await p.as(pids.userPlanner, `UPDATE public.work_orders SET scheduled_date = '2031-01-01', customer_name = 'x' WHERE id = '${ids.woCrew1}'`);
    expect(await row(ids.woCrew1)).toMatchObject({ customer_name: "Klant één" });
    expect(String((await row(ids.woCrew1))["scheduled_date"])).not.toContain("2031");
  });

  it("laat een planner met een eigen ploeg de planningsvelden niet buiten de planningsfunctie om wijzigen", async () => {
    await grant(ids.empA);
    await expect(p.as(ids.userA, `UPDATE public.work_orders SET scheduled_date = '2031-01-01' WHERE id = '${ids.woCrew1}'`)).rejects.toThrow(/alleen de uitvoering/);
    await expect(p.as(ids.userA, `UPDATE public.work_orders SET customer_name = 'x' WHERE id = '${ids.woCrew1}'`)).rejects.toThrow(/alleen de uitvoering/);
    // De eigen uitvoering blijft gewoon werken, ook tijdens de planningsperiode.
    await p.as(ids.userA, `UPDATE public.work_orders SET work_notes = 'uitgevoerd' WHERE id = '${ids.woCrew1}'`);
    expect((await row(ids.woCrew1))["work_notes"]).toBe("uitgevoerd");
    await p.server(`UPDATE public.work_orders SET work_notes = NULL WHERE id = '${ids.woCrew1}'`);
  });
});

describe("Samen met de andere rechten", () => {
  it("combineert marketing, planning en eigen gegevens op één login zonder extra's", async () => {
    await grant(ids.empMarketing);
    const user = ids.userMarketingEmployee;
    expect((await p.as<{ m: boolean; a: boolean }>(user, `SELECT public.has_role('${user}', 'marketing') AS m, public.has_role('${user}', 'admin') AS a`))[0]).toEqual({ m: true, a: false });
    expect((await p.as<{ w: { name: string } }>(user, "SELECT public.tk_my_work() AS w"))[0]!.w.name).toBe("Testpersoon Marketing");
    await p.as(user, "SELECT public.tk_my_clock('in')");
    await p.as(user, "SELECT public.tk_my_clock('out')");
    expect(await p.as(user, "SELECT * FROM public.tk_my_documents()")).toHaveLength(0);
    expect((await tasks(user)).length).toBeGreaterThan(0);
    await move(user, pids.woNew, { scheduled_date: plus(2), technician_id: ids.crew2 });
    await expect(grant(ids.empMarketing, 20, 30, "planning", user)).rejects.toThrow(/Alleen de beheerder/);
    expect(Number((await p.as<{ n: string }>(user, "SELECT count(*)::text AS n FROM public.tk_employee_documents"))[0]!.n)).toBe(0);
    // Planning intrekken laat marketing en de eigen gegevens ongemoeid.
    const id = (await p.as<{ id: string }>(ids.admin, `SELECT id FROM public.tk_list_employee_role_grants('${ids.empMarketing}')`))[0]!.id;
    await p.as(ids.admin, `SELECT public.tk_revoke_employee_role('${id}')`);
    await expect(tasks(user)).rejects.toThrow(/TKP_NOT_ALLOWED/);
    expect((await p.as<{ m: boolean }>(user, `SELECT public.has_role('${user}', 'marketing') AS m`))[0]!.m).toBe(true);
    expect((await p.as<{ w: { name: string } }>(user, "SELECT public.tk_my_work() AS w"))[0]!.w.name).toBe("Testpersoon Marketing");
  });

  it("laat een gewone medewerker alleen de eigen ploegtaken uitvoeren", async () => {
    const own = await p.as<{ id: string; technician_id: string }>(ids.userA, "SELECT id, technician_id FROM public.work_orders");
    expect(own.map((r) => r.id)).toContain(ids.woCrew1);
    expect(own.every((r) => r.technician_id === ids.crew1)).toBe(true);
    await expect(p.as(ids.userA, `UPDATE public.work_orders SET scheduled_date = '2031-01-01' WHERE id = '${ids.woCrew1}'`)).rejects.toThrow(/alleen de uitvoering/);
    await expect(p.as(ids.userA, `UPDATE public.work_orders SET technician_id = '${ids.crew2}' WHERE id = '${ids.woCrew1}'`)).rejects.toThrow();
    await p.as(ids.userA, `UPDATE public.work_orders SET status = 'bezig' WHERE id = '${ids.woCrew1}'`);
    expect((await row(ids.woCrew1))["status"]).toBe("bezig");
    await p.server(`UPDATE public.work_orders SET status = 'toegewezen' WHERE id = '${ids.woCrew1}'`);
  });

  it("laat de gedeelde ploeglogin en de beheerder werken zoals voorheen", async () => {
    await p.as(ids.userCrew, `UPDATE public.work_orders SET scheduled_date = '2030-02-01', work_notes = 'ploeg' WHERE id = '${ids.woCrewAccount}'`);
    expect(await row(ids.woCrewAccount)).toMatchObject({ work_notes: "ploeg" });
    await p.as(ids.admin, `UPDATE public.work_orders SET scheduled_date = '2030-03-01', technician_id = '${ids.crew2}', customer_name = 'Beheerder wijzigt' WHERE id = '${ids.woCrewAccount}'`);
    expect(await row(ids.woCrewAccount)).toMatchObject({ technician_id: ids.crew2, customer_name: "Beheerder wijzigt" });
    const made = await p.as<{ id: string }>(ids.admin, `INSERT INTO public.work_orders (customer_name) VALUES ('Door beheerder') RETURNING id`);
    await p.as(ids.admin, `DELETE FROM public.work_orders WHERE id = '${made[0]!.id}'`);
    await expect(move(ids.admin, ids.woCrew1, { scheduled_date: plus(2) })).rejects.toThrow(/TKP_NOT_ALLOWED/);
  });
});
