import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPortalDb, ids, type PortalDb } from "@/test/employee-portal-db";

let p: PortalDb;
beforeAll(async () => {
  p = await createPortalDb();
}, 60_000);
afterAll(async () => {
  await p.close();
});

const count = async (userId: string, table: string) =>
  Number((await p.as<{ n: string }>(userId, `SELECT count(*)::text AS n FROM ${table}`))[0]?.n);

describe("Medewerkersportaal — standaard geen toegang", () => {
  it("geeft een medewerker geen rechtstreekse leesrechten op uren, documenten, contracten of deelregels", async () => {
    for (const table of ["public.tk_time_entries", "public.tk_employee_documents", "public.tk_employment_contracts", "public.tk_employee_document_shares", "public.tk_employee_contract_shares"]) {
      expect(await count(ids.userA, table)).toBe(0);
    }
  });

  it("de eigen medewerkerkoppeling verleent geen PIN-leesrecht", async () => {
    await expect(p.as(ids.userA, "SELECT pin FROM public.tk_employees")).rejects.toThrow(/permission denied/);
  });

  it("laat een medewerker geen document met zichzelf delen", async () => {
    await expect(p.as(ids.userA, `INSERT INTO public.tk_employee_document_shares (document_id) VALUES ('${ids.docA2}')`)).rejects.toThrow(/row-level security/);
  });

  it("weigert niet-ingelogde bezoekers op elke portaalfunctie", async () => {
    for (const call of ["public.tk_my_work()", "public.tk_my_clock('in')", "public.tk_my_documents()", "public.tk_my_contracts()", `public.tk_my_document_file('${ids.docA1}')`, "public.tk_my_hours(now() - interval '1 day', now())", "public.tk_my_shared_object('x')"]) {
      await expect(p.anon(`SELECT * FROM ${call}`)).rejects.toThrow(/permission denied/);
    }
  });

  it("geeft een login zonder medewerker niets en laat die niet tikken", async () => {
    for (const user of [ids.stranger, ids.userCrew, ids.userMarketingOnly, ids.admin]) {
      expect((await p.as<{ w: unknown }>(user, "SELECT public.tk_my_work() AS w"))[0]?.w).toBeNull();
      expect(await p.as(user, "SELECT * FROM public.tk_my_documents()")).toHaveLength(0);
      expect(await p.as(user, "SELECT * FROM public.tk_my_contracts()")).toHaveLength(0);
      await expect(p.as(user, "SELECT public.tk_my_clock('in')")).rejects.toThrow("TK_NO_EMPLOYEE");
    }
  });

  it("laat een medewerker de interne tikfunctie met een gekozen medewerker-ID niet aanroepen", async () => {
    await expect(p.as(ids.userA, `SELECT public.tk_clock_employee('${ids.empB}', 'in')`)).rejects.toThrow(/permission denied/);
    await expect(p.as(ids.userA, "SELECT public.tk_my_employee_id()")).rejects.toThrow(/permission denied/);
  });
});

