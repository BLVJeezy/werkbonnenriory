import { DeliveryRejected, isRejection } from "./invoice-issue";
import { peppolBase, enterpriseNumber, keyHint, participantMatchesVat, pickTestMessage, type InboxDocument, type PeppolEnvironment, type TenantPeppolStatus } from "./tenant-peppol";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Db = { from: (table: Any) => Any };
type Fetch = typeof fetch;

const b64 = (bytes: Uint8Array) => { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); };

class KeyRejected extends DeliveryRejected {}

/** Enige plek die met Peppyrus praat voor een bedrijf: altijd de omgeving van zijn eigen koppeling, altijd de sleutel van dat bedrijf. */
async function call(key: string, env: PeppolEnvironment, path: string, init: RequestInit | undefined, doFetch: Fetch) {
  const res = await doFetch(`${peppolBase(env)}${path}`, { ...init, headers: { "X-Api-Key": key, Accept: "application/json", ...(init?.headers ?? {}) }, signal: AbortSignal.timeout(30000) });
  if (res.status === 401 || res.status === 403) throw new KeyRejected("Peppyrus weigert de sleutel van je bedrijf. Koppel de sleutel opnieuw bij Peppol-koppeling.");
  if (!res.ok) { const message = `Peppyrus antwoordt met een fout (HTTP ${res.status}).`; throw isRejection(res.status) ? new DeliveryRejected(message) : new Error(message); }
  return res;
}

async function participants(key: string, env: PeppolEnvironment, doFetch: Fetch) {
  const org = (await (await call(key, env, "/organization/peppol", undefined, doFetch)).json()) as Any;
  const list: Any[] = Array.isArray(org?.participants) ? org.participants : [org?.participants].filter(Boolean);
  const participantId = String((list.find((p) => p?.canReceive) ?? list[0])?.participantId ?? "") || null;
  const senderId = String(list.find((p) => p?.isSender)?.participantId ?? "") || null;
  return { participantId, senderId };
}

/** Een sleutel werkt in precies één omgeving: eerst de echte, dan de testomgeving. Alleen leesvragen, er vertrekt niets. */
async function detect(key: string, doFetch: Fetch) {
  for (const environment of ["live", "test"] as const) {
    try { return { environment, ...(await participants(key, environment, doFetch)) }; }
    catch (e) { if (!(e instanceof KeyRejected)) throw e; }
  }
  throw new Error("Peppyrus weigert deze sleutel, zowel in de echte omgeving als in de testomgeving. Kopieer de sleutel opnieuw uit de Peppyrus-account van je bedrijf.");
}

async function row(db: Db) {
  const { data, error } = await db.from("tenant_peppol_tests").select("*").maybeSingle();
  if (error) throw new Error("Peppol-koppeling lezen mislukt");
  return data as Any | null;
}

async function settings(db: Db) {
  const { data, error } = await db.from("settings").select("*").maybeSingle();
  if (error || !data) throw new Error("Bedrijfsgegevens lezen mislukt");
  return data as Any;
}

export async function peppolTestStatus(db: Db): Promise<TenantPeppolStatus> {
  const r = await row(db);
  if (!r) return { available: true, connected: false, environment: null, keyHint: null, participantId: null, senderId: null, checkedAt: null, test: null };
  return {
    available: true, connected: true, environment: r.environment === "live" ? "live" : "test", keyHint: keyHint(r.api_key), participantId: r.participant_id, senderId: r.sender_id, checkedAt: r.checked_at,
    test: r.test_number ? { number: r.test_number, sentAt: r.test_sent_at, receivedAt: r.test_received_at, total: r.test_result?.total ?? null, supplier: r.test_result?.supplier ?? null } : null,
  };
}

/** Bewaart de sleutel pas nadat Peppyrus bevestigt dat ze werkt (echte of testomgeving) en bij dit bedrijf hoort. */
export async function connectPeppolTest(db: Db, rawKey: string, doFetch: Fetch = fetch) {
  const key = rawKey.trim();
  if (key.length < 8 || key.length > 400) throw new Error("Vul de sleutel van Peppyrus in.");
  const home = process.env["PEPPYRUS_API_KEY"];
  if (home && key === home) throw new Error("Deze sleutel hoort bij een ander bedrijf. Gebruik de sleutel van de Peppyrus-account van je eigen bedrijf.");
  const s = await settings(db);
  if (!enterpriseNumber(s.company_vat)) throw new Error("Vul eerst het btw-nummer van je bedrijf in bij Factuurinstellingen.");
  const { environment, participantId, senderId } = await detect(key, doFetch);
  if (!participantId) throw new Error("Peppyrus kent nog geen Peppol-adres toe aan deze account.");
  if (!participantMatchesVat(participantId, s.company_vat) || (senderId && !participantMatchesVat(senderId, s.company_vat))) {
    throw new Error("Deze Peppyrus-account hoort bij een ander ondernemingsnummer dan dat van je bedrijf.");
  }
  const patch = { api_key: key, environment, participant_id: participantId, sender_id: senderId, checked_at: new Date().toISOString(), test_number: null, test_message_id: null, test_sent_at: null, test_received_at: null, test_result: null };
  const existing = await row(db);
  const { error } = existing ? await db.from("tenant_peppol_tests").update(patch).eq("id", existing.id) : await db.from("tenant_peppol_tests").insert(patch);
  if (error) throw new Error(/al in gebruik/.test(error.message) ? "Deze Peppol-koppeling is al in gebruik." : /eerste bedrijf/.test(error.message) ? "Dit bedrijf gebruikt zijn eigen Peppol-koppeling." : "Peppol-koppeling opslaan mislukt");
  return peppolTestStatus(db);
}

