/** Overgenomen uit Time Keeper Pro (commit 851c4c13): afdrukken zonder pop-up, in een verborgen kader met ontsnapte tekst. */
import { contractTypeLabel, type ContractRow } from "@/lib/tikklok/contract-types";

type PrintableContract = Pick<ContractRow, "body" | "contract_type" | "employee_name" | "employer_signed_name" | "employer_signed_at" | "employer_signature_image" | "employee_signed_name" | "employee_signed_at" | "employee_signature_image">;

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] ?? character);

/** De volledige afdrukpagina. Alle tekst is ontsnapt; alleen een geldige PNG-handtekening komt erin. */
export function contractPrintHtml(row: PrintableContract): string {
  const signatures = [
    { label: "Zaakvoerder", name: row.employer_signed_name, date: row.employer_signed_at, image: row.employer_signature_image },
    { label: "Werknemer", name: row.employee_signed_name, date: row.employee_signed_at, image: row.employee_signature_image },
  ].filter((signature) => signature.image && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(signature.image)).map((signature) =>
    `<section><strong>${signature.label}</strong><br><img alt="Handtekening ${signature.label}" src="${escapeHtml(signature.image ?? "")}"><br>${escapeHtml(signature.name ?? "")} · ${escapeHtml(signature.date ? new Date(signature.date).toLocaleString("nl-BE") : "")}</section>`,
  ).join("");
  return `<!doctype html><html lang="nl"><head><meta charset="utf-8"><title>${escapeHtml(contractTypeLabel(row.contract_type))} – ${escapeHtml(row.employee_name ?? "")}</title><style>:root{--paper:white;--ink:black}@page{size:A4;margin:2.2cm}body{background:var(--paper);color:var(--ink);font-family:Calibri,"Helvetica Neue",Arial,sans-serif;line-height:1.35;font-size:11pt;margin:0}article{white-space:pre-wrap;overflow-wrap:anywhere}section{break-inside:avoid;margin-top:24px}img{max-width:280px;height:80px;object-fit:contain}</style></head><body><article>${escapeHtml(row.body)}</article>${signatures}</body></html>`;
}

export async function printContract(row: PrintableContract): Promise<void> {
  // Print in the current tab: popup blockers also affect installed apps.
  const frame = document.createElement("iframe");
  frame.title = "Contract afdrukken";
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;left:-10000px;top:0;width:800px;height:1100px;border:0";
  let loadTimeout: ReturnType<typeof setTimeout> | undefined;
  const loaded = new Promise<void>((resolve, reject) => {
    frame.onload = () => { clearTimeout(loadTimeout); resolve(); };
    frame.onerror = () => { clearTimeout(loadTimeout); reject(new Error("Contract kon niet worden geladen voor afdrukken")); };
    loadTimeout = setTimeout(() => reject(new Error("Contract laden duurt te lang. Probeer opnieuw.")), 15_000);
  });
  frame.srcdoc = contractPrintHtml(row);
  document.body.appendChild(frame);
  try {
    await loaded;
    const win = frame.contentWindow;
    const doc = frame.contentDocument;
    if (!win || !doc || typeof win.print !== "function") throw new Error("Afdrukken is niet beschikbaar. Open de app in je browser.");
    await Promise.all(Array.from(doc.images, (image) => image.decode()));
    await doc.fonts.ready;
    // Let the browser finish layout before opening its print dialog.
    await new Promise<void>((resolve) => win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve())));
    win.addEventListener("afterprint", () => frame.remove(), { once: true });
    // Some mobile browsers do not emit afterprint; don't retain private text.
    setTimeout(() => frame.remove(), 300_000);
    win.focus();
    win.print();
  } catch (error) {
    frame.remove();
    throw error;
  } finally {
    clearTimeout(loadTimeout);
  }
}