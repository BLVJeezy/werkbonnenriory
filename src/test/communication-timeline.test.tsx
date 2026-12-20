import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const mocks = vi.hoisted(() => ({ list: vi.fn(), play: vi.fn(), status: vi.fn(), contacts: vi.fn(), confirm: vi.fn(), revoke: vi.fn(), bulkPreview: vi.fn(), bulkConfirm: vi.fn(), save: vi.fn(), set: vi.fn(), verify: vi.fn(), backfill: vi.fn(), ack: vi.fn(), toastError: vi.fn(), toastSuccess: vi.fn() }));
vi.mock("@/lib/communication-timeline.functions", () => ({ listCommunicationTimeline: mocks.list, playCommunicationRecording: mocks.play, communicationSyncStatus: mocks.status, saveCommunicationPolicy: mocks.save, setCommunicationSync: mocks.set, verifyCommunicationSources: mocks.verify, authorizeCommunicationBackfill: mocks.backfill, ackCommunicationAlert: mocks.ack, listTrustedContacts: mocks.contacts, confirmTrustedContact: mocks.confirm, revokeTrustedContact: mocks.revoke, previewBulkTrustedContacts: mocks.bulkPreview, confirmBulkTrustedContacts: mocks.bulkConfirm }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("sonner", () => ({ toast: { error: mocks.toastError, success: mocks.toastSuccess } }));
import { CommunicationTimeline } from "@/components/CommunicationTimeline";
import { CommunicationSourceHealth } from "@/components/CommunicationSourceHealth";
import { CommunicationTrustedContacts } from "@/components/CommunicationTrustedContacts";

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
const baseStatus = { enabled: false, mailAllowlist: [], ownMailboxes: ["info@riory.be", "afspraak@riory.be", "boekhouding@riory.be"], retentionDays: null, recordingPolicyConfirmed: false, telavoxLineLabel: null, telavoxLine: null, telavoxSecretSet: false, telavoxAvailable: true, sources: [], trustedContacts: 0 };
const page = (list: unknown[], nextCursor: unknown = null) => ({ items: list, nextCursor });
const sourceRow = (o: Record<string, unknown> = {}) => ({ id: "s1", provider: "outlook", account: "info@riory.be", folder: "inbox", verified: true, lastSuccessAt: "2026-12-19T10:00:00Z", lastAttemptAt: null, errorCode: null, errorText: null, failures: 0, nextAttemptAt: null, alert: false, seen: 12, linked: 5, skipped: 7, duplicates: 2, backfillFrom: null, backfillDone: false, blockers: ["sync_disabled"], ...o });

beforeEach(() => { vi.clearAllMocks(); mocks.list.mockResolvedValue(page(items)); mocks.status.mockResolvedValue(baseStatus); mocks.bulkPreview.mockResolvedValue({ total: 0, portal: 0, invoice: 0 }); mocks.contacts.mockResolvedValue([]); });

describe("tijdlijn in de tab Communicatie", () => {
  it("toont mails, gesprekken en handmatige opnames met tijdstip, richting en status", async () => {
    wrap(<CommunicationTimeline customerId="k1" manual={manual} />);
    expect(await screen.findByText("Vraag over lek")).toBeInTheDocument();
    expect(mocks.list).toHaveBeenCalledWith({ data: { customerId: "k1", kind: "all", direction: "all", cursor: null } });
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
    expect(screen.getByText("In Outlook verplaatst of verwijderd.")).toBeInTheDocument();
  });
  it("laat de server filteren op soort en richting en past dezelfde filters toe op handmatige opnames", async () => {
    wrap(<CommunicationTimeline customerId="k1" manual={manual} />);
    await screen.findByText("Vraag over lek");
    mocks.list.mockResolvedValue(page([items[3]]));
    fireEvent.change(screen.getByLabelText("Soort"), { target: { value: "missed" } });
    expect(await screen.findByText("Tijdlijn (1)")).toBeInTheDocument(); expect(screen.queryByText("Vraag over lek")).not.toBeInTheDocument();
    expect(mocks.list).toHaveBeenLastCalledWith({ data: { customerId: "k1", kind: "missed", direction: "all", cursor: null } });
    mocks.list.mockResolvedValue(page([]));
    fireEvent.change(screen.getByLabelText("Richting"), { target: { value: "outbound" } });
    expect(await screen.findByText("Niets gevonden met deze filters.")).toBeInTheDocument();
    expect(mocks.list).toHaveBeenLastCalledWith({ data: { customerId: "k1", kind: "missed", direction: "outbound", cursor: null } });
  });
  it("laadt oudere items per pagina bij en houdt wat al getoond wordt als een volgende pagina mislukt", async () => {
    const cursor = { occurredAt: "2026-12-03T10:00:00Z", id: "c1" };
    mocks.list.mockResolvedValueOnce(page(items.slice(2), cursor));
    wrap(<CommunicationTimeline customerId="k1" manual={manual} />);
    expect(await screen.findByText("Tijdlijn (4+)")).toBeInTheDocument(); expect(screen.queryByText("Vraag over lek")).not.toBeInTheDocument();
    mocks.list.mockRejectedValueOnce(new Error("netwerk"));
    fireEvent.click(screen.getByRole("button", { name: "Oudere tonen" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Oudere items konden niet geladen worden."); expect(screen.getByText("Gemiste oproep")).toBeInTheDocument();
    mocks.list.mockResolvedValueOnce(page(items.slice(0, 2)));
    fireEvent.click(screen.getByRole("button", { name: "Oudere tonen" }));
    expect(await screen.findByText("Vraag over lek")).toBeInTheDocument();
    expect(mocks.list).toHaveBeenLastCalledWith({ data: { customerId: "k1", kind: "all", direction: "all", cursor } });
    expect(screen.getByText("Tijdlijn (6)")).toBeInTheDocument(); expect(screen.queryByRole("button", { name: "Oudere tonen" })).not.toBeInTheDocument();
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
    mocks.list.mockResolvedValue(page([]));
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

describe("vertrouwde contactgegevens bij de klant", () => {
  const contact = (o: Record<string, unknown>) => ({ kind: "email", value: "klant@example.be", onRecord: true, blocked: null, mappingId: null, provenance: null, evidence: null, validFrom: null, validUntil: null, endedReason: null, ...o });
  const list = [
    contact({ value: "klant@example.be", mappingId: "m1", provenance: "paid_invoice_delivery", evidence: "Factuur 20260004", validFrom: "2026-04-10T00:00:00Z" }),
    contact({ value: "nieuw@example.be" }), contact({ value: "gedeeld@example.be", blocked: "ambiguous" }), contact({ value: "beheer@syndic.be", blocked: "shared" }),
    contact({ kind: "phone", value: "+32470123456" }),
    contact({ value: "oud@example.be", onRecord: false, mappingId: "m0", provenance: "admin_confirmed", validFrom: "2026-01-01T00:00:00Z", validUntil: "2026-06-01T00:00:00Z", endedReason: "contact_changed" }),
  ];
  beforeEach(() => { mocks.contacts.mockResolvedValue(list); });
  it("toont wat vertrouwd is en waarom, wat nooit gekoppeld wordt en wat vroeger gold", async () => {
    wrap(<CommunicationTrustedContacts customerId="k1" />);
    expect(await screen.findByText("Vertrouwde contactgegevens (1 van 5)")).toBeInTheDocument();
    expect(screen.getByText(/Vertrouwd sinds .*: betaalde factuur naar dit adres verstuurd \(Factuur 20260004\)\./)).toBeInTheDocument();
    expect(screen.getByText("Staat ook bij een andere klant: wordt nooit automatisch gekoppeld.")).toBeInTheDocument();
    expect(screen.getByText("Van een syndicus of gedeeld: wordt nooit automatisch gekoppeld.")).toBeInTheDocument();
    expect(screen.getAllByText("Nog niet bevestigd: wordt niet automatisch gekoppeld.")).toHaveLength(2);
    expect(screen.getByText(/gewijzigd op de klantfiche/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Bevestigen", hidden: true })).toHaveLength(2);
  });
  it("bevestigt pas na een uitdrukkelijke tweede klik en kan een koppeling intrekken", async () => {
    mocks.confirm.mockResolvedValue({ ok: true }); mocks.revoke.mockResolvedValue({ ok: true });
    wrap(<CommunicationTrustedContacts customerId="k1" />);
    await screen.findByText("Vertrouwde contactgegevens (1 van 5)");
    fireEvent.click(screen.getAllByRole("button", { name: "Bevestigen", hidden: true })[1]!);
    expect(mocks.confirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Ja, van deze klant", hidden: true }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith({ data: { customerId: "k1", kind: "phone", value: "+32470123456" } }));
    fireEvent.click(screen.getByRole("button", { name: "Intrekken", hidden: true }));
    await waitFor(() => expect(mocks.revoke).toHaveBeenCalledWith({ data: { mappingId: "m1" } }));
  });
});

describe("dekking, Telavox en eenmalig bevestigen", () => {
  it("zegt eerlijk wat gevolgd wordt, dat Telavox dicht blijft en dat er zonder bevestigd gegeven niets gebeurt", async () => {
    wrap(<CommunicationSourceHealth />);
    expect(await screen.findByText(/Er is nog geen enkel contactgegeven bevestigd/)).toBeInTheDocument();
    expect(screen.getByText(/Alleen de mappen Postvak IN en Verzonden items/)).toBeInTheDocument();
    expect(screen.getByRole("note", { hidden: true })).toHaveTextContent(/Telavox blijft voorlopig dicht/);
    expect(mocks.bulkPreview).not.toHaveBeenCalled();
  });
  it("telt adressen met bewijs pas als de beheerder het onderdeel opent en bevestigt ze pas na een tweede klik", async () => {
    mocks.status.mockResolvedValue({ ...baseStatus, trustedContacts: 4 });
    mocks.bulkPreview.mockResolvedValue({ total: 3, portal: 1, invoice: 2 }); mocks.bulkConfirm.mockResolvedValue({ confirmed: 3 });
    wrap(<CommunicationSourceHealth />);
    await screen.findByText("uit");
    expect(screen.queryByText(/Er is nog geen enkel contactgegeven bevestigd/)).not.toBeInTheDocument();
    const details = screen.getByText("Beleid en bronnen").closest("details")!; details.open = true; fireEvent(details, new Event("toggle"));
    fireEvent.click(await screen.findByRole("button", { name: "3 adressen met bewijs bevestigen" }));
    expect(screen.getByText("3 adressen bevestigen (1 via klantportaal, 2 via betaalde factuur)?")).toBeInTheDocument(); expect(mocks.bulkConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Ja, bevestigen" }));
    await waitFor(() => expect(mocks.bulkConfirm).toHaveBeenCalledWith({ data: { confirm: true } }));
    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledWith("3 adressen bevestigd."));
  });
});