export async function disconnectPeppolTest(db: Db) {
  const { error } = await db.from("tenant_peppol_tests").delete();
  if (error) throw new Error("Peppol-koppeling verwijderen mislukt");
  return peppolTestStatus(db);
}

/** Stuurt een duidelijk gemerkte testfactuur van het bedrijf naar zijn eigen adres, in de omgeving van zijn koppeling. Niets wordt bewaard als factuur. */
export async function sendPeppolTest(db: Db, doFetch: Fetch = fetch, now = new Date()) {
  const r = await row(db);
  if (!r) throw new Error("Koppel eerst de Peppyrus-sleutel van je bedrijf.");
  const s = await settings(db);
  // Het adres wordt bij elke test opnieuw nagekeken: wijzigt de account, dan stopt de test hier.
  const env: PeppolEnvironment = r.environment === "live" ? "live" : "test";
  const { participantId, senderId } = await participants(r.api_key, env, doFetch);
  if (!participantId || !senderId) throw new Error("Peppyrus heeft nog geen ontvangst- en verzendadres voor deze account.");
  if (!participantMatchesVat(participantId, s.company_vat) || !participantMatchesVat(senderId, s.company_vat)) throw new Error("Deze Peppyrus-account hoort bij een ander ondernemingsnummer dan dat van je bedrijf.");
  const { companyProfile } = await import("./company-profile");
  const { peppolTestInvoiceData, peppolTestInvoiceUbl, PEPPOL_INVOICE_PROCESS, PEPPOL_INVOICE_DOCUMENT } = await import("./peppol-test-invoice");
  const today = now.toLocaleDateString("sv-SE", { timeZone: "Europe/Brussels" });
  const profile = companyProfile(s);
  const base = peppolTestInvoiceData({ name: s.company_name, vat: s.company_vat, iban: s.company_iban ?? null, bic: s.company_bic ?? null }, today);
  const exempt = s.vat_exempt === true;
  const data = {
    ...base,
    // Letters in plaats van cijfers: het betaalkenmerk aanvaardt hoogstens tien cijfers in een nummer.
    number: `${base.number}-${now.toISOString().slice(11, 19).replace(/:/g, "").replace(/\d/g, (d) => "abcdefghij"[Number(d)] ?? "")}`,
    company: { ...base.company, profile },
    customer: {
      ...base.customer, email: s.company_email ?? "", street: s.company_street ?? "", houseNumber: s.company_house_number ?? "", postalCode: s.company_postal_code ?? "", city: s.company_city ?? "",
      address: `${s.company_street ?? ""} ${s.company_house_number ?? ""}, ${s.company_postal_code ?? ""} ${s.company_city ?? ""}`.trim(),
    },
    ...(exempt ? { vatRate: 0, vat: 0, total: base.net } : {}),
  };
  const { createInvoicePdf } = await import("./invoice-pdf");
  const xml = peppolTestInvoiceUbl(data, senderId, participantId, b64(await createInvoicePdf(data)));
  const msg = (await (await call(r.api_key, env, "/message", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sender: senderId, recipient: participantId, processType: PEPPOL_INVOICE_PROCESS, documentType: PEPPOL_INVOICE_DOCUMENT, fileContent: b64(new TextEncoder().encode(xml)) }),
  }, doFetch)).json()) as Any;
  const { error } = await db.from("tenant_peppol_tests").update({ participant_id: participantId, sender_id: senderId, checked_at: now.toISOString(), test_number: data.number, test_message_id: msg?.id ? String(msg.id) : null, test_sent_at: now.toISOString(), test_received_at: null, test_result: null }).eq("id", r.id);
  if (error) throw new Error("Testresultaat bewaren mislukt");
  return { number: data.number, status: await peppolTestStatus(db) };
}

/**
 * Veilige testontvangst: leest het postvak van het bedrijf (in de omgeving van zijn koppeling), herkent alleen de eigen testfactuur en bevestigt enkel die.
 * Er komt niets bij Aankoopfacturen of in de boekhouding, en andere berichten blijven ongelezen staan.
 */
