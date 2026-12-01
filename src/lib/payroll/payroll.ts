/** Client-safe types, labels and schemas for the payroll screens. */
import { z } from "zod";
import type { PortalError } from "@/lib/employee-portal";

export const PAYROLL_BUCKET = "payroll-private";
export const PAYROLL_LINK_SECONDS = 60;
export const PAYROLL_NOT_READY = "Loonbetalingen is nog niet geactiveerd in de database. Er is niets opgeslagen.";
export const STATEMENT_NOTE = "Afzonderlijke boeking aangevraagd; uiteindelijke weergave hangt af van BNP, contract en rechten.";
export const NOT_PAID_NOTE = "Een aangemaakt of gedownload bestand is geen betaling. Je laadt het zelf op bij de bank; de bank controleert daar de begunstigden.";

export type Classification = "unclassified" | "salary" | "director_fee" | "other";
export const CLASSIFICATION_LABEL: Record<Classification, string> = { unclassified: "Nog kiezen", salary: "Loon", director_fee: "Bestuurdersvergoeding (geen loon)", other: "Andere betaling (geen loon)" };
export const KIND_LABEL: Record<string, string> = { loon: "Loon", voorschot: "Voorschot", eindejaarspremie: "Eindejaarspremie", vakantiegeld: "Vakantiegeld", andere: "Andere" };
export const LIST_STATUS_LABEL: Record<string, string> = { review: "Na te kijken", ready: "Nagekeken", superseded: "Vervangen" };
export const BLOCKER_LABEL: Record<string, string> = {
  superseded: "Vervangen door een nieuwere versie", run_id_missing: "Nr. uitbetaling ontbreekt", total_or_count_missing: "Totaal of aantal ontbreekt in de lijst",
  count_mismatch: "Aantal betalingen klopt niet", total_mismatch: "Som klopt niet met het totaal", open_issues: "Er zijn nog open opmerkingen",
  iban_invalid: "Een IBAN is ongeldig", unclassified_rows: "Nog niet elke rij heeft een soort",
};
export const AUDIT_LABEL: Record<string, string> = {
  list_imported: "Lijst opgeladen", duplicate_content: "Zelfde opdrachten opnieuw ontvangen", rows_classified: "Soort gekozen", issue_acknowledged: "Opmerking aanvaard",
  list_approved: "Lijst nagekeken", sepa_created: "SEPA-bestand aangemaakt", sepa_downloaded_again: "SEPA-bestand opnieuw gedownload", sepa_marked_submitted: "Genoteerd als ingediend bij de bank",
  original_opened: "Origineel geopend", document_quarantined: "Document vastgehouden", payslip_published: "Loonbrief gedeeld", payslip_revoked: "Loonbrief ingetrokken",
  crosswalk_confirmed: "Werknemersnummer gekoppeld", settings_saved: "Instellingen bewaard",
};

const MESSAGES: Record<string, string> = {
  PAY_FORBIDDEN: "Alleen de beheerder kan dit", PAY_NOT_FOUND: "Niet gevonden", PAY_SUPERSEDED: "Deze lijst is vervangen door een nieuwere versie",
  PAY_FROZEN: "Voor deze lijst bestaat al een bestand; ze kan niet meer wijzigen", PAY_CONTROL_MISMATCH: "Aantal of totaal komt niet overeen met de lijst",
  PAY_PERIOD_INVALID: "Kies de loonperiode (maand)", PAY_NOT_READY: "Deze lijst is nog niet volledig nagekeken", PAY_DATE_INVALID: "Kies een uitvoeringsdatum vanaf vandaag en hoogstens 60 dagen vooruit",
  PAY_PAYER_NOT_CONFIRMED: "Bevestig eerst de rekening van Riory in de instellingen", PAY_ALREADY_SUBMITTED: "Er is al een bestand als ingediend genoteerd. Een nieuw bestand kan alleen als uitzondering met een reden.",
  PAY_EARLIER_VERSION_SUBMITTED: "Voor een eerdere versie van deze uitbetaling is al een bestand ingediend. Kijk dit eerst na met het sociaal secretariaat.",
  PAY_EXCEPTION_NOT_NEEDED: "Een uitzondering is hier niet nodig", PAY_FILE_INVALID: "Het bestand kon niet veilig aangemaakt worden", PAY_ISSUE_BLOCKS: "Deze opmerking kan niet aanvaard worden; de lijst moet opnieuw aangeleverd worden",
  PAY_WORKER_CONFLICT: "Dit werknemersnummer hoort al bij een andere medewerker", PAY_EMPLOYEE_HAS_OTHER_NUMBER: "Deze medewerker heeft al een ander werknemersnummer",
  PAY_EMPLOYER_NOT_SET: "Vul eerst het werkgeversnummer van Riory in", PAY_CANNOT_RELEASE: "Deze loonbrief kan niet vrijgegeven worden: het nummer is niet gekoppeld of het is een andere werkgever",
  PAY_INTAKE_NOT_CONFIGURED: "Vul eerst de goedgekeurde afzender en de klantreferentie in", PAY_SENDER_INVALID: "Een afzender is geen geldig mailadres",
  PAY_CLASSIFICATION_INVALID: "Ongeldige soort", PAY_BLOCKED: "De lijst kan nog niet nagekeken worden",
};
export function payrollErrorMessage(error: PortalError): string {
  const text = error?.message ?? "";
  const code = /PAY_[A-Z_]+/.exec(text)?.[0];
  if (code === "PAY_BLOCKED") {
    const blockers = (/PAY_BLOCKED:([a-z_,]+)/.exec(text)?.[1] ?? "").split(",").filter(Boolean).map((b) => BLOCKER_LABEL[b] ?? b);
    return blockers.length ? `Nog niet in orde: ${blockers.join("; ")}` : (MESSAGES["PAY_BLOCKED"] ?? "");
  }
  return (code && MESSAGES[code]) || "Er ging iets mis. Er is niets gewijzigd.";
}

