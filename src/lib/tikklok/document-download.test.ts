import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  approved: vi.fn(),
  query: vi.fn(),
  sign: vi.fn(),
  eq: vi.fn(),
  share: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let validate = (data: unknown) => data;
    const builder = {
      middleware: () => builder,
      inputValidator: (validator: (data: unknown) => unknown) => { validate = validator; return builder; },
      handler: (handler: (input: { data: unknown }) => unknown) => (input: { data: unknown }) => handler({ data: validate(input.data) }),
    };
    return builder;
  },
}));
vi.mock("@/lib/tikklok/device-access.server", () => ({ requireApprovedDevice: mocks.approved }));
vi.mock("bcryptjs", () => ({ compare: async () => true }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => mocks.query(table),
    storage: { from: () => ({ createSignedUrl: mocks.sign }) },
  },
}));

import { getMyDocumentDownload } from "./hr.functions";

const employeeId = "11111111-1111-4111-8111-111111111111";
const documentId = "22222222-2222-4222-8222-222222222222";
const input = { pin: "1234", deviceToken: "a".repeat(43), id: documentId };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.approved.mockResolvedValue("approved");
  mocks.share.mockReturnValue({ data: { document_id: documentId }, error: null });
  mocks.sign.mockResolvedValue({ data: { signedUrl: "https://storage.example/storage/v1/object/sign/tikklok-documents/test.pdf?token=example" }, error: null });
  vi.stubEnv("VITE_SUPABASE_URL", "https://browser.example");
  mocks.query.mockImplementation((table: string) => {
    const result = table === "tk_employees" ? { data: [{ id: employeeId, name: "Test", pin: "hash" }], error: null }
      : table === "tk_employee_profiles" ? { data: { is_contractor: false }, error: null }
      : table === "tk_employee_document_shares" ? mocks.share()
      : { data: { id: documentId, storage_path: `${employeeId}/test.pdf`, file_name: "test.pdf" }, error: null };
    const builder = {
      select: () => builder,
      eq: (key: string, value: string | boolean) => { mocks.eq(table, key, value); return builder; },
      maybeSingle: async () => result,
      then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve),
    };
    return builder;
  });
});

describe("Beveiligde medewerkersdownloads", () => {
  it("beperkt de opzoeking tot de medewerker en geeft een verse browserbereikbare link", async () => {
    const result = await getMyDocumentDownload({ data: input });
    expect(mocks.eq).toHaveBeenCalledWith("tk_employee_documents", "employee_id", employeeId);
    expect(mocks.eq).toHaveBeenCalledWith("tk_employee_documents", "id", documentId);
    expect(mocks.sign).toHaveBeenCalledWith(`${employeeId}/test.pdf`, 60, { download: "test.pdf" });
    expect(result.url).toBe("https://browser.example/storage/v1/object/sign/tikklok-documents/test.pdf?token=example");
  });
  it("geeft geen downloadlink zonder goedgekeurd toestel", async () => {
    mocks.approved.mockRejectedValue(new Error("Niet goedgekeurd"));
    await expect(getMyDocumentDownload({ data: input })).rejects.toThrow("Niet goedgekeurd");
    expect(mocks.sign).not.toHaveBeenCalled();
  });
  it("geeft geen downloadlink voor een eigen document dat de beheerder niet gedeeld heeft", async () => {
    mocks.share.mockReturnValue({ data: null, error: null });
    await expect(getMyDocumentDownload({ data: input })).rejects.toThrow("Document niet beschikbaar");
    expect(mocks.sign).not.toHaveBeenCalled();
  });
  it("geeft geen downloadlink zolang het delen niet geactiveerd is", async () => {
    mocks.share.mockReturnValue({ data: null, error: { code: "PGRST205", message: "Could not find the table" } });
    await expect(getMyDocumentDownload({ data: input })).rejects.toThrow("Document niet beschikbaar");
    expect(mocks.sign).not.toHaveBeenCalled();
  });
  it("geeft geen downloadlink wanneer het document niet in het eigen dossier staat", async () => {
    const original = mocks.query.getMockImplementation();
    mocks.query.mockImplementation((table: string) => table === "tk_employee_documents" ? {
      select() { return this; }, eq() { return this; }, maybeSingle: async () => ({ data: null, error: null }),
    } : original?.(table));
    await expect(getMyDocumentDownload({ data: input })).rejects.toThrow("Document niet beschikbaar");
    expect(mocks.sign).not.toHaveBeenCalled();
  });
});