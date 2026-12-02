import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Alles hier is verzonnen. Deze tests bewaken de grens van het onderdeel: wie de geplande route mag aanroepen, welke
// bestanden bij de patch horen, en wat de gewone schermen tonen wanneer een loonfactuur al geboekt is.
const run = vi.fn(async (_admin: unknown) => ({ status: "uitgeschakeld" }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { marker: "server-client" } }));
vi.mock("@/lib/payroll-booking/unattended.server", () => ({ runUnattendedPayrollBooking: (admin: unknown) => run(admin) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@tanstack/react-router", async (original) => ({ ...(await original<typeof import("@tanstack/react-router")>()), Link: ({ children }: { children: React.ReactNode }) => <a href="/loonfacturen">{children}</a> }));

import { PostedNoticeView } from "@/components/payroll-booking/PostedNotice";
import { loadPostedPayrollInvoices, periodLabel, postedPayrollFor, type PostedDb, type PostedPayrollInvoice } from "@/lib/payroll-booking/posted";
import { Route as CronRoute } from "@/routes/api/public/cron/loonfacturen";

const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("geplande route /api/public/cron/loonfacturen", () => {
  type Handlers = Record<string, (ctx: { request: Request }) => Promise<Response>>;
  const handlers = (CronRoute.options as unknown as { server: { handlers: Handlers } }).server.handlers;
  const call = (headers: Record<string, string> = {}, body = JSON.stringify({ company: "x", invoice: "y", amount: 1 })) =>
    handlers["POST"]!({ request: new Request("https://voorbeeld.test/api/public/cron/loonfacturen", { method: "POST", headers, body }) });
  beforeEach(() => { run.mockClear(); process.env["LOVABLE_CRON_SECRET"] = "fictief-geheim"; delete process.env["LOVABLE_CRON_SECRET_PREVIOUS"]; });
  afterEach(() => { delete process.env["LOVABLE_CRON_SECRET"]; });

  it("bestaat alleen als POST", () => { expect(Object.keys(handlers)).toEqual(["POST"]); });
  it("zonder of met een verkeerde sleutel: geweigerd, en de verwerking start niet", async () => {
    for (const headers of [{}, { authorization: "Bearer verkeerd" }, { authorization: "fictief-geheim" }, { authorization: "Basic fictief-geheim" }, { "x-cron-secret": "fictief-geheim" }, { apikey: "fictief-geheim" }])
      expect((await call(headers)).status).toBe(401);
    expect(run).not.toHaveBeenCalled();
  });
  it("zonder ingestelde sleutel op de server staat de route dicht", async () => {
    delete process.env["LOVABLE_CRON_SECRET"];
    expect((await call({ authorization: "Bearer fictief-geheim" })).status).toBe(500);
    expect(run).not.toHaveBeenCalled();
  });
  it("met de juiste sleutel: de verwerking krijgt alleen de serververbinding, nooit iets uit het verzoek", async () => {
    const res = await call({ authorization: "Bearer fictief-geheim" });
    expect([res.status, await res.json()]).toEqual([200, { status: "uitgeschakeld" }]);
    expect(run.mock.calls).toEqual([[{ marker: "server-client" }]]);
  });
  it("een fout in de verwerking lekt geen details", async () => {
    run.mockRejectedValueOnce(new Error("geheime details over factuur 123"));
    const res = await call({ authorization: "Bearer fictief-geheim" });
    expect([res.status, await res.text()]).toEqual([500, JSON.stringify({ error: "verwerking mislukt" })]);
  });
});

describe("serverfuncties van het scherm", () => {
  const source = read("src/lib/payroll-booking/payroll-booking.functions.ts");
  it("elke serverfunctie vraagt een aangemelde gebruiker en daarna de beheerderscontrole", () => {
    const declarations = source.split("createServerFn(").slice(1);
    expect(declarations.length).toBeGreaterThanOrEqual(5);
    for (const d of declarations) {
      expect(d.slice(0, 80)).toContain(".middleware([requireSupabaseAuth])");
      expect(d).toContain("adminStore(context)");
    }
    expect(source).toContain('rpc("has_role", { _user_id: context.userId, _role: "admin" })');
  });
  it("de pagina zit achter de aanmelding", () => {
    expect(read("src/routes/_authenticated/loonfacturen.tsx")).toContain('createFileRoute("/_authenticated/loonfacturen")');
  });
});

describe("patchmanifest (docs/payroll-invoice-booking-patch.md)", () => {
  const doc = read("docs/payroll-invoice-booking-patch.md");
  const list = (marker: string) => [...(new RegExp(`<!-- ${marker} -->([\\s\\S]*?)<!-- /${marker} -->`).exec(doc)?.[1] ?? "").matchAll(/^- `([^`]+)`/gm)].map((m) => m[1] ?? "");
  const own = list("patch-files"), shared = list("shared-files"), base = list("base-files"), packages = list("packages");
  const known = new Set([...own, ...shared, ...base]);
  const resolve = (from: string, spec: string) => {
    const bare = spec.replace(/\?raw$/, "");
    const target = bare.startsWith("@/") ? `src/${bare.slice(2)}` : normalize(join(dirname(from), bare)).replaceAll("\\", "/");
    return [target, `${target}.ts`, `${target}.tsx`, `${target}/index.ts`].find((p) => existsSync(join(root, p)) && /\.[a-z]+$/.test(p)) ?? null;
  };
  it("elk genoemd bestand bestaat, en niets staat in twee lijsten", () => {
    expect(own.length).toBeGreaterThan(15);
    expect([...known].filter((f) => !existsSync(join(root, f)))).toEqual([]);
    expect(own.length + shared.length + base.length).toBe(known.size);
  });
  it("alles in de mappen van het onderdeel staat in de lijst van eigen bestanden", async () => {
    const { readdirSync } = await import("node:fs");
    const inFolders = ["src/lib/payroll-booking", "src/components/payroll-booking"].flatMap((d) => readdirSync(join(root, d)).map((f) => `${d}/${f}`));
    expect(inFolders.filter((f) => !own.includes(f))).toEqual([]);
  });
  it("de eigen bestanden hangen alleen af van elkaar, van de genoemde basisbestanden en van de genoemde pakketten", () => {
    const pkg = JSON.parse(read("package.json")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const installed = { ...pkg.dependencies, ...pkg.devDependencies };
    const missing: string[] = [];
    for (const file of own.filter((f) => /\.tsx?$/.test(f))) {
      for (const m of read(file).matchAll(/(?:from |import\()"([^"]+)"/g)) {
        const spec = m[1] ?? "";
        if (spec.startsWith(".") || spec.startsWith("@/")) {
          const target = resolve(file, spec);
          if (!target || !known.has(target)) missing.push(`${file} → ${spec}`);
        } else {
          const name = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0] ?? "";
          if (name.startsWith("node:")) continue;
          if (!packages.includes(name) || !installed[name]) missing.push(`${file} → pakket ${spec}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
  it("het databasebestand is het enige nieuwe, staat niet tussen de toegepaste migraties en maakt geen planning aan", () => {
    const sql = read("drizzle/pending/payroll_invoice_booking.sql");
    expect(own).toContain("drizzle/pending/payroll_invoice_booking.sql");
    expect(sql).not.toMatch(/cron\.schedule|net\.http_post|pg_cron/i);
    expect(sql).toMatch(/enabled boolean NOT NULL DEFAULT false/);
    expect(sql).toMatch(/unattended_enabled boolean NOT NULL DEFAULT false/);
    // Wijzigt geen bestaande tabel: alleen eigen tabellen, functies en één trigger op het dagboek.
    expect(sql).not.toMatch(/ALTER TABLE public\.(?!payroll_)\w+ (ADD|DROP|ALTER|RENAME)/);
    expect((sql.match(/CREATE (CONSTRAINT )?TRIGGER/g) ?? []).length).toBe(1);
  });
});

describe("status 'al geboekt' op de gewone schermen", () => {
  afterEach(cleanup);
  const posted: PostedPayrollInvoice[] = [{ purchaseInvoiceId: "p-1", invoiceNumber: "2031005147", supplierName: "Fictief Loonkantoor VZW", total: 5721.5, period: "2031-03", postedAt: "2031-04-06T08:00:00Z" }];
  it("een ingevoerde factuur in Boekhouding is dezelfde loonfactuur bij hetzelfde nummer én dezelfde leverancier of hetzelfde totaal", () => {
    const doc = { direction: "aankoop", number: " 2031 005147 ", counterparty: "Fictief Loonkantoor", total: 1 };
    expect(postedPayrollFor(doc, posted)?.purchaseInvoiceId).toBe("p-1");
    expect(postedPayrollFor({ ...doc, counterparty: "Iemand anders", total: 5721.5 }, posted)?.purchaseInvoiceId).toBe("p-1");
    expect([postedPayrollFor({ ...doc, counterparty: "Andere Leverancier NV" }, posted), postedPayrollFor({ ...doc, direction: "verkoop" }, posted),
      postedPayrollFor({ ...doc, number: "005147" }, posted), postedPayrollFor({ ...doc, number: null }, posted), postedPayrollFor(doc, [])]).toEqual(Array(5).fill(null));
  });
  it("zonder de tabellen van het onderdeel, of zonder rechten, is de lijst leeg en geen fout", async () => {
    const failing: PostedDb = { from: () => ({ select: () => ({ eq: async () => ({ data: null, error: { message: "relation does not exist" } }), in: async () => ({ data: null, error: null }) }) }) };
    const throwing: PostedDb = { from: () => { throw new Error("netwerk"); } };
    expect([await loadPostedPayrollInvoices(failing), await loadPostedPayrollInvoices(throwing)]).toEqual([[], []]);
    const ok: PostedDb = { from: (table) => ({ select: () => ({
      eq: async () => ({ data: table === "payroll_invoice_bookings" ? [{ purchase_invoice_id: "p-1", invoice_number: "2031005147", payroll_period: "2031-03-01", posted_at: "2031-04-06T08:00:00Z" }] : [], error: null }),
      in: async () => ({ data: [{ id: "p-1", supplier_name: "Fictief Loonkantoor VZW", total: "5721.50" }], error: null }) }) }) };
    expect(await loadPostedPayrollInvoices(ok)).toEqual(posted);
  });
  it("de melding op de aankoopfactuur zegt wat er geboekt is en dat het niet opnieuw moet", () => {
    render(<QueryClientProvider client={new QueryClient()}><PostedNoticeView posted={posted[0]!} /></QueryClientProvider>);
    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain("Al geboekt via Loonfacturen boeken (lonen maart 2031)");
    expect(notice.textContent).toContain("Niet opnieuw boeken in Boekhouding");
    expect([periodLabel("2031-12"), periodLabel(null), periodLabel("2031")]).toEqual(["december 2031", null, null]);
  });
});
