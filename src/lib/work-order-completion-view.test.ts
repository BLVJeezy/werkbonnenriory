import { describe, expect, it } from "vitest";
import { completionView } from "./work-order-completion-view";

const allowed = { showPrices: true, canPayment: true, showContact: true, showSigned: true };

describe("explicit completion choice", () => {
  it("hides prices, payment and signing before choosing", () => {
    const view = completionView(allowed, null, false);
    expect(view.perms.showPrices).toBe(false);
    expect(view.perms.canPayment).toBe(false);
    expect(view.showSigning).toBe(false);
  });
  it("reveals payment and prices only for afrekenen", () => {
    const view = completionView(allowed, "afrekenen", false);
    expect(view.perms.showPrices).toBe(true);
    expect(view.perms.canPayment).toBe(true);
    expect(view.showSigning).toBe(false);
  });
  it("reveals price-free signing only for aftekenen", () => {
    const view = completionView(allowed, "aftekenen", false);
    expect(view.perms.showPrices).toBe(false);
    expect(view.perms.canPayment).toBe(false);
    expect(view.showSigning).toBe(true);
  });
  it("does not grant price or payment rights through a choice", () => {
    const view = completionView({ ...allowed, showPrices: false, canPayment: false }, "afrekenen", false);
    expect(view.perms.showPrices).toBe(false);
    expect(view.perms.canPayment).toBe(false);
  });
  it("preserves the completed work order history", () => {
    const view = completionView(allowed, null, true);
    expect(view.perms).toEqual(allowed);
    expect(view.showSigning).toBe(true);
  });
  it("keeps prices and payment hidden after saving the signature", () => {
    const view = completionView(allowed, "aftekenen", true);
    expect(view.perms.showPrices).toBe(false);
    expect(view.perms.canPayment).toBe(false);
    expect(view.showSigning).toBe(true);
  });
  it("never shows amounts while the signature pad is active", () => {
    const view = completionView(allowed, "afrekenen", true, true);
    expect(view.perms.showPrices).toBe(false);
    expect(view.perms.canPayment).toBe(false);
  });
  it("hides both again when the choice is cancelled", () => {
    expect(completionView(allowed, "afrekenen", false).perms.showPrices).toBe(true);
    expect(completionView(allowed, null, false).perms.showPrices).toBe(false);
    expect(completionView(allowed, "aftekenen", false).showSigning).toBe(true);
    expect(completionView(allowed, null, false).showSigning).toBe(false);
  });
});