/**
 * Gecontroleerde overname voor de overstap van Time Keeper Pro naar Werkbonnen (1 januari 2027).
 * Strenger dan de losse proefrun in reconcile.ts, waarop dit steunt:
 *  - een medewerker wordt alleen op exact hetzelfde nummer gekoppeld; er komt nooit een nieuwe fiche bij;
 *  - pincodes, logins, toestellen en mailwachtrijen worden niet gelezen, vergeleken of overgenomen;
 *  - een open registratie of overlappende uren worden nooit overgenomen, maar apart gerapporteerd;
 *  - een bestaande rij die afwijkt blijft staan tot de beheerder uitdrukkelijk "bestemming behouden" kiest.
 * Zuiver rekenwerk: geen databank, geen bestanden. Het rapport bevat alleen nummers, aantallen en minuten.
 */
import { RECONCILE_TABLES, normalizeSnapshot, planReconciliation, type Row, type Snapshot } from "./reconcile";

export const EXPORT_FORMAT = "tikklok-cutover-export/1";
/** De 22 onderdelen van een export van Time Keeper Pro. Meer of minder is geen geldige export. */
export const EXPORT_TABLES = [
  "employees", "time_entries", "time_entry_requests", "employee_hours_history", "employee_absences", "leave_requests",
  "overtime_adjustments", "overtime_week_notes", "employee_profiles", "payroll_profiles", "payroll_runs", "payroll_settings",
  "company_settings", "calendar_settings", "employment_contracts", "employee_documents", "employee_messages",
  "employee_message_reads", "calendar_events", "calendar_notification_reads", "employee_incidents", "employee_notes",
] as const;
/** Een finale export mag bij het vastleggen hoogstens zo oud zijn (de databank controleert dit opnieuw). */
export const PROOF_MAX_AGE_MS = 12 * 3_600_000;
export type ExportEnvelope = {
  format: typeof EXPORT_FORMAT | "legacy";
  kind: string | null; complete: boolean; sourceBlockers: number; missingFiles: string[]; frozenAt: string | null;
  /** De vingerafdruk die de bron zelf meegeeft over de ruwe { tables, files }. */
  claimedHash: string | null;
};
export type CutoverExport = {
  meta: { exportedAt: string | null; sourceCommit: string | null };
  tables: Snapshot;
  files: { path: string; sha256: string }[];
  /** Ontbreekt bij een oud of los exportformaat: dat is alleen bruikbaar als oefening. */
  envelope?: ExportEnvelope;
  /** Blokkerende vaststellingen over de export zelf (bv. gegevens van twee bedrijven). */
  integrity?: string[];
};
/**
 * Wat de export over zichzelf bewijst. De vingerafdruk toont alleen aan dat het bestand ongewijzigd en volledig is;
 * ze is geen handtekening van de oude tikklok en bewijst dus niet wie het bestand gemaakt heeft.
 */
export type ExportProof = {
  format: typeof EXPORT_FORMAT | "legacy"; kind: string | null; complete: boolean;
  exportedAt: string | null; frozenAt: string | null; sourceCommit: string | null; manifestHash: string | null;
  sourceBlockers: number; missingFiles: number; integrityBlockers: number; sourceConfirmed: boolean;
  /** Geldig als bewijs voor de overschakeling. Een oefening is dat nooit. */
  final: boolean; notFinal: string[];
};
export type FileCheck = "ok" | "missing" | "mismatch" | "unverified";
export type CutoverDecisions = { keepTarget: string[]; /** "tabel:sleutel" → velden die uitdrukkelijk uit de oude tikklok komen; de andere verschillende velden blijven die van Werkbonnen. */ useSource?: Record<string, string[]>; users: Record<string, string | null>; /** "tabel:aantal": rijen die alleen in Werkbonnen bestaan en uitdrukkelijk blijven. */ targetOnly?: string[] | undefined; /** Registraties die alleen hier staan en per rij beoordeeld uitgesloten worden. */ exclude?: ClockExclusion[] };
/** De vingerafdruk komt uit de databank en dekt de volledige rij die de beheerder zag. */
export type ClockExclusion = { id: string; hash: string; reason: string };
export const EXCLUDE_WORDS = "REGISTRATIES UITSLUITEN";
export const EXCLUDE_REASON_MIN = 10;
/** Een klokregistratie die alleen in Werkbonnen staat, met de reden waarom ze niet uitgesloten kan worden. */
export type TargetOnlyClock = { id: string; employee: string; clockIn: string; clockOut: string | null; minutes: number | null; locked: string | null };
/** Een verschil met de waarden zelf: alleen voor het scherm van de beheerder, nooit in het logboek of het rapport. */
export type DifferingRow = { table: string; key: string; columns: string[]; /** Velden die niet uit de oude tikklok overgenomen kunnen worden, met de reden. */ locked: Record<string, string>; source: Row; target: Row };
export type RowUpdate = { table: string; key: string; targetKey: string; set: Row };
/** Deze rij verwijst naar een rij die zelf nog overgenomen moet worden: eerst die, dan een nieuwe proefrun. */
export type RowWait = { table: string; key: string; parent: string; parentKey: string };
/** Elke registratie die alleen in de oude tikklok bestaat, met de oorspronkelijke tijdstippen. */
export type ClockReviewRow = { id: string; employee: string; clockIn: string; clockOut: string | null; minutes: number | null; verdict: "candidate" | "overlap" | "open" | "blocked"; with: string[] };
/** Keuze van de beheerder zoals het scherm ze doorgeeft: gebonden aan de exacte inhoud die hij zag. */
export type ReviewInput = { users: Record<string, string | null>; reviews: { key: string; digest: string; columns: string[] }[]; targetOnly: string[]; clockReview: string | null; exclusions?: ClockExclusion[] | undefined; /** Bronlogin → e-mailadres dat de beheerder uitdrukkelijk als hetzelfde bevestigde. */ authors?: Record<string, string> | undefined };
export type HeldReason = "open" | "overlap" | "file-missing" | "file-mismatch" | "file-unverified" | "payroll-duplicate" | "depends" | "required";
/** Per tabel van Werkbonnen: verplichte velden met een vaste standaardwaarde, en verplichte velden zonder. */
export type TargetColumns = Record<string, { defaults: Record<string, unknown>; required: string[] }>;
export type HeldRow = { table: string; key: string; reason: HeldReason; with?: string };
export type MatrixRow = { table: string; source: number; target: number; identical: number; toInsert: number; differing: number; keptTarget: number; held: number; targetOnly: number; status: string };
export type MinuteRow = { employee: string; sourceEntries: number; sourceMinutes: number; targetBeforeMinutes: number; insertEntries: number; insertMinutes: number; heldEntries: number; heldMinutes: number; targetAfterMinutes: number; exact: boolean };
export type CutoverPlan = {
  inserts: Snapshot;
  matrix: MatrixRow[];
  held: HeldRow[];
  differing: { table: string; key: string; columns: string[] }[];
  differingRows: DifferingRow[];
  /** Beoordeelde aanpassingen van bestaande rijen: alleen de gekozen velden. */
  updates: RowUpdate[];
  waits: RowWait[];
  reviewed: { table: string; key: string; fromSource: string[]; kept: string[] }[];
  clockReview: ClockReviewRow[];
  blockers: string[];
  userRefs: string[];
  /** Welke rijen een gekozen auteur krijgen, met het oorspronkelijke nummer uit de oude tikklok. */
  authorRows: { table: string; key: string; column: string; source: string }[];
  targetOnlyClocks: TargetOnlyClock[];
  exclusions: ClockExclusion[];
  /** Rijen die alleen in Werkbonnen bestaan, per onderdeel van de export: vragen een uitdrukkelijke bevestiging. */
  targetOnly: { table: string; count: number; accepted: boolean; keys: string[] }[];
  /** Lege velden uit de bron die de standaardwaarde van Werkbonnen kregen, omdat het veld hier verplicht is. */
  defaulted: { table: string; column: string; rows: number }[];
  minutes: MinuteRow[];
  notCarriedOver: { table: string; rows: number; reason: string }[];
  toInsert: number;
  /** Mag er iets overgenomen worden? Geen blokkerende punten. */
  ready: boolean;
  /** Volledig gelijk: niets meer over te nemen, niets tegengehouden. Voorwaarde voor de overschakeling. */
  final: boolean;
};

