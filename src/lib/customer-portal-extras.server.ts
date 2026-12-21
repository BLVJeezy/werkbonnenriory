/**
 * Customer portal extras: payment QR, live status, maintenance hints, event log and the
 * automatic customer mails (appointment reminder, review request, maintenance reminder).
 * Automatic mails only run when switched on in settings.portal_automations (all off by default).
 */
import { sameEmail } from "./customer-portal";
import { ownSettings } from "./tenant-settings";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export type PortalEventKind =
  | "login"
  | "login_mail"
  | "invitation"
  | "appointment"
  | "appointment_cancel"
  | "quote_approved"
  | "quote_declined"
  | "payment_viewed"
  | "problem"
  | "reminder_appointment"
  | "review_request"
  | "maintenance_reminder";

/** Best effort: a failed log line never breaks what the customer is doing. */
export async function logPortalEvent(
  db: Db,
  ev: {
    kind: PortalEventKind;
    email?: string | null;
    userId?: string | null;
    customerId?: string | null;
    workOrderId?: string | null;
    quoteId?: string | null;
    invoiceId?: string | null;
    dedupeKey?: string | null;
    meta?: Record<string, unknown>;
  },
): Promise<boolean> {
  if (ev.userId?.startsWith("demo:")) return true;
  const { error } = await db.from("portal_events").insert({
    kind: ev.kind,
    email: ev.email ?? null,
    user_id: ev.userId ?? null,
    customer_id: ev.customerId ?? null,
    work_order_id: ev.workOrderId ?? null,
    quote_id: ev.quoteId ?? null,
    invoice_id: ev.invoiceId ?? null,
    dedupe_key: ev.dedupeKey ?? null,
    meta: ev.meta ?? {},
  });
  if (error) {
    if (error.code !== "23505") console.error("portal event", ev.kind, error.message);
    return false;
  }
  return true;
}

/**
 * Abuse guard for mails anyone can trigger without being logged in (login link, password reset).
 * Caps per sender IP and in total, on top of the per-address limit, so nobody can use the
 * Riory mailbox to flood customers.
 */
export const LOGIN_MAIL_LIMITS = { perIpHour: 8, totalHour: 60, totalDay: 300 } as const;

export async function loginMailAllowed(db: Db, ip: string | null): Promise<boolean> {
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  const dayAgo = new Date(Date.now() - 24 * 3600_000).toISOString();
  const count = async (since: string, byIp: boolean) => {
    let q = db
      .from("portal_events")
      .select("id", { count: "exact", head: true })
      .eq("kind", "login_mail")
      .gte("created_at", since);
    if (byIp) q = q.eq("meta->>ip", ip);
    const { count: n, error } = await q;
    if (error) throw new Error(error.message);
    return n ?? 0;
  };
  try {
    const [hour, day, mine] = await Promise.all([
      count(hourAgo, false),
      count(dayAgo, false),
      ip ? count(hourAgo, true) : Promise.resolve(0),
    ]);
    return (
      hour < LOGIN_MAIL_LIMITS.totalHour &&
      day < LOGIN_MAIL_LIMITS.totalDay &&
      mine < LOGIN_MAIL_LIMITS.perIpHour
    );
  } catch (e) {
    console.error("login mail budget", e instanceof Error ? e.message : e);
    return false; // fail closed: better one missed login mail than an open mail cannon
  }
}

/** Maximum new requests (appointments) one portal account can send per 24 hours. */
export const PORTAL_APPOINTMENTS_PER_DAY = 5;

export async function portalAppointmentsToday(db: Db, userId: string): Promise<number> {
  const { count, error } = await db
    .from("portal_events")
    .select("id", { count: "exact", head: true })
    .eq("kind", "appointment")
    .eq("user_id", userId)
    .gte("created_at", new Date(Date.now() - 24 * 3600_000).toISOString());
  if (error) throw new Error(error.message);
  return count ?? 0;
}

// ---------------------------------------------------------------- dates

