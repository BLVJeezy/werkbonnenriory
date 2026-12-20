import { matchCustomerByPhone, normalizePhoneToE164, type CallDirection, type CustomerPhoneRecord } from "@/lib/communication-phone";

/**
 * Automatic linking of mail and calls to a customer. A link is only made on one exact, recorded contact detail
 * that belongs to exactly one customer; anything shared, ambiguous or conflicting is skipped, never guessed.
 */
export type MatchCustomer = CustomerPhoneRecord & {
  email?: string | null;
  billing_email?: string | null;
  syndicus_email?: string | null;
  syndicus_billing_email?: string | null;
  created_at?: string | null;
};

export type SkipReason =
  | "no_counterpart" | "internal" | "shared" | "ambiguous" | "conflict" | "no_match" | "predates_customer"
  | "withheld" | "invalid" | "syndicus_excluded" | "no_stable_id" | "draft" | "bad_date";

export type MatchOutcome =
  | { status: "matched"; customerId: string; counterpart: string; source: string }
  | { status: "skipped"; reason: SkipReason };

const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

export function normalizeEmail(raw: string | null | undefined): string | null {
  const value = String(raw ?? "").trim().toLowerCase();
  return EMAIL.test(value) && value.length <= 320 ? value : null;
}

/** A customer field can hold several addresses separated by ; , or spaces. */
export function splitEmails(raw: string | null | undefined): string[] {
  const out: string[] = [];
  for (const part of String(raw ?? "").split(/[;,\s]+/)) {
    const email = normalizeEmail(part);
    if (email && !out.includes(email)) out.push(email);
  }
  return out;
}

export type EmailIndex = {
  byEmail: Map<string, { customerId: string; source: string }[]>;
  /** Addresses of a syndicus: they serve many buildings, so they never identify one customer. */
  shared: Set<string>;
  createdAt: Map<string, number>;
};

export function buildEmailIndex(customers: readonly MatchCustomer[], syndicusDirectoryEmails: readonly (string | null | undefined)[] = []): EmailIndex {
  const byEmail: EmailIndex["byEmail"] = new Map();
  const shared = new Set<string>();
  const createdAt = new Map<string, number>();
  for (const raw of syndicusDirectoryEmails) for (const e of splitEmails(raw)) shared.add(e);
  for (const c of customers) {
    for (const e of [...splitEmails(c.syndicus_email), ...splitEmails(c.syndicus_billing_email)]) shared.add(e);
    const at = c.created_at ? Date.parse(c.created_at) : NaN;
    if (Number.isFinite(at)) createdAt.set(c.id, at);
  }
  for (const c of customers) {
    const add = (raw: string | null | undefined, source: string) => {
      for (const email of splitEmails(raw)) {
        const list = byEmail.get(email) ?? [];
        if (!list.some((x) => x.customerId === c.id)) list.push({ customerId: c.id, source });
        byEmail.set(email, list);
      }
    };
    add(c.email, "customer.email");
    add(c.billing_email, "customer.billing_email");
  }
  return { byEmail, shared, createdAt };
}

const predates = (createdAt: ReadonlyMap<string, number>, customerId: string, occurredAt: Date) => {
  const at = createdAt.get(customerId);
  // Unknown creation date: ownership at that time cannot be shown, so it is not assumed.
  return at === undefined || occurredAt.getTime() < at;
};

/** Counterparts are the external addresses of one message (sender for incoming, recipients for sent). */
export function matchMail(counterparts: readonly string[], index: EmailIndex, occurredAt: Date): MatchOutcome {
  const addresses = [...new Set(counterparts.map((c) => normalizeEmail(c)).filter((c): c is string => c !== null))];
  if (addresses.length === 0) return { status: "skipped", reason: "no_counterpart" };
  const hits = new Map<string, { counterpart: string; source: string }>();
  let sharedHit = false;
  for (const address of addresses) {
    if (index.shared.has(address)) { sharedHit = true; continue; }
    const owners = index.byEmail.get(address) ?? [];
    if (owners.length > 1) return { status: "skipped", reason: "ambiguous" };
    const owner = owners[0];
    if (owner && !hits.has(owner.customerId)) hits.set(owner.customerId, { counterpart: address, source: owner.source });
  }
  if (hits.size > 1) return { status: "skipped", reason: "conflict" };
  const first = [...hits.entries()][0];
  if (!first) return { status: "skipped", reason: sharedHit ? "shared" : "no_match" };
  const [customerId, hit] = first;
  if (predates(index.createdAt, customerId, occurredAt)) return { status: "skipped", reason: "predates_customer" };
  return { status: "matched", customerId, counterpart: hit.counterpart, source: hit.source };
}

export function matchCall(input: { direction: CallDirection; phone: string | null | undefined; occurredAt: Date }, customers: readonly MatchCustomer[], syndicusDirectoryPhones: readonly (string | null | undefined)[], createdAt: ReadonlyMap<string, number>, ownLines: ReadonlySet<string> = new Set()): MatchOutcome {
  const e164 = normalizePhoneToE164(input.phone);
  if (e164 && ownLines.has(e164)) return { status: "skipped", reason: "internal" };
  const result = matchCustomerByPhone(input.direction === "inbound" ? { direction: "inbound", callerPhone: input.phone ?? null } : { direction: "outbound", calledPhone: input.phone ?? null }, customers, syndicusDirectoryPhones);
  if (result.status === "ambiguous") return { status: "skipped", reason: "ambiguous" };
  if (result.status === "unmatched") return { status: "skipped", reason: result.reason };
  if (predates(createdAt, result.customerId, input.occurredAt)) return { status: "skipped", reason: "predates_customer" };
  return { status: "matched", customerId: result.customerId, counterpart: result.e164, source: result.candidates[0]?.matchedSources[0] ?? "phone" };
}
