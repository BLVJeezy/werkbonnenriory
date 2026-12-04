import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { myMemberships } from "@/lib/bedrijven/api";
import type { PilotTransport } from "@/lib/bedrijven/transport";
import { errorText, PilotSessionContext } from "./context";
import { CenterCard, Field, inputClass } from "./parts";

export const PILOT_PRODUCT_NAME = "Werkbonnen voor bedrijven";
export type PilotRuntime = { state: "loading" } | { state: "closed" } | { state: "ready"; transport: PilotTransport };

const NEUTRAL_ICON =
  "data:image/svg+xml," +
  encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#2b3a48"/><path d="M9 9h14v3H9zm0 6h14v3H9zm0 6h9v3H9z" fill="#fff"/></svg>');

/** Eigen, neutraal tabbladpictogram: de bedrijvenomgeving toont geen beeldmerk van iemand anders. */
function useNeutralIcon() {
  useEffect(() => {
    document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]').forEach((link) => link.remove());
    const link = document.createElement("link");
    link.rel = "icon";
    link.href = NEUTRAL_ICON;
    document.head.appendChild(link);
  }, []);
}

function SignIn({ transport, onDone }: { transport: PilotTransport; onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await transport.auth.signIn(email.trim(), password);
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <CenterCard title="Aanmelden">
      <p className="text-muted-foreground">{PILOT_PRODUCT_NAME}. Meld u aan met de gegevens die u van uw contactpersoon kreeg.</p>
      <form onSubmit={submit} className="space-y-3">
        <Field label="E-mailadres">
          <input className={inputClass} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Wachtwoord">
          <input className={inputClass} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        {error ? <p role="alert" className="text-sm font-semibold text-destructive">{error}</p> : null}
        <Button type="submit" className="h-11 w-full" disabled={busy}>Aanmelden</Button>
      </form>
      <p className="text-xs text-muted-foreground">Zelf een account aanmaken kan niet. Toegang wordt vooraf toegekend.</p>
    </CenterCard>
  );
}

/**
 * Buitenste laag van de bedrijvenomgeving: dicht zonder geldige configuratie, daarna aanmelden,
 * daarna alleen verder wanneer de database minstens één actief lidmaatschap teruggeeft.
 */
export function PilotShell({ runtime, children }: { runtime: PilotRuntime; children: ReactNode }) {
  useNeutralIcon();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const transport = runtime.state === "ready" ? runtime.transport : null;

  useEffect(() => {
    if (!transport) return;
    return transport.auth.onChange(() => {
      // Een andere login mag nooit gegevens van de vorige in beeld krijgen.
      queryClient.removeQueries({ queryKey: ["bedrijven"], predicate: (query) => query.queryKey[1] !== "sessie" });
      void queryClient.invalidateQueries({ queryKey: ["bedrijven", "sessie"] });
    });
  }, [transport, queryClient]);

  const session = useQuery({
    queryKey: ["bedrijven", "sessie"],
    enabled: !!transport,
    queryFn: async () => {
      const userId = await transport!.auth.userId();
      return { userId, memberships: userId ? await myMemberships(transport!) : [] };
    },
  });

  // Het aanmeldscherm staat altijd op het beginadres, zodat een volgende persoon op dit toestel
  // na het aanmelden niet op het adres van het bedrijf van de vorige uitkomt.
  const signedOut = session.data ? !session.data.userId : false;
  useEffect(() => {
    if (signedOut) void navigate({ to: "/bedrijven", replace: true });
  }, [signedOut, navigate]);

  if (runtime.state === "closed") {
    return (
      <CenterCard title="Niet beschikbaar">
        <p>Deze omgeving is niet beschikbaar.</p>
      </CenterCard>
    );
  }
  if (!transport || session.isPending) {
    return <div className="flex min-h-dvh items-center justify-center bg-background text-sm text-muted-foreground">Even geduld…</div>;
  }
  if (session.isError) {
    return (
      <CenterCard title="Laden mislukt">
        <p>De gegevens konden niet geladen worden.</p>
        <Button onClick={() => session.refetch()}>Opnieuw proberen</Button>
      </CenterCard>
    );
  }

  const signOut = async () => {
    await transport.auth.signOut();
    queryClient.setQueryData(["bedrijven", "sessie"], { userId: null, memberships: [] });
    queryClient.removeQueries({ queryKey: ["bedrijven"], predicate: (query) => query.queryKey[1] !== "sessie" });
  };
  const { userId, memberships } = session.data;
  if (!userId) return <SignIn transport={transport} onDone={() => session.refetch()} />;
  if (memberships.length === 0) {
    return (
      <CenterCard title="Nog geen toegang">
        <p>Uw account is nog niet aan een bedrijf gekoppeld. Neem contact op met uw contactpersoon.</p>
        <Button variant="outline" onClick={signOut}>Afmelden</Button>
      </CenterCard>
    );
  }
  return <PilotSessionContext.Provider value={{ transport, userId, memberships, signOut }}>{children}</PilotSessionContext.Provider>;
}
