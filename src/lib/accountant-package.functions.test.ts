import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ graph: vi.fn(), mailbox: vi.fn(), sales: vi.fn(), purchase: vi.fn() }));
vi.mock('@tanstack/react-start', () => ({ createServerFn: () => {
  const chain: any = { middleware: () => chain, inputValidator: () => chain, handler: (fn: any) => fn };
  return chain;
} }));
vi.mock('@/integrations/supabase/auth-middleware', () => ({ requireSupabaseAuth: {} }));
vi.mock('./tenant-mailbox.server', () => ({ expectedTenantMailbox: mocks.mailbox }));
vi.mock('./tenant.server', () => ({ tenantAdmins: async () => [{ user_id: 'own-admin' }] }));
vi.mock('./appUserConnections.server', () => ({ getConnectionKeyForUser: async () => 'test-only' }));
vi.mock('@/integrations/lovable/appUserConnector', () => ({ callAsAppUser: mocks.graph, appUserReconnectRequired: async () => false }));
vi.mock('./accountant-documents.server', () => ({ accountantSalesUbl: mocks.sales, accountantPurchaseUbl: mocks.purchase }));
import { checkAccountantPackage, sendAccountantPackage, sendInvoiceToAccountant } from './accountant-package.functions';

function context(disabled: boolean) {
  const from = vi.fn((table: string) => {
    const rows = table === 'settings' ? [{ accountant_email: 'accountant@example.test', company_name: 'Eigen bedrijf' }] : table === 'invoices' ? [{ id: 'sales-id', number: '123' }] : [];
    const q: any = { then: (resolve: any) => Promise.resolve({ data: rows, count: 0 }).then(resolve) };
    for (const method of ['select', 'eq', 'gt', 'ilike', 'gte', 'lte', 'order', 'range', 'is', 'neq', 'not', 'update', 'in']) q[method] = () => q;
    q.single = async () => ({ data: rows[0] });
    return q;
  });
  return { userId: 'own-admin', supabase: { from, rpc: async (name: string) => ({ data: name === 'has_role' ? true : [{ locked_modules: disabled ? ['boekhouding'] : [] }] }) } };
}
const data = { from: '2026-01-01', to: '2026-12-31', onlyNew: true };
// The server-function wrapper is replaced with its handler to exercise the complete protected flow.
const run = (fn: unknown, args: unknown): Promise<any> => (fn as (args: unknown) => Promise<any>)(args);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.mailbox.mockResolvedValue('own@example.test');
  mocks.sales.mockResolvedValue('<Invoice>with-original</Invoice>');
  mocks.purchase.mockResolvedValue('<Invoice>purchase-original</Invoice>');
  mocks.graph.mockImplementation(async ({ path }: { path: string }) => ({ ok: true, json: async () => ({ mail: path.startsWith('/me?') ? 'own@example.test' : undefined }) }));
});
it('checks documents without reading accounting or reporting incomplete accounting when disabled', async () => {
  const ctx = context(true);
  const result = await run(checkAccountantPackage, { data, context: ctx });
  expect(result).toMatchObject({ sales: 1, purchases: 0, bookkeeping: false, warnings: [] });
  expect(ctx.supabase.from.mock.calls.map(([table]) => table)).not.toContain('companies');
  expect(ctx.supabase.from.mock.calls.some(([table]) => table.startsWith('fin_'))).toBe(false);
});
it('sends the UBL package through the own mailbox without an Excel or accounting requirement', async () => {
  const ctx = context(true);
  const result = await run(sendAccountantPackage, { data, context: ctx });
  expect(result).toMatchObject({ mails: 1, ubl: 1, bookkeeping: false, warnings: [] });
  const sends = mocks.graph.mock.calls.filter(([arg]) => arg.path === '/me/sendMail');
  expect(sends).toHaveLength(1);
  const payload = JSON.parse(sends[0]![0].init.body).message;
  expect(payload.subject).toContain('Eigen bedrijf');
  expect(payload.attachments[0].name).toBe('Verkoop-Factuur-123.xml');
  expect(mocks.mailbox).toHaveBeenCalledWith('own-admin', 'invoice');
  expect(ctx.supabase.from.mock.calls.some(([table]) => table.startsWith('fin_'))).toBe(false);
});
it('keeps accounting warnings when accounting is enabled', async () => {
  const result = await run(checkAccountantPackage, { data, context: context(false) });
  expect(result.bookkeeping).toBe(true);
  expect(result.warnings).toContain('Er is nog geen bedrijf ingesteld in Boekhouding.');
});
it('single invoices use the own mailbox too', async () => {
  await run(sendInvoiceToAccountant, { data: { kind: 'sales', id: 'sales-id' }, context: context(true) });
  expect(mocks.graph.mock.calls.filter(([arg]) => arg.path === '/me/sendMail')).toHaveLength(1);
  expect(mocks.mailbox).toHaveBeenCalledWith('own-admin', 'invoice');
});
it('does not send or mark documents when the connection belongs to another mailbox', async () => {
  mocks.mailbox.mockResolvedValueOnce('different@example.test');
  await expect(run(sendAccountantPackage, { data, context: context(true) })).rejects.toThrow('different@example.test');
  expect(mocks.graph.mock.calls.filter(([arg]) => arg.path === '/me/sendMail')).toHaveLength(0);
});
it('keeps the separate Excel comparison package when accounting is enabled', async () => {
  const result = await run(sendAccountantPackage, { data, context: context(false) });
  expect(result).toMatchObject({ mails: 2, bookkeeping: true });
  const sends = mocks.graph.mock.calls.filter(([arg]) => arg.path === '/me/sendMail');
  expect(sends).toHaveLength(2);
  expect(JSON.parse(sends[1]![0].init.body).message.attachments[0].name).toMatch(/\.xlsx$/);
});
it('does not give non-admins permission to send when accounting is disabled', async () => {
  const ctx = context(true);
  ctx.supabase.rpc = async () => ({ data: false } as any);
  await expect(run(sendAccountantPackage, { data, context: ctx })).rejects.toThrow('Alleen voor beheerder');
  expect(mocks.graph).not.toHaveBeenCalled();
});