describe("Medewerkersportaal — in- en uittikken", () => {
  const open = async (emp: string) =>
    Number((await p.server<{ n: string }>(`SELECT count(*)::text AS n FROM public.tk_time_entries WHERE employee_id = '${emp}' AND clock_out IS NULL`))[0]?.n);

  it("tikt in met één open registratie, weigert een tweede en raakt niemand anders", async () => {
    const res = await p.as<{ r: { action: string; name: string } }>(ids.userA, "SELECT public.tk_my_clock('in') AS r");
    expect(res[0]?.r).toMatchObject({ action: "in", name: "Testpersoon A" });
    await expect(p.as(ids.userA, "SELECT public.tk_my_clock('in')")).rejects.toThrow("TK_ALREADY_IN");
    expect(await open(ids.empA)).toBe(1);
    expect(await open(ids.empB)).toBe(0);
    expect((await p.as<{ w: { open_clock_in: string | null } }>(ids.userA, "SELECT public.tk_my_work() AS w"))[0]?.w.open_clock_in).toBeTruthy();
    expect((await p.as<{ w: { open_clock_in: string | null } }>(ids.userB, "SELECT public.tk_my_work() AS w"))[0]?.w.open_clock_in).toBeNull();
  });

  it("start bij intikken één ploegtoewijzing voor de actieve ploeg en geen tweede", async () => {
    const rows = await p.server<{ technician_id: string }>(`SELECT technician_id FROM public.tk_employee_crew_assignments WHERE employee_id = '${ids.empA}' AND ended_at IS NULL`);
    expect(rows).toEqual([{ technician_id: ids.crew1 }]);
  });

  it("deelt dezelfde registratie met de PIN-tikklok: PIN kan niet dubbel intikken en tikt dezelfde regel uit", async () => {
    await expect(p.server(`SELECT public.tk_clock_employee('${ids.empA}', 'in')`)).rejects.toThrow("TK_ALREADY_IN");
    await p.server(`SELECT public.tk_clock_employee('${ids.empA}', 'out')`);
    expect(await open(ids.empA)).toBe(0);
    await expect(p.as(ids.userA, "SELECT public.tk_my_clock('out')")).rejects.toThrow("TK_NOT_IN");
    // Omgekeerd: ingetikt met PIN, uitgetikt met de persoonlijke login; de toewijzing wordt niet verdubbeld.
    await p.server(`SELECT public.tk_clock_employee('${ids.empA}', 'in')`);
    const out = await p.as<{ r: { action: string; clock_out: string } }>(ids.userA, "SELECT public.tk_my_clock('out') AS r");
    expect(out[0]?.r.action).toBe("out");
    expect(await open(ids.empA)).toBe(0);
    expect(Number((await p.server<{ n: string }>(`SELECT count(*)::text AS n FROM public.tk_employee_crew_assignments WHERE employee_id = '${ids.empA}'`))[0]?.n)).toBe(1);
    expect(Number((await p.server<{ n: string }>(`SELECT count(*)::text AS n FROM public.tk_time_entries WHERE employee_id = '${ids.empA}'`))[0]?.n)).toBe(2);
  });

  it("laat een medewerker zonder ploeg (bv. enkel marketing) tikken, zonder ploegtoewijzing", async () => {
    await p.as(ids.userMarketingEmployee, "SELECT public.tk_my_clock('in')");
    await p.as(ids.userMarketingEmployee, "SELECT public.tk_my_clock('out')");
    expect(Number((await p.server<{ n: string }>(`SELECT count(*)::text AS n FROM public.tk_employee_crew_assignments WHERE employee_id = '${ids.empMarketing}'`))[0]?.n)).toBe(0);
  });

  it("toont alleen de eigen uren", async () => {
    const mine = await p.as<{ id: string }>(ids.userA, "SELECT id FROM public.tk_my_hours(now() - interval '1 day', now() + interval '1 day')");
    expect(mine).toHaveLength(2);
    expect(await p.as(ids.userB, "SELECT id FROM public.tk_my_hours(now() - interval '1 day', now() + interval '1 day')")).toHaveLength(0);
  });

  it("weigert een inactieve medewerker, ook via de PIN-route", async () => {
    await expect(p.as(ids.userInactive, "SELECT public.tk_my_clock('in')")).rejects.toThrow("TK_NO_EMPLOYEE");
    await expect(p.server(`SELECT public.tk_clock_employee('${ids.empInactive}', 'in')`)).rejects.toThrow("TK_NOT_ACTIVE");
    expect((await p.as<{ w: unknown }>(ids.userInactive, "SELECT public.tk_my_work() AS w"))[0]?.w).toBeNull();
    await expect(p.as(ids.userA, "SELECT public.tk_my_clock('pauze')")).rejects.toThrow("TK_INVALID_ACTION");
  });
});

