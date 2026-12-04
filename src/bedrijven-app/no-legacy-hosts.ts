// Vervangt src/lib/bedrijven/legacy-hosts.ts in het losse bouwdoel (zie vite.config.ts): het artefact
// noemt de bestaande app nergens. De echte lijst is vóór het bouwen toegepast in build.ts, en tijdens
// het draaien telt alleen een adres dat letterlijk in de gecontroleerde lijst staat.
export const LEGACY_HOSTS: readonly string[] = [];
export const LEGACY_HOST_PARTS: readonly string[] = [];
