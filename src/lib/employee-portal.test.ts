import { describe, expect, it, vi } from "vitest";
import {
  EMPLOYEE_DOCUMENT_BUCKET,
  employeePathAllowed,
  brusselsMidnight,
  currentPortalWeek,
  PORTAL_NOT_READY,
  clockActionSchema,
  clockErrorMessage,
  documentIdSchema,
  formatWorked,
  hoursWindowSchema,
  isMissingPortalFunction,
  monthWindow,
  portalSections,
  shiftMonth,
  summarizeHours,
} from "./employee-portal";
import { clockMe, loadMyWork, myDocumentUrl, myContractText, setContractShared, assertPortalAdmin, setDocumentShared, setEmployeeMarketing, type LooseClient, type PortalClient } from "./employee-portal.server";
import { clockEmployee } from "./tikklok/clock.server";

const DOC = "00000000-0000-4000-8000-0000000000d1";

function portalClient(rpc: PortalClient["rpc"]) {
  const createSignedUrl = vi.fn(async () => ({ data: { signedUrl: "https://example.test/signed" }, error: null }));
  const from = vi.fn(() => ({ createSignedUrl }));
  return { client: { rpc, storage: { from } } as PortalClient, from, createSignedUrl };
}

/** Minimal chainable stand-in for a database table, recording every call. */
function table(result: { data?: unknown; error?: { message: string; code?: string } | null } = {}) {
  const calls: { method: string; args: unknown[] }[] = [];
  const done = { data: result.data ?? null, error: result.error ?? null };
  const q: Record<string, unknown> = {};
  for (const method of ["select", "eq", "is", "in", "not", "order", "limit", "insert", "update", "delete", "upsert"]) {
    q[method] = (...args: unknown[]) => { calls.push({ method, args }); return q; };
  }
  q["maybeSingle"] = async () => done;
  q["single"] = async () => done;
  q["then"] = (ok: (v: typeof done) => unknown) => Promise.resolve(done).then(ok);
  return { q, calls };
}

describe("invoer van het medewerkersportaal", () => {
  it("aanvaardt alleen in of uit en neemt geen medewerker-ID aan", () => {
    expect(clockActionSchema.parse({ action: "in", employeeId: "x" })).toEqual({ action: "in" });
    expect(() => clockActionSchema.parse({ action: "pauze" })).toThrow();
    expect(() => clockActionSchema.parse({})).toThrow();
  });

  it("vraagt een geldig document-ID", () => {
    expect(documentIdSchema.parse({ documentId: DOC, employeeId: "x" })).toEqual({ documentId: DOC });
    expect(() => documentIdSchema.parse({ documentId: "../andere/map.pdf" })).toThrow();
  });

  it("begrenst de urenperiode", () => {
    expect(() => hoursWindowSchema.parse({ from: "2026-11-01T00:00:00.000Z", to: "2026-12-01T00:00:00.000Z" })).not.toThrow();
    expect(() => hoursWindowSchema.parse({ from: "2026-12-01T00:00:00.000Z", to: "2026-11-01T00:00:00.000Z" })).toThrow();
    expect(() => hoursWindowSchema.parse({ from: "2020-01-01T00:00:00.000Z", to: "2026-12-01T00:00:00.000Z" })).toThrow();
    expect(() => hoursWindowSchema.parse({ from: "gisteren", to: "vandaag" })).toThrow();
  });
});

describe("uren samenvatten", () => {
  it("telt per dag en rekent een lopende registratie tot nu", () => {
    const now = new Date("2026-11-30T15:00:00Z").getTime();
    const res = summarizeHours(
      [
        { id: "1", clock_in: "2026-11-30T07:00:00Z", clock_out: "2026-11-30T11:00:00Z" },
        { id: "2", clock_in: "2026-11-30T12:00:00Z", clock_out: null },
        { id: "3", clock_in: "2026-11-27T07:00:00Z", clock_out: "2026-11-27T15:30:00Z" },
      ],
      now,
    );
    expect(res.days.map((d) => [d.day, formatWorked(d.ms)])).toEqual([["2026-11-30", "7 u 00"], ["2026-11-27", "8 u 30"]]);
    expect(formatWorked(res.totalMs)).toBe("15 u 30");
    expect(res.days[0]?.entries.find((e) => e.id === "2")?.open).toBe(true);
    expect(formatWorked(45 * 60_000)).toBe("45 min");
  });

  it("rekent met maanden over de jaargrens", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    const w = monthWindow("2026-02");
    expect(new Date(w.to).getTime() - new Date(w.from).getTime()).toBe(28 * 24 * 3600 * 1000);
    expect(() => monthWindow("2026-13")).toThrow();
  });
});