/** Onderdelen die bij de installatie horen en nooit meekomen, ook niet om te vergelijken. */
const NEVER_READ: Record<string, string> = {
  tk_user_roles: "logins en rollen van de oude tikklok: de bestaande logins van Werkbonnen blijven",
  tk_source_user_roles: "logins en rollen van de oude tikklok: de bestaande logins van Werkbonnen blijven",
  tk_employee_password_invitations: "uitnodigingen met een eenmalige code worden niet overgenomen",
};
/** Nooit vergeleken en nooit overgenomen: de pincode en het toestelkenmerk bij een handtekening (een toesteltoken). */
const DROPPED_COLUMNS: Record<string, string[]> = { tk_employees: ["pin"], tk_employment_contracts: ["employee_signed_device"] };
/** Velden die een gecontroleerde export nooit mag bevatten. Komt er één voor, dan wordt het hele bestand geweigerd. */
const FORBIDDEN_FIELD = /(^|_)(pin|password|passwd|passphrase|secret|token|otp|credential|api_key|apikey)s?($|_)/i;
const FORBIDDEN_EXACT = new Set(["employee_signed_device", "device", "device_id", "encrypted_password", "pin_hash", "token_hash"]);
const SINGLETON_LABEL: Record<string, string> = { company_settings: "firmagegevens", payroll_settings: "looninstellingen", calendar_settings: "agenda-instellingen" };
export const MAX_EXPORT_ROWS = 50_000;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

const HEX64 = /^[0-9a-f]{64}$/;
const validTime = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) && !Number.isNaN(Date.parse(v));
/** Een pad in de private opslag van het eerste bedrijf: relatief, zonder "..", zonder stuurtekens en nooit in de map van een ander bedrijf (t/<bedrijf>/). */
export const safeStoragePath = (path: string) => path.length > 0 && path.length <= 500 && !/^\/|\/$|\/\/|\\|[\u0000-\u001f]/.test(path)
  && !/^t\/[0-9a-f]{8}-[0-9a-f-]{27}\//i.test(path) && !path.split("/").some((part) => part === ".." || part === ".");
const bareName = (name: string) => (name.startsWith("tk_") ? name.slice(3) : name);

/** Meer dan één rij firmagegevens of instellingen: gegevens van twee bedrijven. Nooit samenvoegen; de rijen blijven buiten het plan. */
function guardSingletons(tables: Snapshot, strict: boolean): string[] {
  const out: string[] = [];
  for (const name of Object.keys(tables)) {
    const label = SINGLETON_LABEL[bareName(name)];
    const count = (tables[name] ?? []).length;
    if (!label || (strict ? count === 1 : count <= 1)) continue;
    out.push(`De export bevat ${count} rijen ${label}; een export van één bedrijf heeft er precies één. Er wordt niets samengevoegd of overgenomen`);
    tables[name] = [];
  }
  return out;
}

function parseLegacy(raw: Record<string, unknown>): CutoverExport {
  const wrapped = isRecord(raw["tables"]);
  const tablesRaw = wrapped ? (raw["tables"] as Record<string, unknown>) : raw;
  const tables: Snapshot = {};
  let total = 0;
  for (const [name, rows] of Object.entries(tablesRaw)) {
    if (!wrapped && (name === "meta" || name === "files")) continue;
    if (!Array.isArray(rows) || rows.some((r) => !isRecord(r))) throw new Error(`Onderdeel ${name} is geen lijst van rijen`);
    total += rows.length;
    tables[name] = rows as Row[];
  }
  if (total === 0) throw new Error("Het exportbestand bevat geen gegevens");
  if (total > MAX_EXPORT_ROWS) throw new Error("Het exportbestand is te groot");
  const meta = isRecord(raw["meta"]) ? raw["meta"] : {};
  const exportedAt = text(meta["exported_at"] ?? meta["exportedAt"]);
  if (exportedAt && Number.isNaN(Date.parse(exportedAt))) throw new Error("Het exporttijdstip is ongeldig");
  const files = Array.isArray(raw["files"]) ? raw["files"] : [];
  const integrity = guardSingletons(tables, false);
  return {
    meta: { exportedAt, sourceCommit: text(meta["source_commit"] ?? meta["sourceCommit"]) },
    tables,
    files: files.filter(isRecord).map((f) => ({ path: String(f["path"] ?? ""), sha256: String(f["sha256"] ?? "").toLowerCase() })).filter((f) => f.path !== "" && HEX64.test(f.sha256)),
    // Een oud formaat draagt geen bewijs: wat er ook in meta staat, het stilzettijdstip telt niet.
    envelope: { format: "legacy", kind: null, complete: false, sourceBlockers: 0, missingFiles: [], frozenAt: null, claimedHash: null },
    integrity,
  };
}

