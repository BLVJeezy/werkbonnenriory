import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { salesOrderInput, salesOrderSchema } from './sales-orders';
export const listSalesOrders = createServerFn({ method: 'GET' }).middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ page: z.number().int().min(0).max(100000).default(0) }).parse(input))
  .handler(async ({ data, context }) => {
    const { data: admin, error: roleError } = await context.supabase.rpc('has_role', { _user_id: context.userId, _role: 'admin' });
    if (roleError || admin !== true) throw new Error('Alleen voor de beheerder.');
    const { data: orders, error, count } = await context.supabase.from('sales_orders').select('*', { count: 'exact' })
      .order('created_at', { ascending: false }).order('id').range(data.page * 25, data.page * 25 + 24);
    if (error) throw new Error('Bestelbonnen ophalen mislukt.');
    return { orders: z.array(salesOrderSchema).parse(orders), count: count ?? 0 };
  });
export const saveSalesOrder = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => salesOrderInput.parse(input))
  .handler(async ({ data, context }) => {
    const { data: id, error } = await context.supabase.rpc('save_sales_order', { p_id: data.id as unknown as string, p_customer_id: data.customerId,
      p_lines: data.lines, p_note: data.note, p_status: data.status });
    if (error || !id) throw new Error(error?.message ?? 'Bestelbon bewaren mislukt.');
    return { id };
  });
export const salesOrderPdf = createServerFn({ method: 'GET' }).middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { data: admin, error: roleError } = await context.supabase.rpc('has_role', { _user_id: context.userId, _role: 'admin' });
    if (roleError || admin !== true) throw new Error('Alleen voor de beheerder.');
    const { data: row, error } = await context.supabase.from('sales_orders').select('*').eq('id', data.id).single();
    if (error || !row) throw new Error('Bestelbon niet gevonden.');
    const { ownSettings } = await import('./tenant-settings');
    const { companyProfile } = await import('./company-profile');
    const { data: settings, error: settingsError } = await ownSettings(context.supabase.from('settings').select('*')).single();
    if (settingsError || !settings) throw new Error('Bedrijfsgegevens ophalen mislukt.');
    const { createSalesOrderPdf } = await import('./sales-order-pdf');
    const { data: tenant, error: tenantError } = await context.supabase.rpc('my_tenant');
    if (tenantError || !tenant?.[0]) throw new Error('Bedrijf ophalen mislukt.');
    const bytes = await createSalesOrderPdf(salesOrderSchema.parse(row), companyProfile(settings), settings.company_name || tenant[0].name);
    let binary = ''; for (const byte of bytes) binary += String.fromCharCode(byte);
    return { base64: btoa(binary), filename: `${row.number}.pdf` };
  });

export const invoiceSalesOrder = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { data: rows, error } = await context.supabase.rpc('invoice_sales_order', { p_id: data.id });
    const invoice = rows?.[0];
    if (error || !invoice) throw new Error(error?.message ?? 'Factuur maken mislukt.');
    return invoice;
  });
