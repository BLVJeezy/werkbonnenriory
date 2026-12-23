import { z } from 'zod';
export const historicSearchSchema = z.object({ kind: z.enum(['original', 'bank', 'customer', 'invoice']), query: z.string().max(100), offset: z.number().int().min(0).max(100000).default(0) });
export const historicRebillSchema = z.object({ original: z.string().uuid(), credit: z.string().uuid(), replacement: z.string().uuid(), bank: z.string().uuid(), surplusInvoice: z.string().uuid().nullable(), surplusAmount: z.number().finite().nonnegative(), sourceCustomer: z.string().uuid(), targetCustomer: z.string().uuid(), confirmSwitch: z.boolean(), key: z.string().min(1).max(150),
  receiptMode: z.enum(['gekoppeld', 'ongekoppeld']), evidenceReference: z.string().trim().max(300), evidenceDocument: z.string().trim().max(300), evidenceAmount: z.number().finite().positive().nullable(), confirmReceipt: z.boolean() })
  .superRefine((v, ctx) => {
    if (v.receiptMode !== 'ongekoppeld') return;
    if (!v.confirmReceipt) ctx.addIssue({ code: 'custom', message: 'Bevestig uitdrukkelijk dat deze geboekte ontvangst de oorspronkelijke factuur betaalde' });
    if (v.evidenceReference.length < 3 || v.evidenceDocument.length < 3) ctx.addIssue({ code: 'custom', message: 'Vermeld de bewijsreferentie en het bewijsdocument van de ontvangst' });
    if (v.evidenceAmount === null || Math.abs(v.evidenceAmount * 100 - Math.round(v.evidenceAmount * 100)) > 1e-6) ctx.addIssue({ code: 'custom', message: 'Vul het bedrag van het bewijsdocument exact in centen in' });
  });
export type HistoricChoice = { id: string; label: string; number: string; customer: string; date: string | null; amount: number; paid: number; extra: string; vat: string | null; /** Bank: factuur waaraan de ontvangst gekoppeld is. */ linked?: string | null; /** Bank: heeft een boeking. */ booked?: boolean; /** Oorspronkelijke factuur: status in de boekhouding. */ status?: string; };
/**
 * Welke weg geldt voor deze ontvangst en oude factuur. Alleen de vastgelegde koppeling en bedragen tellen, nooit een naam of notitie.
 * Elke andere combinatie wordt geweigerd in plaats van geraden.
 */
export function receiptMode(bank: Pick<HistoricChoice, 'linked' | 'booked' | 'amount'>, original: Pick<HistoricChoice, 'id' | 'amount' | 'paid' | 'status'>): 'gekoppeld' | 'ongekoppeld' {
  if (!bank.booked) throw new Error('Deze ontvangst is nog niet geboekt in de boekhouding');
  const cents = (n: number) => Math.round(n * 100);
  if (bank.linked) {
    if (bank.linked !== original.id) throw new Error('Deze ontvangst is aan een andere factuur gekoppeld');
    if (original.status !== 'betaald' || cents(original.paid) !== cents(original.amount)) throw new Error('De oorspronkelijke factuur staat niet volledig betaald door deze ontvangst');
    return 'gekoppeld';
  }
  if (original.status !== 'open' || cents(original.paid) !== 0) throw new Error('De oorspronkelijke factuur heeft al een (gedeeltelijke) betaling; een ongekoppelde ontvangst vraagt een volledig openstaande factuur');
  if (cents(bank.amount) < cents(original.amount)) throw new Error('De ontvangst is lager dan de oorspronkelijke factuur');
  return 'ongekoppeld';
}
/** Leest een door de beheerder ingetypt bedrag (komma of punt); alleen exact centen. */
export function evidenceAmount(text: string): number | null {
  const t = text.trim().replace(/\s|€/g, '');
  if (!/^\d+([.,]\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t.replace(',', '.')) * 100) / 100;
}
/** Cent-exact reconciliation preview, independent of names, notes or status labels. */
export function rebillPreview(bank: number, replacement: number, targetOpen: number) {
  for (const n of [bank, replacement, targetOpen]) if (!Number.isFinite(n) || Math.abs(n * 100 - Math.round(n * 100)) > 1e-6 || n < 0) throw new Error('Ongeldig bedrag; gebruik exact centen');
  const surplus = Math.round(bank * 100) - Math.round(replacement * 100);
  if (bank <= 0 || replacement <= 0 || surplus < 0) throw new Error('De ontvangst dekt de vervangfactuur niet');
  if (surplus > Math.round(targetOpen * 100)) throw new Error('Het saldo is hoger dan de gekozen factuur');
  return { replacementPaid: replacement, surplus: surplus / 100, targetOpen: (Math.round(targetOpen * 100) - surplus) / 100 };
}