/** Het formaat tikklok-cutover-export/1: exact 22 onderdelen, kloppende aantallen, unieke sleutels, elk document met zijn bestand. */
function parseEnvelope(raw: Record<string, unknown>, meta: Record<string, unknown>): CutoverExport {
  const bad = (what: string): never => { throw new Error(`Het exportbestand is ongeldig: ${what}. Er is niets gelezen.`); };
  for (const key of Object.keys(raw)) if (!["meta", "tables", "files"].includes(key)) bad(`onverwacht deel "${key.slice(0, 40)}"`);
  const tablesRaw = raw["tables"], filesRaw = raw["files"];
  if (!isRecord(tablesRaw)) bad("de onderdelen ontbreken");
  if (!Array.isArray(filesRaw)) bad("de bestandenlijst ontbreekt");
  const names = Object.keys(tablesRaw as Record<string, unknown>);
  for (const name of EXPORT_TABLES) if (!names.includes(name)) bad(`onderdeel ${name} ontbreekt`);
  for (const name of names) if (!(EXPORT_TABLES as readonly string[]).includes(name)) bad(`onverwacht onderdeel ${name.slice(0, 60)}`);
  const counts = meta["counts"];
  if (!isRecord(counts)) bad("de aantallen ontbreken");
  for (const name of Object.keys(counts as Record<string, unknown>)) if (!(EXPORT_TABLES as readonly string[]).includes(name)) bad(`onverwacht aantal voor ${name.slice(0, 60)}`);

  const tables: Snapshot = {};
  let total = 0;
  for (const name of EXPORT_TABLES) {
    const rows = (tablesRaw as Record<string, unknown>)[name];
    if (!Array.isArray(rows) || rows.some((r) => !isRecord(r))) bad(`onderdeel ${name} is geen lijst van rijen`);
    const list = rows as Row[];
    const claimed = (counts as Record<string, unknown>)[name];
    if (typeof claimed !== "number" || !Number.isInteger(claimed) || claimed !== list.length) bad(`het aantal voor ${name} klopt niet met de inhoud`);
    const keyColumns = RECONCILE_TABLES[`tk_${name}`]?.key ?? ["id"];
    const seen = new Set<string>();
    for (const row of list) {
      for (const column of Object.keys(row)) if (FORBIDDEN_EXACT.has(column.toLowerCase()) || FORBIDDEN_FIELD.test(column)) bad(`onderdeel ${name} bevat het veld "${column.slice(0, 40)}", dat nooit geëxporteerd mag worden`);
      const parts = keyColumns.map((c) => row[c]);
      if (parts.some((v) => v == null || String(v).trim() === "")) bad(`een rij in ${name} heeft geen sleutel`);
      const key = parts.map(String).join("|");
      if (seen.has(key)) bad(`een sleutel komt twee keer voor in ${name}`);
      seen.add(key);
    }
    total += list.length;
    tables[name] = list;
  }
  if (total > MAX_EXPORT_ROWS) throw new Error("Het exportbestand is te groot");

  const files: { path: string; sha256: string }[] = [];
  const paths = new Set<string>();
  for (const entry of filesRaw as unknown[]) {
    if (!isRecord(entry) || Object.keys(entry).some((k) => k !== "path" && k !== "sha256")) bad("een bestandsregel heeft een onverwachte vorm");
    const file = entry as Record<string, unknown>;
    const path = file["path"], sha256 = file["sha256"];
    if (typeof path !== "string" || !safeStoragePath(path)) bad("een bestandsregel heeft een ongeldig pad");
    if (typeof sha256 !== "string" || !HEX64.test(sha256)) bad("een bestandsregel heeft geen geldige vingerafdruk");
    if (paths.has(path as string)) bad("een bestand komt twee keer voor");
    paths.add(path as string);
    files.push({ path: path as string, sha256: sha256 as string });
  }
  if (meta["file_count"] !== files.length) bad("het aantal bestanden klopt niet met de inhoud");
  const missingRaw = meta["missing_files"];
  if (!Array.isArray(missingRaw) || missingRaw.some((m) => typeof m !== "string")) bad("de lijst van ontbrekende bestanden ontbreekt");
  const missingFiles = missingRaw as string[];
  if (new Set(missingFiles).size !== missingFiles.length || missingFiles.some((m) => paths.has(m))) bad("een bestand staat zowel als aanwezig als als ontbrekend vermeld");
  // Elk document heeft zijn bestand (of staat uitdrukkelijk als ontbrekend gemeld), en geen bestand zonder document.
  const documentPaths = new Set<string>();
  for (const doc of tables["employee_documents"] ?? []) {
    const path = doc["storage_path"];
    if (typeof path !== "string" || !safeStoragePath(path)) bad("een document heeft een ongeldig pad");
    if (documentPaths.has(path as string)) bad("twee documenten verwijzen naar hetzelfde bestand");
    documentPaths.add(path as string);
    if (!paths.has(path as string) && !missingFiles.includes(path as string)) bad("een document heeft geen bestand en geen vingerafdruk in de export");
    const size = doc["file_size"];
    if (typeof size !== "number" || !Number.isInteger(size) || size <= 0) bad("een document heeft geen geldige bestandsgrootte");
  }
  for (const path of [...paths, ...missingFiles]) if (!documentPaths.has(path)) bad("de export vermeldt een bestand zonder document");

  const exportedAt = meta["exported_at"], frozenAt = meta["frozen_at"] ?? null;
  if (!validTime(exportedAt)) bad("het exporttijdstip is ongeldig");
  if (frozenAt !== null && !validTime(frozenAt)) bad("het stilzettijdstip is ongeldig");
  if (typeof meta["kind"] !== "string" || meta["kind"] === "") bad("het soort export ontbreekt");
  if (typeof meta["complete"] !== "boolean") bad("de export zegt niet of ze volledig is");
  if (!Array.isArray(meta["blockers"])) bad("de lijst van open punten in de bron ontbreekt");
  const claimedHash = meta["canonical_sha256"];
  if (typeof claimedHash !== "string" || !HEX64.test(claimedHash)) bad("de vingerafdruk ontbreekt");
  const integrity = guardSingletons(tables, true);
  return {
    meta: { exportedAt: exportedAt as string, sourceCommit: text(meta["source_commit"]) },
    tables, files,
    envelope: {
      format: EXPORT_FORMAT, kind: meta["kind"] as string, complete: meta["complete"] === true, sourceBlockers: (meta["blockers"] as unknown[]).length,
      missingFiles, frozenAt: frozenAt as string | null, claimedHash: claimedHash as string,
    },
    integrity,
  };
}

/**
 * Leest een export. Het formaat tikklok-cutover-export/1 wordt streng gecontroleerd; een kale lijst of een
 * { meta, tables, files } zonder formaat blijft leesbaar, maar uitsluitend als oefening. Gooit bij een onleesbaar bestand.
 * De vingerafdruk zelf wordt nagerekend in verifyCutoverExport, vóór er iets genormaliseerd of gefilterd wordt.
 */
export function parseCutoverExport(raw: unknown): CutoverExport {
  if (!isRecord(raw)) throw new Error("Het exportbestand is niet leesbaar");
  const meta = isRecord(raw["meta"]) ? raw["meta"] : {};
  const format = meta["format"];
  if (format === undefined || format === null) return parseLegacy(raw);
  if (format !== EXPORT_FORMAT) throw new Error("Dit exportformaat is onbekend. Er is niets gelezen.");
  return parseEnvelope(raw, meta);
}

