/**
 * Serverkant van de gecontroleerde tikklok-overname. Leest de bestemming binnen het eigen bedrijf,
 * controleert de vingerafdruk van private bestanden en laat het schrijven volledig aan de
 * databasefuncties tk_import_* over, die de beheerder opnieuw controleren en alles vastleggen.
 */
import { EMPLOYEE_DOCUMENT_BUCKET } from "@/lib/employee-portal";
import {
  acceptedDecisions, canonicalJson, cutoverReport, exportProof, planCutover, planDigestInput, reviewDigests, safeStoragePath, sha256Hex, shownDifferences, sourceDigestInput, verifyCutoverExport, EXPORT_FORMAT,
  EXCLUDE_WORDS, PROOF_MAX_AGE_MS, type CutoverExport, type FileCheck, type ReviewInput, type TargetColumns,
} from "./cutover-plan";
import { RECONCILE_TABLES, type Row, type Snapshot } from "./reconcile";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
type Bucket = {
  download: (path: string) => PromiseLike<{ data: Blob | null; error: unknown }>;
  list: (folder?: string, options?: { limit?: number; search?: string }) => PromiseLike<{ data: { name: string }[] | null; error: unknown }>;
  upload: (path: string, body: Uint8Array, options: { contentType: string; upsert: boolean }) => PromiseLike<{ data?: { id?: string } | null; error: unknown }>;
};
export type CutoverRpc = { rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message?: string | null; code?: string | null } | null }> };
/** Verbinding met volledige rechten, beperkt tot het eigen bedrijf (adminDbForUser). */
export type CutoverDb = CutoverRpc & { from: (table: string) => Any; storage: { from: (bucket: string) => Bucket } };

/** Pincodes worden nooit gelezen: de vergelijking kijkt alleen naar de fiche zelf. */
const COLUMNS: Record<string, string> = { tk_employees: "id,name,active,created_at,user_id,current_technician_id" };
const PAGE = 1000;
export const MAX_STAGED_FILE_BYTES = 20 * 1024 * 1024;

export async function readTargetSnapshot(db: CutoverDb): Promise<Snapshot> {
  const out: Snapshot = {};
  for (const [table, rule] of Object.entries(RECONCILE_TABLES)) {
    if (rule.never) continue;
    const rows: Row[] = [];
    for (let from = 0; ; from += PAGE) {
      let query = db.from(table).select(COLUMNS[table] ?? "*");
      for (const key of rule.key) query = query.order(key, { ascending: true });
      const { data, error } = await query.range(from, from + PAGE - 1);
      if (error) throw new Error("De bestaande tikklokgegevens konden niet worden gelezen. Er is niets gewijzigd.");
      rows.push(...((data ?? []) as Row[]));
      if (!data || data.length < PAGE) break;
    }
    out[table] = rows;
  }
  return out;
}

/** Staat er op exact dit pad een bestand in de private opslag, en zo ja met welke vingerafdruk? Leest; schrijft niets. */
export async function objectState(db: CutoverDb, path: string): Promise<{ present: false } | { present: true; sha256: string; size: number }> {
  const bucket = db.storage.from(EMPLOYEE_DOCUMENT_BUCKET);
  const slash = path.lastIndexOf("/");
  const folder = slash < 0 ? "" : path.slice(0, slash), name = slash < 0 ? path : path.slice(slash + 1);
  const { data: listed, error: listError } = await bucket.list(folder, { limit: 100, search: name });
  if (listError) throw new Error("De private opslag kon niet worden gelezen. Er is niets gewijzigd.");
  if (!(listed ?? []).some((o) => o.name === name)) return { present: false };
  const { data, error } = await bucket.download(path);
  if (error || !data) throw new Error("Een bestaand bestand kon niet worden gecontroleerd. Er is niets gewijzigd.");
  const bytes = new Uint8Array(await data.arrayBuffer());
  return { present: true, sha256: await sha256Hex(bytes), size: bytes.byteLength };
}

const documentRows = (exp: CutoverExport) => exp.tables["tk_employee_documents"] ?? exp.tables["employee_documents"] ?? [];

export type FileProof = { path: string; sha256: string; size: number };
type ObjectState = Awaited<ReturnType<typeof objectState>>;
const reader = (db: CutoverDb) => {
  const seen = new Map<string, Promise<ObjectState>>();
  return (path: string) => { let state = seen.get(path); if (!state) { state = objectState(db, path); seen.set(path, state); } return state; };
};
/** De exacte inhoud van elk document dat in Werkbonnen staat, ook van documenten die de oude tikklok niet kent. */
export async function hashTargetFiles(documents: { path: string; size: number }[], read: (path: string) => Promise<ObjectState>): Promise<{ files: FileProof[]; broken: string[] }> {
  const files: FileProof[] = [], broken: string[] = [];
  for (const doc of [...documents].sort((a, b) => a.path.localeCompare(b.path))) {
    let state: ObjectState = { present: false };
    try { state = await read(doc.path); } catch { /* onleesbaar telt als ontbrekend */ }
    if (state.present && state.size === doc.size) { if (!files.some((f) => f.path === doc.path)) files.push({ path: doc.path, sha256: state.sha256, size: state.size }); }
    else broken.push(doc.path);
  }
  return { files, broken };
}

