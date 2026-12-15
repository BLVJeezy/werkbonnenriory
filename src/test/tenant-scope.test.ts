import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { mergeResults, tenantDb, TENANT_HEADER } from "@/lib/tenant.server";
import { ownSettings } from "@/lib/tenant-settings";
import { companyProfile, DEFAULT_COMPANY_PROFILE } from "@/lib/company-profile";
import { brandedMailHtml } from "@/lib/mail-html";
import { tenantStoragePath } from "@/lib/my-tenant";
import { DEFAULT_LOCKED_MODULES } from "@/lib/platform";
import { disabledModules } from "@/lib/modules";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

type Call = { table: string; op: string; value?: unknown; filters: [string, unknown][]; headers: Record<string, string> };

/** Nagebootste verbinding met volledige rechten: onthoudt elke aanvraag zoals ze naar de database zou gaan. */
function fakeAdmin() {
  const calls: Call[] = [];
  const builder = (call: Call) => {
    const b = {
      eq: (column: string, value: unknown) => { call.filters.push([column, value]); return b; },
      gt: (column: string, value: unknown) => { call.filters.push([`${column}>`, value]); return b; },
      setHeader: (name: string, value: string) => { call.headers[name] = value; return b; },
      select: () => b,
    };
    return b;
  };
  const start = (table: string, op: string, value?: unknown) => { const call: Call = { table, op, value, filters: [], headers: {} }; calls.push(call); return builder(call); };
  return {
    calls,
    from: (table: string) => ({
      select: () => start(table, "select"),
      update: (value: unknown) => start(table, "update", value),
      delete: () => start(table, "delete"),
      insert: (value: unknown) => start(table, "insert", value),
      upsert: (value: unknown) => start(table, "upsert", value),
    }),
    rpc: (name: string, args?: unknown) => start(name, "rpc", args),
    storage: { marker: "opslag" },
  };
}

describe("verbinding met volledige rechten, beperkt tot één bedrijf", () => {
  it("leest, wijzigt en wist alleen binnen het eigen bedrijf", () => {
    const admin = fakeAdmin();
    const db = tenantDb(admin, A);
    db.from("invoices").select().eq("status", "open");
    db.from("invoices").update({ status: "betaald" }).eq("id", "x");
    db.from("invoices").delete().eq("id", "x");
    for (const call of admin.calls) {
      expect(call.filters[0], call.op).toEqual(["tenant_id", A]);
      expect(call.headers[TENANT_HEADER]).toBe(A);
    }
    expect(admin.calls.map((c) => c.op)).toEqual(["select", "update", "delete"]);
  });

  it("nieuwe rijen krijgen het eigen bedrijf, ook als de code een ander bedrijf meegeeft", () => {
    const admin = fakeAdmin();
    const db = tenantDb(admin, A);
    db.from("work_orders").insert({ customer_name: "Fictief", tenant_id: B });
    db.from("work_orders").upsert([{ customer_name: "Een" }, { customer_name: "Twee" }]);
    expect(admin.calls[0]?.value).toEqual({ customer_name: "Fictief", tenant_id: A });
    expect(admin.calls[1]?.value).toEqual([{ customer_name: "Een", tenant_id: A }, { customer_name: "Twee", tenant_id: A }]);
  });

  it("databasefuncties dragen het bedrijf mee, zodat hun rijen bij hetzelfde bedrijf belanden", () => {
    const admin = fakeAdmin();
    tenantDb(admin, A).rpc("ingest_purchase_document", { p: 1 });
    expect(admin.calls[0]?.headers[TENANT_HEADER]).toBe(A);
  });

  it("twee bedrijven delen niets: elk ziet alleen zijn eigen filter", () => {
    const admin = fakeAdmin();
    tenantDb(admin, A).from("settings").select();
    tenantDb(admin, B).from("settings").select();
    expect(admin.calls.map((c) => c.filters[0]?.[1])).toEqual([A, B]);
  });

  it("de bedrijvenlijst zelf blijft leesbaar en de rest van de verbinding ongewijzigd", () => {
    const admin = fakeAdmin();
    const db = tenantDb(admin, A);
    db.from("tenants").select().eq("status", "open");
    expect(admin.calls[0]?.filters).toEqual([["status", "open"]]);
    expect(db.storage).toEqual({ marker: "opslag" });
  });

  it("weigert te werken zonder geldig bedrijf", () => {
    expect(() => tenantDb(fakeAdmin(), "")).toThrow("Bedrijf onbekend");
    expect(() => tenantDb(fakeAdmin(), "1 or 1=1")).toThrow("Bedrijf onbekend");
  });
});

