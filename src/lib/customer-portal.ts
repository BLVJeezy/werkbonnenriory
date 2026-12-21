/** The customer portal lives on the official website, next to the Riory admin. */
export const PORTAL_PUBLIC_URL = "https://www.riory.be/klantportaal";
export const RIORY_WEBSITE_URL = "https://www.riory.be";

/** Origins allowed to call the portal API (riory.be and its Vercel previews). */
export function portalOriginAllowed(origin: string | null | undefined): boolean {
  if (!origin) return false;
  return (
    origin === "https://www.riory.be" ||
    origin === "https://riory.be" ||
    /^https:\/\/riory-[a-z0-9-]+-blvjeezys-projects\.vercel\.app$/.test(origin)
  );
}

export type PortalAppointmentInput = {
  description: string;
  preferredWindow?: string | undefined;
  contactPhone?: string | undefined;
  urgent?: boolean | undefined;
};

export function buildPortalAppointmentDescription(input: PortalAppointmentInput): string {
  const parts: string[] = [input.description.trim()];
  if (input.preferredWindow?.trim()) {
    parts.push(`Voorkeur moment: ${input.preferredWindow.trim()}`);
  }
  if (input.contactPhone?.trim()) {
    parts.push(`Contacttelefoon aanvraag: ${input.contactPhone.trim()}`);
  }
  if (input.urgent) {
    parts.push("Aangeduid als dringend door klant.");
  }
  parts.push("[Aangevraagd via klantenportaal]");
  return parts.join("\n");
}
// ---------------------------------------------------------------------------
// Inloggen met het e-mailadres van bestaande facturen/werkbonnen (magic link)
// ---------------------------------------------------------------------------

export const PORTAL_LOGIN_MIN_GAP_SECONDS = 120;
export const PORTAL_LOGIN_MAX_PER_DAY = 5;

export function normalizePortalEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Escape a literal value for a PostgREST ilike filter so it only matches exactly (case-insensitive). */
export function escapeIlike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export function validPortalLoginToken(token: string): boolean {
  // Auth hashes are opaque: deployments can prefix/version them or use different hash lengths.
  return /^[a-zA-Z0-9_-]{32,512}$/.test(token);
}

/** One-time login link; the token lives in the hash so it never reaches server logs or referrers. */
export function buildPortalLoginUrl(tokenHash: string): string {
  if (!validPortalLoginToken(tokenHash)) throw new Error("Ongeldige inlogcode");
  return `${PORTAL_PUBLIC_URL}#login=${tokenHash}`;
}

/** Rate limit per address: at most one mail every 2 minutes and 5 per 24 hours. */
export function portalLoginAllowed(
  log: readonly string[] | null | undefined,
  now = new Date(),
): boolean {
  const times = (log ?? []).map((t) => new Date(t).getTime()).filter((t) => !Number.isNaN(t));
  const nowMs = now.getTime();
  if (times.some((t) => nowMs - t < PORTAL_LOGIN_MIN_GAP_SECONDS * 1000)) return false;
  return times.filter((t) => nowMs - t < 24 * 3600 * 1000).length < PORTAL_LOGIN_MAX_PER_DAY;
}

/** Keep only the last 24 hours of login-mail timestamps, plus the new one. */
export function nextPortalLoginLog(
  log: readonly string[] | null | undefined,
  now = new Date(),
): string[] {
  const keep = (log ?? []).filter((t) => {
    const ms = new Date(t).getTime();
    return !Number.isNaN(ms) && now.getTime() - ms < 24 * 3600 * 1000;
  });
  return [...keep, now.toISOString()].slice(-PORTAL_LOGIN_MAX_PER_DAY);
}

/** PostgREST treats `*` as a wildcard that cannot be escaped, so such addresses are refused outright. */
/**
 * Test phase: only these addresses may use the portal. Set to null to open it to every customer.
 */
/**
 * Demo-only logins: no Supabase user, no customer data, never any mail. They sign in with the
 * password in the PORTAL_DEMO_PASSWORD secret and only ever see the in-memory example history.
 */
export const PORTAL_DEMO_ONLY_EMAILS: readonly string[] = ["test@mail.com"];

export const PORTAL_TEST_ALLOWLIST: readonly string[] | null = [
  "jasonbalongo@gmail.com",
  // Jason's own test login as an ordinary customer (no admin role, no demo data): klantnr 003239.
  "jasonbalongo14@gmail.com",
  // Riory's own mailbox (also an admin login): portal access via an explicit admin grant on
  // the customer file "Riory bv" (#003086), so Yordi can test the portal with his own password.
  "info@riory.be",
  ...PORTAL_DEMO_ONLY_EMAILS,
  // First five real customers (Nov 2026): their portal account is created on their first login
  // and everything with their e-mail address is linked automatically.
  "marieke.driesen@cps-processing.com", // The Salmon Atelier
  "berlingiere.laura@groupbruno.be", // BRIM NV
  "smittchristel@gmail.com", // Lou Vandereycken
  "nico.gelissen@gmail.com", // Nicolaas Gelissen
  "andrea.schoubben68@gmail.com", // Andrea Rigo - Schoubben
];