/** Elk document uit de export, ook wat hier al staat: is het bestand er en klopt de vingerafdruk met de export? */
export async function checkDocumentFiles(db: CutoverDb, exp: CutoverExport, read = reader(db)): Promise<Record<string, FileCheck>> {
  const expected = new Map(exp.files.map((f) => [f.path, f.sha256]));
  const out: Record<string, FileCheck> = {};
  for (const doc of documentRows(exp)) {
    const path = String(doc["storage_path"] ?? "");
    if (!path || out[path]) continue;
    if (!safeStoragePath(path)) { out[path] = "missing"; continue; }
    let state: Awaited<ReturnType<typeof objectState>>;
    try { state = await read(path); } catch { out[path] = "missing"; continue; }
    if (!state.present) { out[path] = "missing"; continue; }
    const wanted = expected.get(path);
    if (!wanted) { out[path] = "unverified"; continue; }
    out[path] = state.sha256 === wanted && state.size === Number(doc["file_size"]) ? "ok" : "mismatch";
  }
  return out;
}

export type DocumentEntry = { id: string; employee_id: string; path: string; sha256: string | null; size: number; mime: string; state: FileCheck; in_target: boolean };
/** Per document: exact pad, grootte en vingerafdruk. Geen titel of bestandsnaam. */
function documentManifest(exp: CutoverExport, target: Snapshot, checks: Record<string, FileCheck>): DocumentEntry[] {
  const present = new Set((target["tk_employee_documents"] ?? []).map((r) => String(r["id"])));
  const expected = new Map(exp.files.map((f) => [f.path, f.sha256]));
  return documentRows(exp).map((doc) => {
    const path = String(doc["storage_path"] ?? "");
    return {
      id: String(doc["id"]), employee_id: String(doc["employee_id"]), path, sha256: expected.get(path) ?? null, size: Number(doc["file_size"] ?? 0),
      mime: String(doc["mime_type"] ?? "application/octet-stream").slice(0, 120), state: checks[path] ?? "missing", in_target: present.has(String(doc["id"])),
    };
  });
}

async function targetFingerprint(db: CutoverRpc, actor: string): Promise<string> {
  const { data, error } = await db.rpc("tk_import_target_fingerprint", { p_actor: actor });
  if (error || typeof data !== "string") throw new Error(error ? cutoverErrorMessage(error) : "De stand van Werkbonnen kon niet worden vastgesteld. Er is niets gewijzigd.");
  return data;
}

export type VerifiedAdmin = { id: string; email: string };
/** Beheerders van dit bedrijf met een bevestigd e-mailadres: de enige andere logins die auteur kunnen worden. */
export async function verifiedAdmins(db: CutoverRpc, actor: string): Promise<VerifiedAdmin[]> {
  const { data, error } = await db.rpc("tk_import_verified_admins", { p_actor: actor });
  if (error) throw new Error(cutoverErrorMessage(error));
  return (data as VerifiedAdmin[] | null) ?? [];
}
export type AuthorChoice = { source: string; target: string | null; basis: "leeg" | "eigen-login" | "zelfde-email-bevestigd"; email: string | null };
/** Nooit een vrij gekozen login: leeg, de handelende beheerder, of een bevestigde beheerder met het uitdrukkelijk bevestigde adres. */
export function checkAuthors(actor: string, admins: VerifiedAdmin[], input: ReviewInput): AuthorChoice[] {
  return Object.entries(input.users).sort(([a], [b]) => a.localeCompare(b)).map(([source, target]) => {
    if (target === null) return { source, target, basis: "leeg" as const, email: null };
    if (target === actor) return { source, target, basis: "eigen-login" as const, email: null };
    const admin = admins.find((a) => a.id === target), stated = (input.authors?.[source] ?? "").trim().toLowerCase();
    if (!admin || stated === "" || stated !== admin.email.trim().toLowerCase()) throw new Error("Een auteur kan alleen een beheerder van dit bedrijf met een bevestigd e-mailadres zijn, nadat je bevestigt dat de oude login hetzelfde adres heeft. Er is niets gewijzigd.");
    return { source, target, basis: "zelfde-email-bevestigd" as const, email: stated };
  });
}

