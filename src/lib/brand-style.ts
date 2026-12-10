import { z } from "zod";

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const line = z.string().trim().min(1).max(160);

/**
 * Eigen huisstijl van een bedrijf (settings.brand_style): kleuren, logo voor de briefhoofding en slotteksten.
 * Alleen bedrijven zonder terugval op de Riory-gegevens kunnen er een hebben; zonder geldige stijl blijft de standaardopmaak.
 */
export const brandStyleSchema = z.object({
  colors: z.object({
    /** Tabelkop en totaalbalk. */ primary: hex,
    /** Titels en vette waarden. */ title: hex,
    /** Lopende tekst. */ text: hex,
    muted: hex,
    /** Accentlijnen en -tekst. */ accent: hex,
    /** Afwisselende tabelrij. */ soft: hex,
    /** Achtergrond van de briefhoofding. */ banner: hex,
    /** Betaalvak en opvallende blokken. */ panel: hex,
    line: hex,
  }),
  /** Handelsnaam boven de wettelijke vennootschapsnaam. */
  tradeName: line.optional(),
  thanks: line.optional(),
  slogan: line.optional(),
  signature: line.optional(),
  /** Bevoegde ondernemingsrechtbank, voor de RPR-vermelding. */
  rpr: line.optional(),
  /** Logo voor de briefhoofding van pdf's (data-URL, png of jpeg), op de achtergrondkleur van de hoofding. */
  logo: z.string().regex(/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/).max(600_000).optional(),
  /** Publiek adres van het logo (alleen een eigen app-asset): voor mails, en voor pdf's wanneer `logo` ontbreekt. */
  logoUrl: z.string().url().regex(/^https:\/\/[^/]+\/__l5e\/assets-v1\/[\w./-]+\.(png|jpe?g)$/).max(400).optional(),
});
export type BrandStyle = z.infer<typeof brandStyleSchema>;

/** Een ongeldige of ontbrekende stijl geeft niets terug: het document valt dan terug op de standaardopmaak in plaats van te mislukken. */
export function brandStyle(raw: unknown): BrandStyle | undefined {
  const parsed = brandStyleSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/** De naam waarmee het bedrijf zich aan klanten toont. */
export const brandDisplayName = (ownBrand: { name: string; style?: BrandStyle | undefined }) => ownBrand.style?.tradeName || ownBrand.name;