export async function receivePeppolTest(db: Db, doFetch: Fetch = fetch, now = new Date()) {
  const r = await row(db);
  if (!r) throw new Error("Koppel eerst de Peppyrus-sleutel van je bedrijf.");
  if (!r.test_number) throw new Error("Verstuur eerst een testfactuur.");
  const s = await settings(db);
  const env: PeppolEnvironment = r.environment === "live" ? "live" : "test";
  const list = (await (await call(r.api_key, env, "/message/list?folder=INBOX&confirmed=false&perPage=50", undefined, doFetch)).json()) as Any;
  const items: Any[] = Array.isArray(list) ? list : (list?.items ?? list?.data ?? []);
  const { parsePurchaseUbl } = await import("./purchase-booking");
  const inbox: (InboxDocument & { total: number | null; supplier: string | null })[] = [];
  for (const it of items) {
    try {
      const msg = (await (await call(r.api_key, env, `/message/${String(it.id)}`, undefined, doFetch)).json()) as Any;
      const p = parsePurchaseUbl(new TextDecoder().decode(Uint8Array.from(atob(msg.fileContent ?? ""), (c) => c.charCodeAt(0))));
      inbox.push({ id: String(it.id), invoiceNumber: p.invoiceNumber ?? null, supplierVat: p.supplierVat ?? null, total: p.total ?? null, supplier: p.supplierName ?? null });
    } catch { /* een onleesbaar bericht is geen testfactuur */ }
  }
  const hit = pickTestMessage(inbox, { number: r.test_number, vat: s.company_vat });
  if (!hit) return { received: false as const, others: inbox.length, status: await peppolTestStatus(db) };
  const full = inbox.find((m) => m.id === hit.id);
  await call(r.api_key, env, `/message/${hit.id}/confirm`, { method: "PATCH" }, doFetch).catch(() => null);
  const { error } = await db.from("tenant_peppol_tests").update({ test_received_at: now.toISOString(), test_result: { total: full?.total ?? null, supplier: full?.supplier ?? null } }).eq("id", r.id);
  if (error) throw new Error("Testresultaat bewaren mislukt");
  return { received: true as const, others: inbox.length - 1, status: await peppolTestStatus(db) };
}


/** Wat de echte verzending en ontvangst van één bedrijf nodig hebben; alleen op de server, nooit naar de browser. */
export type TenantPeppolLink = { id: string; key: string; environment: PeppolEnvironment; participantId: string | null; senderId: string | null };

/**
 * De koppeling waarmee een bedrijf echte documenten verstuurt en ontvangt: alleen een sleutel uit de echte omgeving.
 * Een testsleutel geeft null, zodat proefdocumenten nooit bij aankopen komen en echte facturen nooit in het testnet verdwijnen.
 */
export async function livePeppolLink(db: Db): Promise<TenantPeppolLink | null> {
  const r = await row(db);
  if (!r || r.environment !== "live") return null;
  return { id: r.id, key: r.api_key, environment: "live", participantId: r.participant_id, senderId: r.sender_id };
}

/** Zelfde, voor een achtergrondtaak of verzending die alleen het bedrijf van het document kent. */
export async function livePeppolLinkForTenant(tenantId: string): Promise<TenantPeppolLink | null> {
  const { adminDbForTenant } = await import("./tenant.server");
  return livePeppolLink(await adminDbForTenant(tenantId));
}

/** Verstuurt één document over Peppol met de sleutel en vanaf het adres van het bedrijf zelf. */
export async function sendPeppolDocument(link: TenantPeppolLink, message: { recipient: string; processType: string; documentType: string; fileContent: string }, doFetch: Fetch = fetch) {
  if (!link.senderId) throw new DeliveryRejected("Peppyrus heeft nog geen verzendadres voor deze account.");
  await call(link.key, link.environment, "/message", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sender: link.senderId, ...message }) }, doFetch);
}

/**
 * Haalt de aankoopdocumenten van één bedrijf op uit zijn eigen Peppol-postvak, naar zijn eigen aankopen en zijn eigen bestandsmap.
 * Een eigen proeffactuur die nog onderweg is, wordt eerst als test afgehandeld en komt dus niet bij aankopen.
 * Zonder koppeling in de echte omgeving gebeurt er niets (null).
 */
export async function receiveTenantPeppol(db: Db, storagePrefix: string, doFetch: Fetch = fetch) {
  const link = await livePeppolLink(db);
  if (!link) return null;
  if (!/^t\/[0-9a-f-]{36}\/$/.test(storagePrefix)) throw new Error("Bestandsmap van het bedrijf ontbreekt");
  const r = await row(db);
  if (r?.test_number && !r.test_received_at) await receivePeppolTest(db, doFetch).catch(() => null);
  const { receivePeppolInvoices } = await import("./peppol-receive.server");
  return receivePeppolInvoices(db as Any, (path: string, init?: RequestInit) => call(link.key, link.environment, path, init, doFetch), storagePrefix);
}
