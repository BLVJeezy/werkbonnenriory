export type Payment = {
  creditorName: string;
  creditorIban: string;
  creditorBic?: string | null;
  amount: number;
  remittance: string | null;
  executionDate: string; // YYYY-MM-DD (vervaldag)
  endToEndId: string;
};

export type Debtor = { name: string; iban: string; bic: string | null };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const iban = (s: string) => s.replace(/\s/g, "").toUpperCase();
const bic = (s: string | null | undefined) => s?.replace(/\s/g, "").toUpperCase() || null;

/** Belgian structured communication (OGM): +++AAA/BBBB/CCCXX+++ with mod-97 check. */
export function isValidOgm(ref: string): boolean {
  const m = /^\+{3}(\d{3})\/(\d{4})\/(\d{5})\+{3}$/.exec(ref.trim());
  if (!m) return false;
  const tail = m[3];
  if (!tail) return false;
  const base = Number(`${m[1]}${m[2]}${tail.slice(0, 3)}`);
  return (base % 97 || 97) === Number(tail.slice(3));
}

/**
 * Pure: builds one SEPA credit transfer file (pain.001.001.03).
 * Use one payment-information block per transfer, even on identical dates.
 * Keep BtchBookg=false so the requested statement booking is also individual.
 * Group header totals still describe the entire file; never re-export accepted orders.
 */
export function buildPain001(debtor: Debtor, payments: Payment[], messageId: string): string {
  if (!payments.length) throw new Error("Geen betalingen");
  if (!messageId.trim() || messageId.length > 30) throw new Error("Ongeldig betaalbestandkenmerk (maximaal 30 tekens)");
  const debtorBic = bic(debtor.bic);
  const validBic = (value: string | null) => !value || /^[A-Z]{6}[A-Z2-9][A-NP-Z0-9](?:[A-Z0-9]{3})?$/.test(value);
  if (!validBic(debtorBic)) throw new Error("Ongeldige BIC van Riory");
  if (!debtor.name.trim() || !iban(debtor.iban).match(/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/)) throw new Error("Naam of IBAN van Riory ontbreekt of is ongeldig");
  for (const p of payments) {
    const execution = new Date(`${p.executionDate}T12:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(p.executionDate) || !Number.isFinite(execution.getTime()) || execution.toISOString().slice(0, 10) !== p.executionDate) throw new Error(`Ongeldige vervaldag voor ${p.creditorName}`);
    if (!Number.isFinite(p.amount) || p.amount <= 0 || p.amount > 999999999.99 || Math.abs(p.amount * 100 - Math.round(p.amount * 100)) > 0.00001) throw new Error(`Ongeldig bedrag voor ${p.creditorName}`);
    if (!p.creditorName.trim() || !p.endToEndId.trim() || !iban(p.creditorIban).match(/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/)) throw new Error(`Naam, betalingskenmerk of IBAN ongeldig voor ${p.creditorName}`);
    if (!validBic(bic(p.creditorBic))) throw new Error(`Ongeldige BIC voor ${p.creditorName}`);
  }
  const totalCents = payments.reduce((sum, p) => sum + Math.round(p.amount * 100), 0);
  const total = totalCents / 100;
  const now = new Date().toISOString();
  const scheduled = [...payments].sort((a, b) => a.executionDate.localeCompare(b.executionDate));
  const blocks = scheduled.map((p, i) => {
    const ref = p.remittance?.trim();
    const rmt = ref && isValidOgm(ref)
      ? `<RmtInf><Strd><CdtrRefInf><Tp><CdOrPrtry><Cd>SCOR</Cd></CdOrPrtry><Issr>BBA</Issr></Tp><Ref>${ref.replace(/\D/g, "")}</Ref></CdtrRefInf></Strd></RmtInf>`
      : ref ? `<RmtInf><Ustrd>${esc(ref.slice(0, 140))}</Ustrd></RmtInf>` : "";
    const tx = `    <CdtTrfTxInf><PmtId><EndToEndId>${esc(p.endToEndId.slice(0, 35))}</EndToEndId></PmtId><Amt><InstdAmt Ccy="EUR">${p.amount.toFixed(2)}</InstdAmt></Amt>${bic(p.creditorBic) ? `<CdtrAgt><FinInstnId><BIC>${esc(bic(p.creditorBic) ?? "")}</BIC></FinInstnId></CdtrAgt>` : ""}<Cdtr><Nm>${esc(p.creditorName.slice(0, 70))}</Nm></Cdtr><CdtrAcct><Id><IBAN>${esc(iban(p.creditorIban))}</IBAN></Id></CdtrAcct>${rmt}</CdtTrfTxInf>`;
    return `  <PmtInf><PmtInfId>${esc(messageId)}-${i + 1}</PmtInfId><PmtMtd>TRF</PmtMtd><BtchBookg>false</BtchBookg><NbOfTxs>1</NbOfTxs><CtrlSum>${p.amount.toFixed(2)}</CtrlSum><PmtTpInf><SvcLvl><Cd>SEPA</Cd></SvcLvl></PmtTpInf><ReqdExctnDt>${p.executionDate}</ReqdExctnDt><Dbtr><Nm>${esc(debtor.name.slice(0, 70))}</Nm></Dbtr><DbtrAcct><Id><IBAN>${esc(iban(debtor.iban))}</IBAN></Id></DbtrAcct><DbtrAgt><FinInstnId>${debtorBic ? `<BIC>${esc(debtorBic)}</BIC>` : "<Othr><Id>NOTPROVIDED</Id></Othr>"}</FinInstnId></DbtrAgt><ChrgBr>SLEV</ChrgBr>\n${tx}\n  </PmtInf>`;
  }).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.03" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n <CstmrCdtTrfInitn>\n  <GrpHdr><MsgId>${esc(messageId)}</MsgId><CreDtTm>${now}</CreDtTm><NbOfTxs>${payments.length}</NbOfTxs><CtrlSum>${total.toFixed(2)}</CtrlSum><InitgPty><Nm>${esc(debtor.name.slice(0, 70))}</Nm></InitgPty></GrpHdr>\n${blocks}\n </CstmrCdtTrfInitn>\n</Document>`;
}
