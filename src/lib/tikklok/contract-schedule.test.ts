import { describe, expect, it } from "vitest";
import { parseContractSchedule, signedTextFacts } from "./contract-schedule";

const week = (...minutes: number[]) => ({ kind: "ok", minutes, total: minutes.reduce((a, b) => a + b, 0) });

describe("uurregeling uit het contract", () => {
  it.each([
    ["Ma-wo 8h-16h. Do-vr. 8h-14h15", week(480, 480, 480, 375, 375, 0, 0)],
    ["ma–vr van 8u tot 16u30, 30 min pauze", week(480, 480, 480, 480, 480, 0, 0)],
    ["maandag t/m vrijdag 08:00-12:00 en 13:00-16:36", week(456, 456, 456, 456, 456, 0, 0)],
    ["do 16u-19u", week(0, 0, 0, 180, 0, 0, 0)],
    ["ma, wo en vr 9 uur tot 12 uur; za-zo vrij", week(180, 0, 180, 0, 180, 0, 0)],
    ["ma 8u-12u, di 8u-10u (15 minuten pauze)", week(240, 105, 0, 0, 0, 0, 0)],
  ])("leest %s", (text, expected) => expect(parseContractSchedule(text)).toEqual(expected));
  it.each([
    "Volgens het arbeidsreglement", "ma-vr 8 uur per dag", "ma-vr 8-16", "ma-vr 8u", "ma-vr 16u-8u", "vr-ma 8u-16u", "ma-wo 8u-16u, wo 8u-12u",
    "even weken ma-vr 8u-16u", "ma-vr 8u-16u, 30 min betaalde pauze", "ma-vr 8u-16u of 9u-17u", "ma-vr 8u75-16u", "ma-vr 8u-16u 38u per week", "ma-vr 8u-12u en 11u-15u", "vrijdag",
  ])("gokt niet bij %s", (text) => expect(parseContractSchedule(text)).toEqual({ kind: "unreadable" }));
  it("behandelt puntjes en leeg als niet ingevuld", () => {
    for (const text of [null, "", "  ", "...............", "…"]) expect(parseContractSchedule(text)).toEqual({ kind: "empty" });
  });
  it("haalt weekuren en uurregeling uit de ondertekende tekst", () => {
    const body = "Artikel 2\nX verbindt zich om 36,5 u/week te werken. Y\n\n        • Vaste uurregeling, overeenkomstig:\n        Ma-wo 8h-16h. Do-vr. 8h-14h15\n        • Variabele uurregeling: volgens";
    expect(signedTextFacts(body)).toEqual({ weeklyHours: 36.5, schedule: "Ma-wo 8h-16h. Do-vr. 8h-14h15" });
    expect(signedTextFacts("Eigen tekst")).toEqual({});
  });
});
