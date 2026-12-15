import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { handboekVoorRol, type Proces } from "./processen";

/** De handleiding voor deze login: de beheerdershandleiding verlaat de server alleen voor een beheerder. */
export const handbook = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<Proces[]> => {
    const { data: admin } = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" });
    const { processen } = await import("./processen.server");
    return handboekVoorRol(processen, admin === true);
  });
