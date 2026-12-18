import { describe, expect, it } from "vitest";
import { accountMailInvitationUrl, loginInvitationEmailSchema, loginInvitationMessage } from "./login-invitation-email";
import { crewInvitationUrl } from "./crew-invitation";

describe("mailuitnodiging", () => {
  it("aanvaardt één echt mailadres voor een medewerker of ploeg", () => {
    const input = { id: "60da4909-f553-4eb1-b638-aa6efa4bc8de", kind: "employee", email: " persoon@example.be " };
    expect(loginInvitationEmailSchema.parse(input).email).toBe("persoon@example.be");
    expect(loginInvitationEmailSchema.safeParse({ ...input, email: "a@example.be,b@example.be" }).success).toBe(false);
    expect(loginInvitationEmailSchema.safeParse({ ...input, email: "a@example.be\r\nBcc:b@example.be" }).success).toBe(false);
    expect(loginInvitationEmailSchema.safeParse({ ...input, kind: "customer" }).success).toBe(false);
  });
  it("mailt de persoonlijke link, geen wachtwoord, met de eigen bedrijfsnaam", () => {
    const url = crewInvitationUrl("a".repeat(64));
    const message = loginInvitationMessage("Jan", "Zinspiratie", "jan@example.be", url, "employee");
    expect(message.toRecipients).toEqual([{ emailAddress: { address: "jan@example.be" } }]);
    expect(message.subject).toBe("Uitnodiging voor Zinspiratie");
    expect(message.body.content).toContain(url);
    expect(message.body.content).toContain("72 uur");
    expect(message.body.content).toContain("Mijn werk");
    expect(message.body.content).not.toContain("Groeten,<br/>Riory");
  });
  it("gebruikt ploeguitleg en ontsmet namen in de mail", () => {
    const message = loginInvitationMessage("M&M <agro>", "Bedrijf <test>", "a@example.be", crewInvitationUrl("b".repeat(64)), "crew");
    expect(message.body.content).toContain("M&amp;M &lt;agro&gt;");
    expect(message.body.content).toContain("start en stop de tijd");
    expect(message.body.content).not.toContain("<agro>");
  });
  it("weigert een externe of vervalste wachtwoordlink", () => {
    expect(() => loginInvitationMessage("Jan", "Test", "a@example.be", "https://evil.example/#" + "a".repeat(64), "crew")).toThrow("Ongeldige");
  });
  it("marketing krijgt eigen uitleg en geen beheertoegang", () => {
    const msg = loginInvitationMessage("marketing", "Zinspiratie", "a@example.be", accountMailInvitationUrl("a".repeat(64), "marketing"), "marketing");
    expect(msg.body.content).toContain("geen beheertoegang");
    expect(msg.body.content).not.toContain("72 uur");
    expect(msg.body.content).toContain("role=marketing");
  });
});