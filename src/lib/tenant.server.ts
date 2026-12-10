/**
 * Werken per bedrijf in code die met volledige rechten draait (geplande taken, mailverzending).
 * Daar schermt de database niets af, dus moet de code zelf zeggen voor welk bedrijf ze werkt.
 */
export const TENANT_HEADER = "x-tenant-id";

/** Tabellen zonder bedrijfskenmerk: de bedrijvenlijst zelf en de platformbeheerders. */
const UNSCOPED = new Set(["tenants", "platform_admins"]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Row = Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const stamp = (value: Row | Row[], tenantId: string) =>
  Array.isArray(value) ? value.map((row) => ({ ...row, tenant_id: tenantId })) : { ...value, tenant_id: tenantId };

/**
 * Een databaseverbinding met volledige rechten die tot één bedrijf beperkt is:
 * lezen, wijzigen en wissen zien alleen de rijen van dat bedrijf, nieuwe rijen krijgen het bedrijf mee,
 * en elke aanvraag (ook databasefuncties) draagt het bedrijf in de x-tenant-id-header, zodat rijen die
 * de database zelf aanmaakt bij hetzelfde bedrijf terechtkomen. Bestandsopslag is hiermee nog niet afgebakend.
 */
export function tenantDb<C extends { from: (table: Any) => Any; rpc: (...args: Any[]) => Any }>(admin: C, tenantId: string): C {
  if (!UUID.test(tenantId)) throw new Error("Bedrijf onbekend");
  const tag = (builder: Any) => (typeof builder?.setHeader === "function" ? builder.setHeader(TENANT_HEADER, tenantId) : builder);
  const from = (table: string) => {
    const qb = admin.from(table);
    if (UNSCOPED.has(table)) return qb;
    return {
      select: (...args: Any[]) => tag(qb.select(...args)).eq("tenant_id", tenantId),
      update: (value: Row, ...args: Any[]) => tag(qb.update(value, ...args)).eq("tenant_id", tenantId),
      delete: (...args: Any[]) => tag(qb.delete(...args)).eq("tenant_id", tenantId),
      insert: (value: Row | Row[], ...args: Any[]) => tag(qb.insert(stamp(value, tenantId), ...args)),
      upsert: (value: Row | Row[], ...args: Any[]) => tag(qb.upsert(stamp(value, tenantId), ...args)),
    };
  };
  const rpc = (...args: Any[]) => tag(admin.rpc(...args));
  return new Proxy(admin as object, {
    get(target, prop) {
      if (prop === "from") return from;
      if (prop === "rpc") return rpc;
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as C;
}

/** Open bedrijven, oudste eerst. Het eerste is het bedrijf waarvan de koppelingen op serverniveau staan (Riory). */
export async function openTenantIds(admin: { from: (table: Any) => Any }): Promise<string[]> {
  const { data, error } = await admin.from("tenants").select("id").eq("status", "open").order("is_home", { ascending: false }).order("created_at").order("id");
  if (error) throw new Error("Bedrijven lezen mislukt");
  return ((data ?? []) as { id: string }[]).map((row) => row.id);
}

type Db = { from: (table: Any) => Any; rpc: (...args: Any[]) => Any };

/**
 * Voert een achtergrondtaak uit voor elk open bedrijf, telkens met een verbinding die tot dat bedrijf beperkt is.
 * Met één bedrijf gedraagt de taak zich exact zoals voorheen (een fout gaat gewoon door naar de aanroeper).
 * Met meerdere bedrijven houdt een fout bij één bedrijf de andere niet tegen; pas als ze allemaal mislukken, mislukt de taak.
 */
export async function runPerTenant<C extends Db, T>(admin: C, run: (db: C, tenantId: string) => Promise<T>): Promise<T[]> {
  const ids = await openTenantIds(admin);
  if (ids.length === 1) return [await run(tenantDb(admin, ids[0] as string), ids[0] as string)];
  const results: T[] = [];
  let lastError: unknown = null;
  for (const id of ids) {
    try { results.push(await run(tenantDb(admin, id), id)); }
    catch (e) { lastError = e; console.error("achtergrondtaak mislukt voor bedrijf", id); }
  }
  if (ids.length > 0 && results.length === 0) throw lastError;
  return results;
}

/**
 * Voor taken die een koppeling op serverniveau gebruiken (één sleutel voor de hele app, vandaag die van Riory):
 * die lopen uitsluitend voor het eerste bedrijf, zodat documenten van Riory nooit bij een ander bedrijf belanden.
 */
export async function runForHomeTenant<C extends Db, T>(admin: C, run: (db: C, tenantId: string) => Promise<T>): Promise<T> {
  const [home] = await openTenantIds(admin);
  if (!home) throw new Error("Geen open bedrijf");
  return run(tenantDb(admin, home), home);
}

/** Telt resultaten van meerdere bedrijven samen: getallen opgeteld, lijsten aaneengeregen. Eén resultaat blijft ongewijzigd. */
export function mergeResults<T>(results: T[]): T {
  if (results.length === 1) return results[0] as T;
  const out: Row = {};
  for (const result of results) {
    if (!result || typeof result !== "object") continue;
    for (const [key, value] of Object.entries(result as Row)) {
      const have = out[key];
      if (typeof value === "number" && (have === undefined || typeof have === "number")) out[key] = ((have as number | undefined) ?? 0) + value;
      else if (Array.isArray(value) && (have === undefined || Array.isArray(have))) out[key] = [...((have as unknown[] | undefined) ?? []), ...value];
      else if (have === undefined) out[key] = value;
    }
  }
  return out as T;
}

export type TenantScope = { tenantId?: string | null | undefined; userId?: string | null | undefined };

/**
 * Het bedrijf waarvoor iets gebeurt: dat van het brondocument als het bekend is, anders dat van de handelende gebruiker.
 * Is geen van beide bekend, dan alleen als er precies één open bedrijf bestaat; anders stopt het hier.
 */
export async function resolveTenantId(scope: TenantScope): Promise<string> {
  if (scope.tenantId) return scope.tenantId;
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  if (scope.userId) {
    const { data } = await supabaseAdmin.from("user_roles").select("tenant_id").eq("user_id", scope.userId).not("tenant_id", "is", null).order("tenant_id").limit(1);
    const own = data?.[0]?.tenant_id;
    if (own) {
      // Een gesloten bedrijf werkt niet meer, ook niet via functies met volledige rechten.
      const { data: tenant } = await supabaseAdmin.from("tenants").select("status").eq("id", own).maybeSingle();
      if (tenant?.status !== "open") throw new Error("Dit bedrijf is niet actief");
      return own;
    }
  }
  const ids = await openTenantIds(supabaseAdmin);
  if (ids.length === 1 && ids[0]) return ids[0];
  throw new Error("Bedrijf onbekend");
}

/** De beheerders van één bedrijf; hun gekoppelde mailbox is de afzender voor dat bedrijf. */
export async function tenantAdmins(scope: TenantScope): Promise<{ user_id: string }[]> {
  const tenantId = await resolveTenantId(scope);
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.from("user_roles").select("user_id").eq("role", "admin").eq("tenant_id", tenantId);
  if (error) throw new Error("Beheerders lezen mislukt");
  // Een globale beheerder die tijdelijk in dit bedrijf werkt, is geen beheerder van het bedrijf (geen afzender, geen meldingen).
  const { data: global } = await supabaseAdmin.from("platform_admins").select("user_id").eq("company_login", false);
  const skip = new Set((global ?? []).map((g: { user_id: string }) => g.user_id));
  return (data ?? []).filter((a: { user_id: string }) => !skip.has(a.user_id));
}

/**
 * Volledige rechten voor een aangemelde gebruiker, beperkt tot zijn eigen bedrijf. Gebruik dit in elke serverfunctie
 * die de gewone toegangsregels moet omzeilen (logins aanmaken, uitnodigingen): zo kan ze nooit bij een ander bedrijf lezen
 * of schrijven, en krijgt alles wat ze aanmaakt (ook een nieuwe rol) het bedrijf van de handelende gebruiker.
 */
export async function adminDbForUser(userId: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return tenantDb(supabaseAdmin, await resolveTenantId({ userId }));
}

/** Volledige rechten, beperkt tot één bekend bedrijf: voor servercode die het bedrijf uit een document of taak kent. */
export async function adminDbForTenant(tenantId: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return tenantDb(supabaseAdmin, tenantId);
}

/**
 * Voor openbare links (ondertekenen, afspraak, document, filmpje, uitnodiging): het geheime token wijst één rij aan,
 * en al het verdere werk blijft binnen het bedrijf van die rij. Geen rij (of een token dat bij meer dan één rij past)
 * geeft null, zodat de aanroeper de link als ongeldig behandelt.
 */
export async function tenantDbForRow(table: string, column: string, value: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await (supabaseAdmin as Any).from(table).select("tenant_id").eq(column, value).maybeSingle();
  const tenantId = (data as { tenant_id?: string | null } | null)?.tenant_id;
  if (error || !tenantId) return null;
  return { db: tenantDb(supabaseAdmin, tenantId), tenantId };
}

/**
 * Volledige rechten voor koppelingen met één sleutel voor de hele app (reviews, attributie, boekhoudfeed, klantportaal
 * op www.riory.be): uitsluitend het eerste bedrijf, zodat zo'n sleutel nooit gegevens van een ander bedrijf opent.
 */
export async function homeTenantDb() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return runForHomeTenant(supabaseAdmin, async (db) => db);
}

/** Of dit het eerste bedrijf is: het bedrijf waarvan de koppelingen op serverniveau zijn (Peppol, sms, Simpla, tijdklok). */
export async function isHomeTenant(tenantId: string | null | undefined): Promise<boolean> {
  if (!tenantId) return false;
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data } = await supabaseAdmin.from("tenants").select("is_home").eq("id", tenantId).maybeSingle();
  return data?.is_home === true;
}

export async function isHomeUser(userId: string): Promise<boolean> {
  try { return await isHomeTenant(await resolveTenantId({ userId })); } catch { return false; }
}

/** Weigert een onderdeel dat op een koppeling van het eerste bedrijf draait voor gebruikers van een ander bedrijf. */
export async function assertHomeUser(userId: string, feature: string): Promise<void> {
  if (!(await isHomeUser(userId))) throw new Error(`${feature} is voor dit bedrijf nog niet gekoppeld.`);
}

/** Voorvoegsel voor bestandspaden: leeg voor het eerste bedrijf (bestaande paden), anders t/<bedrijf>/. */
export async function storagePrefix(tenantId: string): Promise<string> {
  return (await isHomeTenant(tenantId)) ? "" : `t/${tenantId}/`;
}
export async function storagePrefixForUser(userId: string): Promise<string> {
  return storagePrefix(await resolveTenantId({ userId }));
}
