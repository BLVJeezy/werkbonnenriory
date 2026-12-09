/**
 * Het enige loket tussen de schermen van de bedrijvenomgeving en hun backend.
 * Lezen gaat per tabel (de database bepaalt welke rijen zichtbaar zijn), schrijven uitsluitend
 * via de benoemde databasefuncties. Er bestaat bewust geen vrije schrijfbewerking.
 */
export const PILOT_TABLES = [
  "companies", "company_members", "company_customers", "company_activities", "company_work_orders",
  "company_delivery_notes", "company_delivery_note_lines", "company_shop_sources", "company_shop_orders",
  "company_draft_invoices", "company_draft_invoice_lines",
] as const;
export type PilotTable = (typeof PILOT_TABLES)[number];

export const PILOT_RPCS = [
  "company_update_profile",
  "company_set_newsletter_provider",
  "company_set_member",
  "company_save_customer",
  "company_save_activity",
  "company_create_work_order",
  "company_plan_work_order",
  "company_job_action",
  "company_my_jobs",
  "company_set_document_mode",
  "company_save_delivery_note",
  "company_set_delivery_note_status",
  "company_delivery_note_from_order",
  "company_save_shop_source",
  "company_intake_shop_order",
] as const;
export type PilotRpc = (typeof PILOT_RPCS)[number];

export type PilotQuery = {
  columns: string;
  eq?: Record<string, string>;
  /** Rijen waarvan de kolom leeg is. */
  isNull?: string;
  /** Inclusief bereik op één kolom (datums als JJJJ-MM-DD). */
  between?: { column: string; from: string; to: string };
  order?: { column: string; ascending?: boolean }[];
};

export type PilotTransport = {
  auth: {
    userId(): Promise<string | null>;
    signIn(email: string, password: string): Promise<void>;
    signOut(): Promise<void>;
    /** Meldt elke wijziging van de login; geeft een functie terug om te stoppen met luisteren. */
    onChange(listener: () => void): () => void;
  };
  select<T>(table: PilotTable, query: PilotQuery): Promise<T[]>;
  rpc<T>(fn: PilotRpc, args: Record<string, unknown>): Promise<T>;
};

/** Fout met een melding die aan de gebruiker getoond mag worden. */
export class PilotError extends Error {
  constructor(message: string, readonly code: string = "") {
    super(message);
    this.name = "PilotError";
  }
}

export const signInFailed = () => new PilotError("Aanmelden is niet gelukt. Controleer uw e-mailadres en wachtwoord.", "auth");

/** Vertaalt een backendfout naar een melding in gewone taal; technische details blijven achterwege. */
export function toPilotError(error: { message?: string; code?: string } | null | undefined): PilotError {
  const code = error?.code ?? "";
  const message = error?.message ?? "";
  const technical = /permission denied|row-level security|violates|relation|function|column|schema/i.test(message);
  // Meldingen uit de eigen databasefuncties zijn al in gewone taal geschreven.
  if (["42501", "22023", "23505", "55000"].includes(code) && message && !technical) return new PilotError(message, code);
  if (code === "42501" || /permission denied|row-level security/i.test(message)) return new PilotError("Geen toegang", "42501");
  return new PilotError("Dat is niet gelukt. Probeer het opnieuw.", code);
}
