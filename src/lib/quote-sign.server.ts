import type { InvoiceLine, InvoiceCustomer } from "@/lib/invoice";
import { quoteTotals } from "@/lib/quote";
import type { RepeatUnit } from "@/lib/recurrence";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/**
 * Signing a quote, shared by the public signing page (by token) and the customer portal (by id),
 * so both create the same contract, totals and status.
 */
export async function signQuoteRecord(
  db: Db,
  match: { column: "token" | "id"; value: string },
  data: { signature: string; name: string; options: number[] },
) {
    const { data: q } = await db.from("quotes").select("id, number, kind, status, lines, vat_rate, customer_id, customer, intro, technician_id, contract_id, contract_repeat_every, contract_repeat_unit, contract_start_date, contract_end_date").eq(match.column, match.value).maybeSingle();
    if (!q) throw new Error("Offerte niet gevonden");
    if (q.status === "akkoord") return { ok: true as const };
    // The customer picks optional lines by clicking; chosen options become part of the offer and its total.
    const lines = (q.lines as InvoiceLine[]).map((l, i) =>
      l.optional && data.options.includes(i) ? { ...l, optional: false } : l,
    );
    const t = quoteTotals(lines, Number(q.vat_rate));
    let contractId = q.contract_id as string | null;
    if (q.kind === "contract" && !contractId) {
      const { nextContractNumber } = await import("@/lib/contract-pdf");
      const { frequencyLabel, splitByFrequency } = await import("@/lib/contract-frequency");
      const { data: existingNums } = await db.from("contracts").select("number");
      const numbers: (string | null)[] = (existingNums ?? []).map((x: { number: string | null }) => x.number);
      const billingLines = lines.filter((l) => !l.optional && l.description.trim().length > 0).map((l) => ({
        description: l.description,
        quantity: Number(l.quantity) || 1,
        unit: l.unit || "st",
        unitPrice: Number(l.originalUnitPrice ?? l.unitPrice) || 0,
        discount: Number(l.discount) || 0,
        vatRate: ([0, 6, 12, 21].includes(Number(l.vatRate ?? q.vat_rate)) ? Number(l.vatRate ?? q.vat_rate) : 21) as 0 | 6 | 12 | 21,
        repeatEvery: l.repeatEvery,
        repeatUnit: l.repeatUnit,
        ...(l.group?.trim() ? { group: l.group.trim() } : {}),
      }));
      const cust = (q.customer ?? {}) as InvoiceCustomer;
      const unit = (["week", "maand", "jaar"].includes(q.contract_repeat_unit ?? "") ? q.contract_repeat_unit : "maand") as RepeatUnit;
      const every = Math.max(1, Number(q.contract_repeat_every) || 6);
      const nextDate = q.contract_start_date || new Date().toISOString().slice(0, 10);
      // Elke frequentie wordt een eigen contract: zo plant en factureert elke frequentie los van de andere.
      const found = splitByFrequency(billingLines, { every, unit });
      const schedules = found.length ? found : [{ every, unit, lines: [] as typeof billingLines }];
      const baseName = q.intro?.trim() || billingLines[0]?.description || `Onderhoudscontract ${q.number}`;
      const rows = schedules.map((s) => {
        const contractNumber = nextContractNumber(numbers);
        numbers.push(contractNumber);
        const own = s.lines.map(({ repeatEvery: _e, repeatUnit: _u, ...l }) => l);
        const net = Math.round(own.reduce((sum, l) => sum + l.quantity * l.unitPrice * (1 - l.discount / 100), 0) * 100) / 100;
        return {
          number: contractNumber,
          name: schedules.length > 1 ? `${baseName} — ${frequencyLabel(s)}` : baseName,
          customer_id: q.customer_id,
          customer_name: cust.name,
          description: [q.intro?.trim(), ...own.map((l) => `${l.quantity} ${l.unit} ${l.description}`)].filter(Boolean).join("\n"),
          repeat_every: s.every,
          repeat_unit: s.unit,
          invoice_every: s.every,
          invoice_unit: s.unit,
          invoice_amount: schedules.length > 1 ? net : t.net,
          next_date: nextDate,
          end_date: q.contract_end_date ?? null,
          technician_id: q.technician_id,
          active: true,
          scheduling_ready: true,
          billing_enabled: own.length > 0,
          billing_enabled_at: own.length > 0 ? new Date().toISOString() : null,
          billing_lines: own,
        };
      });
      // Eén insert voor alle frequenties: ofwel bestaan ze allemaal, ofwel geen enkele.
      const { data: created, error: ce } = await db.from("contracts").insert(rows).select("id");
      if (ce) throw new Error(ce.message);
      contractId = created?.[0]?.id ?? null;
    }
    const { error } = await db.from("quotes").update({
      status: "akkoord", signature: data.signature, signed_name: data.name, signed_at: new Date().toISOString(),
      lines, net: t.net, vat: t.vat, total: t.total, contract_id: contractId,
    }).eq("id", q.id);
    if (error) throw new Error(error.message);
    return { ok: true as const };
}
