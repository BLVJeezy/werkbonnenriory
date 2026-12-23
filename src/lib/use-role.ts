import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { portalSections } from "@/lib/employee-portal";

export type Perms = { showPrices: boolean; showContact: boolean; canPayment: boolean; showSigned: boolean };
const ALL: Perms = { showPrices: true, showContact: true, canPayment: true, showSigned: true };
export type AllowedCrew = { id: string; name: string; color: string | null };

function useMe() {
  return useQuery({
    queryKey: ["my_role"],
    queryFn: async () => {
      const { data: u, error: userError } = await supabase.auth.getUser();
      // A failed refresh must retain the last successfully verified role, not cache a fake crew.
      if (userError) throw userError;
      const emptyCrews = { activeCrewId: null as string | null, allowedCrews: [] as AllowedCrew[], isEmployee: false, marketing: false, planningUntil: null as string | null };
      if (!u.user) throw new Error("Je aanmelding kon niet worden gecontroleerd. Probeer opnieuw.");
      const { data: roles, error } = await supabase.from("user_roles").select("role").eq("user_id", u.user.id);
      // A failed role read must not silently downgrade someone to crew.
      if (error) throw error;
      if (roles?.some((r) => r.role === "admin")) return { role: "admin" as const, perms: ALL, largeText: false, ...emptyCrews };
      const hasMarketing = !!roles?.some((r) => r.role === "marketing");
      // A personal employee login keeps its own pages; marketing is then an extra, not a separate account.
      const { data: emp, error: employeeError } = await supabase
        .from("tk_employees")
        .select("id, current_technician_id, active")
        .eq("user_id", u.user.id)
        .maybeSingle();
      if (employeeError) throw employeeError;
      const employee = emp?.active ? emp : null;
      if (hasMarketing && !emp) return { role: "marketing" as const, perms: { showPrices: false, showContact: true, canPayment: false, showSigned: false }, largeText: false, ...emptyCrews };
      if (!employee && roles?.some((r) => r.role === "customer")) return { role: "customer" as const, perms: { showPrices: false, showContact: false, canPayment: false, showSigned: false }, largeText: false, ...emptyCrews };
      const { data: t, error: crewError } = await supabase
        .from("technicians")
        .select("show_prices, show_contact, can_payment, show_signed, large_text")
        .eq("user_id", u.user.id)
        .maybeSingle();
      if (crewError) throw crewError;
      let crew = t;
      let activeCrewId: string | null = null;
      let allowedCrews: AllowedCrew[] = [];
      if (!crew && employee) {
        activeCrewId = employee.current_technician_id;
        const { data: links, error: linksError } = await supabase
          .from("tk_employee_crews")
          .select("technician_id")
          .eq("employee_id", employee.id);
        if (linksError) throw linksError;
        const ids = [...new Set((links ?? []).map((l) => l.technician_id))];
        if (ids.length > 0) {
          const { data: list, error: listError } = await supabase
            .from("technicians")
            .select("id, name, color, show_prices, show_contact, can_payment, show_signed, large_text")
            .in("id", ids)
            .eq("external_planning", false)
            .order("name");
          if (listError) throw listError;
          allowedCrews = (list ?? []).map((c) => ({ id: c.id, name: c.name, color: c.color }));
          crew = (list ?? []).find((c) => c.id === employee.current_technician_id) ?? null;
          if (!crew) activeCrewId = null;
        }
      }
      // Temporary planning: asked from the database, which decides with its own clock. Any failure
      // (including a database that does not know the function yet) means: no planning.
      let planningUntil: string | null = null;
      if (employee && !t) {
        const { data: held, error: heldError } = await (supabase as unknown as {
          rpc: (fn: string) => PromiseLike<{ data: { role: string; ends_on: string }[] | null; error: unknown }>;
        }).rpc("tk_my_entitlements");
        if (!heldError) planningUntil = (held ?? []).find((h) => h.role === "planning")?.ends_on ?? null;
      }
      return {
        role: "technician" as const,
        perms: {
          showPrices: !!crew?.show_prices,
          showContact: !!crew?.show_contact,
          // Afrekenen vraagt het totaal op het toestel; zonder prijzen kan een ploeg dus niet afrekenen.
          canPayment: !!crew?.can_payment && !!crew?.show_prices,
          showSigned: !!crew?.show_signed,
        },
        largeText: !!crew?.large_text,
        activeCrewId,
        allowedCrews,
        isEmployee: !!employee && !t,
        marketing: !!employee && !t && hasMarketing,
        planningUntil,
      };
    },
  });
}

/** Role of the signed-in user: "admin" or "technician" (null while loading). */
export function useRole() {
  return useMe().data?.role ?? null;
}

/** True when the role could not be loaded (after retries). */
export function useRoleError(): boolean {
  const q = useMe();
  return q.isError && !q.data;
}

/** What the signed-in crew may see/do; admins get everything. */
export function usePerms(): Perms | null {
  return useMe().data?.perms ?? null;
}

/**
 * Prijzen of klantgegevens zijn voor deze ploeg verborgen: ze leest haar taken dan via de afgeschermde
 * databasefuncties (crew_*), die de verborgen velden leegmaken. Null zolang de rol nog laadt.
 */
export function useCrewRestricted(): boolean | null {
  const data = useMe().data;
  if (!data) return null;
  return data.role === "technician" && (!data.perms.showPrices || !data.perms.showContact);
}

/** Whether the admin switched on extra large letters for this crew. */
export function useLargeText(): boolean {
  return useMe().data?.largeText ?? false;
}

/** Allowed crews and currently active crew for an employee login. */
export function useEmployeeCrews(): { activeCrewId: string | null; allowedCrews: AllowedCrew[] } {
  const data = useMe().data;
  return { activeCrewId: data?.activeCrewId ?? null, allowedCrews: data?.allowedCrews ?? [] };
}

/** Signed in with a personal login linked to an active employee (not a shared crew login). */
export function useIsEmployee(): boolean {
  return useMe().data?.isEmployee ?? false;
}

/** May use the marketing pages: the admin, a marketing login, or an employee the admin gave marketing. */
export function useMarketingAccess(): boolean {
  const data = useMe().data;
  return data?.role === "admin" || data?.role === "marketing" || !!data?.marketing;
}

/** Menu sections for the signed-in person; everything is off while loading. */
export function usePortalSections() {
  const data = useMe().data;
  return portalSections({
    role: data?.role ?? null,
    isEmployee: data?.isEmployee ?? false,
    marketing: data?.marketing ?? false,
    crewCount: data?.allowedCrews.length ?? 0,
    planning: !!data?.planningUntil,
  });
}

/** Last day (inclusive, Brussels) of the planning role the signed-in employee holds now; null without one. */
export function usePlanningUntil(): string | null {
  return useMe().data?.planningUntil ?? null;
}