/** Stabiele tekstvorm: dezelfde inhoud geeft altijd dezelfde vingerafdruk, wat de volgorde van de velden ook is. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (isRecord(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}
export async function sha256Hex(value: string | Uint8Array): Promise<string> {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
/** Waarom een export (nog) geen bewijs voor de overschakeling is. Leeg = geldig eindbewijs. */
export function exportProof(exp: CutoverExport, manifestHash: string | null, opts: { now: Date; sourceConfirmed: boolean }): ExportProof {
  const env: ExportEnvelope = exp.envelope ?? { format: "legacy", kind: null, complete: false, sourceBlockers: 0, missingFiles: [], frozenAt: null, claimedHash: null };
  const notFinal: string[] = [];
  const integrityBlockers = (exp.integrity ?? []).length;
  const exported = exp.meta.exportedAt ? Date.parse(exp.meta.exportedAt) : NaN;
  const frozen = env.frozenAt ? Date.parse(env.frozenAt) : NaN;
  const commit = exp.meta.sourceCommit ?? "";
  if (env.format === "legacy") notFinal.push("Oud of los exportformaat: alleen bruikbaar als oefening, nooit als bewijs voor de overschakeling");
  else {
    if (env.kind !== "final") notFinal.push("De export is geen finale export");
    if (!env.complete) notFinal.push("De export is volgens de oude tikklok niet volledig");
    if (env.sourceBlockers > 0) notFinal.push(`De oude tikklok meldt nog ${env.sourceBlockers} open punt(en)`);
    if (env.missingFiles.length > 0) notFinal.push(`${env.missingFiles.length} bestand(en) ontbreken in de oude tikklok`);
    if (integrityBlockers > 0) notFinal.push("De export bevat gegevens van meer dan één bedrijf");
    if (!/^[0-9a-f]{40}$/.test(commit) || /^0+$/.test(commit)) notFinal.push("De versie van de oude tikklok is onbekend");
    if (Number.isNaN(frozen)) notFinal.push("De export vermeldt geen stilzettijdstip");
    else if (!(exported > frozen)) notFinal.push("De export is niet ná het stilzetten gemaakt");
    if (exported > opts.now.getTime()) notFinal.push("Het exporttijdstip ligt in de toekomst");
    else if (opts.now.getTime() - exported > PROOF_MAX_AGE_MS) notFinal.push("De export is ouder dan 12 uur: maak een nieuwe finale export");
    if (!opts.sourceConfirmed) notFinal.push("De beheerder heeft nog niet bevestigd dat de oude tikklok op alleen-lezen staat");
  }
  return {
    format: env.format, kind: env.kind, complete: env.complete, exportedAt: exp.meta.exportedAt, frozenAt: env.format === "legacy" ? null : env.frozenAt,
    sourceCommit: exp.meta.sourceCommit, manifestHash: env.format === "legacy" ? null : manifestHash,
    sourceBlockers: env.sourceBlockers, missingFiles: env.missingFiles.length, integrityBlockers,
    sourceConfirmed: env.format !== "legacy" && opts.sourceConfirmed, final: notFinal.length === 0, notFinal,
  };
}

/**
 * Controleert de export: eerst de vingerafdruk over de ruwe { tables, files } (vóór er iets genormaliseerd of
 * weggelaten wordt), dan de vorm, dan of ze als eindbewijs kan dienen.
 */
export async function verifyCutoverExport(raw: unknown, opts: { now: Date; sourceConfirmed: boolean }): Promise<{ exp: CutoverExport; proof: ExportProof }> {
  let manifestHash: string | null = null;
  if (isRecord(raw) && isRecord(raw["meta"]) && raw["meta"]["format"] === EXPORT_FORMAT) {
    if (!isRecord(raw["tables"]) || !Array.isArray(raw["files"])) throw new Error("Het exportbestand is ongeldig: de onderdelen of de bestandenlijst ontbreken. Er is niets gelezen.");
    manifestHash = await sha256Hex(canonicalJson({ tables: raw["tables"], files: raw["files"] }));
    if (manifestHash !== raw["meta"]["canonical_sha256"]) throw new Error("De vingerafdruk van het exportbestand klopt niet: het bestand is gewijzigd of onvolledig. Er is niets gelezen.");
  }
  const exp = parseCutoverExport(raw);
  return { exp, proof: exportProof(exp, manifestHash, opts) };
}

/** De vingerafdruk van de omgezette gegevens (na normaliseren), niet die van de bron: ze bindt het plan aan de inhoud. */
export const sourceDigestInput = (exp: CutoverExport) => canonicalJson({ tables: normalizeSnapshot(exp.tables), files: [...exp.files].sort((a, b) => a.path.localeCompare(b.path)) });
/** Het plan legt exact vast welke rijen erbij komen en welke tegengehouden zijn. */
export const planDigestInput = (plan: CutoverPlan, sourceHash: string) => canonicalJson({ sourceHash, inserts: plan.inserts, held: plan.held, differing: plan.differing, blockers: plan.blockers, targetOnly: plan.targetOnly, defaulted: plan.defaulted, updates: plan.updates, reviewed: plan.reviewed, clockReview: plan.clockReview, ...(plan.exclusions.length ? { exclusions: plan.exclusions } : {}), ...(plan.authorRows.length ? { authorRows: plan.authorRows } : {}), ...(plan.waits.length ? { waits: plan.waits } : {}) });

const ms = (v: unknown) => (typeof v === "string" ? Date.parse(v) : NaN);
const closedMinutes = (r: Row) => (r["clock_out"] ? Math.round((ms(r["clock_out"]) - ms(r["clock_in"])) / 60000) : 0);
const keyOf = (table: string, row: Row) => (RECONCILE_TABLES[table]?.key ?? ["id"]).map((k) => String(row[k] ?? "")).join("|");
const without = (rows: Row[], columns: string[]) => rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !columns.includes(k))));

/** Waarden voor het scherm: als tekst, en nooit de afbeelding van een handtekening. */
export type ShownDifference = { table: string; key: string; columns: string[]; locked: Record<string, string>; source: Record<string, string | null>; target: Record<string, string | null> };
export function shownDifferences(rows: DifferingRow[]): ShownDifference[] {
  const show = (row: Row) => Object.fromEntries(Object.entries(row).map(([column, v]) => [column, v == null || v === "" ? null : /signature_image$/.test(column) ? "(handtekening)" : typeof v === "string" ? v : JSON.stringify(v)]));
  return rows.map((d) => ({ table: d.table, key: d.key, columns: d.columns, locked: d.locked, source: show(d.source), target: show(d.target) }));
}

const OWNED_BY_TARGET = new Set(["id", "tenant_id", "employee_id", "user_id", "current_technician_id", "storage_path"]);
const SIGNED_COLUMNS = new Set(["body", "params", "employer_signed_name", "employer_signed_at", "employer_signature_image", "employee_signed_name", "employee_signed_at", "employee_signature_image"]);
/** Waarom een veld nooit uit de oude tikklok over een bestaande rij geschreven wordt. De databank controleert dit opnieuw. */
function lockReason(table: string, column: string, source: Row, target: Row): string | null {
  if (OWNED_BY_TARGET.has(column)) return "dit veld beheert Werkbonnen zelf";
  if (table === "tk_employment_contracts" && SIGNED_COLUMNS.has(column) && (target["employer_signed_at"] != null || target["employee_signed_at"] != null)) return "het contract is hier al ondertekend";
  if (table === "tk_payroll_runs" && (target["paid_at"] != null || target["status"] === "paid")) return "deze loonberekening is hier al betaald";
  if (!(column in source)) return "de oude tikklok kent dit veld niet";
  return null;
}

/** Welke bronlogins in de over te nemen gegevens voorkomen (auteur, beoordelaar): elk vraagt een uitdrukkelijke keuze. */
function sourceUserRefs(source: Snapshot): string[] {
  const out = new Set<string>();
  for (const [table, rule] of Object.entries(RECONCILE_TABLES)) {
    if (rule.never) continue;
    for (const row of source[table] ?? []) for (const column of rule.users ?? []) if (row[column] != null) out.add(String(row[column]));
  }
  return [...out].sort();
}

