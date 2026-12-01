/**
 * SEPA credit transfer, pain.001.001.09, for one reviewed payroll order list (Febelfin standard
 * credit transfer v1.3). Pure and deterministic: the same input gives byte-identical output.
 * Amounts are integer cents. A generated file is an instruction to hand to the bank, never proof
 * that anything was paid.
 */
import { isValidBic, isValidIban, normalizeIban } from "./iban";
import type { Remittance } from "./remittance";

export type SalaryPayment = { endToEndId: string; name: string; iban: string; bic: string | null; amountCents: number; remittance: Remittance; salary: boolean };
export type SalaryFile = {
  messageId: string; createdAt: string; executionDate: string;
  payer: { name: string; iban: string; bic: string | null };
  payments: SalaryPayment[];
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
/** Characters every SEPA bank accepts. Accents are folded for the bank file only; screens keep the original. */
export function sepaText(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ß/g, "ss").replace(/[Ææ]/g, "ae").replace(/[Øø]/g, "o").replace(/[Œœ]/g, "oe")
    .replace(/[^A-Za-z0-9/\-?:().,'+ ]/g, " ").replace(/\s+/g, " ").trim();
}
export const euro = (cents: number) => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
const ID = /^[A-Za-z0-9/\-?:().,'+ ]{1,35}$/;

function validDay(day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const d = new Date(`${day}T12:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === day;
}

export function validateSalaryFile(file: SalaryFile): string[] {
  const errors: string[] = [];
  if (!ID.test(file.messageId)) errors.push("Ongeldig bestandskenmerk");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(file.createdAt)) errors.push("Ongeldig aanmaaktijdstip");
  if (!validDay(file.executionDate)) errors.push("Ongeldige uitvoeringsdatum");
  const payerName = sepaText(file.payer.name);
  if (!payerName || payerName.length > 70) errors.push("Naam van de betaler ontbreekt of is te lang");
  if (!isValidIban(file.payer.iban)) errors.push("Ongeldige IBAN van de betaler");
  if (file.payer.bic && !isValidBic(file.payer.bic)) errors.push("Ongeldige BIC van de betaler");
  if (file.payments.length === 0) errors.push("Geen betalingen");
  const ids = new Set<string>();
  file.payments.forEach((p, i) => {
    const at = `Rij ${i + 1}`;
    if (!ID.test(p.endToEndId)) errors.push(`${at}: ongeldig kenmerk`);
    if (ids.has(p.endToEndId)) errors.push(`${at}: kenmerk komt twee keer voor`);
    ids.add(p.endToEndId);
    const name = sepaText(p.name);
    if (!name) errors.push(`${at}: naam ontbreekt`);
    if (name.length > 70) errors.push(`${at}: naam is langer dan 70 tekens en wordt niet ingekort`);
    if (!isValidIban(p.iban)) errors.push(`${at}: ongeldige IBAN`);
    if (p.bic && !isValidBic(p.bic)) errors.push(`${at}: ongeldige BIC`);
    if (!Number.isSafeInteger(p.amountCents) || p.amountCents <= 0 || p.amountCents > 99_999_999_999) errors.push(`${at}: ongeldig bedrag`);
    if (p.remittance.kind === "structured" ? !/^\d{12}$/.test(p.remittance.digits) : !sepaText(p.remittance.text) || sepaText(p.remittance.text).length > 140) errors.push(`${at}: mededeling ontbreekt of is langer dan 140 tekens`);
  });
  return errors;
}

export function buildSalaryPain001(file: SalaryFile): string {
  const errors = validateSalaryFile(file);
  if (errors.length) throw new Error(errors.join("; "));
  const sum = (ps: SalaryPayment[]) => ps.reduce((s, p) => s + p.amountCents, 0);
  // SALA only on the group whose every row was confirmed as salary; other reviewed rows get their own group without it.
  const groups = [file.payments.filter((p) => p.salary), file.payments.filter((p) => !p.salary)].filter((g) => g.length > 0);
  const payerBic = file.payer.bic?.replace(/\s+/g, "").toUpperCase() || null;
  const blocks = groups.map((group, index) => {
    const salary = group[0]?.salary === true;
    const txs = group.map((p) => {
      const bic = p.bic?.replace(/\s+/g, "").toUpperCase();
      const rmt = p.remittance.kind === "structured"
        ? `<Strd><CdtrRefInf><Tp><CdOrPrtry><Cd>SCOR</Cd></CdOrPrtry><Issr>BBA</Issr></Tp><Ref>${p.remittance.digits}</Ref></CdtrRefInf></Strd>`
        : `<Ustrd>${esc(sepaText(p.remittance.text))}</Ustrd>`;
      return [
        "   <CdtTrfTxInf>",
        `    <PmtId><EndToEndId>${esc(p.endToEndId)}</EndToEndId></PmtId>`,
        `    <Amt><InstdAmt Ccy="EUR">${euro(p.amountCents)}</InstdAmt></Amt>`,
        ...(bic ? [`    <CdtrAgt><FinInstnId><BICFI>${bic}</BICFI></FinInstnId></CdtrAgt>`] : []),
        `    <Cdtr><Nm>${esc(sepaText(p.name))}</Nm></Cdtr>`,
        `    <CdtrAcct><Id><IBAN>${normalizeIban(p.iban)}</IBAN></Id></CdtrAcct>`,
        `    <RmtInf>${rmt}</RmtInf>`,
        "   </CdtTrfTxInf>",
      ].join("\n");
    });
    return [
      "  <PmtInf>",
      `   <PmtInfId>${esc(file.messageId)}-${index + 1}</PmtInfId>`,
      "   <PmtMtd>TRF</PmtMtd>",
      "   <BtchBookg>false</BtchBookg>",
      `   <NbOfTxs>${group.length}</NbOfTxs>`,
      `   <CtrlSum>${euro(sum(group))}</CtrlSum>`,
      `   <PmtTpInf><SvcLvl><Cd>SEPA</Cd></SvcLvl>${salary ? "<CtgyPurp><Cd>SALA</Cd></CtgyPurp>" : ""}</PmtTpInf>`,
      `   <ReqdExctnDt><Dt>${file.executionDate}</Dt></ReqdExctnDt>`,
      `   <Dbtr><Nm>${esc(sepaText(file.payer.name))}</Nm></Dbtr>`,
      `   <DbtrAcct><Id><IBAN>${normalizeIban(file.payer.iban)}</IBAN></Id><Ccy>EUR</Ccy></DbtrAcct>`,
      `   <DbtrAgt><FinInstnId>${payerBic ? `<BICFI>${payerBic}</BICFI>` : "<Othr><Id>NOTPROVIDED</Id></Othr>"}</FinInstnId></DbtrAgt>`,
      "   <ChrgBr>SLEV</ChrgBr>",
      ...txs,
      "  </PmtInf>",
    ].join("\n");
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09">',
    " <CstmrCdtTrfInitn>",
    "  <GrpHdr>",
    `   <MsgId>${esc(file.messageId)}</MsgId>`,
    `   <CreDtTm>${file.createdAt.replace(/\.\d+Z$/, "Z").replace(/Z$/, "")}</CreDtTm>`,
    `   <NbOfTxs>${file.payments.length}</NbOfTxs>`,
    `   <CtrlSum>${euro(sum(file.payments))}</CtrlSum>`,
    `   <InitgPty><Nm>${esc(sepaText(file.payer.name))}</Nm></InitgPty>`,
    "  </GrpHdr>",
    ...blocks,
    " </CstmrCdtTrfInitn>",
    "</Document>",
    "",
  ].join("\n");
}

/**
 * Stable references for one list version. They carry the list, the version and the row number
 * only: no worker number, name or amount.
 */
export function sepaReferences(listKey: string, version: number, rowCount: number) {
  const key = listKey.replace(/[^a-f0-9]/gi, "").slice(0, 12).toUpperCase();
  if (key.length < 12 || !Number.isInteger(version) || version < 1 || version > 99 || rowCount > 9999) throw new Error("Kenmerk kan niet gevormd worden");
  const base = `LOON-${key}-V${version}`;
  return { messageId: base, endToEndId: (seq: number) => `${base}-R${String(seq).padStart(4, "0")}` };
}