describe("wat een login in het menu krijgt", () => {
  const base = { isEmployee: true, marketing: false, crewCount: 1, role: "technician" as const };
  it("medewerker met ploeg: eigen pagina's en taken, geen marketing", () => {
    expect(portalSections(base)).toEqual({ personal: true, tasks: true, marketing: false, planning: false });
  });
  it("medewerker met ploeg en marketing: alles in één login", () => {
    expect(portalSections({ ...base, marketing: true })).toEqual({ personal: true, tasks: true, marketing: true, planning: false });
  });
  it("medewerker zonder ploeg met marketing: uren, documenten en marketing, geen taken", () => {
    expect(portalSections({ ...base, crewCount: 0, marketing: true })).toEqual({ personal: true, tasks: false, marketing: true, planning: false });
  });
  it("medewerker zonder ploeg en zonder marketing: alleen eigen pagina's", () => {
    expect(portalSections({ ...base, crewCount: 0 })).toEqual({ personal: true, tasks: false, marketing: false, planning: false });
  });
  it("gedeelde ploeglogin blijft zoals het was: taken, geen persoonlijke pagina's", () => {
    expect(portalSections({ role: "technician", isEmployee: false, marketing: false, crewCount: 0 })).toEqual({ personal: false, tasks: true, marketing: false, planning: false });
  });
  it("losse marketinglogin, klant en onbekend krijgen geen medewerkerspagina's", () => {
    for (const role of ["marketing", "customer", null] as const) {
      expect(portalSections({ role, isEmployee: false, marketing: role === "marketing", crewCount: 0 })).toEqual({ personal: false, tasks: false, marketing: false, planning: false });
    }
  });
  it("beheerder houdt zijn eigen menu", () => {
    expect(portalSections({ role: "admin", isEmployee: false, marketing: false, crewCount: 0 })).toEqual({ personal: false, tasks: true, marketing: false, planning: false });
  });
});

describe("eigen gegevens ophalen", () => {
  it("meldt geen medewerker zonder iets te verzinnen", async () => {
    expect(await loadMyWork(portalClient(async () => ({ data: null, error: null })).client)).toEqual({ status: "none" });
  });

  it("meldt eerlijk dat het portaal nog niet geactiveerd is", async () => {
    const missing = { message: "Could not find the function public.tk_my_work without parameters in the schema cache", code: "PGRST202" };
    expect(isMissingPortalFunction(missing)).toBe(true);
    expect(await loadMyWork(portalClient(async () => ({ data: null, error: missing })).client)).toEqual({ status: "unavailable" });
    await expect(clockMe(portalClient(async () => ({ data: null, error: missing })).client, "in")).rejects.toThrow(PORTAL_NOT_READY);
  });

  const guarded = { name: "Testpersoon", open_clock_in: null, clock_checked: true, clock_writer: "integrated", clock_allowed: true, can_clock_out: false };
  it("stuurt bij het tikken alleen de actie mee, nooit een medewerker", async () => {
    const rpc = vi.fn(async (fn: string) => fn === "tk_my_work" ? { data: guarded, error: null } : { data: { action: "in", clock_in: "2026-11-30T07:00:00Z" }, error: null });
    expect(await clockMe(portalClient(rpc).client, "in")).toEqual({ action: "in", clockIn: "2026-11-30T07:00:00Z", clockOut: null });
    expect(rpc.mock.calls).toEqual([["tk_my_work"], ["tk_my_clock", { p_action: "in" }]]);
  });

  it("tikt niet zolang de bewaakte databaseversie ontbreekt, ook al bestaat de oude tikfunctie", async () => {
    const rpc = vi.fn(async (fn: string) => fn === "tk_my_work" ? { data: { name: "Testpersoon", open_clock_in: null }, error: null } : { data: { action: "in", clock_in: "x" }, error: null });
    await expect(clockMe(portalClient(rpc).client, "in")).rejects.toThrow(/nog niet geactiveerd/);
    expect(rpc.mock.calls.map((c) => c[0])).toEqual(["tk_my_work"]);
  });

  it("geeft de stand van 'Mag in- en uittikken' door zoals de database die meldt", async () => {
    const state = async (row: Record<string, unknown>) => {
      const work = await loadMyWork(portalClient(async () => ({ data: { name: "Testpersoon", open_clock_in: null, ...row }, error: null })).client);
      return work.status === "ok" ? work.clock : null;
    };
    expect(await state({})).toEqual({ checked: false, allowed: false, canClockOut: false, writer: null, endsOn: null });
    expect(await state({ clock_allowed: true, can_clock_out: true })).toMatchObject({ checked: false, allowed: false, canClockOut: false });
    expect(await state({ clock_checked: true, clock_writer: "integrated", clock_allowed: true, clock_ends_on: "2030-01-31" })).toEqual({ checked: true, allowed: true, canClockOut: false, writer: "integrated", endsOn: "2030-01-31" });
  });

  it("vertaalt een weigering wegens ontbrekend recht of oude tikklok", () => {
    expect(clockErrorMessage({ message: "TK_CLOCK_NOT_ALLOWED" })).toMatch(/staat voor jou niet aan/);
    expect(clockErrorMessage({ message: "TK_CLOCK_NOT_ALLOWED" }, "Testpersoon")).toMatch(/voor Testpersoon niet aan/);
    expect(clockErrorMessage({ message: "TK_WRITER_STANDALONE" })).toMatch(/tikklok in het bedrijf/);
  });

  it("vertaalt een weigering van de database", () => {
    expect(clockErrorMessage({ message: "TK_ALREADY_IN" })).toBe("Je bent al ingetikt");
    expect(clockErrorMessage({ message: "TK_NOT_IN" }, "Testpersoon")).toBe("Testpersoon is niet ingetikt");
    expect(clockErrorMessage({ message: "TK_NO_EMPLOYEE" })).toMatch(/Geen actieve medewerker/);
  });
});

