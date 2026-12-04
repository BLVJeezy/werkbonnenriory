// Zonder invoer van andere bestanden: vite.config.ts laadt dit rechtstreeks.
/** Zonder backend geen enkel uitgaand verzoek; met backend alleen dat ene adres. */
export function contentSecurityPolicy(pilotUrl: string | undefined): string {
  let connect = "'none'";
  try {
    if (pilotUrl?.trim()) connect = `'self' ${new URL(pilotUrl.trim()).origin}`;
  } catch {
    connect = "'none'";
  }
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src ${connect}`,
    "base-uri 'none'",
    "form-action 'self'",
  ].join("; ");
}