describe("Medewerkersportaal — documenten en contracten", () => {
  it("toont alleen eigen documenten die de beheerder deelde", async () => {
    expect((await p.as<{ id: string }>(ids.userA, "SELECT id FROM public.tk_my_documents()")).map((d) => d.id)).toEqual([ids.docA1]);
    expect((await p.as<{ id: string }>(ids.userB, "SELECT id FROM public.tk_my_documents()")).map((d) => d.id)).toEqual([ids.docB1]);
    expect(await p.as(ids.userMarketingEmployee, "SELECT id FROM public.tk_my_documents()")).toHaveLength(0);
  });

  it("geeft geen bestand vrij bij een verwisseld document-ID", async () => {
    expect(await p.as(ids.userA, `SELECT * FROM public.tk_my_document_file('${ids.docA1}')`)).toEqual([{ storage_path: `${ids.empA}/attest.pdf`, file_name: "attest.pdf" }]);
    expect(await p.as(ids.userA, `SELECT * FROM public.tk_my_document_file('${ids.docA2}')`)).toHaveLength(0); // eigen, niet gedeeld
    expect(await p.as(ids.userA, `SELECT * FROM public.tk_my_document_file('${ids.docB1}')`)).toHaveLength(0); // gedeeld, van iemand anders
    expect(await p.as(ids.userB, `SELECT * FROM public.tk_my_document_file('${ids.docA1}')`)).toHaveLength(0);
  });

  it("bewaakt de private opslag zelf: alleen het bestand van een eigen gedeeld document is leesbaar", async () => {
    expect(await p.as<{ bucket_id: string; name: string }>(ids.userA, "SELECT bucket_id, name FROM storage.objects ORDER BY name")).toEqual([{ bucket_id: "tikklok-documents", name: `${ids.empA}/attest.pdf` }]);
    expect(await p.as<{ name: string }>(ids.userB, "SELECT name FROM storage.objects")).toEqual([{ name: `${ids.empB}/attest.pdf` }]);
    for (const user of [ids.userInactive, ids.userCrew, ids.userMarketingOnly, ids.userMarketingEmployee, ids.stranger]) {
      expect(await count(user, "storage.objects")).toBe(0);
    }
    expect(await count(ids.admin, "storage.objects")).toBe(4);
    // Geen schrijfrechten voor de medewerker op de opslag.
    await expect(p.as(ids.userA, `INSERT INTO storage.objects (bucket_id, name) VALUES ('tikklok-documents', '${ids.empA}/nieuw.pdf')`)).rejects.toThrow(/row-level security/);
    expect(await p.as(ids.userA, "DELETE FROM storage.objects RETURNING id")).toHaveLength(0);
  });

  it("verbergt alles voor een inactieve medewerker, ook wat gedeeld was", async () => {
    expect(await p.as(ids.userInactive, "SELECT id FROM public.tk_my_documents()")).toHaveLength(0);
    expect(await p.as(ids.userInactive, `SELECT * FROM public.tk_my_document_file('${ids.docInactive}')`)).toHaveLength(0);
    expect(await p.as(ids.userInactive, "SELECT id FROM public.tk_my_contracts()")).toHaveLength(0);
  });

  it("laat de beheerder delen en weer intrekken; daarna is het document meteen weg", async () => {
    await p.as(ids.admin, `INSERT INTO public.tk_employee_document_shares (document_id, shared_by) VALUES ('${ids.docA2}', '${ids.admin}')`);
    expect(await p.as(ids.userA, "SELECT id FROM public.tk_my_documents()")).toHaveLength(2);
    await p.as(ids.admin, `DELETE FROM public.tk_employee_document_shares WHERE document_id = '${ids.docA2}'`);
    expect((await p.as<{ id: string }>(ids.userA, "SELECT id FROM public.tk_my_documents()")).map((d) => d.id)).toEqual([ids.docA1]);
    expect(await count(ids.userA, "storage.objects")).toBe(1);
    // De beheerder blijft alle documenten zien.
    expect(await count(ids.admin, "public.tk_employee_documents")).toBe(4);
  });

  it("contracten vragen expliciete toestemming; intrekken en vreemd ID blijven veilig", async () => {
    await p.as(ids.admin, `DELETE FROM public.tk_employee_contract_shares WHERE contract_id='${ids.contractA}'`);
    expect((await p.as<{ id: string }>(ids.userA, "SELECT id FROM public.tk_my_contracts()")).some(c=>c.id===ids.contractA)).toBe(false);
    expect(await p.as(ids.userB, `SELECT id FROM public.tk_my_contracts() WHERE id='${ids.contractA}'`)).toHaveLength(0);
    await expect(p.as(ids.userA, `INSERT INTO public.tk_employee_contract_shares(contract_id) VALUES('${ids.contractA}')`)).rejects.toThrow(/row-level security/);
    await p.as(ids.admin, `INSERT INTO public.tk_employee_contract_shares(contract_id) VALUES('${ids.contractA}')`);
  });

  it("toont alleen eigen contracten die ter ondertekening staan of getekend zijn, zonder loonveld", async () => {
    const rows = await p.as<Record<string, unknown>>(ids.userA, "SELECT * FROM public.tk_my_contracts()");
    expect(rows.map((r) => r["job_title"]).sort()).toEqual(["Getekend A", "Te tekenen A"]);
    expect(Object.keys(rows[0] ?? {})).not.toContain("wage_amount");
    expect((await p.as<{ job_title: string }>(ids.userB, "SELECT job_title FROM public.tk_my_contracts()")).map((r) => r.job_title)).toEqual(["Getekend B"]);
  });
});