describe("document downloaden", () => {
  it("maakt een link van één minuut in de private bucket, zonder het pad terug te geven", async () => {
    const rpc = vi.fn(async () => ({ data: [{ storage_path: "emp/attest.pdf", file_name: "attest.pdf" }], error: null }));
    const { client, from, createSignedUrl } = portalClient(rpc);
    const res = await myDocumentUrl(client, DOC);
    expect(rpc).toHaveBeenCalledWith("tk_my_document_file", { p_document_id: DOC });
    expect(from).toHaveBeenCalledWith(EMPLOYEE_DOCUMENT_BUCKET);
    expect(createSignedUrl).toHaveBeenCalledWith("emp/attest.pdf", 60, { download: "attest.pdf" });
    expect(res).toEqual({ url: "https://example.test/signed" });
    expect(JSON.stringify(res)).not.toContain("emp/attest.pdf");
  });

  it("ondertekent niets wanneer de database het document niet vrijgeeft (vreemd of niet gedeeld ID)", async () => {
    const { client, createSignedUrl } = portalClient(async () => ({ data: [], error: null }));
    await expect(myDocumentUrl(client, DOC)).rejects.toThrow("Document niet gevonden");
    expect(createSignedUrl).not.toHaveBeenCalled();
  });

  it("geeft geen link wanneer de opslag weigert", async () => {
    const { client, createSignedUrl } = portalClient(async () => ({ data: [{ storage_path: "emp/attest.pdf", file_name: "attest.pdf" }], error: null }));
    createSignedUrl.mockResolvedValueOnce({ data: null, error: { message: "Object not found" } } as never);
    await expect(myDocumentUrl(client, DOC)).rejects.toThrow("Document kon niet geopend worden");
  });
});

