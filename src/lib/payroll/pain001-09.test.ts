import { describe, expect, it } from "vitest";
import { buildSalaryPain001, euro, sepaReferences, sepaText, validateSalaryFile, type SalaryFile } from "./pain001-09";
import { interpretRemittance } from "./remittance";

// Fictional payer and payees.
const refs = sepaReferences("3f2a9c1e-7b4d-4e11-9a00-0123456789ab", 1, 3);
const file = (): SalaryFile => ({
  messageId: refs.messageId, createdAt: "2026-11-27T09:30:00.000Z", executionDate: "2026-11-30",
  payer: { name: "Fictief Bedrijf BV", iban: "BE32 1234 5678 9002", bic: "GEBABEBB" },
  payments: [
    { endToEndId: refs.endToEndId(1), name: "Testpersoon Één", iban: "BE68 5390 0754 7034", bic: "GKCCBEBB", amountCents: 213456, remittance: interpretRemittance("/A/ Betaling loon", "2026-11-01"), salary: true },
    { endToEndId: refs.endToEndId(2), name: "Testpersoon Twee & Zoon", iban: "NL91ABNA0417164300", bic: null, amountCents: 98700, remittance: interpretRemittance("/A/ Betaling loon", "2026-11-01"), salary: true },
    { endToEndId: refs.endToEndId(3), name: "Testpersoon Drie", iban: "BE71096123456769", bic: "GKCCBEBB", amountCents: 105010, remittance: interpretRemittance("+++090/9337/55493+++", "2026-11-01"), salary: true },
  ],
});
const all = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, "g"))].map((m) => m[1]);
const blocks = (xml: string) => xml.split("<PmtInf>").slice(1);