describe("Medewerkersportaal — taken alleen uitvoeren", () => {
  it("laat een medewerker de uitvoering van een taak van zijn actieve ploeg bijwerken", async () => {
    const rows = await p.as<{ work_notes: string; status: string; number: number }>(ids.userA, `UPDATE public.work_orders SET work_notes = 'Leiding ontstopt', warranty = true, status = 'bezig' WHERE id = '${ids.woCrew1}' RETURNING work_notes, status, number`);
    expect(rows).toEqual([{ work_notes: "Leiding ontstopt", status: "bezig", number: null }]);
  });

  it("weigert administratieve velden: planning, omschrijving, klant, dringend en toewijzing", async () => {
    for (const set of ["scheduled_date = '2030-02-01'", "description = 'Iets anders'", "customer_name = 'Andere klant'", "urgent = true", "sort_order = 1", "not_needed = true", "number = 12", "distance_km = 99", "status = 'offerte'", `technician_id = '${ids.crew2}'`, "technician_id = NULL"]) {
      await expect(p.as(ids.userA, `UPDATE public.work_orders SET ${set} WHERE id = '${ids.woCrew1}'`)).rejects.toThrow(/alleen de uitvoering|row-level security|Ongeldige uitvoeringsstatus/);
    }
    // Ook niet verstopt tussen een toegelaten wijziging.
    await expect(p.as(ids.userA, `UPDATE public.work_orders SET work_notes = 'ok', scheduled_date = NULL WHERE id = '${ids.woCrew1}'`)).rejects.toThrow(/alleen de uitvoering/);
    const row = await p.server<{ scheduled_date: string; description: string; technician_id: string }>(`SELECT scheduled_date::text, description, technician_id FROM public.work_orders WHERE id = '${ids.woCrew1}'`);
    expect(row[0]).toEqual({ scheduled_date: "2030-01-10", description: "Ontstoppen", technician_id: ids.crew1 });
  });

  it("laat een medewerker geen taken aanmaken of verwijderen", async () => {
    await expect(p.as(ids.userA, `INSERT INTO public.work_orders (technician_id, customer_name) VALUES ('${ids.crew1}', 'Zelf gemaakt')`)).rejects.toThrow(/row-level security|Alleen de beheerder/);
    expect(await p.as(ids.userA, `DELETE FROM public.work_orders WHERE id = '${ids.woCrew1}' RETURNING id`)).toHaveLength(0);
    expect(Number((await p.server<{ n: string }>("SELECT count(*)::text AS n FROM public.work_orders"))[0]?.n)).toBe(4);
  });

  it("geeft geen zicht op of toegang tot taken van een andere ploeg", async () => {
    expect((await p.as<{ id: string }>(ids.userA, "SELECT id FROM public.work_orders")).map((r) => r.id)).toEqual([ids.woCrew1]);
    expect(await p.as(ids.userA, `UPDATE public.work_orders SET work_notes = 'x' WHERE id = '${ids.woCrew2}' RETURNING id`)).toHaveLength(0);
    expect((await p.as<{ id: string }>(ids.userB, "SELECT id FROM public.work_orders")).map((r) => r.id)).toEqual([ids.woCrew2]);
  });

  it("behoudt de beperking op afgetekende werkbonnen", async () => {
    expect(await p.as(ids.userA, `SELECT id FROM public.work_orders WHERE id = '${ids.woCrew1Signed}'`)).toHaveLength(0);
    expect(await p.as(ids.userA, `UPDATE public.work_orders SET work_notes = 'x' WHERE id = '${ids.woCrew1Signed}' RETURNING id`)).toHaveLength(0);
  });

  it("laat aftekenen toe, waarbij het werkbonnummer door de bestaande trigger wordt toegekend", async () => {
    // Deze ploeg mag afgetekende bonnen zien, zodat de bijgewerkte rij leesbaar blijft.
    await p.server(`UPDATE public.technicians SET show_signed = true WHERE id = '${ids.crew1}'`);
    const rows = await p.as<{ number: number; status: string }>(ids.userA, `UPDATE public.work_orders SET status = 'afgetekend', signature = 'data:image/png;base64,x', signed_name = 'Klant', signed_at = now() WHERE id = '${ids.woCrew1}' RETURNING number, status`);
    expect(rows).toEqual([{ number: 1001, status: "afgetekend" }]);
    // Eenmaal afgetekend kan de medewerker niets meer wijzigen.
    expect(await p.as(ids.userA, `UPDATE public.work_orders SET work_notes = 'later' WHERE id = '${ids.woCrew1}' RETURNING id`)).toHaveLength(0);
    await p.server(`UPDATE public.technicians SET show_signed = false WHERE id = '${ids.crew1}'`);
  });

  it("bewaakt de bestaande heropenings-RPC: alleen zichtbaar, eigen, onbetaald en niet gefactureerd", async () => {
    await expect(p.as(ids.userA, `SELECT public.tech_reopen_work_order('${ids.woCrew1}')`)).rejects.toThrow(/Afgetekende werkbon/);
    await p.server(`UPDATE public.technicians SET show_signed = true WHERE id = '${ids.crew1}'`);
    await p.as(ids.userA, `SELECT public.tech_reopen_work_order('${ids.woCrew1}')`);
    expect((await p.server<{ status: string }>(`SELECT status FROM public.work_orders WHERE id = '${ids.woCrew1}'`))[0]?.status).toBe("toegewezen");
    await p.as(ids.userA, `UPDATE public.work_orders SET status='afgetekend' WHERE id='${ids.woCrew1}'`);
    await p.server(`INSERT INTO public.invoices(work_order_id) VALUES ('${ids.woCrew1}')`);
    await expect(p.as(ids.userA, `SELECT public.tech_reopen_work_order('${ids.woCrew1}')`)).rejects.toThrow(/factuur/);
    await expect(p.as(ids.userB, `SELECT public.tech_reopen_work_order('${ids.woCrew1}')`)).rejects.toThrow(/Geen toegang/);
    await p.server(`DELETE FROM public.invoices WHERE work_order_id='${ids.woCrew1}'`);
    await p.server(`UPDATE public.work_orders SET paid_at=now() WHERE id='${ids.woCrew1}'`);
    await expect(p.as(ids.userA, `SELECT public.tech_reopen_work_order('${ids.woCrew1}')`)).rejects.toThrow(/Afgerekende/);
    await p.server(`UPDATE public.technicians SET show_signed = false WHERE id='${ids.crew1}'`);
  });

  it("weigert betaling wanneer de actieve ploeg niet mag afrekenen", async () => {
    await expect(p.as(ids.userB, `UPDATE public.work_orders SET paid_amount=80, paid_method='cash', paid_at=now(), status='afgetekend' WHERE id='${ids.woCrew2}'`)).rejects.toThrow(/mag niet afrekenen/);
  });

  it("bewijst actieve én goedgekeurde ploeg, inclusief de wissel-RPC", async () => {
    await expect(p.as(ids.userA, `SELECT public.tk_my_switch_crew('${ids.crew2}')`)).rejects.toThrow(/geen toegang/);
    await expect(p.as(ids.userInactive, `SELECT public.tk_my_switch_crew('${ids.crew1}')`)).rejects.toThrow(/Geen actieve medewerker/);
    await p.server(`INSERT INTO public.tk_employee_crews VALUES ('${ids.empA}','${ids.crew2}')`);
    expect((await p.as<{ changed: boolean }>(ids.userA, `SELECT public.tk_my_switch_crew('${ids.crew2}') AS changed`))[0]?.changed).toBe(true);
    expect((await p.as<{ changed: boolean }>(ids.userA, `SELECT public.tk_my_switch_crew('${ids.crew2}') AS changed`))[0]?.changed).toBe(false);
    expect((await p.as<{ id: string }>(ids.userA, "SELECT id FROM public.work_orders")).map(r=>r.id)).toEqual([ids.woCrew2]);
    await p.server(`DELETE FROM public.tk_employee_crews WHERE employee_id='${ids.empA}' AND technician_id='${ids.crew2}'`);
    expect(await p.as(ids.userA, "SELECT id FROM public.work_orders")).toHaveLength(0);
    await p.server(`INSERT INTO public.tk_employee_crews VALUES ('${ids.empA}','${ids.crew2}')`);
    await p.server(`UPDATE public.technicians SET external_planning=true WHERE id='${ids.crew2}'`);
    expect(await p.as(ids.userA, "SELECT id FROM public.work_orders")).toHaveLength(0);
    await expect(p.as(ids.userA, `SELECT public.tk_my_switch_crew('${ids.crew2}')`)).rejects.toThrow(/geen toegang/);
    await p.server(`UPDATE public.technicians SET external_planning=false WHERE id='${ids.crew2}'`);
    await p.as(ids.userA, `SELECT public.tk_my_switch_crew('${ids.crew1}')`);
  });

  it("geeft een inactieve of ploegloze medewerker geen taken", async () => {
    expect(await count(ids.userInactive, "public.work_orders")).toBe(0);
    expect(await count(ids.userMarketingEmployee, "public.work_orders")).toBe(0);
    expect(await p.as(ids.userInactive, `UPDATE public.work_orders SET work_notes = 'x' WHERE id = '${ids.woCrew2}' RETURNING id`)).toHaveLength(0);
  });

  it("laat de bestaande ploeglogin, de beheerder en servertaken ongemoeid", async () => {
    expect(await p.as(ids.userCrew, `UPDATE public.work_orders SET description = 'Aangepast door ploeglogin', scheduled_date = '2030-01-11' WHERE id = '${ids.woCrewAccount}' RETURNING id`)).toHaveLength(1);
    expect(await p.as(ids.admin, `UPDATE public.work_orders SET scheduled_date = '2030-03-01', technician_id = '${ids.crew1}', description = 'Beheerder' WHERE id = '${ids.woCrew2}' RETURNING id`)).toHaveLength(1);
    const made = await p.as<{ id: string }>(ids.admin, `INSERT INTO public.work_orders (technician_id, customer_name) VALUES ('${ids.crew2}', 'Nieuwe taak') RETURNING id`);
    expect(made).toHaveLength(1);
    expect(await p.as(ids.admin, `DELETE FROM public.work_orders WHERE id = '${made[0]?.id}' RETURNING id`)).toHaveLength(1);
    expect(await p.server(`UPDATE public.work_orders SET scheduled_date = '2030-04-01' WHERE id = '${ids.woCrew2}' RETURNING id`)).toHaveLength(1);
  });
});

