// Vorm en filters van de handleiding. De teksten zelf staan in processen.server.ts en komen via handleiding.functions.ts.
export const HANDLEIDING_VERSIE = "8 november 2026";

export type Doelgroep = "admin" | "ploeg";
export type Stap = { titel: string; uitleg?: string; keuze?: string[] };
export type Proces = {
  id: string;
  titel: string;
  doelgroep: Doelgroep;
  schermen: string[]; // paden waar de hulp verschijnt
  doel: string;
  stappen: Stap[];
  details: string[]; // uitgebreide handleiding: elk detail
  letOp?: string[];
};


const RIORY_BOEKHOUDING = "boekhouding@riory.be";
const RIORY_INFO = "info@riory.be";

/** An explicit non-home context never falls back to a Riory address, even without a configured mailbox. */
export function metMailbox(lijst: Proces[], mailbox?: string | null, isHome?: boolean): Proces[] {
  const adres = mailbox?.trim();
  if (isHome === true || (isHome === undefined && (!adres || adres.toLowerCase() === RIORY_BOEKHOUDING))) return lijst;
  const eigenAdres = adres || "de eigen bedrijfsmailbox";
  const t = (x: string) => x.replaceAll(RIORY_BOEKHOUDING, eigenAdres).replaceAll(RIORY_INFO, eigenAdres).replaceAll("afspraak@riory.be", eigenAdres);
  return lijst.map((p) => ({
    ...p, doel: t(p.doel), details: p.details.map(t),
    stappen: p.stappen.map((st) => ({ ...st, titel: t(st.titel), ...(st.uitleg ? { uitleg: t(st.uitleg) } : {}), ...(st.keuze ? { keuze: st.keuze.map(t) } : {}) })),
  }));
}

/** Wat een login van de handleiding mag ontvangen: alleen een beheerder krijgt de beheerdershandleiding. */
export const handboekVoorRol = (lijst: Proces[], isAdmin: boolean) => (isAdmin ? lijst : lijst.filter((p) => p.doelgroep === "ploeg"));

export const processenVoor = (lijst: Proces[], doelgroep: Doelgroep, mailbox?: string | null, isHome?: boolean) => metMailbox(lijst.filter((p) => p.doelgroep === doelgroep), mailbox, isHome);
export const processenVoorScherm = (lijst: Proces[], pad: string, doelgroep: Doelgroep, mailbox?: string | null, isHome?: boolean) =>
  metMailbox(lijst.filter((p) => p.doelgroep === doelgroep && p.schermen.some((s) => pad === s || pad.startsWith(`${s}/`))), mailbox, isHome);
