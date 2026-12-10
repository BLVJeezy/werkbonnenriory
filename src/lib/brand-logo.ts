import type { PDFDocument, PDFImage } from "pdf-lib";
import type { CompanyProfile } from "./company-profile";
import { RIORY_LOGO_PNG_BASE64 } from "./riory-logo";

const DATA_URL = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/;
/** Grootste bestand dat als logo bewaard wordt; groter maakt elk document traag. */
export const MAX_LOGO_BYTES = 400_000;

/** Controleert een gekozen logo vóór het bewaard wordt: alleen png of jpeg, en niet te groot. */
export function logoProblem(dataUrl: string, bytes: number): string | null {
  if (!DATA_URL.test(dataUrl)) return "Kies een PNG- of JPG-afbeelding.";
  if (bytes > MAX_LOGO_BYTES) return "Het logo is te groot (maximaal 400 kB).";
  return null;
}

/**
 * Het logo voor een document: het eerste bedrijf houdt het vaste Riory-logo, een ander bedrijf krijgt zijn eigen logo
 * of geen. Een onleesbaar logo mag nooit een document doen mislukken, dus dan komt er geen logo.
 */
export async function embedBrandLogo(doc: PDFDocument, profile?: Pick<CompanyProfile, "ownBrand">): Promise<PDFImage | null> {
  if (!profile?.ownBrand) return doc.embedPng(RIORY_LOGO_PNG_BASE64);
  const match = DATA_URL.exec(profile.ownBrand.logo ?? "");
  if (!match?.[2]) return null;
  try {
    return match[1] === "png" ? await doc.embedPng(match[2]) : await doc.embedJpg(match[2]);
  } catch {
    return null;
  }
}

/** Past een logo in de kop: breedte `width`, maar een hoog logo wordt verkleind zodat het de titel niet raakt. */
export function logoBox(logo: { width: number; height: number }, width: number): { width: number; height: number } {
  const ratio = logo.height / logo.width;
  if (ratio <= 0.42) return { width, height: width * ratio };
  const height = width * 0.42;
  return { width: height / ratio, height };
}
