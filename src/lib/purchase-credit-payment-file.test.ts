import { describe, expect, it, vi } from 'vitest';
vi.mock('@tanstack/react-start', () => ({ createServerFn: () => { const b = { middleware: () => b, inputValidator: () => b, handler: (fn: unknown) => fn }; return b; } }));
vi.mock('@/integrations/supabase/auth-middleware', () => ({ requireSupabaseAuth: {} }));
vi.mock('@/lib/home-tenant.middleware', () => ({ requireHomeTenant: {} }));
import { paymentFile } from './purchase-invoices.functions';

const invoice = { id: 'f', kind: 'factuur', status: 'goedgekeurd', total: 1000, payment_method: 'overschrijving', supplier_id: null, supplier_name: 'Facq', supplier_iban: 'BE68539007547034', supplier_bic: null, invoice_number: 'F1', payment_ref: null, due_date: '2099-01-15' };
function context(states: unknown[]) {
  const patches: unknown[] = [];
  const from = (table: string) => {
    const q: Record<string, unknown> = {
      select: () => q, in: () => q, eq: () => q, gt: () => q,
      update: (patch: unknown) => { patches.push(patch); return q; },
      single: async () => ({ data: { company_name: 'Riory bv', company_iban: 'BE71096123456769', company_bic: null }, error: null }),
      then: (resolve: (r: unknown) => unknown) => resolve({ data: table === 'purchase_invoices' ? [invoice] : [], error: null }),
    };
    return q;
  };
  const rpc = async (fn: string) => fn === 'has_role' ? { data: true, error: null } : { data: states, error: null };
  return { patches, context: { userId: 'admin', supabase: { from, rpc } } };
}
type Run = (arg: unknown) => Promise<{ xml: string }>;

describe('SEPA-betaalbestand na een afgeboekte creditnota', () => {
  it('betaalt alleen het saldo dat na de creditnota overblijft', async () => {
    const f = context([{ id: 'f', paid: 250, credited: 250 }]);
    const { xml } = await (paymentFile as unknown as Run)({ context: f.context, data: { ids: ['f'] } });
    expect(xml).toContain('<InstdAmt Ccy="EUR">750.00</InstdAmt>');
    expect(xml).not.toContain('1000.00');
    expect(f.patches).toHaveLength(1);
  });
  it('betaalt het volledige bedrag zonder afboeking', async () => {
    const { xml } = await (paymentFile as unknown as Run)({ context: context([]).context, data: { ids: ['f'] } });
    expect(xml).toContain('<InstdAmt Ccy="EUR">1000.00</InstdAmt>');
  });
  it('weigert een factuur waarop niets meer te betalen is', async () => {
    const f = context([{ id: 'f', paid: 1000, credited: 1000 }]);
    await expect((paymentFile as unknown as Run)({ context: f.context, data: { ids: ['f'] } })).rejects.toThrow(/Onvolledige facturen/);
    expect(f.patches).toHaveLength(0);
  });
});
