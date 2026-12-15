import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertFinanceAdmin } from "@/lib/finance-admin";

export const syncFinancePurchases = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).handler(async ({ context }) => {
  await assertFinanceAdmin(context);
  // Eén Simpla-sleutel voor de hele app, van het eerste bedrijf: een ander bedrijf leest er nooit mee.
  await (await import("@/lib/tenant.server")).assertHomeUser(context.userId, "De Simpla-koppeling");
  const { syncFinancePurchaseImports } = await import("@/lib/finance-purchases.server");
  return syncFinancePurchaseImports(context.supabase, context.userId);
});