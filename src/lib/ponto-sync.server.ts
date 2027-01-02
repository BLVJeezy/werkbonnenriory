import { decryptConnectionKey } from "./connectionKeyCrypto.server";
import { matchInvoice, referencesSales, type PontoTransaction, type SalesDoc } from "./ponto-match";
import { matchPurchasePayment } from './purchase-payment';
import { storePontoTransactions } from './ponto-store';
import { ownSettings } from "@/lib/tenant-settings";

const API = "https://api.myponto.com";

type PontoCredentials = { clientId: string; clientSecret: string };

async function getCredentials(reader: any, tenantId: string): Promise<PontoCredentials | null> {
  const { data: s, error } = await ownSettings(reader.from("settings").select("tenant_id, ponto_client_ciphertext"), tenantId).single();
  // De sleutel én alle gegevens horen bij hetzelfde bedrijf; is dat niet zeker, dan gebeurt er niets.
  if (error || s?.tenant_id !== tenantId) throw new Error("Bedrijf onbekend: de bankcontrole is niet gestart");
  if (!s.ponto_client_ciphertext) return null;
  const raw = decryptConnectionKey(s.ponto_client_ciphertext);
  const [clientId, clientSecret] = raw.split("\n");
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

async function accessToken(c: PontoCredentials): Promise<string> {
  const res = await fetch(`${API}/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", Authorization: `Basic ${btoa(`${c.clientId}:${c.clientSecret}`)}` },
    body: "grant_type=client_credentials",
  });
  if (!res.ok) throw new Error(`Ponto-aanmelding mislukt [${res.status}]: ${await res.text()}`);
  return (await res.json()).access_token;
}

async function pontoGet(token: string, path: string) {
  const res = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.api+json" } });
  if (!res.ok) throw new Error(`Ponto fout [${res.status}]: ${await res.text()}`);
  return res.json();
}

/** Ask Ponto to refresh the account's transactions, then read the most recent ones. */
async function recentTransactions(token: string, accountId: string): Promise<(PontoTransaction & { key: string })[]> {
  await fetch(`${API}/synchronization`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/vnd.api+json", Accept: "application/vnd.api+json" },
    body: JSON.stringify({ data: { type: "synchronization", attributes: { subtype: "accountTransactions", resourceType: "account", resourceId: accountId } } }),
  }).catch(() => {});
  let path: string | null = `/accounts/${encodeURIComponent(accountId)}/transactions?page%5Blimit%5D=100`;
  const transactions: (PontoTransaction & { key: string })[] = [];
  const seen = new Set<string>();
  while (path && !seen.has(path)) {
    seen.add(path);
    const json = await pontoGet(token, path);
    transactions.push(...(json.data ?? []).filter((t: any) => typeof t.id === 'string').map((t: any) => ({
    key: `${accountId}:${t.id}`,
    amount: Number(t.attributes?.amount ?? 0),
    remittanceInformation: t.attributes?.remittanceInformation ?? null,
    executionDate: t.attributes?.executionDate ?? null,
    counterpartName: t.attributes?.counterpartName ?? null,
    })));
    const next = json.links?.next;
    const nextUrl = typeof next === 'string' ? new URL(next, API) : null;
    path = nextUrl?.origin === API ? nextUrl.pathname + nextUrl.search : null;
  }
  return transactions;
}

const consumedByRebill = (message: string) => message.includes('volledig gebruikt voor een historische herfacturatie');

const PAGE = 1000;
/**
 * Leest alle rijen van één bedrijf, in blokken vanaf de laatst gelezen sleutel. Stopt pas bij een leeg blok, zodat een lagere
 * serverlimiet nooit stil rijen weglaat; een leesfout of een rij van een ander bedrijf breekt de controle af.
 */
async function allRows(db: any, tenantId: string, table: string, key: string, columns: string, filter: (q: any) => any = (q) => q): Promise<any[]> {
  const out: any[] = [];
  for (let last: string | null = null; ;) {
    let q = filter(db.from(table).select(`${key}, tenant_id, ${columns}`).eq("tenant_id", tenantId));
    if (last != null) q = q.gt(key, last);
    const { data, error } = await q.order(key).limit(PAGE);
    if (error) throw new Error(error.message);
    if (!data?.length) return out;
    if (data.some((r: any) => r.tenant_id !== tenantId)) throw new Error("Gegevens van een ander bedrijf: de bankcontrole is gestopt");
    out.push(...data);
    const next: string = String(data[data.length - 1][key]);
    if (next === last) throw new Error("De gegevens konden niet volledig gelezen worden");
    last = next;
  }
}

const nr = (v: unknown) => String(v ?? "").toUpperCase().replace(/\s/g, "");

/**
 * Alle verkoopfacturen van het bedrijf waar een mededeling naar kan verwijzen, ook betaalde en overgenomen facturen.
 * Alleen facturen uit deze app kunnen hier een ontvangst krijgen; de andere tellen enkel mee om een verwijzing te herkennen.
 */
async function salesDocuments(db: any, tenantId: string): Promise<SalesDoc[]> {
  const own = await allRows(db, tenantId, "invoices", "id", "number, total, paid_amount", (q) => q.neq("kind", "creditnota"));
  const docs: SalesDoc[] = own.map((i) => ({ id: i.id, number: i.number, total: Number(i.total), paidAmount: Number(i.paid_amount ?? 0), local: true }));
  const refs = new Set(docs.map((d) => `wb-${d.id}`)), numbers = new Set(docs.map((d) => nr(d.number)));
  const books = await allRows(db, tenantId, "fin_invoices", "id", "number, source_ref", (q) => q.eq("direction", "verkoop").eq("doc_type", "factuur"));
  for (const f of books) if (f.number && !refs.has(f.source_ref) && !numbers.has(nr(f.number))) docs.push({ id: f.id, number: f.number, total: 0, paidAmount: 0, local: false });
  return docs;
}

/**
 * Haalt recente verrichtingen op via Ponto en zet passende open facturen van precies één bedrijf op betaald.
 * `reader` leest met volledig zicht op dat ene bedrijf; `supabase` schrijft met de rechten van wie de controle start.
 */
export async function syncPontoPayments(supabase: any, tenantId: string, reader: any = supabase) {
  if (!tenantId) throw new Error("Bedrijf onbekend: de bankcontrole is niet gestart");
  const creds = await getCredentials(reader, tenantId);
  if (!creds) throw new Error("Koppel eerst Ponto met je client ID en client secret");
  const token = await accessToken(creds);
  const accounts = await pontoGet(token, "/accounts");
  const accountIds = (accounts.data ?? []).map((a: any) => a.id as string);
  if (!accountIds.length) throw new Error("Geen bankrekeningen gekoppeld in Ponto");

  const sales = await salesDocuments(reader, tenantId);
  const open = sales.filter((i) => i.local && i.total > 0 && i.paidAmount + 0.005 < i.total).length;
  const payable = (await allRows(reader, tenantId, "purchase_invoices", "id", "invoice_number,payment_ref,total,kind,status,bank_paid_base", (q) => q.in("status", ["goedgekeurd", "betaling_klaargezet"])))
    .map((r) => ({ ...r, total: Number(r.total), open: Math.round((Math.abs(Number(r.total)) - Number(r.bank_paid_base ?? 0)) * 100) / 100 }));
  // Ter controle klaargezet: die ontvangsten verwerkt alleen de beheerder zelf. Een betwiste ontvangst staat al bij de gebruikte sleutels.
  const reviewKeys = (await allRows(reader, tenantId, "fin_bank_tx", "id", "dedupe_key", (q) => q.eq("review_only", true).like("dedupe_key", "ponto:%"))).map((r) => String(r.dedupe_key).slice("ponto:".length));
  const usedKeys = new Set<string>([...(await allRows(reader, tenantId, "ponto_reconciliations", "transaction_key", "amount")).map((r) => String(r.transaction_key)), ...reviewKeys]);
  const purchaseMatched: string[] = [];

  const matched: string[] = [];
  for (const accountId of accountIds) {
    const txs = await recentTransactions(token, accountId);
    if (txs.length) {
      await storePontoTransactions(supabase,
        txs.map((tx) => ({ transaction_key: tx.key, account_id: accountId, amount: tx.amount, remittance: tx.remittanceInformation, counterpart_name: tx.counterpartName, execution_date: tx.executionDate ? tx.executionDate.slice(0, 10) : null })),
      );
    }
    for (const tx of txs) {
      if (usedKeys.has(tx.key)) continue;
      const purchase = matchPurchasePayment(tx, payable);
      const inv = matchInvoice(tx, sales);
      // Ambiguity across customer receipts and supplier refunds must not reconcile either, also when the sales invoice is already paid.
      if (purchase && tx.amount > 0 && referencesSales(tx, sales)) continue;
      if (purchase) {
        const { data: applied, error } = await supabase.rpc('reconcile_purchase_payment', { p_id: purchase.id, p_key: tx.key, p_amount: tx.amount, p_ref: tx.remittanceInformation, p_date: tx.executionDate ?? new Date().toISOString() });
        if (error && consumedByRebill(error.message)) { usedKeys.add(tx.key); continue; }
        if (error) throw new Error(error.message);
        if (applied) { purchaseMatched.push(purchase.invoice_number ?? purchase.id); purchase.status = 'betaald'; usedKeys.add(tx.key); }
        continue;
      }
      if (!inv) continue;
      const { data: applied, error } = await supabase.rpc('reconcile_sales_payment', { p_id: inv.id, p_key: tx.key, p_amount: tx.amount, p_ref: tx.remittanceInformation, p_date: tx.executionDate ?? new Date().toISOString() });
      // Een ontvangst die al volledig herverdeeld is, wordt door de database geweigerd: overslaan, niet de hele synchronisatie stoppen.
      if (error && consumedByRebill(error.message)) { usedKeys.add(tx.key); continue; }
      if (error) throw new Error(error.message);
      if (applied) { matched.push(inv.number); inv.paidAmount = inv.total; usedKeys.add(tx.key); }
    }
  }
  await ownSettings(supabase.from("settings").update({ ponto_last_sync: new Date().toISOString() }), tenantId);
  return { checked: open + payable.length, matched, purchaseMatched };
}
