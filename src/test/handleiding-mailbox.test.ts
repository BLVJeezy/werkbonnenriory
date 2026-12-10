import { describe, expect, it } from "vitest";
import { processenVoor } from "@/lib/processen";

const tekst = (mailbox?: string | null) => JSON.stringify(processenVoor("admin", mailbox));

describe("handleiding per bedrijf", () => {
  it("toont bij een ander bedrijf de eigen mailbox voor facturen en aankoopfacturen", () => {
    const t = tekst("info@bijzinspiratie.be");
    expect(t).toContain("Mail info@bijzinspiratie.be");
    expect(t).toContain("Mail vanuit info@bijzinspiratie.be");
    expect(t).not.toContain("boekhouding@riory.be");
    expect(t).not.toContain("info@riory.be");
  });
  it("laat de handleiding van Riory ongewijzigd", () => {
    expect(tekst("boekhouding@riory.be")).toBe(tekst());
    expect(tekst(null)).toContain("Mail boekhouding@riory.be");
  });
});