describe("Medewerkersportaal — marketing per medewerker", () => {
  const has = async (user: string) => (await p.server<{ ok: boolean }>(`SELECT public.has_role('${user}', 'marketing') AS ok`))[0]?.ok;

  it("de rolcontrole weigert een al inactieve medewerker met een oude marketingrol", async () => {
    await p.server(`INSERT INTO public.user_roles(user_id,role) VALUES('${ids.userInactive}','marketing')`);
    expect(await has(ids.userInactive)).toBe(false);
    await p.server(`DELETE FROM public.user_roles WHERE user_id='${ids.userInactive}' AND role='marketing'`);
  });

  it("alleen admin mag marketing atomair toekennen, nooit een medewerker of marketingaccount", async () => {
    for (const user of [ids.userA, ids.userMarketingEmployee, ids.userMarketingOnly]) {
      await expect(p.as(user, `SELECT public.tk_set_employee_marketing('${ids.empB}',true)`)).rejects.toThrow(/Alleen de beheerder/);
    }
    await p.as(ids.admin, `SELECT public.tk_set_employee_marketing('${ids.empB}',true)`);
    expect(await has(ids.userB)).toBe(true);
    await p.as(ids.admin, `SELECT public.tk_set_employee_marketing('${ids.empB}',false)`);
    expect(await has(ids.userB)).toBe(false);
    await expect(p.as(ids.admin, `SELECT public.tk_set_employee_marketing('${ids.empInactive}',true)`)).rejects.toThrow(/niet actief/);
  });

  it("kent marketing alleen toe waar de beheerder dat deed", async () => {
    expect(await has(ids.userMarketingEmployee)).toBe(true);
    expect(await has(ids.userA)).toBe(false);
    expect(await has(ids.userB)).toBe(false);
    expect(await has(ids.userMarketingOnly)).toBe(true);
  });

  it("geeft geen beheerders- of HR-toegang mee met marketing", async () => {
    expect((await p.server<{ ok: boolean }>(`SELECT public.has_role('${ids.userMarketingEmployee}', 'admin') AS ok`))[0]?.ok).toBe(false);
    for (const table of ["public.tk_employee_documents", "public.tk_employment_contracts", "public.tk_time_entries", "public.tk_employee_document_shares", "public.tk_employee_contract_shares"]) {
      expect(await count(ids.userMarketingEmployee, table)).toBe(0);
    }
  });

  it("trekt marketing in zodra de medewerker inactief wordt, zonder losse marketinglogins te raken", async () => {
    await p.server(`UPDATE public.tk_employees SET active = false WHERE id = '${ids.empMarketing}'`);
    expect(await has(ids.userMarketingEmployee)).toBe(false);
    expect(await has(ids.userMarketingOnly)).toBe(true);
    // Opnieuw activeren geeft marketing niet vanzelf terug.
    await p.server(`UPDATE public.tk_employees SET active = true WHERE id = '${ids.empMarketing}'`);
    expect(await has(ids.userMarketingEmployee)).toBe(false);
    // Een naamswijziging raakt geen rollen.
    await p.server(`INSERT INTO public.user_roles (user_id, role) VALUES ('${ids.userMarketingEmployee}', 'marketing')`);
    await p.server(`UPDATE public.tk_employees SET name = 'Andere naam' WHERE id = '${ids.empMarketing}'`);
    expect(await has(ids.userMarketingEmployee)).toBe(true);
    await p.server(`UPDATE public.tk_employees SET user_id = NULL WHERE id = '${ids.empMarketing}'`);
    expect(await has(ids.userMarketingEmployee)).toBe(false);
  });
});

