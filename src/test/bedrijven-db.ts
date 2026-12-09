import { PGlite } from "@electric-sql/pglite";
import migration from "../../drizzle/pending/bedrijven_pilot.sql?raw";
import newsletterSchema from "../../docs/pending/bedrijven-newsletter-provider.sql?raw";
import platformSchema from "../../docs/pending/bedrijven-platform-admin.sql?raw";
import { PLATFORM_RPCS } from "../lib/bedrijven/platform/transport";
import type { PlatformTransport } from "../lib/bedrijven/platform/transport";
import { PILOT_RPCS, PILOT_TABLES, signInFailed, toPilotError, type PilotTransport } from "../lib/bedrijven/transport";

/**
 * Geïsoleerde testdatabase in het geheugen voor de bedrijvenomgeving: een lege "aparte backend"
 * met alleen de rollen en de loginfunctie die zo'n backend heeft, en daarop het klaargezette
 * databasebestand. Twee verzonnen bedrijven; geen enkele bestaande klant, naam of login.
 */
export const bz = {
  ownerA: "10000000-0000-4000-8000-0000000000a1",
  plannerA: "10000000-0000-4000-8000-0000000000a2",
  techA1: "10000000-0000-4000-8000-0000000000a3",
  techA2: "10000000-0000-4000-8000-0000000000a4",
  ownerB: "10000000-0000-4000-8000-0000000000b1",
  techB: "10000000-0000-4000-8000-0000000000b2",
  /** Zaakvoerder van A en tegelijk uitvoerder bij B. */
  both: "10000000-0000-4000-8000-0000000000c1",
  /** Heeft een login maar geen enkel lidmaatschap. */
  stranger: "10000000-0000-4000-8000-0000000000d1",
  /** Platformbeheerder: geen lid van een bedrijf. */
  platformAdmin: "10000000-0000-4000-8000-0000000000e1",
} as const;

export const bzAccounts: Record<string, string> = {
  "zaakvoerder@dakwerken-voorbeeld.test": bz.ownerA,
  "planner@dakwerken-voorbeeld.test": bz.plannerA,
  "uitvoerder1@dakwerken-voorbeeld.test": bz.techA1,
  "uitvoerder2@dakwerken-voorbeeld.test": bz.techA2,
  "zaakvoerder@tuinaanleg-voorbeeld.test": bz.ownerB,
  "uitvoerder@tuinaanleg-voorbeeld.test": bz.techB,
  "dubbel@voorbeeld.test": bz.both,
  "zonder-bedrijf@voorbeeld.test": bz.stranger,
  "beheer@platform-voorbeeld.test": bz.platformAdmin,
};
export const BZ_PLATFORM_ADMIN_EMAIL = "beheer@platform-voorbeeld.test";
export const BZ_PASSWORD = "Fixture-wachtwoord-1";

export const bzBackend = `
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
GRANT SELECT ON auth.users TO service_role;
`;

/** Aanmaak zoals de platformbeheerder het doet: logins bestaan al, bedrijven en leden via de platformfuncties. */
export const bzSeed = `
INSERT INTO auth.users (id, email) VALUES ${Object.entries(bzAccounts).map(([email, id]) => `('${id}', '${email}')`).join(", ")};
SET ROLE service_role;
SELECT public.platform_create_company('Dakwerken Voorbeeld', 'BE 0000.000.097', '${bz.ownerA}', 'Zaakvoerder A');
SELECT public.platform_create_company('Tuinaanleg Voorbeeld', NULL, '${bz.ownerB}', 'Zaakvoerder B');
INSERT INTO public.platform_admins (user_id, display_name) VALUES ('${bz.platformAdmin}', 'Beheerder Voorbeeld');
RESET ROLE;
`;

export type BzDb = {
  db: PGlite;
  companyA: string;
  companyB: string;
  as: <T = Record<string, unknown>>(userId: string, sql: string) => Promise<T[]>;
  anon: <T = Record<string, unknown>>(sql: string) => Promise<T[]>;
  /** Zoals de platformbeheerder in de databaseconsole van het pilotproject. */
  platform: <T = Record<string, unknown>>(sql: string) => Promise<T[]>;
  /** Databasebeheerder, alleen om in tests de toestand te controleren. */
  root: <T = Record<string, unknown>>(sql: string) => Promise<T[]>;
  close: () => Promise<void>;
};