export function planCutover(input: { exp: CutoverExport; target: Snapshot; decisions?: CutoverDecisions; fileChecks?: Record<string, FileCheck>; targetColumns?: TargetColumns }): CutoverPlan {
  const decisions = input.decisions ?? { keepTarget: [], users: {} };
  const accepted = new Set(decisions.targetOnly ?? []);
  const fileChecks = input.fileChecks ?? {};
  const notCarriedOver: CutoverPlan["notCarriedOver"] = [];
  const source: Snapshot = {};
  for (const [table, rows] of Object.entries(normalizeSnapshot(input.exp.tables))) {
    const reason = NEVER_READ[table];
    if (reason) { if (rows.length) notCarriedOver.push({ table, rows: rows.length, reason }); continue; }
    source[table] = without(rows, DROPPED_COLUMNS[table] ?? []);
  }
  // Een leeg veld dat hier verplicht is en een vaste standaardwaarde heeft, krijgt die waarde: vóór het vergelijken,
  // zodat een tweede proefrun dezelfde rij als gelijk herkent. Elke aanvulling komt in het rapport.
  const defaulted: CutoverPlan["defaulted"] = [];
  for (const [table, rule] of Object.entries(input.targetColumns ?? {})) {
    for (const [column, value] of Object.entries(rule.defaults)) {
      let rows = 0;
      source[table] = (source[table] ?? []).map((row) => { if (row[column] != null) return row; rows++; return { ...row, [column]: value }; });
      if (rows) defaulted.push({ table, column, rows });
    }
    if (!(source[table] ?? []).length) delete source[table];
  }
  for (const table of Object.keys(normalizeSnapshot(input.exp.tables))) if (!NEVER_READ[table]) source[table] ??= [];
  // Velden die alleen in Werkbonnen bestaan zijn van Werkbonnen: ze worden niet vergeleken met een bron die ze niet kent.
  const target: Snapshot = {};
  for (const [table, rows] of Object.entries(normalizeSnapshot(input.target))) {
    const known = new Set((source[table] ?? []).flatMap((row) => Object.keys(row)));
    const extra = known.size === 0 ? [] : [...new Set(rows.flatMap((row) => Object.keys(row)))].filter((c) => !known.has(c) && !(RECONCILE_TABLES[table]?.key ?? []).includes(c) && !(table === "tk_employees" && (c === "user_id" || c === "current_technician_id")));
    target[table] = without(rows, ["tenant_id", ...extra, ...(DROPPED_COLUMNS[table] ?? [])]);
  }

  const sourceEntries = source["tk_time_entries"] ?? [];
  const held: HeldRow[] = [];
  const blockers: string[] = [...(input.exp.integrity ?? [])];

  // Registraties die alleen hier staan. Ze blijven, tenzij de beheerder een foutieve rij uitdrukkelijk uitsluit.
  const allTargetEntries = target["tk_time_entries"] ?? [];
  const inSourceEntries = new Set(sourceEntries.map((r) => String(r["id"])));
  const linkedEntries = new Set([...(target["tk_time_entry_requests"] ?? []), ...(source["tk_time_entry_requests"] ?? [])].map((r) => r["approved_entry_id"]).filter((v) => v != null).map(String));
  const clockedIn = new Set(allTargetEntries.filter((r) => r["clock_out"] == null).map((r) => String(r["employee_id"])));
  const targetOnlyClocks: TargetOnlyClock[] = !source["tk_time_entries"] ? [] : allTargetEntries.filter((r) => !inSourceEntries.has(String(r["id"]))).map((r) => ({
    id: String(r["id"]), employee: String(r["employee_id"]), clockIn: String(r["clock_in"]), clockOut: r["clock_out"] == null ? null : String(r["clock_out"]), minutes: r["clock_out"] == null ? null : closedMinutes(r),
    locked: r["clock_out"] == null ? "deze registratie is nog open" : clockedIn.has(String(r["employee_id"])) ? "deze medewerker heeft nog een open registratie" : linkedEntries.has(String(r["id"])) ? "er hangt een correctieverzoek aan deze registratie" : null,
  })).sort((a, b) => a.clockIn.localeCompare(b.clockIn) || a.id.localeCompare(b.id));
  const exclusions: ClockExclusion[] = [];
  for (const wanted of [...(decisions.exclude ?? [])].sort((a, b) => a.id.localeCompare(b.id))) {
    const row = targetOnlyClocks.find((r) => r.id === wanted.id);
    const why = !row ? "ze staat ook in de oude tikklok of bestaat hier niet" : row.locked ?? (wanted.reason.trim().length < EXCLUDE_REASON_MIN ? "de reden ontbreekt of is te kort" : null);
    if (why) blockers.push(`Registratie ${wanted.id} kan niet uitgesloten worden: ${why}`);
    else exclusions.push({ id: wanted.id, hash: wanted.hash, reason: wanted.reason.trim() });
  }
  // Vanaf hier rekent het plan met de stand ná het uitsluiten; de databank sluit eerst uit en vraagt dan een nieuwe proefrun.
  if (exclusions.length > 0) { const out = new Set(exclusions.map((e) => e.id)); target["tk_time_entries"] = allTargetEntries.filter((r) => !out.has(String(r["id"]))); }
  const openIds = sourceEntries.filter((r) => r["clock_out"] == null).map((r) => String(r["id"]));
  const useSource = decisions.useSource ?? {};
  const reconcile = (kept: string[], entryEdits?: ReadonlyMap<string, Row>) => planReconciliation({
    source, target, ...(entryEdits ? { entryEdits } : {}),
    crosswalk: {
      users: decisions.users,
      openShifts: Object.fromEntries(openIds.map((id) => [id, "skip" as const])),
      differing: Object.fromEntries(kept.map((k) => [k, "keep-target" as const])),
    },
    targetFiles: Object.entries(fileChecks).filter(([, state]) => state === "ok").map(([path]) => path),
  });
  // Elk verschil met beide waarden, en daaruit de uitdrukkelijk gekozen velden uit de oude tikklok.
  const differingRows: DifferingRow[] = [], updates: RowUpdate[] = [], reviewed: CutoverPlan["reviewed"] = [];
  for (const d of reconcile([]).differing) {
    const rule = RECONCILE_TABLES[d.table];
    const sourceRow: Row = { ...(source[d.table] ?? []).find((r) => keyOf(d.table, r) === d.key) };
    for (const column of rule?.users ?? []) if (sourceRow[column] != null) sourceRow[column] = decisions.users[String(sourceRow[column])] ?? null;
    const rows = target[d.table] ?? [];
    const targetRow = rows.find((r) => keyOf(d.table, r) === d.key) ?? (rule?.singleton && rows.length === 1 ? rows[0] : undefined);
    if (!targetRow) continue;
    const locked: Record<string, string> = {};
    for (const column of d.columns) { const why = lockReason(d.table, column, sourceRow, targetRow); if (why) locked[column] = why; }
    const pick = (row: Row) => Object.fromEntries(d.columns.map((c) => [c, row[c] ?? null]));
    differingRows.push({ ...d, locked, source: pick(sourceRow), target: pick(targetRow) });
    const key = `${d.table}:${d.key}`, chosen = [...new Set(useSource[key] ?? [])].sort();
    const invalid = chosen.find((c) => !d.columns.includes(c) || locked[c]);
    if (invalid) { blockers.push(`${d.table} ${d.key}: het veld ${invalid} kan niet uit de oude tikklok overgenomen worden${locked[invalid] ? ` (${locked[invalid]})` : ""}`); continue; }
    // Begin en einde van één registratie komen samen uit dezelfde bron: een mengvorm heeft nergens bestaan.
    const times = d.table === "tk_time_entries" ? d.columns.filter((c) => c === "clock_in" || c === "clock_out") : [];
    if (times.some((c) => chosen.includes(c)) && !times.every((c) => chosen.includes(c))) { blockers.push(`Registratie ${d.key}: neem begin én einde samen over uit de oude tikklok, of geen van beide`); continue; }
    if (chosen.length > 0) updates.push({ table: d.table, key: d.key, targetKey: keyOf(d.table, targetRow), set: Object.fromEntries(chosen.map((c) => [c, sourceRow[c] ?? null])) });
    if (chosen.length > 0 || decisions.keepTarget.includes(key)) reviewed.push({ table: d.table, key: d.key, fromSource: chosen, kept: d.columns.filter((c) => !chosen.includes(c)) });
  }
  // Een goedgekeurde tijdcorrectie telt mee bij het zoeken naar overlap: anders valt een aansluitende registratie uit de
  // bron weg op een tijdstip dat net verbeterd wordt. Vergelijking, verschillen en aantallen blijven die van de huidige rij.
  const entryUpdates = new Map(updates.filter((u) => u.table === "tk_time_entries").map((u) => [u.targetKey, u.set]));
  const plan = reconcile(reviewed.map((v) => `${v.table}:${v.key}`), entryUpdates);
  const inserts: Snapshot = Object.fromEntries(Object.entries(plan.inserts).map(([t, rows]) => [t, [...rows]]));
  const hold = (table: string, key: string, reason: HeldReason, other?: string) => {
    if (held.some((h) => h.table === table && h.key === key)) return;
    held.push({ table, key, reason, ...(other ? { with: other } : {}) });
    inserts[table] = (inserts[table] ?? []).filter((r) => keyOf(table, r) !== key);
  };

  // Medewerkers: uitsluitend hetzelfde nummer. Geen nieuwe fiche, geen koppeling op naam.
  for (const link of plan.employees) if (link.status !== "same-id") blockers.push(`Medewerker ${link.sourceId} bestaat niet met hetzelfde nummer in Werkbonnen; er komt geen fiche bij en zijn gegevens blijven achter`);
  if ((inserts["tk_employees"] ?? []).length) { blockers.push("Het plan zou een medewerkersfiche toevoegen; dat gebeurt nooit via de overname"); delete inserts["tk_employees"]; }

  // Open registraties: nooit overnemen en nooit zelf afsluiten.
  const targetEntryIds = new Set((target["tk_time_entries"] ?? []).map((r) => String(r["id"])));
  for (const shift of plan.openShifts) if (!targetEntryIds.has(shift.id)) hold("tk_time_entries", shift.id, "open");

  // Overlap: elke registratie in een overlappend paar blijft achter, niet alleen de laatste.
  const sameEmployee = new Set(plan.employees.filter((e) => e.status === "same-id").map((e) => e.sourceId));
  const sourceOnly = sourceEntries.filter((r) => r["clock_out"] != null && !targetEntryIds.has(String(r["id"])) && sameEmployee.has(String(r["employee_id"])));
  // Na een beoordeelde aanpassing telt de nieuwe stand van de bestaande registratie.
  const targetEntries = (target["tk_time_entries"] ?? []).map((r) => ({ ...r, ...(entryUpdates.get(String(r["id"])) ?? {}) } as Row));
  const others = [...targetEntries, ...sourceOnly];
  const end = (r: Row) => (r["clock_out"] ? ms(r["clock_out"]) : Infinity);
  for (const entry of sourceOnly) {
    const clash = others.find((o) => o !== entry && String(o["employee_id"]) === String(entry["employee_id"]) && String(o["id"]) !== String(entry["id"]) && ms(entry["clock_in"]) < end(o) && ms(o["clock_in"]) < end(entry));
    if (clash) hold("tk_time_entries", String(entry["id"]), "overlap", String(clash["id"]));
  }
  for (const entry of targetEntries.filter((r) => entryUpdates.has(String(r["id"])))) {
    const id = String(entry["id"]);
    if (entry["clock_out"] == null) blockers.push(`Registratie ${id}: is open in de oude tikklok; een open registratie wordt nooit overgenomen`);
    else if (!(ms(entry["clock_out"]) > ms(entry["clock_in"]))) blockers.push(`Registratie ${id}: eindigt vóór ze begint`);
    else if (targetEntries.some((o) => o !== entry && o["employee_id"] === entry["employee_id"] && ms(entry["clock_in"]) < end(o) && ms(o["clock_in"]) < end(entry))) blockers.push(`Registratie ${id}: de gekozen tijdstippen overlappen met een andere registratie`);
  }

  // Documenten: alleen met een bestand in de private opslag waarvan de vingerafdruk klopt. Ook wat hier al staat wordt nagekeken.
  const targetDocs = new Set((target["tk_employee_documents"] ?? []).map((r) => String(r["id"])));
  for (const doc of source["tk_employee_documents"] ?? []) {
    if (!sameEmployee.has(String(doc["employee_id"]))) continue;
    const path = String(doc["storage_path"] ?? "");
    if (targetDocs.has(String(doc["id"]))) {
      const state = fileChecks[path];
      if (state === "missing") blockers.push(`Document ${String(doc["id"])} staat al in Werkbonnen, maar het bestand ontbreekt in de private opslag`);
      else if (state === "mismatch") blockers.push(`Document ${String(doc["id"])} staat al in Werkbonnen, maar het bestand wijkt af van het origineel`);
      continue;
    }
    const state = fileChecks[path] ?? "missing";
    if (state !== "ok") hold("tk_employee_documents", String(doc["id"]), state === "mismatch" ? "file-mismatch" : state === "unverified" ? "file-unverified" : "file-missing");
  }

  // Loonberekeningen: nooit een tweede berekening voor dezelfde medewerker en maand.
  const periods = new Map((target["tk_payroll_runs"] ?? []).map((r) => [`${String(r["employee_id"])}|${String(r["period_month"]).slice(0, 10)}`, String(r["id"])]));
  for (const run of [...(inserts["tk_payroll_runs"] ?? [])]) {
    const existing = periods.get(`${String(run["employee_id"])}|${String(run["period_month"]).slice(0, 10)}`);
    if (existing) hold("tk_payroll_runs", String(run["id"]), "payroll-duplicate", existing);
  }

  // Een verplicht veld zonder vaste standaardwaarde dat leeg is (bv. een auteur die "leeg" kreeg): de rij blijft achter.
  for (const [table, rule] of Object.entries(input.targetColumns ?? {})) {
    for (const row of [...(inserts[table] ?? [])]) {
      const empty = rule.required.find((column) => row[column] == null && !(column === "id" && !("id" in row)));
      if (empty) hold(table, keyOf(table, row), "required", empty);
    }
  }

  // Rijen die naar een tegengehouden of ontbrekende rij verwijzen blijven mee achter.
  let changed = true;
  while (changed) {
    changed = false;
    for (const [table, rule] of Object.entries(RECONCILE_TABLES)) {
      for (const [column, parent] of Object.entries(rule.fks ?? {})) {
        const parentRule = RECONCILE_TABLES[parent];
        if (!parentRule) continue;
        const present = new Set([...(target[parent] ?? []), ...(inserts[parent] ?? [])].map((r) => keyOf(parent, r)));
        for (const row of [...(inserts[table] ?? [])]) {
          if (row[column] != null && !present.has(String(row[column]))) { hold(table, keyOf(table, row), "depends", String(row[column])); changed = true; }
        }
      }
    }
  }
  for (const row of source["tk_time_entry_requests"] ?? []) {
    // De proefrun slaat zo'n rij al over; hier krijgt ze een reden in het rapport. Ook een bestaand verzoek dat daardoor niet vergeleken is.
    const id = String(row["id"]), here = (target["tk_time_entry_requests"] ?? []).some((r) => String(r["id"]) === id);
    if (row["approved_entry_id"] != null && held.some((h) => h.table === "tk_time_entries" && h.key === String(row["approved_entry_id"])) && (!here || !differingRows.some((d) => d.table === "tk_time_entry_requests" && d.key === id))) hold("tk_time_entry_requests", id, "depends", String(row["approved_entry_id"]));
  }

  // Wat de proefrun als open punt meldt en hier al een eigen reden kreeg, is geen blokkering meer.
  const heldNoise = /^(Open registratie |Registratie |Document |.*verwijst naar een rij die niet)/;
  for (const b of plan.blockers) if (!heldNoise.test(b) && !/^Medewerker /.test(b)) blockers.push(b);
  // Firmagegevens en instellingen worden alleen vergeleken. Ontbreken ze hier, dan vult de beheerder ze zelf in.
  for (const [table, rule] of Object.entries(RECONCILE_TABLES)) {
    if (!rule.singleton || !(inserts[table] ?? []).length) continue;
    blockers.push(`${table}: bestaat nog niet in Werkbonnen; vul dit eerst hier in, instellingen worden niet overgenomen`);
    delete inserts[table];
  }
  for (const key of Object.keys(inserts)) if ((inserts[key] ?? []).length === 0) delete inserts[key];

  // Verwijzingen: wat op een nog over te nemen rij wacht, komt na die rij; een gekozen verwijzing naar een rij die niet komt, kan niet.
  const waits: RowWait[] = [];
  for (const [table, rule] of Object.entries(RECONCILE_TABLES)) {
    for (const [column, parent] of Object.entries(rule.fks ?? {})) {
      const here = new Set((target[parent] ?? []).map((r) => keyOf(parent, r))), coming = new Set((inserts[parent] ?? []).map((r) => keyOf(parent, r)));
      const rows = [...(inserts[table] ?? []).map((r) => ({ key: keyOf(table, r), set: r, update: false })), ...updates.filter((u) => u.table === table).map((u) => ({ key: u.key, set: u.set, update: true }))];
      for (const row of rows) {
        const parentKey = row.set[column] == null ? null : String(row.set[column]);
        if (parentKey === null || here.has(parentKey)) continue;
        if (coming.has(parentKey)) waits.push({ table, key: row.key, parent, parentKey });
        else if (row.update) blockers.push(`${table} ${row.key}: het gekozen veld ${column} verwijst naar ${parentKey}, en die rij komt niet over`);
      }
    }
  }
  // Niets valt stil weg: elke bronrij is gelijk, beoordeeld, afwijkend, over te nemen of met een reden tegengehouden.
  for (const t of plan.tables) {
    const rule = RECONCILE_TABLES[t.table];
    if (!rule || rule.singleton || t.table === "tk_employees") continue;
    const expected = (source[t.table] ?? []).filter((r) => !rule.employee || r[rule.employee] == null || sameEmployee.has(String(r[rule.employee]))).length;
    const missing = expected - t.identical - t.keptTarget - t.differing - (inserts[t.table] ?? []).length - held.filter((h) => h.table === t.table).length;
    if (missing !== 0) blockers.push(`${t.table}: ${Math.abs(missing)} rij(en) uit de oude tikklok hebben geen verklaring in het plan; er wordt niets overgenomen`);
  }
  // Wat alleen in Werkbonnen bestaat blijft, maar pas na een uitdrukkelijke bevestiging per onderdeel van de export.
  const targetOnly = plan.tables.filter((t) => t.targetOnly > 0 && t.table in source).map((t) => {
    const inSource = new Set((source[t.table] ?? []).map((r) => keyOf(t.table, r)));
    return { table: t.table, count: t.targetOnly, accepted: accepted.has(`${t.table}:${t.targetOnly}`), keys: (target[t.table] ?? []).map((r) => keyOf(t.table, r)).filter((k) => !inSource.has(k)).sort() };
  });
  for (const t of targetOnly) if (!t.accepted) blockers.push(`${t.table}: ${t.count} rij(en) bestaan alleen in Werkbonnen; bevestig uitdrukkelijk dat ze blijven`);

  const matrix: MatrixRow[] = plan.tables.map((t) => {
    const toInsert = (inserts[t.table] ?? []).length;
    const heldCount = held.filter((h) => h.table === t.table).length;
    const status = t.differing > 0 ? "afwijkend: nakijken" : heldCount > 0 ? "tegengehouden: eerst oplossen" : toInsert > 0 ? "aan te vullen" : t.source === 0 && t.target > 0 ? "alleen in Werkbonnen (blijft)" : "gelijk";
    return { table: t.table, source: t.source, target: t.target, identical: t.identical, toInsert, differing: t.differing, keptTarget: t.keptTarget, held: heldCount, targetOnly: t.targetOnly, status };
  });
  for (const n of [...plan.notCarriedOver, ...notCarriedOver]) matrix.push({ table: n.table, source: n.rows, target: 0, identical: 0, toInsert: 0, differing: 0, keptTarget: 0, held: 0, targetOnly: 0, status: `niet overgenomen: ${n.reason}` });

  const heldEntryIds = new Set(held.filter((h) => h.table === "tk_time_entries").map((h) => h.key));
  const minutes: MinuteRow[] = plan.employees.filter((e) => e.status === "same-id").map((e) => {
    const mine = sourceEntries.filter((r) => String(r["employee_id"]) === e.sourceId);
    const before = targetEntries.filter((r) => String(r["employee_id"]) === e.sourceId);
    const added = (inserts["tk_time_entries"] ?? []).filter((r) => String(r["employee_id"]) === e.sourceId);
    const heldRows = mine.filter((r) => heldEntryIds.has(String(r["id"])));
    const sum = (rows: Row[]) => rows.reduce((total, r) => total + closedMinutes(r), 0);
    const sourceIds = new Set(mine.map((r) => String(r["id"])));
    const targetOnlyMinutes = sum(before.filter((r) => !sourceIds.has(String(r["id"]))));
    const row = { employee: e.sourceId, sourceEntries: mine.length, sourceMinutes: sum(mine), targetBeforeMinutes: sum(before), insertEntries: added.length, insertMinutes: sum(added), heldEntries: heldRows.length, heldMinutes: sum(heldRows), targetAfterMinutes: sum(before) + sum(added) };
    return { ...row, exact: row.targetAfterMinutes - targetOnlyMinutes === row.sourceMinutes - row.heldMinutes };
  });

  // Alle registraties die hier nog ontbreken, met hun oorspronkelijke tijdstippen: dit kijkt de beheerder na.
  const planned = new Set((inserts["tk_time_entries"] ?? []).map((r) => String(r["id"])));
  const clockReview: ClockReviewRow[] = sourceEntries.filter((r) => !targetEntryIds.has(String(r["id"]))).map((r) => {
    const id = String(r["id"]);
    const clashes = others.filter((o) => String(o["id"]) !== id && String(o["employee_id"]) === String(r["employee_id"]) && ms(r["clock_in"]) < end(o) && ms(o["clock_in"]) < end(r)).map((o) => String(o["id"])).sort();
    return {
      id, employee: String(r["employee_id"]), clockIn: String(r["clock_in"]), clockOut: r["clock_out"] == null ? null : String(r["clock_out"]), minutes: r["clock_out"] == null ? null : closedMinutes(r),
      verdict: r["clock_out"] == null ? "open" as const : clashes.length > 0 ? "overlap" as const : planned.has(id) ? "candidate" as const : "blocked" as const, with: clashes,
    };
  }).sort((a, b) => a.clockIn.localeCompare(b.clockIn) || a.id.localeCompare(b.id));

  // Wie de rij in de oude tikklok invoerde, blijft per rij bewaard, ook als hier een andere login of niets komt te staan.
  const authorRows: CutoverPlan["authorRows"] = [];
  for (const [table, rule] of Object.entries(RECONCILE_TABLES)) {
    const columns = rule.users ?? [];
    if (rule.never || columns.length === 0) continue;
    const touched = new Map<string, string[]>([...(inserts[table] ?? []).map((r) => [keyOf(table, r), columns] as [string, string[]]), ...updates.filter((u) => u.table === table).map((u) => [u.key, columns.filter((c) => c in u.set)] as [string, string[]])]);
    for (const row of source[table] ?? []) for (const column of touched.get(keyOf(table, row)) ?? []) if (row[column] != null) authorRows.push({ table, key: keyOf(table, row), column, source: String(row[column]) });
  }

  if (exclusions.length > 0) {
    const m = matrix.find((r) => r.table === "tk_time_entries");
    if (m) { m.target += exclusions.length; m.status = `eerst ${exclusions.length} uit te sluiten; ${m.status}`; }
  }
  const toInsert = Object.values(inserts).reduce((n, rows) => n + rows.length, 0);
  const unique = [...new Set(blockers)];
  return {
    inserts, matrix, held, differing: plan.differing, differingRows, updates, waits, reviewed, clockReview, blockers: unique, userRefs: sourceUserRefs(source), authorRows, targetOnlyClocks, exclusions, targetOnly, defaulted, minutes,
    notCarriedOver: [...plan.notCarriedOver, ...notCarriedOver], toInsert,
    ready: unique.length === 0, final: unique.length === 0 && held.length === 0 && toInsert === 0 && updates.length === 0 && exclusions.length === 0,
  };
}

