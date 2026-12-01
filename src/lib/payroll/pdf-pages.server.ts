import type { PdfPage } from "./order-list";

/** Positioned text per page. Throws "pdf_unreadable" for encrypted or broken files; no content is logged. */
export async function extractPages(bytes: Uint8Array): Promise<PdfPage[]> {
  try {
    const { getDocumentProxy } = await import("unpdf");
    const doc = await getDocumentProxy(bytes.slice());
    const pages: PdfPage[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const content = await (await doc.getPage(n)).getTextContent();
      pages.push({ items: (content.items as { str?: string; transform?: number[] }[]).filter((i) => typeof i.str === "string" && i.transform)
        .map((i) => ({ str: i.str ?? "", x: i.transform?.[4] ?? 0, y: i.transform?.[5] ?? 0 })) });
    }
    return pages;
  } catch {
    throw new Error("pdf_unreadable");
  }
}

/**
 * A new PDF holding only the given pages (1-based). Built as a fresh document: no title, author,
 * attachments, outlines or form data of the source file come along.
 */
export async function extractPdfPages(bytes: Uint8Array, pageNumbers: number[]): Promise<Uint8Array> {
  const { PDFDocument } = await import("pdf-lib");
  const source = await PDFDocument.load(bytes.slice());
  const target = await PDFDocument.create();
  const copied = await target.copyPages(source, pageNumbers.map((n) => n - 1));
  copied.forEach((p) => target.addPage(p));
  target.setTitle("Loonbrief"); target.setProducer(""); target.setCreator("");
  return target.save();
}