export function portalEmailAllowed(email: string): boolean {
  if (email.includes("*")) return false;
  if (PORTAL_TEST_ALLOWLIST === null) return true;
  return PORTAL_TEST_ALLOWLIST.includes(email.trim().toLowerCase());
}

/** Exact, case-insensitive comparison used to double-check every ilike match server-side. */
export function sameEmail(value: string | null | undefined, normalized: string): boolean {
  return !!value && normalizePortalEmail(value) === normalized;
}

export function buildPortalResetUrl(tokenHash: string): string {
  return `${PORTAL_PUBLIC_URL}#reset=${tokenHash}`;
}

/** At least 8 characters with a letter and a digit (bcrypt only uses the first 72 bytes). */
export function validPortalPassword(pw: string): boolean {
  return pw.length >= 8 && pw.length <= 72 && /[A-Za-z]/.test(pw) && /\d/.test(pw);
}

export function portalResetMailText(link: string): string {
  return [
    "Beste klant,",
    "",
    "U vroeg een nieuw wachtwoord aan voor het Riory-klantenportaal. Klik op de link hieronder om uw wachtwoord in te stellen:",
    link,
    "",
    "! Deze link werkt één keer en vervalt na 1 uur. Heeft u dit niet aangevraagd? Dan mag u deze mail negeren; uw wachtwoord blijft ongewijzigd.",
    "",
    "Met vriendelijke groeten,",
    "Riory",
  ].join("\n");
}