describe("beheerder: delen en marketing", () => {
  it("deelt een bestaand document zonder het bestand aan te raken", async () => {
    const docs = table({ data: { id: DOC } });
    const shares = table();
    const client = { from: (name: string) => (name === "tk_employee_documents" ? docs.q : shares.q), rpc: vi.fn() } as unknown as LooseClient;
    expect(await setDocumentShared(client, "admin-1", { documentId: DOC, shared: true })).toEqual({ ok: true, shared: true });
    expect(shares.calls[0]).toEqual({ method: "upsert", args: [{ document_id: DOC, shared_by: "admin-1" }, { onConflict: "document_id", ignoreDuplicates: true }] });
    expect(docs.calls.some((c) => ["update", "delete", "insert"].includes(c.method))).toBe(false);
  });

  it("trekt delen in door alleen de deelregel te verwijderen", async () => {
    const docs = table({ data: { id: DOC } });
    const shares = table();
    const client = { from: (name: string) => (name === "tk_employee_documents" ? docs.q : shares.q), rpc: vi.fn() } as unknown as LooseClient;
    await setDocumentShared(client, "admin-1", { documentId: DOC, shared: false });
    expect(shares.calls.map((c) => c.method)).toEqual(["delete", "eq"]);
  });

  it("weigert een onbekend document", async () => {
    const client = { from: () => table({ data: null }).q, rpc: vi.fn() } as unknown as LooseClient;
    await expect(setDocumentShared(client, "admin-1", { documentId: DOC, shared: true })).rejects.toThrow("Document niet gevonden");
  });

  it("zet marketing via een atomair admin-RPC, niet via losse rolwijzigingen", async () => {
    const rpc = vi.fn(async () => ({ data: null, error: null }));
    const from = vi.fn();
    await setEmployeeMarketing({ rpc, from }, { employeeId: DOC, enabled: true });
    expect(rpc).toHaveBeenCalledWith("tk_set_employee_marketing", { p_employee_id: DOC, p_enabled: true });
    expect(from).not.toHaveBeenCalled();
    await setEmployeeMarketing({ rpc, from }, { employeeId: DOC, enabled: false });
    expect(rpc).toHaveBeenLastCalledWith("tk_set_employee_marketing", { p_employee_id: DOC, p_enabled: false });
  });

  it("weigert marketing bij een ontbrekende migratie of ongeldige medewerker", async () => {
    await expect(setEmployeeMarketing({ rpc: async () => ({ data: null, error: { code: "PGRST202" } }), from: vi.fn() }, { employeeId: DOC, enabled: true })).rejects.toThrow(PORTAL_NOT_READY);
    await expect(setEmployeeMarketing({ rpc: async () => ({ data: null, error: { message: "Medewerker is niet actief" } }), from: vi.fn() }, { employeeId: DOC, enabled: true })).rejects.toThrow(/actief/);
  });

  it("de admincheck accepteert uitsluitend een geverifieerd true-resultaat", async () => {
    for (const data of [false, null, "true"]) {
      await expect(assertPortalAdmin({ rpc: async () => ({ data, error: null }), from: vi.fn() }, "u1")).rejects.toThrow(/Alleen de beheerder/);
    }
    await expect(assertPortalAdmin({ rpc: async () => ({ data: true, error: null }), from: vi.fn() }, "u1")).resolves.toBeUndefined();
  });

  it("deelt uitsluitend een aangeboden/getekend contract, nooit een concept", async () => {
    const docs = table({ data: { id: DOC, status: "signed" } });
    const shares = table();
    const client = { from: (name: string) => (name === "tk_employment_contracts" ? docs.q : shares.q), rpc: vi.fn() } as unknown as LooseClient;
    await setContractShared(client, "admin", { contractId: DOC, shared: true });
    expect(shares.calls[0]?.args[0]).toEqual({ contract_id: DOC, shared_by: "admin" });
    const draft = table({ data: { id: DOC, status: "draft" } });
    await expect(setContractShared({ ...client, from: () => draft.q }, "admin", { contractId: DOC, shared: true })).rejects.toThrow(/ter ondertekening/);
  });

});

