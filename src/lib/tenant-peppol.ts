/**
 * Peppol-testkoppeling per bedrijf. Elk bedrijf (behalve het eerste, dat zijn eigen koppeling op serverniveau houdt)
 * bewaart een eigen Peppyrus-testsleutel. Deze koppeling praat uitsluitend met de testomgeving: er is hier bewust
 * geen live-adres, zodat een test nooit een echt document over Peppol stuurt.
 */
export const PEPPOL_TEST_BASE = "https://api.test.peppyrus.be/v1";

const digits = (value: string | null | undefined) => (value ?? "").replace(/\D/g, "");

/** Het ondernemingsnummer (10 cijfers) uit een btw-nummer of Peppol-adres; null als het er geen is. */
export function enterpriseNumber(value: string | null | undefined): string | null {
  const raw = (value ?? "").trim();
  const d = digits(raw.includes(":") ? raw.slice(raw.indexOf(":") + 1) : raw);
  return d.length === 10 ? d : d.length === 9 ? `0${d}` : null;
}

/** Een Peppol-adres hoort alleen bij een bedrijf als het hetzelfde ondernemingsnummer draagt. */
export function participantMatchesVat(participantId: string | null | undefined, vat: string | null | undefined): boolean {
  const a = enterpriseNumber(participantId), b = enterpriseNumber(vat);
  return !!a && a === b;
}

/** Toont nooit de sleutel zelf, alleen de laatste vier tekens ter herkenning. */
export const keyHint = (key: string) => `••••${key.slice(-4)}`;

export type InboxDocument = { id: string; invoiceNumber: string | null; supplierVat: string | null };

/**
 * Veilige testontvangst: alleen het bericht dat dit bedrijf zelf als test verstuurde (zelfde nummer én eigen
 * ondernemingsnummer als afzender) telt. Alle andere berichten blijven onaangeroerd.
 */
export function pickTestMessage(inbox: InboxDocument[], expected: { number: string | null; vat: string | null }): InboxDocument | null {
  if (!expected.number) return null;
  return inbox.find((m) => m.invoiceNumber === expected.number && participantMatchesVat(m.supplierVat, expected.vat)) ?? null;
}

export type TenantPeppolStatus = {
  /** false voor het eerste bedrijf: dat gebruikt zijn bestaande koppeling. */
  available: boolean;
  connected: boolean;
  keyHint: string | null;
  participantId: string | null;
  senderId: string | null;
  checkedAt: string | null;
  test: { number: string | null; sentAt: string | null; receivedAt: string | null; total: number | null; supplier: string | null } | null;
};
