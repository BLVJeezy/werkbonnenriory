import { z } from "zod";
import { loginEmail } from "./login";

export const crewLoginPasswordSchema = z.object({
  id: z.string().uuid(),
  password: z.string().min(8, "Kies minstens 8 tekens.").max(72, "Gebruik maximaal 72 tekens."),
});

/** Only the dedicated crew account can be reset, never a shared personal or administrator account. */
export function assertDedicatedCrewLogin(
  crew: { name: string; user_id: string | null; external_planning: boolean } | null,
  roles: { role: string }[],
  email: string | undefined,
  hasPersonalLogin: boolean,
) {
  if (!crew?.user_id || crew.external_planning) throw new Error("Deze ploeg heeft geen interne login.");
  if (!roles.length || roles.some((r) => r.role !== "technician") || hasPersonalLogin || email !== loginEmail(crew.name)) {
    throw new Error("Dit is geen afzonderlijke ploeglogin. Het persoonlijke account wordt niet gewijzigd.");
  }
}