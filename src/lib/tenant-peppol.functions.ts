import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { TenantPeppolStatus } from "./tenant-peppol";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Ctx = { supabase: any; userId: string };

/** Alleen een beheerder, en alleen binnen zijn eigen bedrijf. Het eerste bedrijf houdt zijn bestaande koppeling. */
async function ownDb({ supabase, userId }: Ctx) {
  const { data } = await supabase.rpc("has_role", { _user_id: userId, _role: "admin" });
  if (!data) throw new Error("Alleen voor beheerder");
  const { isHomeUser, adminDbForUser } = await import("./tenant.server");
  if (await isHomeUser(userId)) return null;
  return adminDbForUser(userId);
}
const HOME: TenantPeppolStatus = { available: false, connected: false, environment: null, keyHint: null, participantId: null, senderId: null, checkedAt: null, test: null };
async function requireOwnDb(ctx: Ctx) {
  const db = await ownDb(ctx);
  if (!db) throw new Error("Dit bedrijf gebruikt zijn eigen Peppol-koppeling.");
  return db;
}

export const tenantPeppolStatus = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const db = await ownDb(context);
    if (!db) return HOME;
    return (await import("./tenant-peppol.server")).peppolTestStatus(db);
  });

export const connectTenantPeppol = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ key: z.string().trim().min(8).max(400) }).parse(d))
  .handler(async ({ data, context }) => (await import("./tenant-peppol.server")).connectPeppolTest(await requireOwnDb(context), data.key));

export const disconnectTenantPeppol = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await import("./tenant-peppol.server")).disconnectPeppolTest(await requireOwnDb(context)));

export const sendTenantPeppolTest = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await import("./tenant-peppol.server")).sendPeppolTest(await requireOwnDb(context)));

export const receiveTenantPeppolTest = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await import("./tenant-peppol.server")).receivePeppolTest(await requireOwnDb(context)));