/** Wat naar het scherm en het rapport gaat: geen namen, teksten, lonen of handtekeningen. */
export function cutoverReport(plan: CutoverPlan) {
  const { inserts, updates, differingRows, ...rest } = plan;
  return {
    ...rest,
    updateKeys: updates.map((u) => ({ table: u.table, key: u.key, columns: Object.keys(u.set) })),
    locked: differingRows.filter((d) => Object.keys(d.locked).length > 0).map((d) => ({ table: d.table, key: d.key, columns: Object.keys(d.locked) })), insertKeys: Object.fromEntries(Object.entries(inserts).map(([t, rows]) => [t, rows.map((r) => keyOf(t, r))])),
  };
}
export type CutoverReport = ReturnType<typeof cutoverReport>;

export const HELD_LABEL: Record<HeldReason, string> = {
  open: "Open registratie: eerst uittikken in de oude tikklok",
  overlap: "Overlapt met een andere registratie van dezelfde medewerker",
  "file-missing": "Het bestand staat niet in de private opslag",
  "file-mismatch": "Het bestand wijkt af van het origineel",
  "file-unverified": "De export bevat geen vingerafdruk van het bestand",
  "payroll-duplicate": "Er bestaat al een loonberekening voor deze medewerker en maand",
  depends: "Verwijst naar een rij die niet overkomt",
  required: "Een verplicht veld is leeg; kies een login voor de auteur of vul het aan in de oude tikklok",
};
export const CUTOVER_CATEGORY_ORDER = Object.entries(RECONCILE_TABLES).filter(([t, rule]) => !rule.never && t !== "tk_employees" && !rule.singleton).map(([t]) => t);

