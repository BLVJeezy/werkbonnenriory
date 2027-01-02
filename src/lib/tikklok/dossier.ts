import { z } from "zod";
import { daySchema as day, foldSchema, resolveSpan, timeSchema as time } from "./clock-edit";
import { validateDrawnSignature } from "./contract-signature-rules";
import { MAX_SICK_NOTE_BYTES } from "./leave";

/** Wat een medewerker zelf kan opladen. Een ziektebriefje heeft zijn eigen plaats (met datums) en een contract komt van de werkgever. */
export const OWN_DOCUMENT_TYPES: Record<string, string> = { id_card: "Identiteitskaart", passport: "Paspoort", drivers_license: "Rijbewijs", diploma: "Diploma", medical: "Medisch attest", other: "Andere" };
export const DOCUMENT_LABEL: Record<string, string> = { ...OWN_DOCUMENT_TYPES, contract: "Contract", sick_note: "Ziektebriefje", certificate: "Attest", evaluation: "Evaluatie", identity: "Identiteit" };


export const ownDocumentSchema = z.object({
  id: z.string().uuid(), documentType: z.string().refine((t) => t in OWN_DOCUMENT_TYPES, "Kies een soort document"),
  title: z.string().trim().min(1, "Geef het document een titel").max(150), fileName: z.string().trim().min(1).max(200), expiresOn: day.nullable(),
  contentBase64: z.string().min(1, "Kies eerst een bestand").max(Math.ceil(MAX_SICK_NOTE_BYTES / 3) * 4 + 4, "Bestand is groter dan 8 MB").regex(/^[A-Za-z0-9+/]+={0,2}$/, "Bestand kon niet worden gelezen"),
});
export type OwnDocumentInput = z.output<typeof ownDocumentSchema>;

export const signContractSchema = z.object({
  id: z.string().uuid(), version: z.string().min(1), agreed: z.literal(true, { message: "Bevestig dat je het contract gelezen hebt" }),
  fullName: z.string().trim().min(3, "Typ je volledige naam om te ondertekenen").max(120),
  signatureImage: z.string().transform((v, ctx) => {
    try { validateDrawnSignature(v); if (v.slice(22, 33) === "iVBORw0KGgo") return v; } catch { /* hieronder */ }
    ctx.addIssue({ code: "custom", message: "Teken eerst je handtekening" });
    return z.NEVER;
  }),
});
export type SignContractInput = z.output<typeof signContractSchema>;

export const hourRequestSchema = z.object({
  id: z.string().uuid(), day, start: time, end: time, note: z.string().trim().max(500).default(""), startFold: foldSchema, endFold: foldSchema,
  /** Een eigen registratie die nog open staat: alleen het einduur wordt aangevraagd, het begin blijft zoals getikt. */
  entryId: z.string().uuid().optional(),
}).transform((v, ctx) => {
  try { return { id: v.id, day: v.day, ...resolveSpan(v), note: v.note || null, ...(v.entryId ? { entryId: v.entryId } : {}) }; }
  catch (e) { ctx.addIssue({ code: "custom", message: e instanceof Error ? e.message : "Ongeldig uur" }); return z.NEVER; }
});
export type HourRequestInput = z.output<typeof hourRequestSchema>;
