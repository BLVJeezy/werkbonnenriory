/**
 * Adressen van de bestaande app: daar mag de bedrijvenomgeving nooit draaien, wat er ook is ingesteld.
 * Apart bestand, altijd geïmporteerd als "@/lib/bedrijven/legacy-hosts": het losse bouwdoel
 * (src/bedrijven-app) vervangt het door een lege lijst zodat het artefact geen enkele verwijzing naar
 * de bestaande app bevat; de bouwstap past deze lijst daar vóór het bouwen toe en weigert anders.
 */
export const LEGACY_HOSTS: readonly string[] = ["werkbonnen.riory.be", "werkbonnenriory.lovable.app"];
export const LEGACY_HOST_PARTS: readonly string[] = ["d4b05ecd-ea89-4f24-9817-165f0d3e017a", "riory."];