/** Vingerafdruk van de volledige huidige registratie, en of de maand al betaald is. */
async function entryHashes(db: CutoverRpc, actor: string, ids: string[]): Promise<Record<string, { hash: string; paid: boolean }>> {
  if (ids.length === 0) return {};
  const { data, error } = await db.rpc("tk_import_entry_hashes", { p_actor: actor, p_ids: ids });
  if (error) throw new Error(cutoverErrorMessage(error));
  return (data as Record<string, { hash: string; paid: boolean }> | null) ?? {};
}

export async function buildCutover(db: CutoverDb, actor: string, rawExport: unknown, input: ReviewInput, opts: { now?: Date; sourceConfirmed?: boolean } = {}) {
  const { exp, proof } = await verifyCutoverExport(rawExport, { now: opts.now ?? new Date(), sourceConfirmed: opts.sourceConfirmed === true });
  // Eerst de stand vastleggen, dan lezen: wat tijdens het lezen verandert, maakt deze vergelijking ongeldig.
  const fingerprint = await targetFingerprint(db, actor);
  const target = await readTargetSnapshot(db);
  const read = reader(db);
  const fileChecks = await checkDocumentFiles(db, exp, read);
  const { files, broken } = await hashTargetFiles((target["tk_employee_documents"] ?? []).map((d) => ({ path: String(d["storage_path"] ?? ""), size: Number(d["file_size"]) })), read);
  const { data: columns, error: columnsError } = await db.rpc("tk_import_target_columns");
  if (columnsError) throw new Error("De structuur van de tikklokgegevens kon niet worden gelezen. Er is niets gewijzigd.");
  const base = { exp, target, fileChecks, targetColumns: (columns ?? {}) as TargetColumns };
  const authors = checkAuthors(actor, Object.values(input.users).some((v) => v !== null && v !== actor) ? await verifiedAdmins(db, actor) : [], input);
  const clocks = planCutover({ ...base, decisions: { keepTarget: [], users: input.users } }).targetOnlyClocks;
  const hashes = await entryHashes(db, actor, clocks.map((c) => c.id));
  // Een keuze geldt alleen voor exact de rij die de beheerder zag; anders vervalt ze en blijft de rij staan.
  const exclude = (input.exclusions ?? []).filter((e) => hashes[e.id]?.hash === e.hash);
  const open = planCutover({ ...base, decisions: { keepTarget: [], users: input.users, exclude } });
  const digests = await reviewDigests(open, target);
  const { decisions, expired } = acceptedDecisions(input, digests, open);
  const plan = planCutover({ ...base, decisions: { ...decisions, exclude } });
  const extra: string[] = [];
  const candidates = plan.clockReview.filter((r) => r.verdict === "candidate").length;
  const finalDigests = { ...digests, clockReview: (await reviewDigests(plan, target)).clockReview };
  if (candidates > 0 && (input.clockReview === null || input.clockReview !== finalDigests.clockReview)) extra.push(`${candidates} registratie(s) staan alleen in de oude tikklok; kijk de lijst na en bevestig ze uitdrukkelijk`);
  for (const path of broken) extra.push(`Het bestand ${path} van een document in Werkbonnen ontbreekt of heeft een andere grootte`);
  plan.blockers.push(...extra.filter((b) => !plan.blockers.includes(b)));
  if (plan.blockers.length > 0) { plan.ready = false; plan.final = false; }
  const sourceHash = await sha256Hex(sourceDigestInput(exp));
  // Elke tijdcorrectie is gebonden aan de volledige huidige rij, niet alleen aan de twee getoonde tijdstippen.
  const entryUpdates = plan.updates.filter((u) => u.table === "tk_time_entries");
  const before = await entryHashes(db, actor, entryUpdates.map((u) => u.targetKey));
  const clockUpdates = entryUpdates.map((u) => ({ key: u.targetKey, hash: before[u.targetKey]?.hash ?? "", set: u.set }));
  const planned = planDigestInput(plan, sourceHash);
  const planHash = await sha256Hex(authors.length || clockUpdates.length ? canonicalJson([planned, authors, ...(clockUpdates.length ? [clockUpdates] : [])]) : planned);
  const sourceEntryIds = (exp.tables["time_entries"] ?? exp.tables["tk_time_entries"] ?? []).map((r) => String(r["id"]));
  return { exp, proof, plan, sourceHash, planHash, fingerprint, files, digests: finalDigests, expired, authors, sourceEntryIds, clockUpdates, clockHashes: hashes, documents: documentManifest(exp, target, fileChecks) };
}
export type BuiltCutover = Awaited<ReturnType<typeof buildCutover>>;

