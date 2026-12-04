import { createContext, useContext } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { Membership } from "@/lib/bedrijven/api";
import { PilotError, type PilotTransport } from "@/lib/bedrijven/transport";

export type PilotSession = { transport: PilotTransport; userId: string; memberships: Membership[]; signOut: () => Promise<void> };
export const PilotSessionContext = createContext<PilotSession | null>(null);
export function usePilot(): PilotSession {
  const value = useContext(PilotSessionContext);
  if (!value) throw new Error("Bedrijvenomgeving is niet geladen");
  return value;
}

export const CompanyContext = createContext<Membership | null>(null);
export function useCompany(): Membership {
  const value = useContext(CompanyContext);
  if (!value) throw new Error("Geen bedrijf gekozen");
  return value;
}

export const errorText = (error: unknown) => (error instanceof PilotError ? error.message : "Dat is niet gelukt. Probeer het opnieuw.");

/** Voert een bewerking uit, toont het resultaat en ververst alles van dit bedrijf. */
export function useSave(companyId: string) {
  const queryClient = useQueryClient();
  return async (job: () => Promise<unknown>, done: string): Promise<boolean> => {
    try {
      await job();
      toast.success(done);
      return true;
    } catch (error) {
      toast.error(errorText(error));
      return false;
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["bedrijven", companyId] });
    }
  };
}
