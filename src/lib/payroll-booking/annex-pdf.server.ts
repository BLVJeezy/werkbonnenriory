import type { AnnexPage } from "./annex";

/** Positioned text with its width, per page, of the supplier's original PDF. Throws "pdf_unreadable"; no content is logged. */
export async function extractAnnexPages(bytes: Uint8Array): Promise<AnnexPage[]> {
  try {
    const { getDocumentProxy } = await import("unpdf");
    const doc = await getDocumentProxy(bytes.slice());
    const pages: AnnexPage[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const content = await (await doc.getPage(n)).getTextContent();
      pages.push({ items: (content.items as { str?: string; transform?: number[]; width?: number }[]).filter((i) => typeof i.str === "string" && i.transform)
        .map((i) => ({ str: i.str ?? "", x: i.transform?.[4] ?? 0, y: i.transform?.[5] ?? 0, w: typeof i.width === "number" ? i.width : 0 })) });
    }
    return pages;
  } catch {
    throw new Error("pdf_unreadable");
  }
}