const PROOF_REQUIRED = "Een registratie uitsluiten of uren corrigeren kan alleen met een geldig eindbewijs: een volledige, finale export van de stilgezette oude tikklok van hoogstens 12 uur oud, bevestigd in een proefrun van hoogstens 6 uur oud. Er is niets gewijzigd.";
const FIRST_EXCLUDE = "Sluit eerst de gekozen registraties uit en doe dan een nieuwe proefrun. Er is niets overgenomen.";
const FIRST_CORRECT = "Pas eerst de nagekeken uren van de bestaande registraties aan en doe dan een nieuwe proefrun. Er is niets overgenomen.";
const FIRST_PARENT = "Deze rijen verwijzen naar gegevens die nog overgenomen moeten worden. Neem die eerst over en doe dan een nieuwe proefrun. Er is niets gewijzigd.";
export function cutoverErrorMessage(error: { message?: string | null; code?: string | null } | null | undefined): string {
  const raw = error?.message ?? "";
  const known: [string, string][] = [
    ["TKI_HOME_ONLY", "De tikklok-overname is alleen beschikbaar voor het eerste bedrijf."],
    ["TKI_NO_DRY_RUN", "Doe eerst een proefrun zonder blokkerende punten. Er is niets overgenomen."],
    ["TKI_WRITER", "Werkbonnen is al de tikklok: klokregistraties overnemen of terugdraaien kan dan niet meer. Er is niets gewijzigd."],
    ["TKI_OPEN", "Een open registratie wordt nooit overgenomen. Er is niets overgenomen."],
    ["TKI_OVERLAP", "Er zijn overlappende registraties. Er is niets overgenomen."],
    ["TKI_INVALID", "Een registratie eindigt vóór ze begint. Er is niets overgenomen."],
    ["TKI_PAYROLL_DUPLICATE", "Er bestaat al een loonberekening voor dezelfde medewerker en maand. Er is niets overgenomen."],
    ["TKI_FILE_MISSING", "Een document heeft geen bestand in de private opslag. Er is niets overgenomen."],
    ["TKI_COUNT", "Het aantal geschreven rijen klopt niet met het plan. Er is niets gewijzigd."],
    ["TKI_CHANGED", "Een overgenomen rij is intussen gewijzigd of verwijderd. Er is niets teruggedraaid."],
    ["TKI_ORDER", "Draai eerst de latere overnames terug: terugdraaien gebeurt in omgekeerde volgorde."],
    ["TKI_NOT_FOUND", "Deze overname is niet gevonden."],
    ["TKI_CONFIRM_REQUIRED", 'Typ letterlijk "OVERNAME TERUGDRAAIEN" om terug te draaien.'],
    ["TKI_FROZEN_FUTURE", "Het tijdstip waarop de oude tikklok stilgezet is, ligt in de toekomst."],
    ["TKI_TARGET_CHANGED", "De gegevens of bestanden in Werkbonnen zijn veranderd sinds de proefrun. Doe een nieuwe proefrun. Er is niets gewijzigd."],
    ["TKC_TARGET_CHANGED", "De gegevens of bestanden in Werkbonnen zijn veranderd sinds het eindbewijs. Doe een nieuwe proefrun. De oude tikklok blijft de klok."],
    ["TKC_PROOF_REPLACED", "Er is intussen een andere proefrun gedaan. Controleer opnieuw. De oude tikklok blijft de klok."],
    ["TKC_SOURCE_STALE", "De export van de oude tikklok is ouder dan 12 uur. Maak een nieuwe finale export. De oude tikklok blijft de klok."],
    ["TKC_FILES_CHANGED", "Een document klopt niet meer met het eindbewijs. Doe een nieuwe proefrun. De oude tikklok blijft de klok."],
    ["TKC_PREFLIGHT", "Overschakelen kan nog niet: de controle onder Tikklok → Overdracht is niet volledig groen. Er is niets gewijzigd."],
    ["TKC_CONFIRM_REQUIRED", 'Typ letterlijk "OUDE TIKKLOK GESTOPT" om over te schakelen.'],
    ["TKI_SIGNED", "Een ondertekend contract wordt nooit gewijzigd. Er is niets aangepast."],
    ["TKI_PAID", "Een betaalde loonberekening wordt nooit gewijzigd. Er is niets aangepast."],
    ["TKI_COLUMN", "Een gekozen veld kan niet uit de oude tikklok overgenomen worden. Er is niets aangepast."],
    ["TKI_PROOF_REQUIRED", PROOF_REQUIRED],
    ["TKI_CORRECTION_SET", "De correcties zijn niet exact die uit de laatste proefrun. Doe een nieuwe proefrun. Er is niets aangepast."],
    ["TKI_EXCLUDE_CONFIRM", `Typ letterlijk "${EXCLUDE_WORDS}" om uit te sluiten.`],
    ["TKI_EXCLUDE_SET", "De registraties zijn niet exact die uit de laatste proefrun. Doe een nieuwe proefrun. Er is niets uitgesloten."],
    ["TKI_REASON", "Geef per registratie een reden van minstens 10 tekens. Er is niets uitgesloten."],
    ["TKI_IN_SOURCE", "Deze registratie staat ook in de oude tikklok. Er is niets uitgesloten."],
    ["TKI_ROW_CHANGED", "Een registratie is veranderd sinds je ze nakeek. Doe een nieuwe proefrun. Er is niets gewijzigd."],
    ["TKI_NOT_HISTORICAL", "Een registratie eindigt na het stilzetten van de oude tikklok. Er is niets gewijzigd."],
    ["TKI_LINKED", "Er hangt een correctieverzoek aan deze registratie. Er is niets uitgesloten."],
    ["TKI_AUTHOR", "Een gekozen auteur is geen bevestigde beheerder van dit bedrijf. Er is niets gewijzigd."],
    ["TKI_FIRST_EXCLUDE", FIRST_EXCLUDE], ["TKI_FIRST_CORRECT", FIRST_CORRECT], ["TKI_FIRST_PARENT", FIRST_PARENT],
    ["TKI_EMPTY", "Er is voor dit onderdeel niets over te nemen."],
    ["TKI_FORMAT", "Dit exportformaat is onbekend. Er is niets vastgelegd."],
    ["TKI_FILE_NOT_IN_EXPORT", "Dit bestand hoort niet bij een document uit een recente, gecontroleerde export. Doe een nieuwe proefrun. Er is niets opgeladen."],
    ["TKI_FILE_EMPLOYEE", "De medewerker van dit document bestaat niet in dit bedrijf. Er is niets opgeladen."],
    ["TKI_FILE_EXISTS", "Op dit pad staat intussen al een bestand. Het wordt niet overschreven. Doe een nieuwe proefrun."],
    ["TKI_FILE_BUSY", "Dit document wordt op dit moment al opgeladen. Wacht een kwartier en probeer het opnieuw. Er is niets opgeladen."],
    ["TKI_FILE_LOST", "De opslag kon niet bevestigen dat dit jouw bestand is. Er is niets vastgelegd of verwijderd. Doe een nieuwe proefrun."],
  ];
  for (const [code, message] of known) if (raw.includes(code)) return message;
  if ((error?.code ?? "") === "42501" || /beheerder/i.test(raw)) return "Alleen de beheerder kan dit doen.";
  if ((error?.code ?? "") === "23502" || (error?.code ?? "") === "22P02") return "De export past niet op de huidige gegevensstructuur. Er is niets overgenomen.";
  if ((error?.code ?? "") === "23503") return "Een rij verwijst naar gegevens die nog niet overgenomen zijn. Neem de onderdelen in de getoonde volgorde over. Er is niets gewijzigd.";
  if ((error?.code ?? "") === "23505") return "Een rij bestaat intussen al. Doe een nieuwe proefrun. Er is niets gewijzigd.";
  return "De bewerking is mislukt. Er is niets gewijzigd.";
}

