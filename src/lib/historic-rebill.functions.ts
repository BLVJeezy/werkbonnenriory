import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { assertFinanceAdmin } from './finance-admin';
import { historicRebillSchema, historicSearchSchema } from './historic-rebill';
export const historicChoices = createServerFn({ method: 'GET' }).middleware([requireSupabaseAuth])
  .inputValidator((d) => historicSearchSchema.parse(d)).handler(async ({ data, context }) => {
    await assertFinanceAdmin(context);
    return (await import('./historic-rebill.server')).searchHistoricChoices(context.supabase, context.userId, data);
  });
export const linkHistoricalOrigin = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ credit: z.string().uuid(), original: z.string().uuid().nullable() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertFinanceAdmin(context);
    const { data: result, error } = await context.supabase.rpc('link_credit_note_origin', { p_credit: data.credit, p_fin_invoice: data.original as unknown as string });
    if (error) throw new Error(error.message);
    return result;
  });
export const applyHistoricalRebill = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((d) => historicRebillSchema.parse(d)).handler(async ({ data, context }) => {
    await assertFinanceAdmin(context);
    const { data: result, error } = await context.supabase.rpc('historic_rebill_with_evidence', { p_original: data.original, p_credit: data.credit, p_replacement: data.replacement, p_bank_tx: data.bank, p_surplus_invoice: data.surplusInvoice as unknown as string, p_surplus_amount: data.surplusAmount, p_source_customer: data.sourceCustomer, p_target_customer: data.targetCustomer, p_confirm_switch: data.confirmSwitch, p_idempotency_key: data.key,
      p_receipt_mode: data.receiptMode, p_evidence_reference: data.receiptMode === 'ongekoppeld' ? data.evidenceReference : null as unknown as string, p_evidence_document: data.receiptMode === 'ongekoppeld' ? data.evidenceDocument : null as unknown as string,
      p_evidence_amount: data.receiptMode === 'ongekoppeld' ? data.evidenceAmount as number : null as unknown as number, p_confirm_receipt: data.receiptMode === 'ongekoppeld' && data.confirmReceipt });
    if (error) throw new Error(error.message);
    return result;
  });
