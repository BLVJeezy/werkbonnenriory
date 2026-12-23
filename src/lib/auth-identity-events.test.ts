import { describe, expect, it } from "vitest";
import { authIdentityEvents } from "./auth-identity-events";

describe("aanmelding na een telefoongesprek", () => {
  it.each(["beheerder", "ploeg", "medewerker"])("houdt %s bij dezelfde aanmelding", (id) => {
    const changed = authIdentityEvents();
    expect(changed("INITIAL_SESSION", id)).toBe(false);
    expect(changed("SIGNED_IN", id)).toBe(false);
    expect(changed("TOKEN_REFRESHED", id)).toBe(false);
    expect(changed("SIGNED_IN", id)).toBe(false);
  });
  it("verwerkt echt uitloggen en een ander account", () => {
    const changed = authIdentityEvents();
    changed("INITIAL_SESSION", "ploeg");
    expect(changed("SIGNED_OUT", null)).toBe(true);
    expect(changed("SIGNED_IN", "medewerker")).toBe(true);
    expect(changed("SIGNED_IN", "beheerder")).toBe(true);
    expect(changed("USER_UPDATED", "beheerder")).toBe(true);
  });
});