import { PDFDocument, rgb, type PDFFont, type PDFImage, type PDFPage, type RGB } from "pdf-lib";
import { brandDisplayName, type BrandStyle } from "./brand-style";
import { companyAddressLine, type CompanyProfile } from "./company-profile";
import { embedBrandLogo } from "./brand-logo";

const W = 595.28, H = 841.89, M = 48;
const BANNER = 161;

const color = (hex: string): RGB => rgb(parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255);

export type PdfTheme = {
  style: BrandStyle;
  font: PDFFont; bold: PDFFont; italic: PDFFont; serif: PDFFont;
  logo: PDFImage | null;
  /** Titels en vette waarden. */ ink: RGB;
  text: RGB; muted: RGB; accent: RGB; soft: RGB; white: RGB;
  /** Tabelkop en totaalbalk. */ bar: RGB;
  panel: RGB; line: RGB;
  /** Vervangt tekens die het lettertype niet kent door een vraagteken. */
  pr: (text: string) => string;
  money: (n: number) => string;
  /** Tekent briefhoofding en voet; geeft de y terug waar de inhoud van een vervolgpagina begint. */
  chrome: (page: PDFPage, first: boolean, legal?: string) => number;
  /** Titel links, gegevens rechts en een scheidingslijn, zoals op de factuur; geeft de y onder de lijn terug. */
  titleBlock: (page: PDFPage, title: string, rows: [string, string][], subtitle?: string) => number;
};

/** Haalt het scherpe logo voor de briefhoofding op; lukt dat niet binnen enkele seconden, dan gebruikt het document het bewaarde bedrijfslogo. */
async function fetchLogo(doc: PDFDocument, url?: string): Promise<PDFImage | null> {
  if (!url) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > 600_000) return null;
    return bytes[0] === 0x89 ? await doc.embedPng(bytes) : bytes[0] === 0xff ? await doc.embedJpg(bytes) : null;
  } catch {
    return null;
  }
}

type ThemeProfile = Pick<CompanyProfile, "ownBrand"> & Partial<CompanyProfile>;

/**
 * De eigen huisstijl van een bedrijf voor een pdf, of null wanneer het bedrijf er geen heeft
 * (dan tekent het document zijn bestaande opmaak, ongewijzigd). De lettertypes worden alleen hier geladen.
 */
export async function pdfTheme(doc: PDFDocument, profile?: ThemeProfile | null): Promise<PdfTheme | null> {
  const own = profile?.ownBrand;
  const style = own?.style;
  if (!own || !style) return null;
  const [{ default: fontkit }, data] = await Promise.all([import("@pdf-lib/fontkit"), import("./brand-fonts-data")]);
  doc.registerFontkit(fontkit);
  const embed = (b64: string) => doc.embedFont(Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)), { subset: false });
  const [font, bold, italic, serif] = await Promise.all([embed(data.FONT_REGULAR), embed(data.FONT_BOLD), embed(data.FONT_ITALIC), embed(data.FONT_SERIF)]);
  const logo = (style.logo ? null : await fetchLogo(doc, style.logoUrl)) ?? await embedBrandLogo(doc, { ownBrand: { ...own, ...(style.logo ? { logo: style.logo } : {}) } });
  const c = style.colors;
  const ink = color(c.title), text = color(c.text), muted = color(c.muted), accent = color(c.accent), banner = color(c.banner), line = color(c.line);
  const known = new Set(font.getCharacterSet());
  const serifKnown = new Set(serif.getCharacterSet());
  const pr = (t: string) => [...t.replace(/\u2019|\u2018/g, "'")].map((ch) => (known.has(ch.codePointAt(0) ?? 0) ? ch : "?")).join("");
  const name = brandDisplayName(own);
  const serifName = [...name].every((ch) => serifKnown.has(ch.codePointAt(0) ?? 0)) ? serif : bold;
  const center = (page: PDFPage, t: string, y: number, size: number, f: PDFFont, col: RGB) => {
    const s = pr(t);
    const fit = Math.min(size, size * (W - 2 * M) / Math.max(1, f.widthOfTextAtSize(s, size)));
    page.drawText(s, { x: (W - f.widthOfTextAtSize(s, fit)) / 2, y, size: fit, font: f, color: col });
  };
  const contact = [profile?.website, profile?.email].map((v) => (v ?? "").trim().replace(/^https?:\/\/(www\.)?|^www\./i, "")).filter(Boolean).join("  \u2022  ");

  const chrome: PdfTheme["chrome"] = (page, first, legal) => {
    const top = first ? BANNER : 40;
    page.drawRectangle({ x: 0, y: H - top, width: W, height: top, color: banner });
    page.drawLine({ start: { x: 0, y: H - top }, end: { x: W, y: H - top }, thickness: 0.75, color: accent });
    if (first && logo) {
      const scale = Math.min(218 / logo.width, 145 / logo.height);
      const w = logo.width * scale, h = logo.height * scale;
      page.drawImage(logo, { x: (W - w) / 2, y: H - top + (top - h) / 2, width: w, height: h });
    } else {
      const size = first ? 30 : 13;
      page.drawText(name, { x: (W - serifName.widthOfTextAtSize(name, size)) / 2, y: H - top + (top - size * 0.7) / 2, size, font: serifName, color: ink });
    }
    page.drawLine({ start: { x: M, y: 52 }, end: { x: W - M, y: 52 }, thickness: 0.6, color: muted });
    let fy = 39;
    if (contact) { center(page, contact, fy, 8.5, bold, ink); fy -= 11.5; }
    if (legal) { center(page, legal, fy, 7.5, font, muted); fy -= 10.5; }
    if (style.signature) center(page, style.signature, fy, 7.5, font, muted);
    return H - 76;
  };

  const titleBlock: PdfTheme["titleBlock"] = (page, title, rows, subtitle) => {
    const t = pr(title);
    const size = Math.min(29, 29 * 270 / Math.max(1, serif.widthOfTextAtSize(t, 29)));
    page.drawText(t, { x: M, y: H - BANNER - 40, size, font: serif, color: ink });
    if (subtitle) page.drawText(pr(subtitle), { x: M, y: H - BANNER - 57, size: 8, font: bold, color: muted });
    let ry = H - BANNER - 20;
    for (const [label, value] of rows) {
      page.drawText(pr(label), { x: 333, y: ry, size: 9, font, color: muted });
      const v = pr(value);
      page.drawText(v, { x: W - M - bold.widthOfTextAtSize(v, 9.5), y: ry, size: 9.5, font: bold, color: ink });
      ry -= 14;
    }
    const rule = Math.min(H - BANNER - 82, ry - 6);
    page.drawLine({ start: { x: M, y: rule }, end: { x: W - M, y: rule }, thickness: 0.65, color: line });
    return rule - 21;
  };

  return {
    style, font, bold, italic, serif, logo, ink, text, muted, accent, soft: color(c.soft), white: rgb(1, 1, 1), bar: color(c.primary), panel: color(c.panel), line, pr,
    money: (n) => `\u20ac ${n.toLocaleString("nl-BE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    chrome, titleBlock,
  };
}

/** Wettelijke voetregel voor documenten zonder afzenderblok: naam, adres en btw-nummer. */
export const themeLegalLine = (company: { name: string; vat: string; profile?: CompanyProfile | undefined }) =>
  [company.name, company.profile ? companyAddressLine(company.profile) : "", company.vat ? `BTW ${company.vat}` : ""].map((v) => v.trim()).filter((v) => v && v !== ",").join("  \u2013  ");