/** Legt de proefrun vast. De databank berekent zelf of dit een geldig eindbewijs is; de server geeft alleen gecontroleerde velden door. */
export async function recordDryRun(admin: CutoverRpc, actor: string, built: BuiltCutover) {
  const report = cutoverReport(built.plan);
  // Uren die na de overname niet tot op de minuut kloppen (bv. een afwijkende registratie die hier behouden blijft)
  // beletten de overname niet, maar zo'n stand is nooit een bewijs om over te schakelen.
  const inexact = built.plan.minutes.filter((m) => !m.exact).length;
  const proof = inexact === 0 ? built.proof : {
    ...built.proof, final: false, integrityBlockers: built.proof.integrityBlockers + inexact,
    notFinal: [...built.proof.notFinal, `De uren van ${inexact} medewerker(s) kloppen niet tot op de minuut met de oude tikklok`],
  };
  const { data, error } = await admin.rpc("tk_import_record_dry_run", {
    p_actor: actor, p_source_hash: built.sourceHash, p_plan_hash: built.planHash,
    p_to_insert: built.plan.toInsert + built.plan.updates.length + built.plan.exclusions.length, p_held: built.plan.held.length, p_blockers: built.plan.blockers.length,
    p_summary: { matrix: report.matrix, held: report.held, minutes: report.minutes, differing: report.differing, targetOnly: report.targetOnly, defaulted: report.defaulted, notFinal: proof.notFinal, documents: built.documents, files: built.files, updates: report.updateKeys, reviewed: report.reviewed, clockReview: report.clockReview,
      authors: built.authors, authorRows: report.authorRows, ...(built.clockUpdates.length ? { clockUpdates: built.clockUpdates } : {}), ...(report.waits.length ? { waits: report.waits } : {}), ...(report.exclusions.length ? { exclusions: report.exclusions, sourceEntryIds: built.sourceEntryIds } : {}) },
    p_target_fingerprint: built.fingerprint,
    p_proof: {
      format: proof.format, kind: proof.kind, complete: proof.complete, source_blockers: proof.sourceBlockers, missing_files: proof.missingFiles,
      integrity_blockers: proof.integrityBlockers, source_commit: proof.sourceCommit, manifest_hash: proof.manifestHash,
      exported_at: proof.exportedAt, frozen_at: proof.frozenAt, source_confirmed: proof.sourceConfirmed,
    },
  });
  if (error) throw new Error(cutoverErrorMessage(error));
  const row = (data ?? {}) as { run?: string; proof_final?: boolean };
  return {
    runId: String(row.run ?? ""), sourceHash: built.sourceHash, planHash: built.planHash,
    // Alleen wat de databank zelf als eindbewijs aanvaardde telt; een oefening wordt nooit een bewijs.
    proof: { ...proof, final: proof.final && row.proof_final === true },
    report, documents: built.documents, digests: built.digests, expired: built.expired, clockHashes: built.clockHashes,
    // Alleen voor het scherm van de beheerder; de waarden gaan niet naar het logboek.
    differingRows: shownDifferences(built.plan.differingRows),
  };
}