export async function createBzDb(): Promise<BzDb> {
  const db = new PGlite();
  await db.exec(bzBackend);
  await db.exec(migration);
  await db.exec(newsletterSchema);
  await db.exec(platformSchema);
  await db.exec(bzSeed);
  // Eén verbinding: elke vraag wisselt van rol, dus ze lopen na elkaar.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T,>(job: () => Promise<T>): Promise<T> => {
    const next = queue.then(job, job);
    queue = next.catch(() => undefined);
    return next;
  };
  const run = <T,>(role: string | null, userId: string, sql: string) => inTurn(async () => {
    if (role) await db.exec(`SET ROLE ${role}; SELECT set_config('request.jwt.claim.sub', '${userId}', false);`);
    try {
      return (await db.query<T>(sql)).rows;
    } finally {
      await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`);
    }
  });
  const root = <T,>(sql: string) => run<T>(null, "", sql);
  const idOf = async (name: string) => (await root<{ id: string }>(`SELECT id FROM public.companies WHERE name = '${name}'`))[0]!.id;
  const out: BzDb = {
    db, root,
    companyA: await idOf("Dakwerken Voorbeeld"),
    companyB: await idOf("Tuinaanleg Voorbeeld"),
    as: (userId, sql) => run("authenticated", userId, sql),
    anon: (sql) => run("anon", "", sql),
    platform: (sql) => run("service_role", "", sql),
    close: () => db.close(),
  };
  const add = (company: string, user: string, role: string, name: string) =>
    out.platform(`SELECT public.platform_add_member('${company}', '${user}', '${role}', '${name}')`);
  await add(out.companyA, bz.plannerA, "planner", "Planner A");
  await add(out.companyA, bz.techA1, "technician", "Uitvoerder A1");
  await add(out.companyA, bz.techA2, "technician", "Uitvoerder A2");
  await add(out.companyA, bz.both, "owner", "Dubbel");
  await add(out.companyB, bz.techB, "technician", "Uitvoerder B");
  await add(out.companyB, bz.both, "technician", "Dubbel");
  return out;
}

const ident = (value: string) => {
  if (!/^[a-z_]+$/.test(value)) throw new Error(`Ongeldige naam: ${value}`);
  return value;
};
const literal = (value: unknown): string => {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "object") return `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;
  return `'${String(value).replaceAll("'", "''")}'`;
};

const testAuth = (onChange?: (user: string | null) => void) => {
  let user: string | null = null;
  const listeners = new Set<() => void>();
  const change = (next: string | null) => {
    user = next;
    onChange?.(next);
    listeners.forEach((l) => l());
  };
  const auth: PilotTransport["auth"] = {
    userId: async () => user,
    async signIn(email, password) {
      const id = bzAccounts[email.toLowerCase()];
      if (!id || password !== BZ_PASSWORD) throw signInFailed();
      change(id);
    },
    async signOut() { change(null); },
    onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
  return { auth, change, current: () => user };
};

/** Verbinding van het platformbeheer tegen de testdatabase: alleen de benoemde beheerfuncties, met de rol van de login. */
export function createPlatformTestTransport(p: BzDb): PlatformTransport & { loginAs: (userId: string | null) => void } {
  const session = testAuth();
  return {
    loginAs: session.change,
    auth: session.auth,
    async rpc<T>(fn: string, args: Record<string, unknown>) {
      if (!(PLATFORM_RPCS as readonly string[]).includes(fn)) throw new Error(`Functie niet toegelaten: ${fn}`);
      const list = Object.entries(args).map(([k, v]) => `${ident(k)} => ${Array.isArray(v) ? `ARRAY[${v.map(literal).join(", ")}]::text[]` : literal(v)}`).join(", ");
      const user = session.current();
      try {
        const rows = user ? await p.as<{ v: unknown }>(user, `SELECT public.${fn}(${list}) AS v`) : await p.anon<{ v: unknown }>(`SELECT public.${fn}(${list}) AS v`);
        return (rows[0]?.v ?? null) as T;
      } catch (error) {
        throw toPilotError(error as { message?: string; code?: string });
      }
    },
  };
}

/**
 * Dezelfde twee bewerkingen als de echte verbinding (lezen per tabel, benoemde functie aanroepen),
 * maar tegen de testdatabase en met de rol die bij de login hoort: bezoeker of ingelogde gebruiker.
 * Er wordt niets nagebootst aan de rechten zelf; die beslist de database.
 */
export function createTestTransport(p: BzDb): PilotTransport & { loginAs: (userId: string | null) => void } {
  let user: string | null = null;
  const listeners = new Set<() => void>();
  const exec = async <T,>(sql: string): Promise<T[]> => {
    try {
      return user ? await p.as<T>(user, sql) : await p.anon<T>(sql);
    } catch (error) {
      throw toPilotError(error as { message?: string; code?: string });
    }
  };
  const change = (next: string | null) => {
    user = next;
    listeners.forEach((l) => l());
  };
  return {
    loginAs: change,
    auth: {
      userId: async () => user,
      async signIn(email, password) {
        const id = bzAccounts[email.toLowerCase()];
        if (!id || password !== BZ_PASSWORD) throw signInFailed();
        change(id);
      },
      async signOut() { change(null); },
      onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    },
    select<T>(table: string, query: Parameters<PilotTransport["select"]>[1]) {
      if (!(PILOT_TABLES as readonly string[]).includes(table)) throw new Error(`Tabel niet toegelaten: ${table}`);
      const where = Object.entries(query.eq ?? {}).map(([k, v]) => `${ident(k)} = ${literal(v)}`);
      if (query.isNull) where.push(`${ident(query.isNull)} IS NULL`);
      if (query.between) where.push(`${ident(query.between.column)} BETWEEN ${literal(query.between.from)} AND ${literal(query.between.to)}`);
      const order = (query.order ?? []).map((o) => `${ident(o.column)} ${o.ascending === false ? "DESC" : "ASC"}`);
      return exec<T>(`SELECT ${query.columns.split(",").map(ident).join(", ")} FROM public.${table}${where.length ? ` WHERE ${where.join(" AND ")}` : ""}${order.length ? ` ORDER BY ${order.join(", ")}` : ""}`);
    },
    async rpc<T>(fn: string, args: Record<string, unknown>) {
      if (!(PILOT_RPCS as readonly string[]).includes(fn)) throw new Error(`Functie niet toegelaten: ${fn}`);
      const list = Object.entries(args).map(([k, v]) => `${ident(k)} => ${literal(v)}`).join(", ");
      if (fn === "company_my_jobs") return (await exec(`SELECT * FROM public.${fn}(${list})`)) as T;
      const rows = await exec<{ v: unknown }>(`SELECT public.${fn}(${list}) AS v`);
      return (rows[0]?.v || null) as T;
    },
  };
}
