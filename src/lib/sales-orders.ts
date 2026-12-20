import { z } from 'zod';
import { buildManualInvoice } from './invoice';
export const ORDER_STATUS = { concept: 'Concept', bevestigd: 'Bevestigd', geleverd: 'Geleverd', geannuleerd: 'Geannuleerd' } as const;
export const orderLineSchema = z.object({
  description: z.string().trim().min(1, 'Vul een productomschrijving in.').max(2000),
  quantity: z.number().finite().positive('Het aantal moet groter dan nul zijn.').max(1_000_000),
  unit: z.string().trim().max(20).default('st'),
  unitPrice: z.number().finite().min(0, 'De prijs mag niet negatief zijn.').max(1_000_000),
  vatRate: z.union([z.literal(0), z.literal(6), z.literal(12), z.literal(21)]),
});
export type OrderLine = z.infer<typeof orderLineSchema>;
export const salesOrderInput = z.object({
  id: z.string().uuid().nullable().default(null), customerId: z.string().uuid('Kies een klant.'),
  lines: z.array(orderLineSchema).min(1, 'Voeg minstens één product toe.').max(100),
  note: z.string().trim().max(4000).default(''), status: z.enum(['concept', 'bevestigd', 'geleverd', 'geannuleerd']).default('concept'),
});
export type SalesOrderInput = z.infer<typeof salesOrderInput>;
export const orderCustomerSchema = z.object({ name: z.string(), street: z.string().nullable(), houseNumber: z.string().nullable(), postalCode: z.string().nullable(), city: z.string().nullable(), vatNumber: z.string().nullable(), email: z.string().nullable() });
export const salesOrderSchema = z.object({ id: z.string(), customer_id: z.string(), number: z.string(), order_date: z.string(), customer: orderCustomerSchema,
  lines: z.array(orderLineSchema.extend({ amount: z.number() })), net: z.coerce.number(), vat: z.coerce.number(), total: z.coerce.number(),
  status: salesOrderInput.shape.status, note: z.string(), created_at: z.string(), invoice_id: z.string().uuid().nullable().default(null) });
export type SalesOrder = z.infer<typeof salesOrderSchema>;
export const orderTotals = (lines: OrderLine[]) => buildManualInvoice(lines);
