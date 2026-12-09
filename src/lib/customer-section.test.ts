import { describe, expect, it } from "vitest";
import { customerSection } from "./customer-section";

describe("Syndici onder Klanten", () => {
  it("behoudt de beheerdertoegang, ook bij rechtstreeks openen", () => {
    expect(customerSection("syndici", false, true)).toBe("klanten");
    expect(customerSection("syndici", true, true)).toBe("syndici");
  });
  it("verbergt uitgeschakelde syndici zonder de klantenpagina te blokkeren", () => {
    expect(customerSection("syndici", true, false)).toBe("uitgeschakeld");
    expect(customerSection("klanten", true, false)).toBe("klanten");
  });
  it("onbekende tabbladen geven geen nieuwe toegang", () => {
    expect(customerSection("beheer", true, true)).toBe("klanten");
  });
});