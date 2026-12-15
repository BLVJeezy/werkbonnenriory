import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

import { destinationAddress } from "@/lib/address";
import { branchAddress, branchesByProximity } from "@/lib/branches";
import { geocode, nearestOrigin } from "@/lib/distance.server";
import { distanceSavePlan } from "@/lib/distance-save";

/** Round-trip km vanaf de dichtstbijzijnde vestiging, bewaard op de werkbon; klant krijgt het vestigingslabel. */
export const computeDistance = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { workOrderReadDb } = await import("@/lib/crew-access.server");
    const readDb = await workOrderReadDb(context.supabase, context.userId, data.id);
    const { data: wo } = await readDb.from("work_orders").select("distance_km, paid_at, address, use_site_address, site_street, site_house_number, site_postal_code, site_city, customer_id, customers(branch_id, branch_manual)").eq("id", data.id).single();
    const destination = wo ? destinationAddress(wo) : null;
    if (!destination || !wo) return { km: null, branch: null };
    const cust = (wo as any).customers as { branch_id: string | null; branch_manual: boolean } | null;
    const o = await nearestOrigin(context.supabase, destination, cust?.branch_manual ? cust.branch_id : null);
    // De kilometers horen bij de taak van de ploeg, niet bij wie ze opent: iedereen die de taak mag zien (ze is hierboven
    // met zijn eigen rechten gelezen) laat de server de afstand bewaren, zolang er nog geen staat.
    const { data: admin } = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" });
    const plan = distanceSavePlan({ km: o.km, isAdmin: admin === true, paid: !!wo.paid_at, currentKm: wo.distance_km == null ? null : Number(wo.distance_km) });
    if (plan === "none") return { km: o.km, branch: o.branchName };
    let db: any = context.supabase;
    if (plan === "server") {
      const { adminDbForUser } = await import("@/lib/tenant.server");
      db = await adminDbForUser(context.userId);
    }
    const save = db.from("work_orders").update({ distance_km: o.km, branch_id: o.branchId }).eq("id", data.id);
    const { error } = await (plan === "server" ? save.is("distance_km", null) : save);
    if (error) console.error("computeDistance: afstand niet bewaard", error.message);
    if (o.branchId && wo.customer_id && !cust?.branch_manual) await db.from("customers").update({ branch_id: o.branchId }).eq("id", wo.customer_id);
    return { km: o.km, branch: o.branchName };
  });

/** Round-trip km naar een willekeurig adres, voor offertes (niets bewaard). */
export const quoteDistance = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ address: z.string().min(3) }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: isAdmin } = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" });
    if (!isAdmin) throw new Error("Alleen voor beheerder");
    const o = await nearestOrigin(context.supabase, data.address);
    return { km: o.km, branch: o.branchName };
  });

/** Admin: coördinaten van een vestiging opzoeken en bewaren. */
export const geocodeBranch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: isAdmin } = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" });
    if (!isAdmin) throw new Error("Alleen voor beheerder");
    const { data: b } = await context.supabase.from("branches").select("street, house_number, postal_code, city").eq("id", data.id).single();
    const hit = b ? await geocode(branchAddress(b)) : null;
    if (!hit) return { ok: false };
    await context.supabase.from("branches").update({ lon: hit[0], lat: hit[1] }).eq("id", data.id);
    return { ok: true };
  });

/** Admin: alle bestaande klanten zonder handmatige keuze aan de dichtstbijzijnde vestiging koppelen (hemelsbreed, per reeks). */
export const assignCustomerBranches = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ offset: z.number().int().min(0) }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: isAdmin } = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" });
    if (!isAdmin) throw new Error("Alleen voor beheerder");
    const { data: branches } = await context.supabase.from("branches").select("id, name, lat, lon, active");
    if (!branchesByProximity(branches ?? [], [5.5, 50.9]).length) throw new Error("Nog geen actieve vestiging met gekend adres.");
    const size = 15;
    const { data: rows } = await context.supabase.from("customers").select("id, street, house_number, postal_code, city").eq("branch_manual", false).order("id").range(data.offset, data.offset + size - 1);
    let assigned = 0;
    for (const c of rows ?? []) {
      if (!c.postal_code && !c.city) continue;
      const hit = await geocode(branchAddress(c));
      const best = hit ? branchesByProximity(branches ?? [], hit)[0] : undefined;
      if (best) { await context.supabase.from("customers").update({ branch_id: best.id }).eq("id", c.id); assigned++; }
    }
    return { assigned, done: (rows ?? []).length < size, next: data.offset + size };
  });
