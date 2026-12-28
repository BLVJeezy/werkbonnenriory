import type { Perms } from "./use-role";

export type CompletionChoice = "afrekenen" | "aftekenen" | null;

/** Presentation only: the choice never grants permissions or records payment. */
export function completionView(base: Perms, choice: CompletionChoice, locked: boolean, signing = false) {
  // Saving a signature locks the order while the customer still sees this page.
  // Do not reveal prices again until this signing flow has been left.
  const priceFreeSigning = choice === "aftekenen" || signing;
  return {
    perms: {
      ...base,
      showPrices: base.showPrices && !priceFreeSigning && (locked || choice === "afrekenen"),
      canPayment: base.canPayment && !priceFreeSigning && (locked || choice === "afrekenen"),
    },
    showSigning: locked || choice === "aftekenen",
  };
}