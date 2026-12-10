import { PDFDocument } from "pdf-lib";
import type { CompanyProfile } from "./company-profile";
import { TERMS_PDF_BASE64 } from "./terms-pdf-data";

/** Grootste voorwaardenbestand dat bewaard wordt; het reist mee met elk document van het bedrijf. */
export const MAX_TERMS_BYTES = 750_000;
export const MAX_TERMS_PAGES = 20;

/**
 * Plakt de algemene voorwaarden (pdf) als laatste pagina's in het document. Het eerste bedrijf houdt zijn vaste
 * voorwaarden; een ander bedrijf krijgt alleen de voorwaarden die het zelf heeft opgeladen, of geen.
 */
export async function appendTermsPdf(doc: PDFDocument, ownBrand?: CompanyProfile["ownBrand"]): Promise<void> {
  if (ownBrand && !ownBrand.termsPdf) return;
  const terms = await PDFDocument.load(ownBrand ? ownBrand.termsPdf! : TERMS_PDF_BASE64);
  const pages = await doc.copyPages(terms, terms.getPageIndices());
  for (const p of pages) doc.addPage(p);
}

/** Controleert een gekozen voorwaardenbestand vóór het bewaard wordt. Geeft het bestand als base64 terug, of de reden waarom het niet kan. */
export async function readTermsPdf(bytes: Uint8Array): Promise<{ base64: string; pages: number } | { problem: string }> {
  if (bytes.length > MAX_TERMS_BYTES) return { problem: "Het bestand is te groot (maximaal 750 kB). Bewaar de PDF kleiner of zonder afbeeldingen." };
  if (String.fromCharCode(...bytes.slice(0, 5)) !== "%PDF-") return { problem: "Kies een PDF-bestand." };
  let pages = 0;
  try { pages = (await PDFDocument.load(bytes)).getPageCount(); }
  catch { return { problem: "Deze PDF kan niet gelezen worden (beveiligd of beschadigd). Bewaar ze opnieuw zonder wachtwoord." }; }
  if (pages < 1) return { problem: "Deze PDF heeft geen pagina’s." };
  if (pages > MAX_TERMS_PAGES) return { problem: `Deze PDF heeft ${pages} pagina’s; maximaal ${MAX_TERMS_PAGES}.` };
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { base64: btoa(s), pages };
}
