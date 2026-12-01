/**
 * The unattended run for payroll invoices. It takes no input at all: which company, which invoices
 * and which amounts all come from the database and the stored Peppol originals. It only does
 * something when the owner switched unattended booking on and its start date has come; the
 * database functions it writes through are executable by the server's service role only and
 * check that scope again. It never pays, never touches the bank and never sends anything.
 */
import { processAll, type RunResult } from "./process";
import { serviceBookingStore } from "./store.server";

export type UnattendedSummary = { state: "uit" } | { state: "klaar"; booked: number; review: number; skipped: number; failed: number };

export async function runUnattendedPayrollBooking(admin: unknown, today?: string): Promise<UnattendedSummary> {
  const run: RunResult = await processAll(serviceBookingStore(admin), today);
  // Only counts leave this function: no invoice numbers, amounts or database messages.
  return run.status === "uitgeschakeld" ? { state: "uit" } : { state: "klaar", booked: run.booked, review: run.review, skipped: run.skipped, failed: run.errors.length };
}
