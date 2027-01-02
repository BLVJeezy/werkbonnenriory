import { expect, it } from "vitest";
import { requestedOn } from "./requested-on";

it("toont de ontvangst van de aanvraag op de Belgische kalenderdag, ook als de taak later ingelezen is", () => {
  expect(requestedOn({ received_at: "2026-12-31T23:30:00Z", created_at: "2027-01-02T09:00:00Z", source_message_id: "m" })).toBe("Aangevraagd op 01/01/2027");
  expect(requestedOn({ received_at: "2026-07-14T22:30:00Z" })).toBe("Aangevraagd op 15/07/2026");
});
it("noemt een hier gemaakte taak aangemaakt en verzint nooit een datum", () => {
  expect(requestedOn({ received_at: null, created_at: "2026-12-10T09:00:00Z", source_message_id: null })).toBe("Aangemaakt op 10/12/2026");
  expect(requestedOn({ received_at: null, created_at: "2026-12-10T09:00:00Z", source_message_id: "m" })).toBe("Aanvraagdatum onbekend");
  expect(requestedOn({ received_at: "geen datum", created_at: null })).toBe("Aanvraagdatum onbekend");
});