/** Today's date in Brussels as YYYY-MM-DD. */
export function brusselsDate(d = new Date(), addDays = 0): string {
  const shifted = new Date(d.getTime() + addDays * 86400000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Brussels" }).format(shifted);
}

export function brusselsHour(d = new Date()): number {
  return Number(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Brussels", hour: "2-digit", hourCycle: "h23" }).format(d),
  );
}

// ---------------------------------------------------------------- live status

export type LiveStatus = "vandaag" | "onderweg" | "bezig";

/** Status of today's planned visits: a running timer means the crew is at work. */
export async function portalLiveStatuses(
  db: Db,
  workOrders: { id: string; scheduled_date?: string | null; signed_at?: string | null; status?: string | null }[],
  now = new Date(),
): Promise<Map<string, LiveStatus>> {
  const today = brusselsDate(now);
  const todays = workOrders.filter((w) => w.scheduled_date === today && !w.signed_at && w.status !== "afgetekend");
  const out = new Map<string, LiveStatus>();
  if (!todays.length) return out;
  for (const w of todays) out.set(w.id, "vandaag");
  const ids = todays.map((w) => w.id);
  const { data: running } = await db
    .from("time_entries")
    .select("work_order_id")
    .in("work_order_id", ids)
    .is("ended_at", null);
  for (const r of (running ?? []) as { work_order_id: string }[]) out.set(r.work_order_id, "bezig");
  // "We zijn onderweg" WhatsApp sent today (table may not exist yet: then nothing happens).
  const { data: sends, error } = await db
    .from("work_order_whatsapp_sends")
    .select("work_order_id, created_at")
    .in("work_order_id", ids)
    .gte("created_at", `${today}T00:00:00`);
  if (!error) {
    for (const s of (sends ?? []) as { work_order_id: string }[]) {
      if (out.get(s.work_order_id) === "vandaag") out.set(s.work_order_id, "onderweg");
    }
  }
  return out;
}

// ---------------------------------------------------------------- maintenance

export const MAINTENANCE_SERVICES = [
  { key: "regenput", activity: "Reiniging van regenput", label: "Reiniging van uw regenput", months: 12 },
  { key: "dakgoot", activity: "Dakgootreiniging", label: "Reiniging van uw dakgoten", months: 12 },
  { key: "septisch", activity: "Ledigen septische put", label: "Ledigen van uw septische put", months: 18 },
] as const;

export type MaintenanceDue = { service: string; label: string; lastDate: string; dueDate: string };

function addMonths(date: string, months: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

/** Maintenance that is due (or due within a month), based on the last finished job per service. */
export async function portalMaintenanceDue(
  db: Db,
  workOrders: { activity_id?: string | null; signed_at?: string | null; scheduled_date?: string | null; status?: string | null }[],
  now = new Date(),
): Promise<MaintenanceDue[]> {
  const ids = [...new Set(workOrders.map((w) => w.activity_id).filter(Boolean))] as string[];
  if (!ids.length) return [];
  const { data: acts } = await db.from("activities").select("id, name").in("id", ids);
  const nameById = new Map(((acts ?? []) as { id: string; name: string }[]).map((a) => [a.id, a.name]));
  const soon = brusselsDate(now, 31);
  const out: MaintenanceDue[] = [];
  for (const svc of MAINTENANCE_SERVICES) {
    const relevant = workOrders.filter((w) => w.activity_id && nameById.get(w.activity_id) === svc.activity);
    // A visit still to come for this service: nothing to remind.
    if (relevant.some((w) => w.status !== "afgetekend" && !w.signed_at)) continue;
    const last = relevant
      .map((w) => String(w.signed_at ?? w.scheduled_date ?? "").slice(0, 10))
      .filter(Boolean)
      .sort()
      .pop();
    if (!last) continue;
    const due = addMonths(last, svc.months);
    if (due <= soon) out.push({ service: svc.key, label: svc.label, lastDate: last, dueDate: due });
  }
  return out;
}

// ---------------------------------------------------------------- payment QR

export async function portalPaymentData(
  db: Db,
  inv: { number: string; total: number; paid: number },
): Promise<{
  beneficiary: string;
  iban: string;
  bic: string | null;
  amount: number;
  reference: string;
  qr: string | null;
}> {
  const { data: s } = await ownSettings(db.from("settings").select("company_name, company_iban, company_bic")).maybeSingle();
  const iban = String(s?.company_iban ?? "").replace(/\s/g, "").toUpperCase();
  if (!iban) throw new Error("Betaalgegevens zijn niet beschikbaar. Bekijk de factuur-PDF.");
  const { buildSepaQr, openAmount } = await import("./sepa-qr");
  const { invoicePaymentReference } = await import("./invoice-payment-reference");
  const amount = openAmount(inv.total, inv.paid);
  if (amount <= 0) throw new Error("Deze factuur is al betaald.");
  const beneficiary = String(s?.company_name ?? "Riory bv");
  const bic = (s?.company_bic as string | null) ?? null;
  const QRCode = (await import("qrcode")).default;
  const qr = await QRCode.toDataURL(
    buildSepaQr({ serviceName: beneficiary, iban, bic, amount, reference: inv.number }),
    { width: 320, margin: 2, errorCorrectionLevel: "M" },
  );
  return { beneficiary, iban, bic, amount, reference: invoicePaymentReference(inv.number), qr };
}

// ---------------------------------------------------------------- automatic mails

export type PortalAutomations = {
  appointment_reminder: boolean;
  review_request: boolean;
  maintenance_reminder: boolean;
};

export const DEFAULT_AUTOMATIONS: PortalAutomations = {
  appointment_reminder: false,
  review_request: false,
  maintenance_reminder: false,
};

export async function readPortalAutomations(db: Db): Promise<PortalAutomations> {
  const { data } = await ownSettings(db.from("settings").select("id, portal_automations")).maybeSingle();
  const v = (data?.portal_automations ?? {}) as Partial<PortalAutomations>;
  return {
    appointment_reminder: v.appointment_reminder === true,
    review_request: v.review_request === true,
    maintenance_reminder: v.maintenance_reminder === true,
  };
}

const PORTAL_URL = "https://www.riory.be/klantportaal";
const REVIEW_URL = "https://search.google.com/local/writereview?placeid=ChIJcykqZXYpckQR_ScOKGU8I64";

function mailOf(w: { email?: string | null; billing_email?: string | null }): string | null {
  const e = String(w.email ?? w.billing_email ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e.endsWith("@riory.be")) return null;
  return e;
}

function longDate(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("nl-BE", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "Europe/Brussels",
  });
}

export function appointmentReminderText(w: {
  scheduled_date: string;
  scheduled_from?: string | null;
  scheduled_until?: string | null;
  address?: string | null;
}): string {
  const from = w.scheduled_from ? String(w.scheduled_from).slice(0, 5) : null;
  const until = w.scheduled_until ? String(w.scheduled_until).slice(0, 5) : null;
  return [
    "Beste klant,",
    "",
    `Een korte herinnering: Riory komt morgen, ${longDate(w.scheduled_date)}${from ? `, tussen ${from}${until ? ` en ${until}` : ""}` : ""} langs${w.address ? ` op ${w.address}` : ""}.`,
    "",
    "Zorg dat de plaats van de werken bereikbaar is (putdeksels, kelder of tuin).",
    `Past het toch niet? Bekijk of annuleer uw afspraak in het klantenportaal: ${PORTAL_URL}`,
    "Binnen 24 uur voor de afspraak annuleert u telefonisch: +32 472 50 28 14.",
    "",
    "Met vriendelijke groeten,",
    "Riory",
  ].join("\n");
}

export function reviewRequestText(): string {
  return [
    "Beste klant,",
    "",
    "Bedankt om voor Riory te kiezen. Bent u tevreden over onze tussenkomst?",
    "Een korte Google-review helpt andere mensen in Limburg om snel een betrouwbare ontstoppingsdienst te vinden:",
    REVIEW_URL,
    "",
    "Was er iets niet in orde? Antwoord gerust op deze mail, dan lossen we het op.",
    "",
    "Met vriendelijke groeten,",
    "Riory",
  ].join("\n");
}

export function maintenanceReminderText(label: string, lastDate: string, serviceKey: string): string {
  const last = new Date(`${lastDate}T12:00:00Z`).toLocaleDateString("nl-BE", { month: "long", year: "numeric" });
  return [
    "Beste klant,",
    "",
    `In ${last} deed Riory bij u: ${label.toLowerCase()}. Het is bijna tijd voor het volgende onderhoud.`,
    "Regelmatig onderhoud voorkomt verstoppingen, geurhinder en dure herstellingen.",
    "",
    `Plan het in een paar klikken: ${PORTAL_URL}/afspraak?dienst=${serviceKey}`,
    "",
    "Met vriendelijke groeten,",
    "Riory",
  ].join("\n");
}

type Sender = (to: string, subject: string, text: string) => Promise<boolean>;

/**
 * Runs every hour (cron). Appointment reminders go out from 17:00 for tomorrow's visits,
 * review requests two days after a signed work order (once per address per 180 days),
 * maintenance reminders once per service per year, max 20 of those per run.
 */
export async function processPortalAutomations(db: Db, send: Sender, now = new Date()) {
  const settings = await readPortalAutomations(db);
  const result = { reminders: 0, reviews: 0, maintenance: 0, errors: [] as string[] };
  const hour = brusselsHour(now);
  const { portalWorkAddress } = await import("./customer-portal");

  if (settings.appointment_reminder && hour >= 17 && hour <= 20) {
    const tomorrow = brusselsDate(now, 1);
    const { data: wos } = await db
      .from("work_orders")
      .select(
        "id, number, status, email, billing_email, scheduled_date, scheduled_from, scheduled_until, description, street, house_number, postal_code, city, use_site_address, site_street, site_house_number, site_postal_code, site_city, signed_at, not_needed",
      )
      .eq("scheduled_date", tomorrow)
      .is("signed_at", null)
      .limit(200);
    for (const w of (wos ?? []) as any[]) {
      if (w.not_needed || w.status === "afgetekend") continue;
      if (String(w.description ?? "").includes("[Annulering aangevraagd via klantenportaal")) continue;
      const to = mailOf(w);
      if (!to) continue;
      const claimed = await logPortalEvent(db, {
        kind: "reminder_appointment",
        email: to,
        workOrderId: w.id,
        dedupeKey: `reminder:${w.id}:${w.scheduled_date}`,
      });
      if (!claimed) continue;
      const ok = await send(to, "Riory — herinnering aan uw afspraak morgen", appointmentReminderText({ ...w, address: portalWorkAddress(w) }));
      if (ok) result.reminders++;
      else result.errors.push(`herinnering ${w.id}`);
    }
  }

  if (settings.review_request && hour >= 10 && hour <= 18) {
    const from = new Date(now.getTime() - 3 * 86400000).toISOString();
    const to = new Date(now.getTime() - 2 * 86400000).toISOString();
    const { data: wos } = await db
      .from("work_orders")
      .select("id, email, billing_email, signed_at, not_needed, subcontract_auto, no_intervention")
      .gte("signed_at", from)
      .lt("signed_at", to)
      .limit(200);
    const half = Math.floor(now.getTime() / (180 * 86400000));
    for (const w of (wos ?? []) as any[]) {
      if (w.not_needed || w.subcontract_auto || w.no_intervention) continue;
      const mail = mailOf(w);
      if (!mail) continue;
      const claimed = await logPortalEvent(db, {
        kind: "review_request",
        email: mail,
        workOrderId: w.id,
        dedupeKey: `review:${mail}:${half}`,
      });
      if (!claimed) continue;
      const ok = await send(mail, "Riory — hoe tevreden bent u?", reviewRequestText());
      if (ok) result.reviews++;
      else result.errors.push(`review ${w.id}`);
    }
  }

  if (settings.maintenance_reminder && hour >= 10 && hour <= 12) {
    const { data: acts } = await db
      .from("activities")
      .select("id, name")
      .in("name", MAINTENANCE_SERVICES.map((s) => s.activity));
    let sent = 0;
    for (const svc of MAINTENANCE_SERVICES) {
      const act = ((acts ?? []) as { id: string; name: string }[]).find((a) => a.name === svc.activity);
      if (!act) continue;
      // Finished jobs whose next maintenance falls in the coming 3 weeks.
      const lo = addMonths(brusselsDate(now, 0), -svc.months);
      const hi = addMonths(brusselsDate(now, 21), -svc.months);
      const { data: wos } = await db
        .from("work_orders")
        .select("id, email, billing_email, signed_at, customer_id")
        .eq("activity_id", act.id)
        .gte("signed_at", `${lo}T00:00:00Z`)
        .lt("signed_at", `${hi}T23:59:59Z`)
        .limit(100);
      for (const w of (wos ?? []) as any[]) {
        if (sent >= 20) break;
        const mail = mailOf(w);
        if (!mail) continue;
        // Skip when a newer job for the same service already exists for this address.
        const { data: newer } = await db
          .from("work_orders")
          .select("id, email, billing_email")
          .eq("activity_id", act.id)
          .gt("created_at", w.signed_at)
          .ilike("email", mail)
          .limit(5);
        if (((newer ?? []) as any[]).some((n) => sameEmail(n.email, mail))) continue;
        const claimed = await logPortalEvent(db, {
          kind: "maintenance_reminder",
          email: mail,
          workOrderId: w.id,
          customerId: w.customer_id ?? null,
          dedupeKey: `maintenance:${mail}:${svc.key}:${String(w.signed_at).slice(0, 7)}`,
          meta: { service: svc.key },
        });
        if (!claimed) continue;
        const ok = await send(
          mail,
          `Riory — tijd voor onderhoud: ${svc.label.toLowerCase()}`,
          maintenanceReminderText(svc.label, String(w.signed_at).slice(0, 10), svc.key),
        );
        if (ok) {
          result.maintenance++;
          sent++;
        } else result.errors.push(`onderhoud ${w.id}`);
      }
    }
  }
  return result;
}

// ---------------------------------------------------------------- admin stats

export async function portalAdminStats(db: Db, now = new Date()) {
  const since = new Date(now.getTime() - 30 * 86400000).toISOString();
  const { data: events } = await db
    .from("portal_events")
    .select("kind, created_at, email")
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(2000);
  const counts: Record<string, number> = {};
  for (const e of (events ?? []) as { kind: string }[]) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
  const { data: accounts } = await db
    .from("customer_portal_accounts")
    .select("user_id, email, last_login_at")
    .eq("active", true)
    .order("last_login_at", { ascending: false, nullsFirst: false })
    .limit(500);
  // last_login_at is refreshed on every portal request, so it is "last seen".
  const people = new Map<string, { email: string; lastLogin: string | null }>();
  for (const a of (accounts ?? []) as { user_id: string | null; email: string; last_login_at: string | null }[]) {
    const key = a.user_id ?? a.email;
    if (!people.has(key)) people.set(key, { email: a.email, lastLogin: a.last_login_at });
  }
  const list = [...people.values()];
  return {
    counts,
    accounts: list.length,
    activeLast30: list.filter((p) => p.lastLogin && p.lastLogin >= since).length,
    people: list.slice(0, 50),
    automations: await readPortalAutomations(db),
  };
}

export async function savePortalAutomations(db: Db, value: PortalAutomations) {
  const { data } = await ownSettings(db.from("settings").select("id")).maybeSingle();
  if (!data?.id) throw new Error("Instellingen niet gevonden.");
  const { error } = await db.from("settings").update({ portal_automations: value }).eq("id", data.id);
  if (error) throw new Error("Opslaan mislukt.");
  return value;
}

// ---------------------------------------------------------------- riory.be admin check

/** riory.be's own login project (public URL + publishable key, as shipped in its website bundle). */
const RIORY_SITE_SUPABASE_URL = "https://bqcxvvpawbwupornueww.supabase.co";
const RIORY_SITE_ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImJxY3h2dnBhd2J3dXBvcm51ZXd3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzMwOTQyNTUsImV4cCI6MjA4ODY3MDI1NX0.4XUjKVlt6mk98sIpvR06Zo2m5gL5txCpa3EQIvWmWrc";

/**
 * The klantportaal admin screen lives on www.riory.be/admin. Its session belongs to riory.be's own
 * login project, so we ask that project who the token is and whether that user has the admin role.
 */
export async function verifyRioryAdmin(accessToken: string): Promise<boolean> {
  try {
    const headers = { apikey: RIORY_SITE_ANON_KEY, Authorization: `Bearer ${accessToken}` };
    const u = await fetch(`${RIORY_SITE_SUPABASE_URL}/auth/v1/user`, { headers });
    if (!u.ok) return false;
    const user = (await u.json()) as { id?: string };
    if (!user.id) return false;
    const r = await fetch(`${RIORY_SITE_SUPABASE_URL}/rest/v1/rpc/has_role`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ _user_id: user.id, _role: "admin" }),
    });
    return r.ok && (await r.json()) === true;
  } catch {
    return false;
  }
}


