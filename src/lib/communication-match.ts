import { buildSyndicusPhoneSet, extractCustomerOperationalPhones, matchCustomerByPhone, normalizePhoneToE164, type CallDirection, type CustomerPhoneRecord } from "@/lib/communication-phone";

/**
 * Automatic linking of mail and calls to a customer. A link is only made through a trusted contact mapping: one exact
 * address or number that an admin (or reliable evidence) tied to exactly one customer, and only for mail and calls
 * inside the period in which that mapping was valid. The editable fields on the customer record are never trusted on
 * their own; they only serve to detect conflicts. Anything shared, ambiguous, reassigned or conflicting is skipped.
 */
export type MatchCustomer = CustomerPhoneRecord & {
  email?: string | null;
  billing_email?: string | null;
  syndicus_email?: string | null;
  syndicus_billing_email?: string | null;
};

export type SkipReason =
  | "no_counterpart" | "internal" | "shared" | "ambiguous" | "conflict" | "no_match" | "unverified_contact" | "reassigned"
  | "withheld" | "invalid" | "syndicus_excluded" | "no_stable_id" | "draft" | "bad_date";

export type MatchOutcome =
  | { status: "matched"; customerId: string; counterpart: string; source: string; mappingId: string }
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

export type ContactKind = "email" | "phone";
export type ContactMapping = { id: string; customer_id: string; kind: ContactKind; value: string; provenance: string; valid_from: string; valid_until: string | null };
export type MappingIndex = Map<string, ContactMapping[]>;

export function buildMappingIndex(rows: readonly ContactMapping[]): MappingIndex {
  const index: MappingIndex = new Map();
  for (const m of rows) {
    const key = `${m.kind}:${m.value}`;
    const list = index.get(key) ?? [];
    list.push(m);
    index.set(key, list);
  }
  return index;
}

export type Trust = { status: "trusted"; mapping: ContactMapping } | { status: "none" } | { status: "reassigned" };

/**
 * The mapping that was valid at that moment. A value that has ever been mapped to more than one customer is never
 * linked automatically: whose it was at a given time is then a judgement, not a recorded fact.
 */
export function trustedAt(index: MappingIndex, kind: ContactKind, value: string, at: Date): Trust {
  const list = index.get(`${kind}:${value}`) ?? [];
  if (list.length === 0) return { status: "none" };
  if (new Set(list.map((m) => m.customer_id)).size > 1) return { status: "reassigned" };
  const t = at.getTime();
  const mapping = list.find((m) => {
    const from = Date.parse(m.valid_from), until = m.valid_until === null ? Infinity : Date.parse(m.valid_until);
    return Number.isFinite(from) && !Number.isNaN(until) && from <= t && t < until;
  });
  return mapping ? { status: "trusted", mapping } : { status: "none" };
}

export type EmailIndex = {
  /** Who has this address on the customer record today: only used to detect conflicts. */
  byEmail: Map<string, { customerId: string; source: string }[]>;
  /** Addresses of a syndicus: they serve many buildings, so they never identify one customer. */
  shared: Set<string>;
};

export function buildEmailIndex(customers: readonly MatchCustomer[], syndicusDirectoryEmails: readonly (string | null | undefined)[] = []): EmailIndex {
  const byEmail: EmailIndex["byEmail"] = new Map();
  const shared = new Set<string>();
  for (const raw of syndicusDirectoryEmails) for (const e of splitEmails(raw)) shared.add(e);
  for (const c of customers) for (const e of [...splitEmails(c.syndicus_email), ...splitEmails(c.syndicus_billing_email)]) shared.add(e);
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
  return { byEmail, shared };
}

const matched = (m: ContactMapping): MatchOutcome => ({ status: "matched", customerId: m.customer_id, counterpart: m.value, source: `mapping:${m.provenance}`, mappingId: m.id });