export const euroText = (cents: number) => `${(Math.trunc(cents / 100)).toLocaleString("nl-BE")},${String(Math.abs(cents) % 100).padStart(2, "0")} EUR`;
/** "1.234,56" or "1234,56" typed by the owner → cents, or null. */
export function typedCents(text: string): number | null {
  const m = /^(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?$/.exec(text.trim());
  if (!m?.[1]) return null;
  const cents = Number(m[1].replace(/\./g, "")) * 100 + Number((m[2] ?? "0").padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : null;
}

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const approveSchema = z.object({ listId: z.string().uuid(), periodMonth: z.string().regex(/^\d{4}-\d{2}$/), payrollKind: z.enum(["loon", "voorschot", "eindejaarspremie", "vakantiegeld", "andere"]), count: z.number().int().min(1).max(9999), totalCents: z.number().int().min(1) }).strict();
export const sepaSchema = z.object({ listId: z.string().uuid(), executionDate: day, count: z.number().int().min(1).max(9999), totalCents: z.number().int().min(1), payerLast4: z.string().trim().regex(/^[A-Za-z0-9]{4}$/), confirmed: z.literal(true), exceptionReason: z.string().trim().max(300).optional() }).strict();
export const classifySchema = z.object({ listId: z.string().uuid(), rowIds: z.array(z.string().uuid()).max(2000).nullable(), classification: z.enum(["salary", "director_fee", "other", "unclassified"]) }).strict();
export const settingsSchema = z.object({
  intake_enabled: z.boolean().optional(), approved_senders: z.array(z.string().trim().max(200)).max(5).optional(), customer_reference: z.string().trim().max(60).optional(),
  employer_no: z.string().trim().max(30).optional(), payer_name: z.string().trim().max(70).optional(), payer_iban: z.string().trim().max(40).optional(), payer_bic: z.string().trim().max(11).optional(), payer_confirmed: z.boolean().optional(),
}).strict();

export type PayrollSettingsInput = z.infer<typeof settingsSchema>;
export type SepaFileInfo = { id: string; execution_date: string; created_at: string; downloads: number; submitted_at: string | null; exception_reason: string | null; tx_count: number; total_cents: number };
export type ListSummary = {
  id: string; run_id: string | null; employer: string | null; version: number; is_current: boolean; status: "review" | "ready" | "superseded"; period_month: string | null; payroll_kind: string;
  expected_count: number | null; expected_total_cents: number | null; parsed_count: number; parsed_total_cents: number; issues: { code: string; page?: number; detail?: string }[]; acknowledged: string[];
  reviewed_at: string | null; created_at: string; document_id: string; file_name: string; source: "mail" | "manual"; received_at: string | null; blockers: string[]; files: SepaFileInfo[];
};
export type PayslipAdmin = { id: string; document_id: string; worker_no: string; employer_no: string; employee_id: string | null; employee_name: string | null; period_from: string; period_to: string; version: number; is_current: boolean; status: string; reason: string | null; created_at: string };
export type PayrollOverview = {
  ready: true;
  settings: { intake_enabled: boolean; scheduler_enabled: boolean; mailbox: string; approved_senders: string[]; subject_family: string; customer_reference: string; employer_no: string; payer_name: string; payer_iban_masked: string; payer_bic: string | null; payer_confirmed: boolean; last_run_at: string | null; last_run_state: string | null };
  lists: ListSummary[]; held: { id: string; kind: string; file_name: string; reason: string | null; source: string; created_at: string }[];
  payslips: PayslipAdmin[]; crosswalk: { worker_no: string; employee_id: string; employee_name: string }[]; employees: { id: string; name: string; active: boolean }[];
  audit: { id: number; at: string; action: string; list_id: string | null; file_id: string | null; payslip_id: string | null; detail: string | null }[];
} | { ready: false };
export type RowView = { id: string; seq: number; source_ref: string; beneficiary_name: string; amount_cents: number; remittance_source: string; remittance_out: string; remittance_kind: "structured" | "text"; iban_masked: string; iban_valid: boolean; bic: string | null; city: string; classification: Classification };
export type ListDetail = { list: ListSummary & { payer_iban: string | null }; blockers: string[]; frozen: boolean; payer: { name: string; iban_masked: string; bic: string | null; confirmed: boolean }; source_payer_matches: boolean | null; rows: RowView[] };
export type MyPayslip = { id: string; period_from: string; period_to: string; version: number; is_current: boolean; file_size: number; published_at: string };
export type ImportResult = { file: string; outcome: "list_created" | "list_duplicate" | "payslips" | "held" | "refused"; detail: string };
