import { createMiddleware } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * Voor onderdelen die uitsluitend van het eerste bedrijf zijn (tijdklok, loonverwerking, Lovable-facturen). Hun servercode
 * werkt met volledige rechten zonder bedrijfsgrens; daarom komt een gebruiker van een ander bedrijf er nooit in.
 */
export const requireHomeTenant = createMiddleware({ type: "function" })
  .middleware([requireSupabaseAuth])
  .server(async ({ next, context }) => {
    const { assertHomeUser } = await import("@/lib/tenant.server");
    await assertHomeUser(context.userId, "Dit onderdeel");
    return next();
  });