export function portalLoginMailText(link: string): string {
  return [
    "Beste klant,",
    "",
    "U vroeg een inloglink aan voor het Riory-klantenportaal. Klik op de knop hieronder om in te loggen:",
    link,
    "",
    "✓ In het portaal vindt u uw werkbonnen, facturen en offertes",
    "✓ U kunt er ook rechtstreeks een nieuwe afspraak aanvragen",
    "",
    "! Deze link werkt één keer en vervalt na 1 uur. Heeft u deze link niet aangevraagd? Dan mag u deze mail negeren.",
    "",
    "Met vriendelijke groeten,",
    "Riory",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Weergave-helpers voor het portaal
// ---------------------------------------------------------------------------

export type PortalStage = "aangevraagd" | "offerte" | "gepland" | "afgewerkt";

export function workOrderStage(wo: {
  status: string | null;
  scheduled_date: string | null;
  signed_at?: string | null;
}): PortalStage {
  if (wo.status === "afgetekend" || wo.signed_at) return "afgewerkt";
  if (wo.status === "offerte") return "offerte";
  if (wo.scheduled_date || wo.status === "toegewezen") return "gepland";
  return "aangevraagd";
}

export const PORTAL_STAGE_LABEL: Record<PortalStage, string> = {
  aangevraagd: "Aangevraagd",
  offerte: "Offerte in opmaak",
  gepland: "Ingepland",
  afgewerkt: "Afgewerkt",
};

export type PortalInvoiceState = "betaald" | "open" | "vervallen" | "creditnota";

export function invoicePortalState(
  inv: {
    kind?: string | null;
    status?: string | null;
    total: number | string | null;
    paid_amount?: number | string | null;
    paid_at?: string | null;
    due_date?: string | null;
  },
  today = new Date(),
): PortalInvoiceState {
  if (inv.kind === "creditnota") return "creditnota";
  const total = Number(inv.total ?? 0);
  const paid = Number(inv.paid_amount ?? 0);
  if (inv.status === "betaald" || inv.paid_at || (total > 0 && paid >= total - 0.005))
    return "betaald";
  if (inv.due_date) {
    const due = new Date(`${inv.due_date}T23:59:59`);
    if (!Number.isNaN(due.getTime()) && due.getTime() < today.getTime()) return "vervallen";
  }
  return "open";
}

export function invoiceOpenAmount(inv: {
  kind?: string | null;
  total: number | string | null;
  paid_amount?: number | string | null;
}): number {
  if (inv.kind === "creditnota") return 0;
  return Math.max(
    0,
    Math.round((Number(inv.total ?? 0) - Number(inv.paid_amount ?? 0)) * 100) / 100,
  );
}

type ProjectSource = {
  id: string;
  project_name?: string | null;
  use_site_address?: boolean | null;
  site_street?: string | null;
  site_house_number?: string | null;
  site_postal_code?: string | null;
  site_city?: string | null;
  street?: string | null;
  house_number?: string | null;
  postal_code?: string | null;
  city?: string | null;
};

function joinAddress(
  street?: string | null,
  nr?: string | null,
  pc?: string | null,
  city?: string | null,
): string {
  const l1 = [street, nr]
    .filter((x) => x && x.trim())
    .join(" ")
    .trim();
  const l2 = [pc, city]
    .filter((x) => x && x.trim())
    .join(" ")
    .trim();
  return [l1, l2].filter(Boolean).join(", ");
}

export function portalWorkAddress(wo: ProjectSource): string {
  const site = joinAddress(wo.site_street, wo.site_house_number, wo.site_postal_code, wo.site_city);
  if (site && (wo.use_site_address ?? true)) return site;
  return joinAddress(wo.street, wo.house_number, wo.postal_code, wo.city) || site;
}

/** Group work orders per project (explicit project name, else work address), keeping input order. */
export function groupPortalProjects<T extends ProjectSource>(
  rows: readonly T[],
): { key: string; title: string; subtitle: string | null; items: T[] }[] {
  const groups = new Map<
    string,
    { key: string; title: string; subtitle: string | null; items: T[] }
  >();
  for (const wo of rows) {
    const name = wo.project_name?.trim();
    const address = portalWorkAddress(wo);
    const key = name ? `p:${name.toLowerCase()}` : `a:${address.toLowerCase() || "onbekend"}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        title: name || address || "Overige opdrachten",
        subtitle: name ? address || null : null,
        items: [],
      };
      groups.set(key, g);
    }
    g.items.push(wo);
  }
  return [...groups.values()];
}

// ---------------------------------------------------------------------------
// Diensten die een klant kan kiezen bij een nieuwe afspraak
// ---------------------------------------------------------------------------

export type PortalService = { key: string; label: string; activity: string | null };

/** `activity` = naam in de tabel activities; null laat Riory de juiste prestatie kiezen (dag/avond/nacht…). */
export const PORTAL_SERVICES: readonly PortalService[] = [
  { key: "wc", label: "WC verstopt", activity: null },
  { key: "afvoer", label: "Afvoer, gootsteen of douche verstopt", activity: null },
  { key: "riool", label: "Riool verstopt", activity: null },
  { key: "camera", label: "Camera-inspectie", activity: null },
  { key: "septisch", label: "Septische put ledigen", activity: "Ledigen septische put" },
  {
    key: "regenput",
    label: "Regenput reinigen of kelder leegpompen",
    activity: "Reiniging van regenput",
  },
  { key: "dakgoot", label: "Dakgootreiniging", activity: "Dakgootreiniging" },
  {
    key: "herstel",
    label: "Rioolherstel of grondwerken",
    activity: "Rioleringsherstel en grondwerken",
  },
  { key: "lekkage", label: "Lekkage opsporen", activity: null },
  {
    key: "offerte",
    label: "Plaatsbezoek voor een offerte",
    activity: "Ter plaatse gaan voor offerte",
  },
  { key: "andere", label: "Iets anders", activity: null },
];

export function portalService(key: string | null | undefined): PortalService | null {
  return PORTAL_SERVICES.find((s) => s.key === key) ?? null;
}

// ---------------------------------------------------------------------------
// Klantgegevens die de klant zelf mag aanpassen
// ---------------------------------------------------------------------------

export const PORTAL_PROFILE_FIELDS = [
  "name",
  "phone",
  "street",
  "house_number",
  "postal_code",
  "city",
  "billing_email",
] as const;
export type PortalProfileField = (typeof PORTAL_PROFILE_FIELDS)[number];

export const PORTAL_PROFILE_LABELS: Record<PortalProfileField, string> = {
  name: "Naam",
  phone: "Telefoon",
  street: "Straat",
  house_number: "Nummer",
  postal_code: "Postcode",
  city: "Gemeente",
  billing_email: "Factuur-e-mail",
};

/** Lines "Veld: oud → nieuw" for every field that really changed (trimmed, empty = leeg). */
export function portalProfileChanges(
  before: Partial<Record<PortalProfileField, string | null>>,
  after: Partial<Record<PortalProfileField, string | null>>,
): string[] {
  const norm = (v: string | null | undefined) => (v ?? "").trim();
  return PORTAL_PROFILE_FIELDS.filter((f) => f in after && norm(before[f]) !== norm(after[f])).map(
    (f) =>
      `${PORTAL_PROFILE_LABELS[f]}: ${norm(before[f]) || "(leeg)"} → ${norm(after[f]) || "(leeg)"}`,
  );
}