function assertCurrent(built: BuiltCutover, expectedPlanHash: string) {
  if (built.planHash !== expectedPlanHash) throw new Error("De gegevens zijn veranderd sinds de proefrun. Doe eerst een nieuwe proefrun. Er is niets overgenomen.");
  if (!built.plan.ready) throw new Error("Er zijn nog blokkerende punten. Er is niets overgenomen.");
}
const DRY_RUN_MAX_AGE_MS = 6 * 3_600_000;
/**
 * Klokregistraties uitsluiten of corrigeren: het meegestuurde bestand moet nu nog een eindbewijs zijn, en de laatste
 * proefrun moet door de databank als eindbewijs aanvaard en door de beheerder bevestigd zijn. De databank controleert
 * dit in dezelfde transactie als de wijziging opnieuw.
 */
async function assertFrozenProof(db: CutoverDb, built: BuiltCutover, now = new Date()) {
  const { data, error } = await db.from("tk_import_runs").select("plan_hash,source_hash,source_manifest_hash,proof_final,source_confirmed,source_exported_at,created_at").eq("kind", "dry_run").order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1);
  if (error) throw new Error("De proefrun kon niet worden gelezen. Er is niets gewijzigd.");
  const run = (data as Row[] | null)?.[0];
  const age = (v: unknown) => now.getTime() - Date.parse(String(v));
  const fresh = (v: unknown, max: number) => age(v) >= -60_000 && age(v) <= max;
  // De bevestiging zelf staat in de proefrun; hier telt alleen wat het bestand bewijst.
  const file = exportProof(built.exp, built.proof.manifestHash, { now, sourceConfirmed: true });
  if (!file.final || !run || run["proof_final"] !== true || run["source_confirmed"] !== true || run["plan_hash"] !== built.planHash || run["source_hash"] !== built.sourceHash
    || run["source_manifest_hash"] !== built.proof.manifestHash || !fresh(run["source_exported_at"], PROOF_MAX_AGE_MS) || !fresh(run["created_at"], DRY_RUN_MAX_AGE_MS)) throw new Error(PROOF_REQUIRED);
}
/** Uitsluiten gaat altijd eerst: daarna telt een nieuwe proefrun met de stand zonder die registraties. */
function assertNoExclusions(built: BuiltCutover) {
  if (built.plan.exclusions.length > 0) throw new Error(FIRST_EXCLUDE);
}
/** Wat naar een nog over te nemen rij verwijst, wacht op die rij. */
function assertNoWaits(built: BuiltCutover, category: string) {
  if (built.plan.waits.some((w) => w.table === category)) throw new Error(FIRST_PARENT);
}
const written = (data: unknown) => {
  const result = (data ?? {}) as { run?: string; written?: number; already?: boolean };
  return { runId: String(result.run ?? ""), written: Number(result.written ?? 0), already: result.already === true };
};
export async function applyCategory(admin: CutoverRpc, actor: string, built: BuiltCutover, expectedPlanHash: string, category: string) {
  assertCurrent(built, expectedPlanHash);
  assertNoExclusions(built);
  // Registraties toevoegen kan pas op de verbeterde uren: het plan hierboven rekent met die correcties, de databank nog niet.
  if (category === "tk_time_entries" && built.clockUpdates.length > 0) throw new Error(FIRST_CORRECT);
  assertNoWaits(built, category);
  const rows = built.plan.inserts[category] ?? [];
  if (rows.length === 0) throw new Error("Er is voor dit onderdeel niets over te nemen.");
  const { data, error } = await admin.rpc("tk_import_apply", { p_actor: actor, p_category: category, p_rows: rows, p_source_hash: built.sourceHash, p_plan_hash: built.planHash });
  if (error) throw new Error(cutoverErrorMessage(error));
  return written(data);
}
/** Alleen de velden die de beheerder uitdrukkelijk uit de oude tikklok koos. */
export async function reconcileCategory(admin: CutoverDb, actor: string, built: BuiltCutover, expectedPlanHash: string, category: string) {
  assertCurrent(built, expectedPlanHash);
  assertNoExclusions(built);
  assertNoWaits(built, category);
  const clock = category === "tk_time_entries";
  const changes = clock ? built.clockUpdates : built.plan.updates.filter((u) => u.table === category).map((u) => ({ key: u.targetKey, set: u.set }));
  if (changes.length === 0) throw new Error("Er is voor dit onderdeel niets aan te passen.");
  if (clock) await assertFrozenProof(admin, built);
  const { data, error } = await admin.rpc("tk_import_reconcile", { p_actor: actor, p_category: category, p_changes: changes, p_source_hash: built.sourceHash, p_plan_hash: built.planHash });
  if (error) throw new Error(cutoverErrorMessage(error));
  return written(data);
}

