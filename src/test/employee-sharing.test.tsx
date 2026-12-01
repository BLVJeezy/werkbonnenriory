import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({
  getEmployeeSharingOptions: vi.fn(), getEmployeeDocumentShares: vi.fn(), shareEmployeeDocument: vi.fn(), shareEmployeeContract: vi.fn(),
}));
vi.mock("@/lib/employee-portal.functions", () => api);
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { EmployeeSharing } from "@/components/employee-portal/EmployeeSharing";

beforeEach(() => {
  api.getEmployeeSharingOptions.mockReset().mockResolvedValue({
    documents: [{ id: "d1", title: "Fictief attest", file_size: 1024 }],
    contracts: [{ id: "c1", job_title: "Fictief contract", status: "signed" }, { id: "c2", job_title: "Intern concept", status: "draft" }],
    documentShares: { ready: true, documentIds: [] }, contractShares: { ready: true, contractIds: [] },
  });
  api.getEmployeeDocumentShares.mockReset().mockResolvedValue({ ready: true, documentIds: [] });
  api.shareEmployeeDocument.mockReset().mockResolvedValue({ ok: true, shared: true });
  api.shareEmployeeContract.mockReset().mockResolvedValue({ ok: true, shared: true });
});
afterEach(cleanup);
const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><EmployeeSharing employeeId="e1" employeeName="Testpersoon" /></QueryClientProvider>);

it("loads sharing metadata only when admin opens the employee's sharing control", async () => {
  show();
  expect(api.getEmployeeSharingOptions).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Documenten en contracten delen/ }));
  const contract = await screen.findByRole("switch", { name: "Fictief contract tonen aan Testpersoon" });
  expect(contract).toHaveAttribute("aria-checked", "false");
  expect(screen.getByRole("switch", { name: "Intern concept tonen aan Testpersoon" })).toBeDisabled();
  expect(api.getEmployeeSharingOptions).toHaveBeenCalledWith({ data: { employeeId: "e1" } });
  fireEvent.click(contract);
  await waitFor(() => expect(api.shareEmployeeContract).toHaveBeenCalledWith({ data: { contractId: "c1", shared: true } }));
});

it("keeps internal documents off by default and shares only the selected document", async () => {
  show();
  fireEvent.click(screen.getByRole("button", { name: /Documenten en contracten delen/ }));
  const document = await screen.findByRole("switch", { name: "Fictief attest tonen aan Testpersoon" });
  await waitFor(() => expect(document).toBeEnabled());
  expect(document).toHaveAttribute("aria-checked", "false");
  fireEvent.click(document);
  await waitFor(() => expect(api.shareEmployeeDocument).toHaveBeenCalledWith({ data: { documentId: "d1", shared: true } }));
  expect(api.shareEmployeeContract).not.toHaveBeenCalled();
});
