import { brusselsDay } from "./service-date";

export type InvoiceNumbering = { next: number; prefix: string; yearly: boolean };

/**
 * Welk nummer de eerstvolgende factuur op een dag krijgt. Zelfde regel als take_invoice_number in de database:
 * alleen met de uitdrukkelijke keuze "jaarreeks" begint een nieuw jaar op 1; zonder die keuze loopt elke reeks door.
 */
export function numberOn({ next, prefix, yearly }: InvoiceNumbering, day = brusselsDay()): string {
  const year = day.slice(0, 4);
  if (yearly) {
    const old = prefix.match(/(?:^|[^0-9])(20[0-9]{2})(?:[^0-9]|$)/)?.[1];
    if (old) { if (old < year) return `${prefix.split(old).join(year)}1`; }
    else if (!/[0-9]$/.test(prefix) && /^20[0-9]{2}[0-9]{1,6}$/.test(String(next)) && String(next).slice(0, 4) < year) return `${prefix}${year}${"1".padStart(String(next).length - 4, "0")}`;
  }
  return `${prefix}${next}`;
}

/** Een jaarreeks heeft een jaartal in het voorvoegsel of vooraan in het nummer nodig. */
export const canRestartYearly = (n: Omit<InvoiceNumbering, "yearly">) => numberOn({ ...n, yearly: true }, "2099-01-01") !== numberOn({ ...n, yearly: false });