/** Foutieve registraties die alleen hier staan: één voor één beoordeeld, met reden, naar het onveranderlijke logboek. */
export async function excludeEntries(admin: CutoverDb, actor: string, built: BuiltCutover, expectedPlanHash: string, confirmation: string) {
  assertCurrent(built, expectedPlanHash);
  if (built.plan.exclusions.length === 0) throw new Error("Er is geen registratie gekozen om uit te sluiten.");
  await assertFrozenProof(admin, built);
  const { data, error } = await admin.rpc("tk_import_exclude", { p_actor: actor, p_rows: built.plan.exclusions, p_source_hash: built.sourceHash, p_plan_hash: built.planHash, p_confirmation: confirmation });
  if (error) throw new Error(cutoverErrorMessage(error));
  return written(data);
}

/**
 * Zet één privaat bestand klaar op exact het pad uit de export. Volgorde: inhoud nakijken, pad reserveren, opladen zonder
 * overschrijven, en pas ná de eigen geslaagde upload vastleggen met het objectnummer dat de opslag zelf teruggaf.
 * Mislukt of verloren? Dan wordt niets als eigen vastgelegd en wordt er nooit iets verwijderd.
 */
export async function stageDocument(db: CutoverDb, actor: string, input: { runId: string; documentId: string; bytes: Uint8Array }) {
  const { data: run, error } = await db.from("tk_import_runs").select("id,kind,source_format,summary").eq("id", input.runId).maybeSingle();
  if (error) throw new Error("De proefrun kon niet worden gelezen. Er is niets opgeladen.");
  const summary = (run as { kind?: string; source_format?: string; summary?: { documents?: DocumentEntry[] } } | null);
  if (!summary || summary.kind !== "dry_run" || summary.source_format !== EXPORT_FORMAT) throw new Error("Bestanden klaarzetten kan alleen na een proefrun met een gecontroleerde export. Er is niets opgeladen.");
  const doc = (summary.summary?.documents ?? []).find((d) => d.id === input.documentId);
  if (!doc || !doc.sha256) throw new Error("Dit document staat niet met een vingerafdruk in de export. Er is niets opgeladen.");
  if (!safeStoragePath(doc.path)) throw new Error("Het pad van dit document is ongeldig. Er is niets opgeladen.");
  if (input.bytes.byteLength === 0 || input.bytes.byteLength > MAX_STAGED_FILE_BYTES) throw new Error("Het bestand is leeg of groter dan 20 MB. Er is niets opgeladen.");
  if (input.bytes.byteLength !== doc.size) throw new Error(`De grootte klopt niet: de export verwacht ${doc.size} bytes. Er is niets opgeladen.`);
  if ((await sha256Hex(input.bytes)) !== doc.sha256) throw new Error("De inhoud wijkt af van het origineel in de export. Er is niets opgeladen.");
  const { data: employee, error: employeeError } = await db.from("tk_employees").select("id").eq("id", doc.employee_id).maybeSingle();
  if (employeeError || !employee) throw new Error("De medewerker van dit document bestaat niet in dit bedrijf. Er is niets opgeladen.");

  const existing = await objectState(db, doc.path);
  if (existing.present) {
    if (existing.sha256 !== doc.sha256) throw new Error("Op dit pad staat al een ander bestand. Het wordt niet overschreven. Er is niets opgeladen.");
    return { state: "already" as const, documentId: doc.id }; // Bruikbaar, maar niet van ons: er wordt niets vastgelegd.
  }
  const { data: reserved, error: reserveError } = await db.rpc("tk_import_file_reserve", { p_actor: actor, p_run: input.runId, p_document: doc.id, p_path: doc.path, p_sha256: doc.sha256, p_size: doc.size });
  const reservation = (reserved as { reservation?: string } | null)?.reservation;
  if (reserveError || !reservation) throw new Error(cutoverErrorMessage(reserveError));
  const settle = (objectId: string | null) => db.rpc("tk_import_file_settle", { p_actor: actor, p_reservation: reservation, p_object_id: objectId });
  let objectId: string | null = null;
  try {
    const { data, error: uploadError } = await db.storage.from(EMPLOYEE_DOCUMENT_BUCKET).upload(doc.path, input.bytes, { contentType: doc.mime, upsert: false });
    if (!uploadError) objectId = data?.id ?? null;
  } catch { /* onbekende afloop: nooit als eigen bestand beschouwen */ }
  if (!objectId) {
    await settle(null);
    throw new Error("Het opladen is mislukt of er stond intussen al een bestand. Er is niets vastgelegd of verwijderd. Start een nieuwe proefrun.");
  }
  const stored = await objectState(db, doc.path);
  if (!stored.present || stored.sha256 !== doc.sha256) {
    await settle(null);
    throw new Error("Het bestand op dit pad is intussen veranderd. Er is niets vastgelegd of verwijderd. Start een nieuwe proefrun.");
  }
  const { error: settleError } = await settle(objectId);
  if (settleError) throw new Error(cutoverErrorMessage(settleError));
  return { state: "staged" as const, documentId: doc.id };
}

