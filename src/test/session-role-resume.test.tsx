import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ getUser: vi.fn(), from: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth: { getUser: api.getUser }, from: api.from, rpc: async () => ({ data: [], error: null }) } }));
import { useRole, useIsEmployee } from "@/lib/use-role";
afterEach(cleanup);

describe("rol behouden na mobiele onderbreking", () => {
  it.each(["admin", "technician", "employee"])("behoudt %s na een mislukte gebruikerscontrole", async (kind) => {
    api.getUser.mockResolvedValue({ data: { user: { id: kind } }, error: null });
    api.from.mockImplementation((table: string) => {
      const result = table === "user_roles" ? { data: [{ role: kind === "admin" ? "admin" : "technician" }], error: null }
        : { data: table === "tk_employees" && kind === "employee" ? { id: "e1", active: true, current_technician_id: null } : null, error: null };
      const q = { select: () => q, eq: () => q, maybeSingle: () => Promise.resolve(result), then: (resolve: (r: typeof result) => unknown) => Promise.resolve(result).then(resolve) };
      return q;
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => ({ role: useRole(), employee: useIsEmployee() }), { wrapper });
    await waitFor(() => expect(result.current).toEqual({ role: kind === "admin" ? "admin" : "technician", employee: kind === "employee" }));
    api.getUser.mockResolvedValue({ data: { user: null }, error: new Error("Verbinding tijdelijk verbroken") });
    await act(async () => { await qc.invalidateQueries({ queryKey: ["my_role"] }); });
    expect(qc.getQueryState(["my_role"])?.status).toBe("error");
    expect(result.current).toEqual({ role: kind === "admin" ? "admin" : "technician", employee: kind === "employee" });
  });
});