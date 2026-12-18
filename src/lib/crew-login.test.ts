import { describe, expect, it } from "vitest";
import { assertDedicatedCrewLogin, crewLoginPasswordSchema } from "./crew-login";
import { loginEmail } from "./login";

const crew = { name: "M&M agro", user_id: "crew-user", external_planning: false };
const roles = [{ role: "technician" }];
describe("bestaande ploeglogin aanpassen", () => {
  it("behoudt de bestaande loginnaam van M&M agro", () => {
    expect(loginEmail("M&m agro")).toBe("m-m-agro@ploeg.riory.local");
    expect(() => assertDedicatedCrewLogin(crew, roles, "m-m-agro@ploeg.riory.local", false)).not.toThrow();
  });
  it("weigert een ontbrekende of externe ploeg", () => {
    expect(() => assertDedicatedCrewLogin(null, roles, "m-m-agro@ploeg.riory.local", false)).toThrow();
    expect(() => assertDedicatedCrewLogin({ ...crew, external_planning: true }, roles, "m-m-agro@ploeg.riory.local", false)).toThrow();
  });
  it("weigert admin-, marketing- en ontbrekende rollen", () => {
    for (const otherRoles of [[], [...roles, { role: "admin" }], [...roles, { role: "marketing" }]]) {
      expect(() => assertDedicatedCrewLogin(crew, otherRoles, "m-m-agro@ploeg.riory.local", false)).toThrow();
    }
  });
  it("weigert een gekoppelde persoonlijke medewerkerlogin", () => {
    expect(() => assertDedicatedCrewLogin(crew, roles, "m-m-agro@ploeg.riory.local", true)).toThrow();
  });
  it("weigert een afwijkend auth-account", () => {
    expect(() => assertDedicatedCrewLogin(crew, roles, "info@riory.be", false)).toThrow();
  });
  it("vereist 8 tot 72 tekens en accepteert alleen de twee invoervelden", () => {
    const input = { id: "60da4909-f553-4eb1-b638-aa6efa4bc8de", password: "a".repeat(8) };
    expect(crewLoginPasswordSchema.parse({ ...input, role: "admin", tenant_id: "other" })).toEqual(input);
    expect(crewLoginPasswordSchema.safeParse({ ...input, password: "a".repeat(7) }).success).toBe(false);
    expect(crewLoginPasswordSchema.safeParse({ ...input, password: "a".repeat(73) }).success).toBe(false);
  });
});