/**
 * Een beoordeling geldt alleen voor exact wat de beheerder zag. Verandert een van beide kanten, dan verandert de
 * vingerafdruk en moet hij opnieuw kiezen.
 */
export async function reviewDigests(plan: CutoverPlan, target: Snapshot) {
  const short = async (value: unknown) => (await sha256Hex(canonicalJson(value))).slice(0, 32);
  const differing: Record<string, string> = {}, targetOnly: Record<string, string> = {};
  for (const d of plan.differingRows) differing[`${d.table}:${d.key}`] = await short({ table: d.table, key: d.key, columns: d.columns, source: d.source, target: d.target });
  const byTable = normalizeSnapshot(target);
  for (const t of plan.targetOnly) {
    const keys = new Set(t.keys);
    const rows = (byTable[t.table] ?? []).filter((r) => keys.has(keyOf(t.table, r))).sort((a, b) => keyOf(t.table, a).localeCompare(keyOf(t.table, b)));
    targetOnly[t.table] = await short({ table: t.table, rows });
  }
  return { differing, targetOnly, clockReview: plan.clockReview.length ? await short(plan.clockReview) : null };
}
export type ReviewDigests = Awaited<ReturnType<typeof reviewDigests>>;
/** Alleen beoordelingen die nog op de huidige inhoud slaan tellen mee. */
export function acceptedDecisions(input: ReviewInput, digests: ReviewDigests, plan: CutoverPlan): { decisions: CutoverDecisions; expired: string[] } {
  const keepTarget: string[] = [], useSource: Record<string, string[]> = {}, expired: string[] = [];
  for (const r of input.reviews) {
    if (digests.differing[r.key] !== r.digest) { if (r.key in digests.differing) expired.push(r.key); continue; }
    if (r.columns.length > 0) useSource[r.key] = r.columns; else keepTarget.push(r.key);
  }
  const targetOnly = plan.targetOnly.filter((t) => input.targetOnly.includes(`${t.table}:${t.count}@${digests.targetOnly[t.table] ?? ""}`)).map((t) => `${t.table}:${t.count}`);
  return { decisions: { keepTarget, useSource, users: input.users, targetOnly }, expired };
}
