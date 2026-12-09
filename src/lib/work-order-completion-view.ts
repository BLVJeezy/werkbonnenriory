import type { Perms } from "./use-role";

export type CompletionChoice = "afrekenen" | "aftekenen" | null;

/** Presentation only: the choice never grants permissions or records payment. */
export function completionView(base: Perms, choice: CompletionChoice, locked: boolean) {
  return {
    perms: {
      ...base,
      showPrices: base.showPrices && (locked || choice === "afrekenen"),
      canPayment: base.canPayment && (locked || choice === "afrekenen"),
    },
    showSigning: locked || choice === "aftekenen",
  };
}