describe("PIN-tikklok naast de persoonlijke login", () => {
  const employee = { id: "e1", name: "Testpersoon" };

  it("gebruikt dezelfde atomaire databasefunctie", async () => {
    const rpc = vi.fn(async () => ({ data: { clock_in: "2026-11-30T07:00:00Z" }, error: null }));
    const from = vi.fn();
    expect(await clockEmployee({ rpc, from }, employee, "in")).toEqual({ action: "in", clockIn: "2026-11-30T07:00:00Z" });
    expect(rpc.mock.calls).toEqual([["tk_clock_employee_checked", { p_employee_id: "e1", p_action: "in", p_channel: "kiosk" }]]);
    expect(from).not.toHaveBeenCalled();
  });

  it("valt terug op de vorige atomaire functie zolang de bewaakte versie ontbreekt", async () => {
    const rpc = vi.fn(async (fn: string) => fn === "tk_clock_employee_checked"
      ? { data: null, error: { code: "PGRST202", message: "Could not find the function public.tk_clock_employee_checked" } }
      : { data: { clock_in: "2026-11-30T07:00:00Z" }, error: null });
    expect(await clockEmployee({ rpc, from: vi.fn() }, employee, "in")).toEqual({ action: "in", clockIn: "2026-11-30T07:00:00Z" });
    expect(rpc.mock.calls.map((c) => c[0])).toEqual(["tk_clock_employee_checked", "tk_clock_employee"]);
  });

  it("weigert op de PIN-tikklok wie niet mag tikken zodra de beheerder dat laat controleren", async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { message: "TK_CLOCK_NOT_ALLOWED" } }));
    const from = vi.fn();
    await expect(clockEmployee({ rpc, from }, employee, "in")).rejects.toThrow(/voor Testpersoon niet aan/);
    expect(rpc).toHaveBeenCalledTimes(1); // geen terugval naar een onbewaakt pad
    expect(from).not.toHaveBeenCalled();
  });

  it("houdt de bestaande meldingen aan bij een weigering", async () => {
    const rpc = async () => ({ data: null, error: { message: "TK_ALREADY_IN" } });
    await expect(clockEmployee({ rpc, from: vi.fn() }, employee, "in")).rejects.toThrow("Testpersoon is al ingetikt");
    const rpcOut = async () => ({ data: null, error: { message: "TK_NOT_IN" } });
    await expect(clockEmployee({ rpc: rpcOut, from: vi.fn() }, employee, "out")).rejects.toThrow("Testpersoon is niet ingetikt");
  });

  it("blijft werken zoals voorheen zolang de databasefunctie nog niet geïnstalleerd is", async () => {
    const rpc = async () => ({ data: null, error: { message: "Could not find the function public.tk_clock_employee", code: "PGRST202" } });
    const open = table({ data: null });
    expect(await clockEmployee({ rpc, from: () => { open.q["single"] = async () => ({ data: { clock_in: "2026-11-30T07:00:00Z" }, error: null }); return open.q; } }, employee, "in")).toEqual({ action: "in", clockIn: "2026-11-30T07:00:00Z" });
    expect(open.calls.some((c) => c.method === "insert")).toBe(true);
    const already = table({ data: { id: "t1", clock_in: "2026-11-30T07:00:00Z" } });
    await expect(clockEmployee({ rpc, from: () => already.q }, employee, "in")).rejects.toThrow("Testpersoon is al ingetikt");
    const out = await clockEmployee({ rpc, from: () => already.q }, employee, "out");
    expect(out.action).toBe("out");
    await expect(clockEmployee({ rpc, from: () => table({ data: null }).q }, employee, "out")).rejects.toThrow("Testpersoon is niet ingetikt");
  });
});

describe("contracttekst en toegestane pagina's", () => {
  it("weigert contract-ID substitutie of een ingetrokken contract bij downloaden", async () => {
    const client = portalClient(async () => ({ data: [], error: null })).client;
    await expect(myContractText(client, DOC)).rejects.toThrow("Contract niet gevonden");
  });
  it("laat alleen toegewezen marketing en eigen pagina's toe, geen HR-beheer of facturatie", () => {
    const own = { personal: true, tasks: false, marketing: false };
    expect(employeePathAllowed("/mijn-documenten", own, false)).toBe(true);
    for (const path of ["/tikklok-beheer", "/medewerkers", "/facturen", "/kalender", "/nieuwsbrieven", "/fotos", "/klanten"]) expect(employeePathAllowed(path, own, false)).toBe(false);
    expect(employeePathAllowed("/nieuwsbrieven", { ...own, marketing: true }, false)).toBe(true);
    expect(employeePathAllowed("/werkbonnen/id", { ...own, tasks: true }, false)).toBe(true);
    expect(employeePathAllowed("/afgewerkte-werkbonnen", { ...own, tasks: true }, false)).toBe(false);
    expect(employeePathAllowed("/afgewerkte-werkbonnen", { ...own, tasks: true }, true)).toBe(true);
  });
  it("maand- en weekgrenzen volgen Brussel, ook over de zomertijdwissel", () => {
    expect(brusselsMidnight("2026-03-29")).toBe("2026-03-28T23:00:00.000Z");
    expect(brusselsMidnight("2026-03-30")).toBe("2026-03-29T22:00:00.000Z");
    expect(monthWindow("2026-03")).toEqual({ from: "2026-02-28T23:00:00.000Z", to: "2026-03-31T22:00:00.000Z" });
    expect(currentPortalWeek(new Date("2026-03-29T23:30:00Z"))).toEqual({ from: "2026-03-29T22:00:00.000Z", to: "2026-04-05T22:00:00.000Z" });
  });
});