describe("pain.001.001.09 voor een opdrachtenlijst", () => {
  it("is version 09 with one file, exact counts and control sums", () => {
    const xml = buildSalaryPain001(file());
    expect(xml).toContain('<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09">');
    expect(xml.match(/<Document /g)).toHaveLength(1);
    expect(all(xml, "NbOfTxs")).toEqual(["3", "3"]);
    expect(all(xml, "CtrlSum")).toEqual(["4171.66", "4171.66"]);
    expect(xml.match(/<InstdAmt Ccy="EUR">([^<]+)</g)?.map((m) => m.replace(/.*>/, "").replace("<", ""))).toEqual(["2134.56", "987.00", "1050.10"]);
  });
  it("asks a separate booking in every payment block, before the count", () => {
    const multi = file(); multi.payments[1]!.salary = false;
    const xml = buildSalaryPain001(multi);
    expect(blocks(xml)).toHaveLength(2);
    for (const b of blocks(xml)) {
      expect(b).toMatch(/<PmtMtd>TRF<\/PmtMtd>\s*<BtchBookg>false<\/BtchBookg>\s*<NbOfTxs>/);
      expect(b).not.toContain("<BtchBookg>true");
    }
    expect(xml.match(/<BtchBookg>/g)).toHaveLength(2);
  });
  it("puts SALA only on the group confirmed as salary", () => {
    const multi = file(); multi.payments[1]!.salary = false;
    const [salary, other] = blocks(buildSalaryPain001(multi));
    expect(salary).toContain("<CtgyPurp><Cd>SALA</Cd></CtgyPurp>");
    expect(other).not.toContain("SALA");
    expect(all(salary!, "NbOfTxs")).toEqual(["2"]);
    expect(all(other!, "CtrlSum")).toEqual(["987.00"]);
  });
  it("uses the version 09 date and bank identifiers, SEPA and SLEV, in schema order", () => {
    const xml = buildSalaryPain001(file());
    expect(xml).toContain("<ReqdExctnDt><Dt>2026-11-30</Dt></ReqdExctnDt>");
    expect(xml).toContain("<DbtrAgt><FinInstnId><BICFI>GEBABEBB</BICFI></FinInstnId></DbtrAgt>");
    expect(xml).not.toMatch(/<BIC>/);
    expect(xml).toContain("<SvcLvl><Cd>SEPA</Cd></SvcLvl>");
    expect(all(xml, "ChrgBr")).toEqual(["SLEV"]);
    const order = ["<PmtInfId>", "<PmtMtd>", "<BtchBookg>", "<NbOfTxs>", "<CtrlSum>", "<PmtTpInf>", "<ReqdExctnDt>", "<Dbtr>", "<DbtrAcct>", "<DbtrAgt>", "<ChrgBr>", "<CdtTrfTxInf>"];
    const block = blocks(xml)[0]!;
    expect(order.map((t) => block.indexOf(t))).toEqual([...order.map((t) => block.indexOf(t))].sort((a, b) => a - b));
    const tx = block.split("<CdtTrfTxInf>")[1]!;
    const txOrder = ["<PmtId>", "<Amt>", "<CdtrAgt>", "<Cdtr>", "<CdtrAcct>", "<RmtInf>"].map((t) => tx.indexOf(t));
    expect(txOrder).toEqual([...txOrder].sort((a, b) => a - b));
    expect(xml).toContain("<CreDtTm>2026-11-27T09:30:00</CreDtTm>");
  });
  it("omits the payee bank when unknown and uses NOTPROVIDED for a payer without BIC", () => {
    const f = file(); f.payer.bic = null;
    const xml = buildSalaryPain001(f);
    expect(xml).toContain("<DbtrAgt><FinInstnId><Othr><Id>NOTPROVIDED</Id></Othr></FinInstnId></DbtrAgt>");
    expect(xml.match(/<CdtrAgt>/g)).toHaveLength(2);
  });
  it("writes a clear remittance, keeps a real structured reference and escapes text", () => {
    const xml = buildSalaryPain001(file());
    expect(all(xml, "Ustrd")).toEqual(["Loon november 2026", "Loon november 2026"]);
    expect(xml).toContain("<Strd><CdtrRefInf><Tp><CdOrPrtry><Cd>SCOR</Cd></CdOrPrtry><Issr>BBA</Issr></Tp><Ref>090933755493</Ref></CdtrRefInf></Strd>");
    expect(xml).not.toContain("/A/");
    expect(all(xml, "Nm")).toContain("Testpersoon Een");
    expect(all(xml, "Nm")).toContain("Testpersoon Twee Zoon");
    expect(sepaText("Ünïcödé <b> \"x\"")).toBe("Unicode b x");
  });
  it("gives stable references without worker number, name or amount", () => {
    const xml = buildSalaryPain001(file());
    expect(all(xml, "EndToEndId")).toEqual(["LOON-3F2A9C1E7B4D-V1-R0001", "LOON-3F2A9C1E7B4D-V1-R0002", "LOON-3F2A9C1E7B4D-V1-R0003"]);
    expect(all(xml, "EndToEndId").every((id) => id!.length <= 35)).toBe(true);
    expect(sepaReferences("3f2a9c1e-7b4d-4e11-9a00-0123456789ab", 2, 3).messageId).toBe("LOON-3F2A9C1E7B4D-V2");
    expect(() => sepaReferences("kort", 1, 1)).toThrow();
  });
  it("is byte-identical for the same reviewed input", () => {
    const a = new TextEncoder().encode(buildSalaryPain001(file())), b = new TextEncoder().encode(buildSalaryPain001(file()));
    expect(a).toEqual(b);
    expect(a[0]).toBe(0x3c); // no byte-order mark
    expect(new TextDecoder("utf-8", { fatal: true }).decode(a)).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?>\n/);
  });
  it("formats cents without floating point", () => {
    expect(euro(1)).toBe("0.01"); expect(euro(100)).toBe("1.00"); expect(euro(1999999999)).toBe("19999999.99");
    const f = file(); f.payments = Array.from({ length: 3 }, (_, i) => ({ ...f.payments[0]!, endToEndId: refs.endToEndId(i + 1), amountCents: 10 }));
    expect(all(buildSalaryPain001(f), "CtrlSum")).toEqual(["0.30", "0.30"]);
  });
  it.each([
    ["an impossible date", (f: SalaryFile) => { f.executionDate = "2026-02-30"; }, "uitvoeringsdatum"],
    ["a bad payer IBAN", (f: SalaryFile) => { f.payer.iban = "BE32 1234 5678 9003"; }, "IBAN van de betaler"],
    ["a bad payee IBAN", (f: SalaryFile) => { f.payments[0]!.iban = "BE68 5390 0754 7035"; }, "Rij 1: ongeldige IBAN"],
    ["a fractional amount", (f: SalaryFile) => { f.payments[0]!.amountCents = 10.5; }, "ongeldig bedrag"],
    ["a zero amount", (f: SalaryFile) => { f.payments[0]!.amountCents = 0; }, "ongeldig bedrag"],
    ["a duplicate reference", (f: SalaryFile) => { f.payments[1]!.endToEndId = f.payments[0]!.endToEndId; }, "twee keer"],
    ["a name that would be cut", (f: SalaryFile) => { f.payments[0]!.name = "N".repeat(71); }, "niet ingekort"],
    ["a remittance that would be cut", (f: SalaryFile) => { f.payments[0]!.remittance = { kind: "text", text: "x".repeat(141), generic: false }; }, "140"],
    ["a bad BIC", (f: SalaryFile) => { f.payments[0]!.bic = "NOPE"; }, "ongeldige BIC"],
    ["no payments", (f: SalaryFile) => { f.payments = []; }, "Geen betalingen"],
  ])("refuses %s instead of writing a file", (_n, change, message) => {
    const f = file(); change(f);
    expect(validateSalaryFile(f).join(" ")).toContain(message);
    expect(() => buildSalaryPain001(f)).toThrow();
  });
});
