/**
 * Wat een creditnota over haar oorsprong en verrekening mag zeggen. Eén bron voor beide PDF-opmaken, de UBL en de klantmail,
 * zodat geen enkel document een terugbetaling belooft die niet geregistreerd is.
 */
export type CreditInfo = {
  /** Nummer en datum van de oorspronkelijke factuur, alleen wanneer die uitdrukkelijk gekoppeld is. */
  originNumber?: string;
  originDate?: string;
  /** Werkelijk verrekend met facturen (geregistreerde afletteringen). */
  settled: number;
  /** Werkelijk terugbetaald (geregistreerde terugbetalingen). */
  refunded: number;
};

export type CreditAllocationRow = { allocation_type: string; amount: number | string };

const r2 = (n: number) => Math.round(n * 100) / 100;
const REFUND_TYPES = new Set(["bank_refund", "manual_refund"]);
const euro = (n: number) => `EUR ${n.toLocaleString("nl-BE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("nl-BE", { day: "2-digit", month: "2-digit", year: "numeric" });

/** Telt alleen geregistreerde, niet teruggedraaide afletteringen; een onbekend type telt nooit als terugbetaling. */
export function creditAllocationTotals(rows: CreditAllocationRow[]): { settled: number; refunded: number } {
  let settled = 0, refunded = 0;
  for (const row of rows) {
    const amount = Math.abs(Number(row.amount));
    if (!Number.isFinite(amount)) throw new Error("Ongeldig bedrag in de verrekening van de creditnota");
    if (REFUND_TYPES.has(row.allocation_type)) refunded += amount; else settled += amount;
  }
  return { settled: r2(settled), refunded: r2(refunded) };
}

/** Tekst voor het referentieblok. Zonder gekoppelde factuur de eigen referentie van de beheerder, anders alleen "Creditnota". */
export function creditReference(o: { originNumber?: string | null | undefined; originDate?: string | null | undefined; fallback?: string | null | undefined }): string {
  const number = o.originNumber?.trim();
  if (o.originDate && !/^\d{4}-\d{2}-\d{2}/.test(o.originDate)) throw new Error("Ongeldige datum van de oorspronkelijke factuur");
  if (number) return `Creditnota voor factuur ${number}${o.originDate ? ` van ${day(o.originDate)}` : ""}`;
  return o.fallback?.trim() || "Creditnota";
}

/** Regels voor het vak onderaan de creditnota: het creditbedrag, en alleen wat werkelijk verrekend of terugbetaald is. */
export function creditSummary(total: number, credit?: CreditInfo): { amount: number; rows: [string, string][]; closing: string } {
  const amount = r2(Math.abs(total));
  const settled = r2(Math.min(amount, credit?.settled ?? 0));
  const refunded = r2(Math.min(amount, credit?.refunded ?? 0));
  const rows: [string, string][] = [["Creditbedrag", euro(amount)]];
  if (settled > 0.005) rows.push([credit?.originNumber ? `Verrekend met factuur ${credit.originNumber}` : "Verrekend", euro(settled)]);
  if (refunded > 0.005) rows.push(["Terugbetaald", euro(refunded)]);
  return { amount, rows, closing: "U hoeft voor deze creditnota niets te betalen." };
}

/** De drie punten in de klantmail bij een creditnota: neutraal, zonder betaalverzoek. */
export function creditMailPoints(credit?: Pick<CreditInfo, "originNumber">): string[] {
  return [
    credit?.originNumber ? `Deze creditnota hoort bij factuur ${credit.originNumber}` : "Deze creditnota vermeldt een creditbedrag in uw voordeel",
    "U hoeft hiervoor niets te betalen",
    "Vragen? Antwoord gewoon op deze mail",
  ];
}

/** Zoekterm voor de oorspronkelijke factuur: tekens die een filter kunnen breken of verbreden vallen weg. */
export function originSearchTerm(input: string): string {
  return input.replace(/[%_*,()\\"']/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
}
