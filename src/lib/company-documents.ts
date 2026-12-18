import { z } from 'zod';
export const documentModeSchema = z.enum(['werkbon', 'bestelbon', 'beide']);
export type DocumentMode = z.infer<typeof documentModeSchema>;
export const DOCUMENT_MODES: { value: DocumentMode; label: string }[] = [
  { value: 'werkbon', label: 'Alleen werkbonnen' },
  { value: 'bestelbon', label: 'Alleen bestelbonnen' },
  { value: 'beide', label: 'Bestelbonnen en werkbonnen' },
];
export function documentMode(raw: unknown): DocumentMode {
  const result = documentModeSchema.safeParse(raw);
  return result.success ? result.data : 'werkbon';
}
export function documentPathEnabled(path: string, mode: DocumentMode): boolean {
  if (path === '/bestelbonnen' || path.startsWith('/bestelbonnen/')) return mode !== 'werkbon';
  if (['/kalender', '/werkbonnen', '/afgewerkte-werkbonnen', '/niet-meer-nodig', '/interventiekaart'].some(p => path === p || path.startsWith(`${p}/`))) return mode !== 'bestelbon';
  return true;
}
