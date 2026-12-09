export type CustomerSection = "klanten" | "syndici" | "uitgeschakeld";

/** An embedded section cannot bypass the original admin check or module switch. */
export function customerSection(tab: unknown, admin: boolean, syndiciEnabled: boolean): CustomerSection {
  if (tab !== "syndici" || !admin) return "klanten";
  return syndiciEnabled ? "syndici" : "uitgeschakeld";
}