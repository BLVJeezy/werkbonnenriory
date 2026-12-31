import { brusselsDay, formatDay } from "./service-date";

/**
 * Eerste uitreiking aan de klant tegenover latere kopieën. Bewijs = een klantkanaal dat het document aanvaardde (mail of Peppol),
 * post, of de vaststelling van de beheerder. OkiOki en de boekhouder zijn geen klant: hun kopie bewijst niets.
 */
export type IssueState = {
  issue_date: string; status: string; pdf_sent_at?: string | null; okioki_sent_at?: string | null; peppol_sent_at?: string | null; post_sent_at?: string | null;
  auto_send_started_at?: string | null; issue_review?: string | null; paid_amount?: number | null;
};
export type IssueBlock = { kind: "onzeker" | "datum" | "niet_uitgereikt"; text: string };

/** Zeker niet aanvaard door het klantkanaal: opnieuw proberen op dezelfde dag is veilig. Elke andere fout is onzeker. */
export class DeliveryRejected extends Error {}
/** Er is niets aangeboden: het document mag nu niet voor het eerst vertrekken. */
export class IssueBlocked extends DeliveryRejected {}

/** Een 4xx is een weigering; 408, 5xx en een verbroken verbinding kunnen toch aangekomen zijn. */
export const isRejection = (httpStatus: number) => httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408;

export const CHECK_ISSUED = "Controleer eerst of de factuur al aan de klant uitgereikt werd";

export function customerIssued(inv: IssueState): boolean {
  if (inv.pdf_sent_at || inv.peppol_sent_at || inv.post_sent_at || inv.issue_review === "uitgereikt") return true;
  // Oude rijen zonder kanaalgegevens blijven zoals ze zijn, behalve wanneer enkel de kopie naar OkiOki vaststaat.
  return inv.status === "verzonden" && !inv.okioki_sent_at;
}

/**
 * Waarom dit document nu niet voor het eerst naar de klant mag; null = mag, of is al uitgereikt.
 * De factuurdatum is de dag van uitreiking: op een andere dag voor het eerst versturen zou antedateren zijn.
 */
export function issueBlock(inv: IssueState, today = brusselsDay()): IssueBlock | null {
  if (customerIssued(inv)) return null;
  const okioki = inv.okioki_sent_at ? " De kopie naar OkiOki telt niet als uitreiking aan de klant." : "";
  // Status "verzonden" met enkel een boekhoudkopie: ook op de factuurdatum zelf eerst nakijken, nooit vanzelf alsnog versturen.
  if (inv.status === "verzonden") return { kind: "onzeker", text: `${CHECK_ISSUED}. Dit document staat als verzonden, maar er is geen bewijs dat de klant het kreeg.${okioki}` };
  if (inv.auto_send_started_at) return { kind: "onzeker", text: `${CHECK_ISSUED}. De verzending is gestart, maar de ontvangst door het mail- of Peppol-kanaal is niet bevestigd. Kijk in Verzonden items en Peppyrus.${okioki}` };
  if (inv.issue_date === today) return null;
  const dated = `Factuurdatum ${formatDay(inv.issue_date)}`;
  if (inv.issue_review === "niet_uitgereikt") {
    const next = inv.okioki_sent_at ? "De boekhouding kreeg al een kopie: overleg eerst met de boekhouder."
      : Number(inv.paid_amount ?? 0) !== 0 ? "Er staat al een betaling op: overleg eerst met de boekhouder."
      : "Verwijder dit concept zelf en maak de factuur opnieuw; ze krijgt dan de datum van vandaag. Een losse factuur neem je eerst over met “Kopie als nieuwe factuur”.";
    return { kind: "niet_uitgereikt", text: `${dated}, nagekeken als niet uitgereikt: dit document kan niet meer met die datum vertrekken. ${next}` };
  }
  return { kind: "datum", text: `${CHECK_ISSUED}. ${dated}, maar er is geen bewijs dat de klant ze toen kreeg. Ze vandaag voor het eerst versturen zou antedateren zijn.${okioki}` };
}
