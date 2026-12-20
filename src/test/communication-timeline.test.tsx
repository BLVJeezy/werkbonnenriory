import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const mocks = vi.hoisted(() => ({ list: vi.fn(), play: vi.fn(), status: vi.fn(), save: vi.fn(), set: vi.fn(), verify: vi.fn(), backfill: vi.fn(), ack: vi.fn(), toastError: vi.fn(), toastSuccess: vi.fn() }));
vi.mock("@/lib/communication-timeline.functions", () => ({ listCommunicationTimeline: mocks.list, playCommunicationRecording: mocks.play, communicationSyncStatus: mocks.status, saveCommunicationPolicy: mocks.save, setCommunicationSync: mocks.set, verifyCommunicationSources: mocks.verify, authorizeCommunicationBackfill: mocks.backfill, ackCommunicationAlert: mocks.ack }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("sonner", () => ({ toast: { error: mocks.toastError, success: mocks.toastSuccess } }));
import { CommunicationTimeline } from "@/components/CommunicationTimeline";
import { CommunicationSourceHealth } from "@/components/CommunicationSourceHealth";

const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const item = (o: Record<string, unknown>) => ({ id: "x", kind: "mail", direction: "inbound", status: "received", occurredAt: "2026-12-01T10:00:00Z", subject: null, webLink: null, hasAttachments: false, counterpart: "klant@example.be", durationSeconds: null, recordingState: "none", removedAtProvider: false, account: "info@riory.be", ...o });
const items = [
  item({ id: "m1", subject: "Vraag over lek", webLink: "https://outlook.office365.com/owa/?ItemID=1" }),
  item({ id: "m2", direction: "outbound", status: "sent", subject: "Offerte", occurredAt: "2026-12-02T10:00:00Z", webLink: "https://outlook.office365.com/owa/?ItemID=2", removedAtProvider: true }),
  item({ id: "c1", kind: "call", status: "answered", counterpart: "+32470123456", durationSeconds: 65, recordingState: "available", occurredAt: "2026-12-03T10:00:00Z", account: "+3289123456" }),
  item({ id: "c2", kind: "call", status: "missed", counterpart: "+32470123456", occurredAt: "2026-12-04T10:00:00Z", account: "+3289123456" }),
  item({ id: "c3", kind: "call", status: "answered", direction: "outbound", counterpart: "+32470123456", recordingState: "unavailable", occurredAt: "2026-12-05T10:00:00Z" }),
];
const manual = [{ id: "h1", direction: "inbound" as const, counterpart_phone_e164: "+32470123456", duration_seconds: null, recorded_at: null, created_at: "2026-12-06T10:00:00Z" }];
const baseStatus = { enabled: false, mailAllowlist: [], ownMailboxes: ["info@riory.be", "afspraak@riory.be", "boekhouding@riory.be"], retentionDays: null, recordingPolicyConfirmed: false, telavoxLineLabel: null, telavoxLine: null, telavoxSecretSet: false, telavoxAvailable: true, sources: [] };
const sourceRow = (o: Record<string, unknown> = {}) => ({ id: "s1", provider: "outlook", account: "info@riory.be", folder: "inbox", verified: true, lastSuccessAt: "2026-12-19T10:00:00Z", lastAttemptAt: null, errorCode: null, errorText: null, failures: 0, nextAttemptAt: null, alert: false, seen: 12, linked: 5, skipped: 7, duplicates: 2, backfillFrom: null, backfillDone: false, blockers: ["sync_disabled"], ...o });

beforeEach(() => { vi.clearAllMocks(); mocks.list.mockResolvedValue(items); mocks.status.mockResolvedValue(baseStatus); });

describe("tijdlijn in de tab Communicatie", () => {
  it("toont mails, gesprekken en handmatige opnames met tijdstip, richting en status", async () => {
    wrap(<CommunicationTimeline customerId="k1" manual={manual} />);
    expect(await screen.findByText("Vraag over lek")).toBeInTheDocument();
    expect(mocks.list).toHaveBeenCalledWith({ data: { customerId: "k1" } });
    expect(screen.getByText("Tijdlijn (6)")).toBeInTheDocument();
    expect(screen.getByText("Mail ontvangen")).toBeInTheDocument(); expect(screen.getByText("Mail verzonden")).toBeInTheDocument();
    expect(screen.getByText("Gemiste oproep")).toBeInTheDocument(); expect(screen.getByText("Uitgaand gesprek")).toBeInTheDocument();
    expect(screen.getByText(/duur 1 min 05 s/)).toBeInTheDocument();
    expect(screen.getByText("Handmatig bewaard, zie hieronder")).toBeInTheDocument();
    expect(screen.getByText("Opname niet meer beschikbaar")).toBeInTheDocument();
    expect(document.querySelectorAll("time")).toHaveLength(6);
  });
  it("opent een mail bij Outlook in een nieuw tabblad, en biedt geen link voor een daar verwijderde mail", async () => {
    wrap(<CommunicationTimeline customerId="k1" manual={[]} />);
    const links = await screen.findAllByRole("link", { name: "Openen in Outlook" });
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute("href", "https://outlook.office365.com/owa/?ItemID=1"); expect(links[0]).toHaveAttribute("target", "_blank"); expect(links[0]).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByText("Niet meer aanwezig bij de aanbieder.")).toBeInTheDocument();
  });
  it("filtert op soort en richting", async () => {
    wrap(<CommunicationTimeline customerId="k1" manual={manual} />);
    await screen.findByText("Vraag over lek");
    fireEvent.change(screen.getByLabelText("Soort"), { target: { value: "missed" } });
    expect(screen.getByText("Tijdlijn (1)")).toBeInTheDocument(); expect(screen.queryByText("Vraag over lek")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Soort"), { target: { value: "mail" } }); fireEvent.change(screen.getByLabelText("Richting"), { target: { value: "outbound" } });
    expect(screen.getByText("Offerte")).toBeInTheDocument(); expect(screen.queryByText("Vraag over lek")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Soort"), { target: { value: "missed" } });
    expect(screen.getByText("Niets gevonden met deze filters.")).toBeInTheDocument();
  });
  it("toont geen speler en wel de reden wanneer een opname geweigerd wordt", async () => {
    mocks.play.mockRejectedValue(new Error("Geen toegang tot opnames."));
    wrap(<CommunicationTimeline customerId="k1" manual={[]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Opname beluisteren" }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("Geen toegang tot opnames."));
    expect(mocks.play).toHaveBeenCalledWith({ data: { eventId: "c1" } });
    expect(screen.queryByLabelText("Opname van dit gesprek")).not.toBeInTheDocument();
  });
  it("speelt een toegelaten opname af zonder downloadknop", async () => {
    Object.assign(URL, { createObjectURL: vi.fn(() => "blob:test"), revokeObjectURL: vi.fn() });
    mocks.play.mockResolvedValue({ mimeType: "audio/mpeg", base64: btoa("ID3") });
    wrap(<CommunicationTimeline customerId="k1" manual={[]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Opname beluisteren" }));
    const audio = await screen.findByLabelText("Opname van dit gesprek");
    expect(audio).toHaveAttribute("src", "blob:test"); expect(audio).toHaveAttribute("controlslist", "nodownload");
  });
  it("meldt een fout bij het laden en een lege tijdlijn", async () => {
    mocks.list.mockRejectedValueOnce(new Error("Geen toegang"));
    const { unmount } = wrap(<CommunicationTimeline customerId="k1" manual={[]} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("De tijdlijn kon niet geladen worden."); unmount();
    mocks.list.mockResolvedValue([]);
    wrap(<CommunicationTimeline customerId="k2" manual={[]} />);
    expect(await screen.findByText("Nog geen gekoppelde mails of gesprekken voor deze klant.")).toBeInTheDocument();
  });
});

describe("automatisch koppelen", () => {
  it("staat standaard uit en kan niet aan zonder bewaartermijn en gecontroleerde bron", async () => {
    wrap(<CommunicationSourceHealth />);
    expect(await screen.findByText("uit")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Aanzetten" })).toBeDisabled();
    expect(screen.getByText(/Aanzetten kan pas met een bewaartermijn/)).toBeInTheDocument();
    expect(screen.getByText("De Telavox-sleutel is nog niet ingesteld.", { exact: false })).toBeInTheDocument();
  });
  it("biedt alleen de eigen zakelijke mailboxen aan en bewaart het gekozen beleid", async () => {
    mocks.save.mockResolvedValue({ ok: true });
    wrap(<CommunicationSourceHealth />);
    await screen.findByText("uit");
    expect(screen.getAllByRole("checkbox")).toHaveLength(4);
    fireEvent.click(screen.getByLabelText("info@riory.be"));
    fireEvent.change(screen.getByLabelText("Bewaartermijn tijdlijn (dagen)"), { target: { value: "730" } });
    fireEvent.click(screen.getByRole("button", { name: "Beleid opslaan" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith({ data: { mailAllowlist: ["info@riory.be"], retentionDays: 730, recordingPolicyConfirmed: false, telavoxLineLabel: "", telavoxLine: "" } }));
  });
  it("toont per bron de laatste geslaagde controle, tellers en wat nog ontbreekt, en laat dan aanzetten toe", async () => {
    mocks.status.mockResolvedValue({ ...baseStatus, retentionDays: 365, mailAllowlist: ["info@riory.be"], sources: [sourceRow(), sourceRow({ id: "s2", folder: "sentitems", verified: false, lastSuccessAt: null, seen: 0, linked: 0, skipped: 0, duplicates: 0, blockers: ["sync_disabled", "source_unverified"] })] });
    mocks.set.mockResolvedValue({ ok: true });
    wrap(<CommunicationSourceHealth />);
    expect(await screen.findByText(/gezien 12 · gekoppeld 5 · overgeslagen 7 · dubbel 2/)).toBeInTheDocument();
    expect(screen.getByText("De verbinding is nog niet gecontroleerd.")).toBeInTheDocument(); expect(screen.getByText(/Laatst gelukt: nog nooit/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Aanzetten" }));
    await waitFor(() => expect(mocks.set).toHaveBeenCalledWith({ data: { enabled: true } }));
  });
  it("meldt een fout van een bron één keer tot de beheerder ze gezien heeft", async () => {
    mocks.status.mockResolvedValue({ ...baseStatus, enabled: true, retentionDays: 365, sources: [sourceRow({ alert: true, errorCode: "reconnect_required", errorText: "De mailbox moet opnieuw gekoppeld worden.", blockers: [] })] });
    mocks.ack.mockResolvedValue({ ok: true });
    wrap(<CommunicationSourceHealth />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("info@riory.be (Postvak IN): De mailbox moet opnieuw gekoppeld worden.");
    fireEvent.click(within(alert).getByRole("button", { name: "Gezien" }));
    await waitFor(() => expect(mocks.ack).toHaveBeenCalledWith({ data: { sourceId: "s1" } }));
  });
  it("vraagt voor oudere berichten een uitdrukkelijke begindatum", async () => {
    mocks.status.mockResolvedValue({ ...baseStatus, retentionDays: 365, sources: [sourceRow()] }); mocks.backfill.mockResolvedValue({ ok: true });
    wrap(<CommunicationSourceHealth />);
    const button = await screen.findByRole("button", { name: "Toestemming geven" });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Eenmalig ouder ophalen vanaf"), { target: { value: "2026-11-01" } });
    fireEvent.click(button);
    await waitFor(() => expect(mocks.backfill).toHaveBeenCalledWith({ data: { sourceId: "s1", from: "2026-11-01" } }));
  });
  it("toont het resultaat van de verbindingscontrole zonder iets aan te zetten", async () => {
    mocks.verify.mockResolvedValue([{ provider: "outlook", account: "info@riory.be", ok: false, reason: "Deze mailbox is nog niet gekoppeld." }]);
    wrap(<CommunicationSourceHealth />);
    fireEvent.click(await screen.findByRole("button", { name: "Verbindingen controleren" }));
    expect(await screen.findByText("info@riory.be: Deze mailbox is nog niet gekoppeld.")).toBeInTheDocument();
    expect(mocks.set).not.toHaveBeenCalled();
  });
});
