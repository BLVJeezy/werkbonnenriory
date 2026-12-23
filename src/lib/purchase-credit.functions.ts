import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';

/** Boekt een aankoopcreditnota af tegen een factuur van dezelfde leverancier; de database controleert rechten, bedrijf en saldi in één transactie. */
export const offsetPurchaseCreditNote = createServerFn({ method: 'POST' })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({
    creditId: z.string().uuid(), invoiceId: z.string().uuid(),
    amount: z.number().positive().max(10_000_000).refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'Maximaal twee decimalen'),
    replacePaymentFile: z.boolean().default(false), confirmed: z.literal(true),
  }).parse(input))
  .handler(async ({ data, context }) => {
    const { data: result, error } = await context.supabase.rpc('offset_purchase_credit_note', { p_credit: data.creditId, p_invoice: data.invoiceId, p_amount: data.amount, p_replace_payment_file: data.replacePaymentFile });
    if (error) throw new Error(error.message);
    const r = result as { amount: number; creditRemaining: number; invoiceRemaining: number };
    return { amount: Number(r.amount), creditRemaining: Number(r.creditRemaining), invoiceRemaining: Number(r.invoiceRemaining) };
  });

export const undoPurchaseCreditOffset = createServerFn({ method: 'POST' })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ allocationId: z.string().uuid(), confirmed: z.literal(true) }).parse(input))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.rpc('undo_purchase_credit_offset', { p_allocation: data.allocationId });
    if (error) throw new Error(error.message);
    return { ok: true as const };
  });