// ---------------------------------------------------------------- invitations

export type PortalInviteKind = "klant" | "werven";

export type PortalInviteCandidate = {
  email: string;
  name: string;
  customers: number;
  /** "klant": has work orders/invoices; "werven": only projects (werven, VME buildings). */
  kind: PortalInviteKind;
  allowed: boolean;
  invitedAt: string | null;
  lastLoginAt: string | null;
};

async function fetchAll<T>(q: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await q(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

/**
 * Who can be invited: the own e-mail of a customer file (not a billing address, not a Riory
 * mailbox) that has work orders or werven. One line per e-mail address, however many files.
 */
export async function portalInviteCandidates(db: Db): Promise<PortalInviteCandidate[]> {
  const { portalEmailAllowed } = await import("./customer-portal");
  const rows = await fetchAll<{ id: string; name: string; email: string | null; billing_email: string | null }>(
    (a, b) => db.from("customers").select("id, name, email, billing_email").range(a, b),
  );
  // Own e-mail of each file; a billing address only when it is deliberately in the test group.
  const customers = rows.flatMap((c) => [
    ...(c.email ? [{ id: c.id, name: c.name, email: c.email }] : []),
    ...(c.billing_email && portalEmailAllowed(c.billing_email.trim().toLowerCase())
      ? [{ id: c.id, name: c.name, email: c.billing_email }]
      : []),
  ]);
  const woCustomers = new Set(
    (
      await fetchAll<{ customer_id: string | null }>((a, b) =>
        db.from("work_orders").select("customer_id").not("customer_id", "is", null).range(a, b),
      )
    ).map((r) => r.customer_id),
  );
  const projectCustomers = new Set(
    (
      await fetchAll<{ customer_id: string | null }>((a, b) =>
        db.from("customer_projects").select("customer_id").range(a, b),
      )
    ).map((r) => r.customer_id),
  );
  const byEmail = new Map<string, { name: string; ids: string[]; work: boolean; werven: boolean }>();
  for (const c of customers) {
    const email = (c.email ?? "").trim().toLowerCase();
    // Riory's own mailboxes only when they are deliberately in the portal test group.
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) continue;
    if (email.endsWith("@riory.be") && !portalEmailAllowed(email)) continue;
    const work = woCustomers.has(c.id);
    const werven = projectCustomers.has(c.id);
    // Test-group addresses can always be invited, also without work orders or werven.
    if (!work && !werven && !portalEmailAllowed(email)) continue;
    const cur = byEmail.get(email) ?? { name: c.name, ids: [], work: false, werven: false };
    cur.ids.push(c.id);
    cur.work ||= work;
    cur.werven ||= werven;
    byEmail.set(email, cur);
  }
  const invites = await fetchAll<{ email: string; created_at: string }>((a, b) =>
    db.from("portal_events").select("email, created_at").eq("kind", "invitation").order("created_at").range(a, b),
  );
  const invited = new Map(invites.map((r) => [r.email.toLowerCase(), r.created_at]));
  const accounts = await fetchAll<{ email: string; last_login_at: string | null }>((a, b) =>
    db.from("customer_portal_accounts").select("email, last_login_at").range(a, b),
  );
  const login = new Map<string, string | null>();
  for (const r of accounts) {
    const k = r.email.toLowerCase();
    if (!login.get(k)) login.set(k, r.last_login_at);
  }
  return [...byEmail.entries()]
    .map(([email, v]) => ({
      email,
      name: v.name,
      customers: v.ids.length,
      kind: (v.werven && !v.work ? "werven" : "klant") as PortalInviteKind,
      allowed: portalEmailAllowed(email),
      invitedAt: invited.get(email) ?? null,
      lastLoginAt: login.get(email) ?? null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "nl"));
}

export function portalInviteMail(kind: PortalInviteKind, email: string): { subject: string; text: string } {
  const link = `https://www.riory.be/klantportaal?email=${encodeURIComponent(email)}`;
  const login = [
    "Inloggen is eenvoudig, u hebt geen wachtwoord nodig. Klik op de knop hieronder en daarna op \"Stuur mij een inloglink\". Uw e-mailadres staat al ingevuld.",
    "",
    link,
    "",
    `Uw klantenportaal is gekoppeld aan dit e-mailadres: ${email}`,
    "",
    "Vragen? Antwoord gewoon op deze mail of bel ons op 0472 50 28 14.",
    "",
    "Met vriendelijke groet,",
    "Het Riory-team",
  ];
  if (kind === "werven")
    return {
      subject: "Plan uw interventies per werf in het Riory-klantenportaal",
      text: [
        "Beste,",
        "",
        "Vanaf nu vraagt u een interventie bij Riory aan via uw persoonlijke klantenportaal. U ziet er al uw werven en gebouwen (VME's) op één plek.",
        "",
        "✓ Kies de werf of VME en beschrijf kort het probleem",
        "✓ Voeg foto's toe en geef een contactpersoon ter plaatse op",
        "✓ Kies een dag, of duid aan dat het dringend is",
        "✓ Volg nadien uw werkbonnen en facturen per werf",
        "",
        ...login,
      ].join("\n"),
    };
  return {
    subject: "Uw persoonlijk klantenportaal bij Riory",
    text: [
      "Beste klant,",
      "",
      "Vanaf nu volgt u alles bij Riory online op in uw persoonlijk klantenportaal.",
      "",
      "✓ Uw werkbonnen en facturen bekijken en downloaden",
      "✓ Offertes nakijken en goedkeuren",
      "✓ Een nieuwe afspraak aanvragen, ook dringend",
      "✓ Foto's en documenten van uw interventies terugvinden",
      "",
      ...login,
    ].join("\n"),
  };
}

/** Max invitations per call; the admin screen sends larger selections in batches. */
export const PORTAL_INVITE_BATCH = 20;

export async function sendPortalInvites(
  db: Db,
  emails: string[],
): Promise<{ email: string; status: "sent" | "skipped" | "failed"; reason?: string }[]> {
  const { sendViaRioryMailbox } = await import("./customer-portal.server");
  const candidates = new Map((await portalInviteCandidates(db)).map((c) => [c.email, c]));
  const out: { email: string; status: "sent" | "skipped" | "failed"; reason?: string }[] = [];
  for (const raw of emails.slice(0, PORTAL_INVITE_BATCH)) {
    const email = raw.trim().toLowerCase();
    const c = candidates.get(email);
    if (!c) {
      out.push({ email, status: "skipped", reason: "geen klant met werkbonnen of werven" });
      continue;
    }
    if (!c.allowed) {
      out.push({ email, status: "skipped", reason: "portaal nog niet open voor dit adres" });
      continue;
    }
    const mail = portalInviteMail(c.kind, email);
    const ok = await sendViaRioryMailbox(db, email, mail.subject, mail.text).catch(() => false);
    if (ok) {
      await logPortalEvent(db, { kind: "invitation", email, meta: { variant: c.kind } });
      out.push({ email, status: "sent" });
    } else out.push({ email, status: "failed", reason: "mail niet verzonden" });
  }
  return out;
}
