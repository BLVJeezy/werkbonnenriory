import { createClient } from "@supabase/supabase-js";
import type { PilotConfig } from "./config";
import { signInFailed, toPilotError, type PilotTransport } from "./transport";

/**
 * Verbinding met de backend van de bedrijvenomgeving. Wordt alleen aangemaakt met een goedgekeurde
 * configuratie (zie config.ts) en gebruikt nooit de verbinding of login van de bestaande app:
 * dit bestand importeert bewust niets uit src/integrations.
 */
export function createPilotTransport(config: Extract<PilotConfig, { ok: true }>): PilotTransport {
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
    async select<T>(table: string, query: Parameters<PilotTransport["select"]>[1]) {
      let request = client.from(table).select(query.columns);
      for (const [column, value] of Object.entries(query.eq ?? {})) request = request.eq(column, value);
      if (query.isNull) request = request.is(query.isNull, null);
      if (query.between) request = request.gte(query.between.column, query.between.from).lte(query.between.column, query.between.to);
      for (const o of query.order ?? []) request = request.order(o.column, { ascending: o.ascending ?? true });
      const { data, error } = await request;
      if (error) throw toPilotError(error);
      return (data ?? []) as T[];
    },
    async rpc<T>(fn: string, args: Record<string, unknown>) {
      const { data, error } = await client.rpc(fn, args);
      if (error) throw toPilotError(error);
      return data as T;
    },
  };
}
