import { normalizePurchaseInvoice, type ParsedPurchaseInvoice, type PurchaseLine } from './purchase-invoice';
import { needsPurchaseBankDetails } from './supplier-rules';

/** Pure: stable key for learning a booking from a line description (numbers/dates stripped). */
export function lineKey(description: string): string {
  return description.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\d+([.,/-]\d+)*/g, ' ').replace(/[^a-z]+/g, ' ').trim().split(' ').filter(w => w.length > 2).slice(0, 6).join(' ');
}

export type BookingRule = { supplier_id: string | null; match_key: string; account: string; uses: number };

/** Pure: learned account for a line — same supplier + same text first, then the supplier's usual account. */
export function learnedAccount(line: PurchaseLine, supplierId: string | null, rules: BookingRule[]): string | null {
  const k = lineKey(line.description);
  const exact = rules.find(r => r.supplier_id === supplierId && r.match_key === k);
  if (exact) return exact.account;
  const supplierRules = rules.filter(r => supplierId && r.supplier_id === supplierId).sort((a, b) => b.uses - a.uses);
  return supplierRules[0]?.account ?? null;
}

/** Pure: whole days until due (negative = overdue), using calendar dates. */
export function daysUntilDue(due: string | null, today: string): number | null {
  if (!due || !/^\d{4}-\d{2}-\d{2}$/.test(due)) return null;
  return Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
}

export function dueLabel(days: number | null): { text: string; overdue: boolean; soon: boolean } {
  if (days === null) return { text: 'Geen vervaldag', overdue: false, soon: false };
  if (days < 0) return { text: `VERVALLEN sinds ${-days} dag${days === -1 ? '' : 'en'}`, overdue: true, soon: false };
  if (days === 0) return { text: 'Vervalt vandaag', overdue: false, soon: true };
  return { text: `Nog ${days} dag${days === 1 ? '' : 'en'}`, overdue: false, soon: days <= 7 };
}

/** Pure: the reference the bank will see — what the document carried, otherwise the invoice number itself. */
export function paymentCommunication(paymentRef: string | null, invoiceNumber: string | null): string | null {
  return paymentRef?.trim() || invoiceNumber?.trim() || null;
}

/** Pure: every supplier needs IBAN and BIC for SEPA payments. */
export function supplierBankWarnings(s: { iban: string | null; bic: string | null } | null | undefined, method = 'overschrijving', status = 'te_controleren'): string[] {
  if (!needsPurchaseBankDetails(method, status)) return s ? [] : ['Kies een leverancier'];
  if (!s) return ['Kies een leverancier'];
  const w: string[] = [];
  if (!s.iban?.trim()) w.push('IBAN ontbreekt bij deze leverancier');
  if (!s.bic?.trim()) w.push('BIC ontbreekt bij deze leverancier');
  return w;
}

/** Pure: the bank details actually used to pay — what the admin typed on the invoice wins over the supplier record. */
export function creditorBank(
  inv: { supplier_iban?: string | null; supplier_bic?: string | null },
  sup: { iban: string | null; bic: string | null } | null | undefined,
): { iban: string | null; bic: string | null } {
  return {
    iban: inv.supplier_iban?.trim() || sup?.iban?.trim() || null,
    bic: inv.supplier_bic?.trim() || sup?.bic?.trim() || null,
  };
}

/** Pure: domiciliation/card/cash invoices must never be paid manually via a SEPA file. */
export function paymentMethodLock(method: string, status: string): string | null {
  if (status === 'betaald') return null;
  if (method === 'domiciliering') return 'Domiciliëring — niet manueel betalen';
  if (method === 'kaart') return 'Kaartbetaling — niet manueel betalen';
  if (method === 'cash') return 'Cash — niet manueel betalen';
  return null;
}

