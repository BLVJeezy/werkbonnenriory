import { z } from "zod";

export const documentLayoutSchema = z.object({
  logoWidth: z.union([z.literal(140), z.literal(160)]),
  footerLines: z.union([z.literal(1), z.literal(2)]),
}).strict();
export type DocumentLayout = z.infer<typeof documentLayoutSchema>;
export const DEFAULT_DOCUMENT_LAYOUT: DocumentLayout = { logoWidth: 160, footerLines: 1 };
export function documentLayout(raw: unknown): DocumentLayout {
  const parsed = documentLayoutSchema.safeParse(raw);
  return parsed.success ? parsed.data : { ...DEFAULT_DOCUMENT_LAYOUT };
}