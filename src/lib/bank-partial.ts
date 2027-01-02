// Deelbetalingen: een bankbetaling die kleiner is dan het openstaande factuurbedrag
// mag toch afgeletterd worden; de factuur blijft open voor het restant.
// Kandidaten worden enkel voorgesteld als de naam of het factuurnummer overeenkomt,
// zodat een gelijk bedrag alleen nooit tot een verkeerde koppeling leidt.

import { docExpectsOutgoing } from "./bank-split";
import { isCardText, referencedDocs, sameName } from "./payment-evidence";

/** Zelfde naam of een echte verwijzing naar dit nummer; cijfers die toevallig in een langere reeks zitten tellen niet. */
export function partyMatches(txText: string, party: string, number: string | null | undefined): boolean {
  return referencedDocs(txText, [{ id: "x", number: number ?? null }]).kind === "document" || sameName(txText, party);
}

export function partialInvoiceCandidates<T extends { direction: string; doc_type?: string | null; counterparty?: string | null; number?: string | null }>(
  tx: { amount: number; counterparty?: string | null; description?: string | null },
  open: T[],
  remaining: (i: T) => number,
  effAmt: number,
): T[] {
  // Een kaartuitbetaling noemt nooit een klant; een deelbetaling daarvan is niet te bewijzen.
  if (tx.amount > 0 && isCardText(tx.counterparty, tx.description)) return [];
  return open.filter((i) =>
    (tx.amount < 0) === docExpectsOutgoing(i) &&
    Math.abs(remaining(i)) > effAmt + 0.025 &&
    partyMatches(`${tx.counterparty ?? ""} ${tx.description ?? ""}`, i.counterparty ?? "", i.number),
  );
}
