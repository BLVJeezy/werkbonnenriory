/**
 * Onderdelen die het platformbeheer per bedrijf kan uitschakelen. Opgeslagen als lijst van
 * uitgeschakelde onderdelen: een leeg of onleesbaar veld betekent dat alles aan staat.
 * Dit bepaalt alleen wat een scherm toont; de database blokkeert zelf elke wijziging.
 */
export const COMPANY_MODULES = [
  { key: "werkbonnen", label: "Planning en werkbonnen" },
  { key: "leverbonnen", label: "Leverbonnen" },
  { key: "bestellingen", label: "Webshopbestellingen" },
  { key: "nieuwsbrief", label: "Nieuwsbriefdienst" },
] as const;
export type CompanyModule = (typeof COMPANY_MODULES)[number]["key"];

/** Leest de lijst zoals de backend ze geeft (lijst of `{a,b}`); onbekende waarden tellen niet mee. */
export function disabledModules(raw: unknown): CompanyModule[] {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.replace(/^\{|\}$/g, "").split(",") : [];
  const given = list.map((v) => String(v).trim().replace(/^"|"$/g, ""));
  return COMPANY_MODULES.map((m) => m.key).filter((key) => given.includes(key));
}
export const moduleEnabled = (raw: unknown, key: CompanyModule) => !disabledModules(raw).includes(key);