describe("RPC-grenzen naast de UI", () => {
  it("weigert ook rechtstreeks een omgekeerde of te lange urenperiode", async () => {
    await expect(p.as(ids.userA, "SELECT * FROM public.tk_my_hours(now(), now()-interval '1 day')")).rejects.toThrow(/Ongeldige urenperiode/);
    await expect(p.as(ids.userA, "SELECT * FROM public.tk_my_hours(now()-interval '401 days', now())")).rejects.toThrow(/Ongeldige urenperiode/);
  });
});

describe("historische klokregistraties behouden", () => {
  it("verwijdert nooit oude dubbele open registraties en meldt dat de beheerder moet nakijken", async () => {
    // In this isolated fixture only, reproduce rows that existed before the additive trigger.
    await p.db.exec(`ALTER TABLE public.tk_time_entries DISABLE TRIGGER tk_guard_open_entry;
      INSERT INTO public.tk_time_entries(employee_id,clock_in) VALUES ('${ids.empB}',now()-interval '2 hours'),('${ids.empB}',now()-interval '1 hour');
      ALTER TABLE public.tk_time_entries ENABLE TRIGGER tk_guard_open_entry;`);
    await expect(p.as(ids.userB, "SELECT public.tk_my_clock('out')")).rejects.toThrow("TK_MULTIPLE_OPEN");
    expect(Number((await p.server<{ n: string }>(`SELECT count(*)::text AS n FROM public.tk_time_entries WHERE employee_id='${ids.empB}' AND clock_out IS NULL`))[0]?.n)).toBe(2);
  });
});