describe("resultaten van geplande taken", () => {
  it("één bedrijf: het resultaat blijft exact wat het was", () => {
    const result = { matched: 2, errors: ["x"], skipped: "mailbox niet gekoppeld" };
    expect(mergeResults([result])).toBe(result);
  });
  it("meerdere bedrijven: getallen opgeteld, lijsten aaneengeregen", () => {
    expect(mergeResults([{ sent: 1, errors: ["a"] }, { sent: 2, errors: ["b"] }])).toEqual({ sent: 3, errors: ["a", "b"] });
  });
});

describe("instellingen van het eigen bedrijf", () => {
  const query = () => { const filters: unknown[][] = []; const q = { filters, eq: (c: string, v: unknown) => { filters.push([c, v]); return q; }, gt: (c: string, v: unknown) => { filters.push([`${c}>`, v]); return q; } }; return q; };
  it("met een bedrijf: uitdrukkelijk die rij", () => {
    expect(ownSettings(query(), A).filters).toEqual([["tenant_id", A]]);
  });
  it("zonder bedrijf: geen vaste rij 1, de database bepaalt welke rij zichtbaar is", () => {
    expect(ownSettings(query()).filters).toEqual([["id>", 0]]);
  });

  it("geen enkel bestand verwijst nog naar een vaste instellingenrij of 'de eerste rij'", () => {
    const root = path.resolve(__dirname, "..");
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
      const file = path.join(dir, name);
      return statSync(file).isDirectory() ? walk(file) : [file];
    });
    const offenders = walk(root)
      .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.|[\\/]integrations[\\/]|bedrijven|[\\/]test[\\/]/.test(f))
      .filter((f) => /from\((["'])settings\1\)[^;]{0,600}?(\.eq\((["'])id\3,\s*1\)|\.limit\(1\))/.test(readFileSync(f, "utf8")))
      .map((f) => path.relative(root, f));
    expect(offenders).toEqual([]);
  });

  it("de nummering telt per bedrijf en nooit meer op rij 1", () => {
    const sql = readFileSync(path.resolve(__dirname, "../../drizzle/migrations/0189_tenant_numbering.sql"), "utf8").replace(/--.*$/gm, "");
    expect(sql).not.toMatch(/WHERE\s+id\s*=\s*1/i);
    expect(sql).not.toMatch(/nextval\(/i);
    expect(sql.match(/WHERE tenant_id\s*=\s*t\b/gi)?.length).toBeGreaterThanOrEqual(4);
    expect(sql).toMatch(/RAISE EXCEPTION 'tenant_numbering: tellers wijken af/);
  });
});

describe("volledige rechten buiten de bedrijfsgrens", () => {
  // Alleen deze bestanden mogen de verbinding met volledige rechten rechtstreeks openen. Elk nieuw bestand hoort
  // `adminDbForUser`, `tenantDb` of `runPerTenant` te gebruiken, anders leest of schrijft het over bedrijven heen.
  const ALLOWED: Record<string, string> = {
    "lib/tenant.server.ts": "de afbakening zelf",
    "lib/appUserConnections.server.ts": "koppeling per gebruiker, met het bedrijf van die gebruiker",
    "lib/payment-reminders.functions.ts": "beperkt de verbinding meteen tot het bedrijf van de beheerder",
    "lib/document-tracking.server.ts": "verslag krijgt het bedrijf van het brondocument",
    "lib/communications.functions.ts": "alleen bestandsopslag (volgt in de opslagstap)",
    "lib/quotes.functions.ts": "mailafzender: zoekt de beheerders van het eigen bedrijf",
    "lib/platform.functions.ts": "platformbeheer: maakt de eerste login van een nieuw bedrijf, meteen binnen dat bedrijf",
    "lib/appointments.server.ts": "afzender uit het bedrijf van de taak",
    "lib/tenant-mailbox.server.ts": "leest alleen het afzenderadres van het opgegeven bedrijf (filtert zelf op bedrijf)",
  };
  // Aparte, niet-ingeschakelde of Riory-eigen blokken met een eigen vrijgave: tijdklok, loonverwerking, Lovable-facturen.
  const SEPARATE = /^lib\/(tikklok|payroll|payroll-booking|vendor-invoice|bedrijven)\//;

  it("geen serverbestand opent volledige rechten zonder bedrijfsgrens, behalve de benoemde uitzonderingen", () => {
    const root = path.resolve(__dirname, "..");
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
      const file = path.join(dir, name);
      return statSync(file).isDirectory() ? walk(file) : [file];
    });
    const direct = walk(path.join(root, "lib"))
      .filter((f) => /\.ts$/.test(f) && !/\.test\./.test(f))
      .map((f) => ({ rel: path.relative(root, f).split(path.sep).join("/"), text: readFileSync(f, "utf8") }))
      .filter(({ rel, text }) => !SEPARATE.test(rel) && /integrations\/supabase\/client\.server/.test(text))
      .map(({ rel }) => rel)
      .sort();
    expect(direct).toEqual(Object.keys(ALLOWED).sort());
  });
});


describe("openbare ingangen blijven binnen één bedrijf", () => {
  const src = path.resolve(__dirname, "..");
  const read = (rel: string) => readFileSync(path.join(src, rel), "utf8");

  it("links met een geheim token en koppelingen met een gedeelde sleutel openen nooit de onbegrensde verbinding", () => {
    const files = [
      "routes/api/public/reviews/invoices.ts", "routes/api/public/reviews/werkbonnen.ts",
      "routes/api/public/attribution/invoices.ts", "routes/api/public/bookkeeping/sales.ts",
      "routes/api/public/portal/$action.ts", "routes/api/public/mail-open/$token.ts", "routes/document.$token.tsx",
      "lib/appointments.functions.ts", "lib/crew-invitation.functions.ts", "lib/videos.functions.ts",
      "lib/work-order-signing.functions.ts", "lib/newsletters.functions.ts",
    ];
    for (const file of files) {
      const text = read(file);
      expect(text, file).not.toMatch(/integrations\/supabase\/client\.server/);
      expect(text, file).toMatch(/homeTenantDb|tenantDbForRow|tenantDbForToken|invitationDb|adminDbForUser/);
    }
  });

  it("de openbare offertelink zoekt eerst het bedrijf van de offerte", () => {
    const text = read("lib/quotes.functions.ts");
    const publicPart = text.slice(text.indexOf("export const getQuoteByToken"), text.indexOf("export const deleteQuote"));
    expect(publicPart).not.toMatch(/client\.server/);
    expect(publicPart.match(/tenantDbForRow\("quotes", "token"/g)?.length).toBe(2);
  });

  it("review- en attributiefeed en de uitschrijflink filteren in de database op bedrijf", () => {
    const sql = read("../drizzle/migrations/0190_tenant_public_entries.sql");
    expect(sql).toMatch(/w\.tenant_id = \(SELECT public\.default_tenant_id\(\)\)/);
    expect(sql).toMatch(/i\.tenant_id = \(SELECT public\.default_tenant_id\(\)\)/);
    expect(sql).toMatch(/WHERE email=v_email AND tenant_id=v_tenant/);
    expect(sql).not.toMatch(/\bDROP\b|\bGRANT\b|CREATE POLICY/i);
  });
});

describe("een tweede bedrijf neemt niets over van het eerste", () => {
  const src = path.resolve(__dirname, "..");
  const read = (rel: string) => readFileSync(path.join(src, rel), "utf8");
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    return statSync(file).isDirectory() ? walk(file) : [file];
  });

  it("bedrijfsgegevens van een ander bedrijf vallen nooit terug op die van Riory", () => {
    const own = companyProfile({ profile_fallback: false, company_name: "Fictief bv", company_vat: "BE0123456789", company_street: "Proefstraat" });
    expect(own).toEqual({ street: "Proefstraat", houseNumber: "", postalCode: "", city: "", email: "", website: "", phone: "", ownBrand: { name: "Fictief bv", vat: "BE0123456789" } });
    expect(JSON.stringify(own)).not.toMatch(/Natveld|Bilzen|riory/i);
    // Het eerste bedrijf behoudt zijn terugval exact.
    expect(companyProfile({ company_street: "" })).toEqual(DEFAULT_COMPANY_PROFILE);
    expect(companyProfile({ profile_fallback: true })).toEqual(DEFAULT_COMPANY_PROFILE);
  });

  it("een klantmail van een ander bedrijf draagt geen naam, logo, adres of btw-nummer van Riory", () => {
    const html = brandedMailHtml("Beste klant\n\nUw afspraak is bevestigd.", undefined, null, null, companyProfile({ profile_fallback: false, company_name: "Fictief bv", company_vat: "BE0123456789", company_street: "Proefstraat", company_house_number: "1", company_postal_code: "1000", company_city: "Brussel", company_email: "info@fictief.example" }));
    expect(html).toContain("Fictief bv");
    expect(html).toContain("info@fictief.example");
    expect(html).not.toMatch(/riory|0840|Natveld|Bilzen/i);
  });

  it("elke lezing van bedrijfsgegevens met een kolomlijst vraagt ook of terugval is toegelaten", () => {
    const files = walk(path.join(src, "lib")).concat(walk(path.join(src, "components"))).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f));
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/from\(["']settings["']\)\s*\.select\(["']([^"']+)["']\)/g)) {
        if (/company_street/.test(m[1] as string)) expect(m[1], file).toMatch(/profile_fallback/);
      }
    }
  });

  it("bestanden van een ander bedrijf krijgen een eigen map; die van het eerste bedrijf houden hun pad", () => {
    expect(tenantStoragePath({ id: A, isHome: true }, "abc/foto.jpg")).toBe("abc/foto.jpg");
    expect(tenantStoragePath({ id: B, isHome: false }, "abc/foto.jpg")).toBe(`t/${B}/abc/foto.jpg`);
  });

  it("tijdklok, loonverwerking, Lovable-facturen en Simpla zijn op de server alleen voor het eerste bedrijf", () => {
    const files = walk(path.join(src, "lib")).map((f) => path.relative(src, f).split(path.sep).join("/"))
      .filter((rel) => /^lib\/(tikklok|payroll|vendor-invoice)\/.*\.functions\.ts$/.test(rel) || /^lib\/(simpla-[a-z-]+|intervention-map)\.functions\.ts$/.test(rel));
    expect(files.length).toBeGreaterThan(10);
    for (const rel of files) {
      const text = read(rel);
      const all = text.match(/\.middleware\(\[requireSupabaseAuth/g)?.length ?? 0;
      const guarded = text.match(/\.middleware\(\[requireSupabaseAuth, requireHomeTenant/g)?.length ?? 0;
      expect(guarded, rel).toBe(all);
    }
  });

  it("een nieuw bedrijf start zonder de onderdelen die op Riory-koppelingen of -teksten draaien", () => {
    expect([...disabledModules(DEFAULT_LOCKED_MODULES)].sort()).toEqual(["boekhouding", "contracten", "interventiekaart", "loon", "medewerkers", "nieuwsbrieven"]);
  });

  it("de nieuwe tikkloktabellen zijn per bedrijf afgeschermd en hun beheerfuncties werken alleen in het eigen bedrijf", () => {
    const sql = read("../drizzle/migrations/0206_tikklok_full_rollout.sql");
    for (const table of ["tk_overtime_week_notes", "tk_employee_clock_access", "tk_clock_access_events", "tk_calendar_event_reminders"]) {
      expect(sql, table).toContain(`CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON public.${table} `);
      expect(sql, table).toContain(`CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON public.${table} `);
    }
    for (const table of ["tk_overtime_week_notes", "tk_employee_clock_access", "tk_clock_access_events", "tk_calendar_event_reminders", "tk_clock_settings"]) {
      expect(sql, table).toContain(`CREATE POLICY tenant_isolation ON public.${table} AS RESTRICTIVE`);
      expect(sql, table).toContain(`CREATE POLICY home_only ON public.${table} AS RESTRICTIVE`);
    }
    // De overschakeling staat per bedrijf en nooit in één gedeelde rij.
    expect(sql).toContain("tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id)");
    expect(sql).not.toMatch(/tk_clock_settings WHERE id\b/);
    // Een beheerder van een ander bedrijf vindt de medewerker niet eens.
    expect(sql).toContain("WHERE id = p_employee_id AND tenant_id = public.current_tenant_id() FOR UPDATE");
    expect(sql).toContain("WHERE e.tenant_id = public.current_tenant_id()\n  ORDER BY e.active DESC, e.name;");
    expect(sql).toContain("WHERE v.tenant_id = public.current_tenant_id() AND (");
    expect(sql).not.toMatch(/DROP TABLE|DROP COLUMN|TRUNCATE|DROP POLICY/i);
  });

  it("de afschermingsmigratie houdt verwijzingen, bestanden en automatische koppelingen binnen één bedrijf", () => {
    const sql = read("../drizzle/migrations/0191_tenant_hardening.sql");
    expect(sql).toMatch(/CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE/);
    expect(sql).toMatch(/Gegevens kunnen niet naar een ander bedrijf verhuizen/);
    expect(sql).toMatch(/CREATE POLICY tenant_isolation ON storage\.objects AS RESTRICTIVE/);
    expect(sql).toMatch(/CREATE POLICY home_only ON public\./);
    expect(sql).toMatch(/ON CONFLICT\(tenant_id,identity_key\)/);
    expect(sql).toMatch(/w\.tenant_id = public\.current_tenant_id\(\)/);
    expect(sql).toMatch(/IF NOT public\.is_platform_admin\(\) THEN RAISE EXCEPTION/);
    expect(sql).not.toMatch(/DROP TABLE|DROP COLUMN|TRUNCATE|DROP POLICY/i);
  });

  it("het beheerportaal is alleen voor globale beheerders: een bedrijfslogin wordt het nooit en werkt nooit in een ander bedrijf", () => {
    const sql = read("../drizzle/migrations/0192_platform_global_login.sql");
    expect(sql).toMatch(/Een login van een bedrijf kan geen globale beheerder worden/);
    expect(sql).toMatch(/Een globale beheerder kan niet aan een bedrijf gekoppeld worden/);
    expect(sql).toMatch(/IF NOT public\.is_global_admin\(auth\.uid\(\)\) THEN\s+RAISE EXCEPTION 'Deze login hoort bij een bedrijf/);
    expect(sql).toMatch(/Er moet minstens één globale beheerder overblijven/);
    const portal = read("routes/platform.tsx");
    expect(portal).toMatch(/createFileRoute\("\/platform"\)/);
    expect(portal).toMatch(/rpc\("is_platform_admin"\)[\s\S]{0,120}redirect\(\{ to: "\/" \}\)/);
    expect(read("lib/platform.functions.ts")).toMatch(/rpc\("platform_add_admin"/);
  });
});