const tag = (xml: string, name: string) => new RegExp(`<(?:[\\w-]+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, 'i').exec(xml)?.[1]?.trim() ?? null;
const tags = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<(?:[\\w-]+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, 'gi'))].map(m => m[1] ?? '');
const decode = (s: string | null) => s?.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim() || null;
/** Pure: a figure inside a tag, or null when the tag is absent — so a missing amount is never read as 0. */
const numTag = (xml: string, name: string): number | null => {
  const s = decode(tag(xml, name));
  if (s === null) return null;
  const n = Number(s.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};
const UNITS: Record<string, string> = { EA: 'st', H87: 'st', C62: 'st', SET: 'set', KGM: 'kg', GRM: 'g', LTR: 'l', MTR: 'm', MTK: 'm²', DAY: 'dag', MON: 'maand', HUR: 'uur', ANN: 'jaar' };

/** Pure: reads an incoming Peppol BIS 3 UBL invoice/credit note. */
export function parsePurchaseUbl(xml: string): ParsedPurchaseInvoice & { kind: 'factuur' | 'creditnota'; pdfBase64: string | null; documentPrepaid: number } {
  const kind = /<(?:[\w-]+:)?CreditNote[\s>]/.test(xml) ? 'creditnota' : 'factuur';
  const party = tag(xml, 'AccountingSupplierParty') ?? '';
  const legal = tag(party, 'PartyLegalEntity') ?? '';
  const name = decode(tag(legal, 'RegistrationName')) ?? decode(tag(tag(party, 'PartyName') ?? '', 'Name'));
  const vat = decode(tag(tag(party, 'PartyTaxScheme') ?? '', 'CompanyID'));
  const pm = tag(xml, 'PaymentMeans') ?? '';
  const fin = tag(pm, 'PayeeFinancialAccount') ?? '';
  const lineTag = kind === 'creditnota' ? 'CreditNoteLine' : 'InvoiceLine';
  const qtyTag = kind === 'creditnota' ? 'CreditedQuantity' : 'InvoicedQuantity';
  const totals = tag(xml, 'LegalMonetaryTotal') ?? '';
  const taxTotal = tag(xml, 'TaxTotal') ?? '';
  // Most Peppol invoices carry one tax category; then that percentage belongs to every line.
  const percents = [...new Set(tags(taxTotal, 'TaxSubtotal').map(s => numTag(s, 'Percent')).filter((p): p is number => p !== null))];
  const docRate = percents.length === 1 ? percents[0] : null;
  const lines = tags(xml, lineTag).map(l => {
    const unitCode = /unitCode="([^"]+)"/.exec(l)?.[1];
    const item = tag(l, 'Item') ?? '';
    const withoutPrice = l.replace(/<(?:[\w-]+:)?Price\b[^>]*>[\s\S]*?<\/(?:[\w-]+:)?Price>/gi, '');
    const allowances = tags(withoutPrice, 'AllowanceCharge').filter(a => decode(tag(a, 'ChargeIndicator')) === 'false');
    const discountAmount = allowances.reduce((s, a) => s + (numTag(a, 'Amount') ?? 0), 0);
    return {
      description: decode(tag(tag(l, 'Item') ?? '', 'Name')) ?? decode(tag(l, 'Description')) ?? 'Lijn',
      quantity: Number(tag(l, qtyTag)) || 1,
      unit: (unitCode && UNITS[unitCode]) || unitCode || 'st',
      unitPrice: Number(tag(tag(l, 'Price') ?? '', 'PriceAmount')) || 0,
      amount: numTag(l, 'LineExtensionAmount'),
      vatRate: numTag(item, 'Percent') ?? docRate,
      vat: numTag(l, 'TaxAmount'),
      ...(allowances.length ? { discountAmount, discountPercent: allowances.length === 1 ? numTag(allowances[0] ?? '', 'MultiplierFactorNumeric') : null } : {}),
    };
  });
  // Root allowances are NOT part of LineExtensionAmount, but ARE in TaxExclusiveAmount.
  const root = xml.replace(/<(?:[\w-]+:)?(InvoiceLine|CreditNoteLine)\b[^>]*>[\s\S]*?<\/(?:[\w-]+:)?\1>/gi, '');
  const documentDiscounts = tags(root, 'AllowanceCharge').filter(a => decode(tag(a, 'ChargeIndicator')) === 'false').map(a => ({
    description: `Korting${decode(tag(a, 'AllowanceChargeReason')) ? `: ${decode(tag(a, 'AllowanceChargeReason'))}` : ''}`,
    quantity: 1, unit: 'st', unitPrice: -(numTag(a, 'Amount') ?? 0), amount: -(numTag(a, 'Amount') ?? 0),
    vatRate: numTag(tag(a, 'TaxCategory') ?? '', 'Percent') ?? docRate, vat: null,
  }));
  const ref = decode(tag(pm, 'PaymentID'));
  const number = decode(tag(xml.replace(/<(?:[\w-]+:)?(AccountingSupplierParty|AccountingCustomerParty|InvoiceLine|CreditNoteLine|BillingReference|OrderReference)[\s\S]*?<\/(?:[\w-]+:)?\1>/g, ''), 'ID'));
  const parsed = normalizePurchaseInvoice({
    supplierName: name, supplierVat: vat, supplierIban: decode(tag(fin, 'ID'))?.replace(/\s/g, ''),
    invoiceNumber: number, invoiceDate: decode(tag(xml, 'IssueDate')),
    dueDate: decode(tag(xml, 'DueDate')) ?? decode(tag(pm, 'PaymentDueDate')),
    lines: [...lines, ...documentDiscounts], net: Number(tag(totals, 'TaxExclusiveAmount')) || undefined, vat: Number(tag(taxTotal, 'TaxAmount')) || 0,
    total: Number(tag(totals, 'PayableAmount')) || Number(tag(totals, 'TaxInclusiveAmount')) || undefined,
    paymentRef: ref,
  });
  const bic = decode(tag(tag(fin, 'FinancialInstitutionBranch') ?? '', 'ID'));
  // What the document itself says is already settled (e.g. withheld by a collection agency); a fact only, the database decides what it means.
  const inclusive = Number(tag(totals, 'TaxInclusiveAmount')) || 0;
  const documentPrepaid = kind === 'factuur' && inclusive > 0 ? Math.round(Math.min(Math.max(Number(tag(totals, 'PrepaidAmount')) || 0, 0), inclusive) * 100) / 100 : 0;
  const pdfMatch = /<(?:[\w-]+:)?EmbeddedDocumentBinaryObject[^>]*mimeCode="application\/pdf"[^>]*>([\s\S]*?)<\//i.exec(xml);
  return { ...parsed, kind, documentPrepaid, pdfBase64: pdfMatch?.[1]?.replace(/\s/g, '') || null, ...(bic ? { supplierBic: bic } : {}) } as ParsedPurchaseInvoice & { kind: 'factuur' | 'creditnota'; pdfBase64: string | null; documentPrepaid: number };
}

/** Pure: a Peppol test invoice only makes sense when this account can both send and receive. */
export function canSendPeppolTest(status: { configured: boolean; participantId?: string | null; senderId?: string | null }) {
  return status.configured && !!status.participantId && !!status.senderId;
}

type AccountChoice = { number: string; name: string };

/** The picker lists cost/investment accounts; an account already saved on a line stays visible even when it is outside that list. */
export function lineAccountChoices(accounts: AccountChoice[], savedOutside: string[], names: AccountChoice[]): AccountChoice[] {
  const extra = savedOutside.filter(n => !accounts.some(a => a.number === n))
    .map(n => ({ number: n, name: names.find(x => x.number === n)?.name ?? '(niet in het rekeningschema)' }));
  return [...accounts, ...extra].sort((a, b) => a.number.localeCompare(b.number));
}

/** Booking accepts the cost/investment accounts, plus an account this invoice already carries as long as it is still active. Nothing else. */
export function bookableAccounts(expense: string[], storedLines: PurchaseLine[], active: string[]): Set<string> {
  const live = new Set(active);
  return new Set([...expense, ...storedLines.flatMap(l => (l.account && live.has(l.account) ? [l.account] : []))]);
}
