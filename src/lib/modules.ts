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
 * Toegelaten uitbreidingen die nog gebouwd moeten worden. Ze staan uit tot ze afzonderlijk
 * opgeleverd en bewust aangezet zijn; een onbekende naam staat altijd uit.
 */
export const OPTIONS = [
  { key: "voorraadoverzicht", label: "Voorraadoverzicht" },
  { key: "voorraad_automatisch", label: "Voorraad automatisch bijwerken" },
  { key: "exporteren", label: "Exporteren uit lijsten" },
  { key: "verzendkosten", label: "Verzendkosten op facturen" },
  { key: "productgroepen_dashboard", label: "Productgroepen op Dashboard kiezen" },
  { key: "factuuropmaak", label: "Factuuropmaak aanpassen" },
  { key: "nieuwsbriefdienst", label: "Eigen nieuwsbriefdienst" },
] as const;
export type OptionKey = (typeof OPTIONS)[number]["key"];

export function optionEnabled(key: string, raw: unknown): boolean {
  return OPTIONS.some((o) => o.key === key) && Array.isArray(raw) && raw.includes(key);
}
