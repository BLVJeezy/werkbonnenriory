import { createClient } from "@supabase/supabase-js";
import type { PilotConfig } from "@/lib/bedrijven/config";
import { signInFailed, toPilotError } from "@/lib/bedrijven/transport";
import type { PlatformTransport } from "./transport";

/**
 * Verbinding van het platformbeheer met de backend van de bedrijvenomgeving: alleen de publieke
 * sleutel en de eigen login van de beheerder. Importeert bewust niets uit src/integrations.
 */
export function createPlatformTransport(config: Extract<PilotConfig, { ok: true }>): PlatformTransport {
  const client = createClient(config.url, config.key, {
    auth: { storageKey: config.storageKey, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  });
  return {
    auth: {
      async userId() {
        const { data } = await client.auth.getSession();
        return data.session?.user.id ?? null;
      },
      async signIn(email, password) {
        const { error } = await client.auth.signInWithPassword({ email, password });
        if (error) throw signInFailed();
      },
      async signOut() {
        await client.auth.signOut({ scope: "local" });
      },
      onChange(listener) {
        const { data } = client.auth.onAuthStateChange((event) => {
          if (event === "SIGNED_IN" || event === "SIGNED_OUT" || event === "USER_UPDATED") listener();
        });
        return () => data.subscription.unsubscribe();
      },
    },
    async rpc<T>(fn: string, args: Record<string, unknown>) {
      const { data, error } = await client.rpc(fn, args);
      if (error) throw toPilotError(error);
      return data as T;
    },
  };
}