describe("afronden zonder toegang tot afgetekende inhoud", () => {
  it("kan een eigen open taak aftekenen zonder show_signed te verbreden", async () => {
    await p.server(`UPDATE public.work_orders SET status='toegewezen',paid_at=NULL WHERE id='${ids.woCrew1}'`);
    await p.as(ids.userA, `SELECT public.tk_my_execute_work_order('${ids.woCrew1}','{"status":"afgetekend","signed_name":"Fictieve klant"}'::jsonb)`);
    expect((await p.server<{ status: string }>(`SELECT status FROM public.work_orders WHERE id='${ids.woCrew1}'`))[0]?.status).toBe("afgetekend");
    expect(await p.as(ids.userA, `SELECT id FROM public.work_orders WHERE id='${ids.woCrew1}'`)).toHaveLength(0);
    await expect(p.as(ids.userA, `SELECT public.tk_my_execute_work_order('${ids.woCrew1}','{"work_notes":"na afloop"}'::jsonb)`)).rejects.toThrow(/Geen uitvoerbare taak/);
  });
  it("weigert andere ploeg en administratieve patch ook via RPC", async () => {
    await expect(p.as(ids.userB, `SELECT public.tk_my_execute_work_order('${ids.woCrew1}','{"work_notes":"x"}'::jsonb)`)).rejects.toThrow(/Geen uitvoerbare taak/);
    await expect(p.as(ids.userA, `SELECT public.tk_my_execute_work_order('${ids.woCrew1}','{"scheduled_date":null}'::jsonb)`)).rejects.toThrow(/Alleen uitvoeringsvelden/);
  });
});
