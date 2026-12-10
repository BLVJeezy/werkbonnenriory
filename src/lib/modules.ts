/**
 * Onderdelen die de beheerder kan verbergen (keuze 17).
 *
 * Eén regel houdt dit veilig: een schakelaar kan alleen iets wegnemen uit wat iemand vandaag al ziet.
 * De opslag is daarom een lijst van UITGESCHAKELDE onderdelen: leeg = alles zoals voorheen, en een
 * onbekende of beschadigde waarde kan nooit iets aanzetten. Toegang zelf blijft bij de rollen, de
 * ploeginstellingen en de databaseregels; verbergen verwijdert geen gegevens en stopt geen verwerking.
 */
export const MODULES = [
  { key: "interventiekaart", label: "Interventiekaart", description: "Kaart met uitgevoerde interventies.", paths: ["/interventiekaart"] },
  { key: "offertes", label: "Offertes", description: "Offertes en bestekken opmaken en opvolgen.", paths: ["/offertes"] },
  { key: "contracten", label: "Contracten", description: "Onderhoudscontracten.", paths: ["/contracten"] },
  { key: "syndici", label: "Syndici", description: "Syndici en hun residenties.", paths: ["/syndici"] },
  { key: "fotos", label: "Foto's", description: "Foto-overzicht per interventie.", paths: ["/fotos"] },
  { key: "nieuwsbrieven", label: "Nieuwsbrieven", description: "Nieuwsbrieven en inschrijvingen.", paths: ["/nieuwsbrieven"] },
  { key: "facturen", label: "Facturen", description: "Verkoopfacturen en creditnota's.", paths: ["/facturen"] },
  { key: "aankoop", label: "Aankoopfacturen en leveranciers", description: "Aankoopfacturen, betalingen en leveranciers.", paths: ["/aankoopfacturen", "/leveranciers", "/betalingen"] },
  { key: "loon", label: "Loonbetalingen en loonfacturen", description: "Loonlijsten en het boeken van loonfacturen.", paths: ["/loonbetalingen", "/loonfacturen"] },
  { key: "boekhouding", label: "Boekhouding en Finance", description: "Rekeningen, dagboeken, bank en financieel overzicht.", paths: ["/boekhouding", "/finance", "/bank"] },
  { key: "producten", label: "Producten", description: "Productlijst, producten per ploeg en ploegvoorraad.", paths: ["/producten", "/ploegproducten", "/ploegvoorraad"] },
  { key: "medewerkers", label: "Medewerkers", description: "Medewerkersbeheer en tijdklokbeheer.", paths: ["/medewerkers", "/tikklok-beheer"] },
] as const;

export type ModuleKey = (typeof MODULES)[number]["key"];

const KNOWN = new Set<string>(MODULES.map((m) => m.key));
const isModuleKey = (v: unknown): v is ModuleKey => typeof v === "string" && KNOWN.has(v);

/** Leest de opgeslagen lijst; alles wat geen bekend onderdeel is, wordt genegeerd. */
export function disabledModules(raw: unknown): ReadonlySet<ModuleKey> {
  return new Set(Array.isArray(raw) ? raw.filter(isModuleKey) : []);
}

const underPath = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

/** Het schakelbare onderdeel waar een pagina bij hoort; null voor pagina's die altijd blijven. */
export function moduleForPath(path: string): ModuleKey | null {
  return MODULES.find((m) => m.paths.some((p) => underPath(path, p)))?.key ?? null;
}

export const moduleEnabled = (key: ModuleKey, disabled: ReadonlySet<ModuleKey>) => !disabled.has(key);

export function pathEnabled(path: string, disabled: ReadonlySet<ModuleKey>): boolean {
  const key = moduleForPath(path);
  return key === null || !disabled.has(key);
}

/**
 * Of iemand een pagina te zien krijgt: eerst de bestaande toegang, daarna de schakelaar.
 * Een ingeschakeld onderdeel maakt van "geen toegang" nooit "toegang".
 */
export const pageVisible = (hasAccess: boolean, path: string, disabled: ReadonlySet<ModuleKey>) => hasAccess && pathEnabled(path, disabled);

/** De wijziging die opgeslagen wordt bij aan- of uitzetten: uitsluitend deze ene lijst. */
export function modulePatch(current: unknown, key: ModuleKey, on: boolean): { disabled_modules: ModuleKey[] } {
  const next = new Set(disabledModules(current));
  if (on) next.delete(key);
  else next.add(key);
  return { disabled_modules: MODULES.map((m) => m.key).filter((k) => next.has(k)) };
}

/**
 * Keuzes binnen een onderdeel die de globale beheerder per bedrijf kan uitzetten. Zelfde regel als bij
 * de onderdelen: opgeslagen als lijst van UITGESCHAKELDE keuzes, dus leeg of onleesbaar = zoals voorheen.
 * Een keuze is een weergavekeuze; ze geeft nooit toegang en verwijdert niets.
 */
export const OPTIONS = [
  { key: "verzendkosten", module: "facturen", label: "Verzendkosten op facturen", description: "Knop om een aparte lijn verzendkosten toe te voegen." },
  { key: "klant_bij_factuur", module: "facturen", label: "Nieuwe klant tijdens factuur", description: "Meteen een klant aanmaken bij het opmaken van een factuur." },
  { key: "factuuropmaak", module: "facturen", label: "Factuuropmaak aanpassen", description: "Opmaak van documenten wijzigen met voorbeeld en AI-voorstel." },
  { key: "exporteren", module: "producten", label: "Productlijst exporteren", description: "Knop Exporteren bij de productlijst." },
  { key: "voorraad", module: "producten", label: "Voorraad bijhouden", description: "Voorraad per product met tellingen, aankopen, verkopen en correcties." },
  { key: "productgroepen_dashboard", module: "producten", label: "Productgroepen op Dashboard kiezen", description: "Zelf kiezen welke productgroepen bij Omzet per product staan." },
] as const satisfies readonly { key: string; module: ModuleKey; label: string; description: string }[];
export type OptionKey = (typeof OPTIONS)[number]["key"];

/** Toegelaten uitbreidingen die nog gebouwd moeten worden; ze zijn nergens aan te zetten. */
export const UPCOMING_OPTIONS = [
  { key: "voorraad_automatisch", label: "Voorraad automatisch bijwerken" },
  { key: "nieuwsbriefdienst", label: "Eigen nieuwsbriefdienst" },
] as const;

const KNOWN_OPTIONS = new Set<string>(OPTIONS.map((o) => o.key));

/** Leest de opgeslagen lijst van uitgeschakelde keuzes; onbekende waarden tellen niet mee. */
export function disabledOptions(raw: unknown): ReadonlySet<OptionKey> {
  return new Set(Array.isArray(raw) ? raw.filter((v): v is OptionKey => typeof v === "string" && KNOWN_OPTIONS.has(v)) : []);
}

/** Een keuze staat aan tenzij ze zelf, of het onderdeel waar ze bij hoort, uit staat. */
export function optionEnabled(key: OptionKey, optionsOff: ReadonlySet<OptionKey>, modulesOff: ReadonlySet<ModuleKey>): boolean {
  const option = OPTIONS.find((o) => o.key === key);
  return !!option && !optionsOff.has(key) && !modulesOff.has(option.module);
}

/** De nieuwe lijst nadat één keuze aan of uit is gezet, in vaste volgorde. */
export function optionPatch(current: unknown, key: OptionKey, on: boolean): OptionKey[] {
  const next = new Set(disabledOptions(current));
  if (on) next.delete(key);
  else next.add(key);
  return OPTIONS.map((o) => o.key).filter((k) => next.has(k));
}
