import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Alles hier is verzonnen. Deze tests bewaken de geplande controle: wie ze mag aanroepen en dat ze niets doet zolang
// geen bedrijf automatisch koppelen heeft ingesteld.
const mocks = vi.hoisted(() => ({ run: vi.fn(), openTenantIds: vi.fn(), settings: { rows: [] as { tenant_id: string }[], error: null as unknown, reads: [] as string[], filters: [] as string[] } }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from: (table: string) => { mocks.settings.reads.push(table); const b: Record<string, unknown> = {}; b["select"] = () => b; b["or"] = (f: string) => { mocks.settings.filters.push(f); return b; }; b["then"] = (r: (v: unknown) => unknown) => Promise.resolve({ data: mocks.settings.rows, error: mocks.settings.error }).then(r); return b; } } }));
vi.mock("@/lib/tenant.server", () => ({ openTenantIds: mocks.openTenantIds, tenantDb: (_admin: unknown, tenantId: string) => ({ tenantId }) }));
vi.mock("@/lib/communication-sync.server", () => ({ runCommunicationSync: mocks.run }));
import { Route } from "@/routes/api/public/cron/communicatie";

type Handlers = Record<string, (ctx: { request: Request }) => Promise<Response>>;
const handlers = (Route.options as unknown as { server: { handlers: Handlers } }).server.handlers;
const call = (headers: Record<string, string> = { authorization: "Bearer fictief-geheim" }) => handlers["POST"]!({ request: new Request("https://voorbeeld.test/api/public/cron/communicatie", { method: "POST", headers, body: "{}" }) });
const summary = (tenantId: string, o: Record<string, number> = {}) => ({ tenantId, ran: 0, ok: 0, failed: 0, blocked: 0, linked: 0, purged: 0, ...o });

beforeEach(() => {
  vi.clearAllMocks(); process.env["LOVABLE_CRON_SECRET"] = "fictief-geheim"; delete process.env["LOVABLE_CRON_SECRET_PREVIOUS"];
  mocks.settings.rows = []; mocks.settings.error = null; mocks.settings.reads = []; mocks.settings.filters = [];
  mocks.openTenantIds.mockResolvedValue(["t1", "t2", "t3"]); mocks.run.mockImplementation(async (_db: unknown, tenantId: string) => summary(tenantId));
});
afterEach(() => { delete process.env["LOVABLE_CRON_SECRET"]; });

describe("geplande route /api/public/cron/communicatie", () => {
  it("bestaat alleen als POST", () => { expect(Object.keys(handlers)).toEqual(["POST"]); });
  it("weigert zonder of met een verkeerde sleutel, en leest dan niets", async () => {
    for (const headers of [{}, { authorization: "Bearer verkeerd" }, { authorization: "fictief-geheim" }, { authorization: "Basic fictief-geheim" }, { "x-cron-secret": "fictief-geheim" }, { apikey: "fictief-geheim" }])
      expect((await call(headers)).status).toBe(401);
    expect(mocks.settings.reads).toEqual([]); expect(mocks.run).not.toHaveBeenCalled();
  });
  it("staat dicht zonder ingestelde sleutel op de server", async () => {
    delete process.env["LOVABLE_CRON_SECRET"];
    expect((await call()).status).toBe(500); expect(mocks.settings.reads).toEqual([]); expect(mocks.run).not.toHaveBeenCalled();
  });
  it("doet niets zolang geen bedrijf iets heeft ingesteld: één lezing, geen bedrijven, geen controle", async () => {
    const res = await call();
    expect(res.status).toBe(200); expect(await res.json()).toEqual({ ran: 0, ok: 0, failed: 0, blocked: 0, linked: 0, purged: 0, errors: 0, inert: true });
    expect(mocks.settings.reads).toEqual(["communication_sync_settings"]); expect(mocks.settings.filters).toEqual(["sync_enabled.eq.true,retention_days.not.is.null"]);
    expect(mocks.openTenantIds).not.toHaveBeenCalled(); expect(mocks.run).not.toHaveBeenCalled();
  });
  it("loopt alleen voor open bedrijven die zelf iets hebben ingesteld, elk binnen het eigen bedrijf", async () => {
    mocks.settings.rows = [{ tenant_id: "t2" }, { tenant_id: "gesloten" }];
    mocks.run.mockResolvedValue(summary("t2", { ran: 2, ok: 1, failed: 1, linked: 4, purged: 3 }));
    const res = await call();
    expect(await res.json()).toEqual({ ran: 2, ok: 1, failed: 1, blocked: 0, linked: 4, purged: 3, errors: 0, inert: false });
    expect(mocks.run.mock.calls).toEqual([[{ tenantId: "t2" }, "t2"]]);
  });
  it("geeft alleen tellers terug, ook bij een fout, en laat één bedrijf het andere niet tegenhouden", async () => {
    mocks.settings.rows = [{ tenant_id: "t1" }, { tenant_id: "t2" }];
    mocks.run.mockImplementation(async (_db: unknown, tenantId: string) => { if (tenantId === "t1") throw new Error("klant@voorbeeld.be gaf een fout"); return summary(tenantId, { ran: 1, ok: 1 }); });
    const res = await call(); const text = await res.text();
    expect(res.status).toBe(502); expect(JSON.parse(text)).toMatchObject({ errors: 1, ran: 1, ok: 1 }); expect(text).not.toContain("@");
    expect(mocks.run).toHaveBeenCalledTimes(2);
  });
  it("stopt gesloten wanneer de instellingen niet gelezen kunnen worden", async () => {
    mocks.settings.error = { message: "storing" };
    expect((await call()).status).toBe(500); expect(mocks.run).not.toHaveBeenCalled();
  });
});