/**
 * Overschakelen naar Werkbonnen. Leest eerst de stand, rekent dan elk document opnieuw na en laat de databank in één
 * vergrendelde transactie bevestigen dat stand, bewijs, bestanden en ouderdom van de export nog exact kloppen.
 */
export async function activateCutover(db: CutoverDb, actor: string, confirmation: string) {
  const fingerprint = await targetFingerprint(db, actor);
  const { data: runs, error } = await db.from("tk_import_runs").select("id,summary").eq("kind", "dry_run").order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1);
  const run = (runs as { id: string; summary?: { files?: FileProof[] } }[] | null)?.[0];
  if (error || !run) throw new Error("Er is nog geen proefrun. De oude tikklok blijft de klok.");
  const expected = run.summary?.files ?? [];
  const { files, broken } = await hashTargetFiles(expected, reader(db));
  if (broken.length > 0 || files.length !== expected.length || files.some((f) => expected.find((e) => e.path === f.path)?.sha256 !== f.sha256)) throw new Error(cutoverErrorMessage({ message: "TKC_FILES_CHANGED" }));
  const { data, error: activateError } = await db.rpc("tk_cutover_activate", { p_actor: actor, p_run: run.id, p_target_fingerprint: fingerprint, p_files: files, p_confirmation: confirmation });
  if (activateError) throw new Error(cutoverErrorMessage(activateError));
  return { ok: true as const, already: (data as { already?: boolean } | null)?.already === true };
}

export type ImportRun = { id: string; kind: "dry_run" | "apply" | "reconcile" | "exclude" | "rollback" | "activate"; category: string | null; plan_hash: string; to_insert: number; held: number; blockers: number; rows_written: number; created_at: string; source_exported_at: string | null; source_frozen_at: string | null; of_run: string | null; rolled_back: boolean; source_format: string | null; source_kind: string | null; proof_final: boolean; excluded?: { id: string; employee: string; clock_in: string; clock_out: string; reason: string; hash: string }[] | null };
export type Preflight = {
  writer: "standalone" | "integrated"; open_shifts: number; multiple_open: number; overlaps: number; foreign_rows: number; undecided: number; active_employees: number; logins: number; allowed: number;
  dry_run: null | { id: string; created_at: string; to_insert: number; held: number; blockers: number; source_exported_at: string | null; source_frozen_at: string | null; fresh: boolean; source_fresh: boolean; frozen: boolean; clean: boolean; current: boolean; source_format: string | null; source_kind: string | null; source_commit: string | null; source_confirmed: boolean };
  ready: boolean;
};
export type StagedFile = { path: string; document_id: string; kind: "reserved" | "staged" | "failed" | "removed"; byte_size: number; at: string; referenced: boolean; present: boolean };
export async function readCutoverState(client: CutoverRpc): Promise<{ runs: ImportRun[]; preflight: Preflight; files: StagedFile[] }> {
  const [runs, preflight, files] = await Promise.all([client.rpc("tk_import_state"), client.rpc("tk_cutover_preflight"), client.rpc("tk_import_file_state")]);
  for (const result of [runs, preflight, files]) if (result.error) throw new Error(cutoverErrorMessage(result.error));
  return { runs: (runs.data as ImportRun[] | null) ?? [], preflight: preflight.data as Preflight, files: (files.data as StagedFile[] | null) ?? [] };
}