/** Counterparts are the external addresses of one message (sender for incoming, recipients for sent). */
export function matchMail(counterparts: readonly string[], index: EmailIndex, mappings: MappingIndex, occurredAt: Date): MatchOutcome {
  const addresses = [...new Set(counterparts.map((c) => normalizeEmail(c)).filter((c): c is string => c !== null))];
  if (addresses.length === 0) return { status: "skipped", reason: "no_counterpart" };
  const hits = new Map<string, ContactMapping>();
  const onRecord = new Set<string>();
  let sharedHit = false, unverified = false;
  for (const address of addresses) {
    if (index.shared.has(address)) { sharedHit = true; continue; }
    const owners = index.byEmail.get(address) ?? [];
    if (owners.length > 1) return { status: "skipped", reason: "ambiguous" };
    const trust = trustedAt(mappings, "email", address, occurredAt);
    if (trust.status === "reassigned") return { status: "skipped", reason: "reassigned" };
    const owner = owners[0];
    if (owner) onRecord.add(owner.customerId);
    if (trust.status === "trusted") { if (!hits.has(trust.mapping.customer_id)) hits.set(trust.mapping.customer_id, trust.mapping); }
    else if (owner) unverified = true;
  }
  if (hits.size > 1) return { status: "skipped", reason: "conflict" };
  const hit = [...hits.values()][0];
  if (!hit) return { status: "skipped", reason: unverified ? "unverified_contact" : sharedHit ? "shared" : "no_match" };
  // Another customer's address on the same message, confirmed or not, makes the owner of the message unclear.
  if ([...onRecord].some((id) => id !== hit.customer_id)) return { status: "skipped", reason: "conflict" };
  return matched(hit);
}

export function matchCall(input: { direction: CallDirection; phone: string | null | undefined; occurredAt: Date }, customers: readonly MatchCustomer[], syndicusDirectoryPhones: readonly (string | null | undefined)[], mappings: MappingIndex, ownLines: ReadonlySet<string> = new Set()): MatchOutcome {
  const e164 = normalizePhoneToE164(input.phone);
  if (e164 && ownLines.has(e164)) return { status: "skipped", reason: "internal" };
  const record = matchCustomerByPhone(input.direction === "inbound" ? { direction: "inbound", callerPhone: input.phone ?? null } : { direction: "outbound", calledPhone: input.phone ?? null }, customers, syndicusDirectoryPhones);
  if (record.status === "ambiguous") return { status: "skipped", reason: "ambiguous" };
  if (record.status === "unmatched" && record.reason !== "no_match") return { status: "skipped", reason: record.reason };
  if (!record.e164) return { status: "skipped", reason: "invalid" };
  const trust = trustedAt(mappings, "phone", record.e164, input.occurredAt);
  if (trust.status === "reassigned") return { status: "skipped", reason: "reassigned" };
  if (trust.status !== "trusted") return { status: "skipped", reason: record.status === "matched" ? "unverified_contact" : "no_match" };
  if (record.status === "matched" && record.customerId !== trust.mapping.customer_id) return { status: "skipped", reason: "conflict" };
  return matched(trust.mapping);
}

/**
 * What an admin may confirm for one customer: the addresses and numbers on that customer's own record that belong to
 * no other customer and to no syndicus. Used by the server before a mapping is recorded.
 */
export function confirmableContacts(customer: MatchCustomer, customers: readonly MatchCustomer[], syndicusDirectory: { emails: readonly (string | null | undefined)[]; phones: readonly (string | null | undefined)[] }): { kind: ContactKind; value: string; blocked: "shared" | "ambiguous" | null }[] {
  const index = buildEmailIndex(customers, syndicusDirectory.emails);
  const out: { kind: ContactKind; value: string; blocked: "shared" | "ambiguous" | null }[] = [];
  for (const email of [...new Set([...splitEmails(customer.email), ...splitEmails(customer.billing_email)])])
    out.push({ kind: "email", value: email, blocked: index.shared.has(email) ? "shared" : (index.byEmail.get(email)?.length ?? 0) > 1 ? "ambiguous" : null });
  const syndicusPhones = buildSyndicusPhoneSet(customers, syndicusDirectory.phones);
  for (const phone of extractCustomerOperationalPhones(customer, syndicusPhones).keys()) {
    const r = matchCustomerByPhone({ direction: "inbound", callerPhone: phone }, customers, syndicusDirectory.phones);
    out.push({ kind: "phone", value: phone, blocked: r.status === "matched" && r.customerId === customer.id ? null : r.status === "ambiguous" ? "ambiguous" : "shared" });
  }
  return out;
}
