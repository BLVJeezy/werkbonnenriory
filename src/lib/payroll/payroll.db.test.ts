import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPayrollDb, ids } from "@/test/payroll-db";
import type { PortalDb } from "@/test/employee-portal-db";

// Wegwerpdatabase in het geheugen, alleen verzonnen personen, rekeningen en bedragen.
let p: PortalDb;
const j = (v: unknown) => `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`;
const q = (v: string | null) => (v === null ? "NULL" : `'${v.replaceAll("'", "''")}'`);
const sha = (n: number) => n.toString(16).padStart(64, "0");
const admin = <T = Record<string, unknown>>(sql: string) => p.as<T>(ids.admin, sql);
const one = async <T>(rows: Promise<Record<string, unknown>[]>) => Object.values((await rows)[0] ?? {})[0] as T;
const denied = async (run: Promise<unknown>, code: string) => { await expect(run).rejects.toThrow(code); };

const rows = (n = 3, cents = 100000) => Array.from({ length: n }, (_, i) => ({ seq: i + 1, source_ref: `00${i}-1`, name: `Testpersoon ${i}`, amount_cents: cents + i, remittance: "/A/ Betaling loon", iban: "BE68539007547034", iban_valid: true, bic: "GKCCBEBB", street: "Straat 1", city: "3740 Bilzen" }));
const doc = (n: number, over: Record<string, unknown> = {}) => ({ source: "manual", file_name: "Opdrachtenlijst_test.pdf", sha256: sha(n), storage_path: `lists/${sha(n)}.pdf`, file_size: 1234, page_count: 1, trusted: true, ...over });
const list = (run: string, fp: number, r = rows(), over: Record<string, unknown> = {}) => ({ run_id: run, employer: "Fictief Bedrijf BV", expected_count: r.length, expected_total_cents: r.reduce((s, x) => s + x.amount_cents, 0), payer_iban: "BE32123456789002", payer_bic: "GEBABEBB", fingerprint: sha(fp), issues: [], ...over });
const ingest = (as: "admin" | "server" | string, d: object, l: object, r: object[]) => {
  const sql = `SELECT public.payroll_ingest_order_list(${j(d)}, ${j(l)}, ${j(r)})`;
  return one<{ status: string; list_id: string; version?: number }>(as === "admin" ? admin(sql) : as === "server" ? p.server(sql) : p.as(as, sql));
};
const XML = (tag = "a") => `<?xml version="1.0"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09"><PmtInf><BtchBookg>false</BtchBookg>${tag.repeat(200)}</PmtInf></Document>`;
const today = () => one<string>(p.server("SELECT ((now() AT TIME ZONE 'Europe/Brussels')::date + 2)::text"));
const register = (as: string, listId: string, date: string, count: number, total: number, xml = XML(), reason: string | null = null) =>
  one<{ created: boolean; file_id: string; xml: string; downloads: number; other_files?: number }>(p.as(as, `SELECT public.payroll_register_sepa('${listId}', '${date}', ${count}, ${total}, 'LOON-TEST', ${q(xml)}, ${q(reason)})`));
const total = (r = rows()) => r.reduce((s, x) => s + x.amount_cents, 0);
async function readyList(run: string, n: number) {
  const made = await ingest("admin", doc(n), list(run, n), rows());
  await admin(`SELECT public.payroll_classify_rows('${made.list_id}', NULL, 'salary')`);
  await admin(`SELECT public.payroll_approve_list('${made.list_id}', '2026-11-01', 'loon', 3, ${total()})`);
  return made.list_id;
}

beforeAll(async () => {
  p = await createPayrollDb();
  await admin(`SELECT public.payroll_save_settings(${j({ employer_no: "000123", payer_name: "Fictief Bedrijf BV", payer_iban: "BE32 1234 5678 9002", payer_bic: "GEBABEBB", payer_confirmed: true })})`);
}, 60_000);
afterAll(async () => { await p.close(); });

describe("toegang: standaard geweigerd", () => {
  const tables = ["payroll_settings", "payroll_documents", "payroll_order_lists", "payroll_order_rows", "payroll_sepa_files", "payroll_audit", "payroll_worker_crosswalk", "payroll_payslips"];
  it("shows no table to employees, crews, marketing or visitors", async () => {
    await ingest("admin", doc(900), list("RUN-ACCESS", 900), rows());
    for (const t of tables) {
      for (const user of [ids.userA, ids.userCrew, ids.userMarketingOnly, ids.stranger]) expect(await p.as(user, `SELECT * FROM public.${t}`)).toEqual([]);
      await expect(p.anon(`SELECT * FROM public.${t}`)).rejects.toThrow();
    }
    expect((await admin("SELECT * FROM public.payroll_order_rows")).length).toBeGreaterThan(0);
  });
  it("lets nobody write a table directly, not even the admin", async () => {
    await denied(admin("UPDATE public.payroll_order_rows SET amount_cents = 1"), "permission denied");
    await denied(admin("INSERT INTO public.payroll_worker_crosswalk VALUES ('000123','0007','" + ids.empA + "','" + ids.admin + "')"), "permission denied");
    await denied(admin("UPDATE public.payroll_settings SET intake_enabled = true"), "permission denied");
    await denied(admin("DELETE FROM public.payroll_audit"), "permission denied");
  });
  it("refuses every management function for non-admins", async () => {
    for (const user of [ids.userA, ids.userCrew, ids.userMarketingOnly]) {
      await denied(ingest(user, doc(901), list("RUN-X", 901), rows()), "PAY_FORBIDDEN");
      await denied(p.as(user, `SELECT public.payroll_save_settings('{}'::jsonb)`), "PAY_FORBIDDEN");
      await denied(p.as(user, `SELECT public.payroll_set_crosswalk('0007', '${ids.empA}')`), "PAY_FORBIDDEN");
      await denied(p.as(user, `SELECT public.payroll_classify_rows(gen_random_uuid(), NULL, 'salary')`), "PAY_FORBIDDEN");
      await denied(p.as(user, `SELECT public.payroll_download_sepa(gen_random_uuid())`), "PAY_FORBIDDEN");
      await denied(p.as(user, `SELECT public.payroll_mark_submitted(gen_random_uuid())`), "PAY_FORBIDDEN");
      await denied(p.as(user, `SELECT public.payroll_release_payslip(gen_random_uuid())`), "PAY_FORBIDDEN");
    }
    await expect(p.anon(`SELECT public.payroll_download_sepa(gen_random_uuid())`)).rejects.toThrow();
  });
  it("keeps intake and scheduler off until configured and switched on", async () => {
    expect(await admin("SELECT intake_enabled, scheduler_enabled FROM public.payroll_settings")).toEqual([{ intake_enabled: false, scheduler_enabled: false }]);
    await denied(admin(`SELECT public.payroll_save_settings(${j({ intake_enabled: true })})`), "PAY_INTAKE_NOT_CONFIGURED");
    await denied(admin(`SELECT public.payroll_save_settings(${j({ approved_senders: ["geen adres"] })})`), "PAY_SENDER_INVALID");
  });
});

describe("opdrachtenlijsten: versies en dubbels", () => {
  it("stores one list for the same file, also from the server intake and when sent twice at once", async () => {
    const [a, b] = await Promise.all([ingest("admin", doc(1), list("RUN-1", 1), rows()), ingest("server", doc(1), list("RUN-1", 1), rows())]);
    expect([a.status, b.status].sort()).toEqual(["created", "duplicate_file"]);
    expect(a.list_id).toBe(b.list_id);
    expect(await one<number>(admin("SELECT count(*)::int FROM public.payroll_order_lists WHERE run_id = 'RUN-1'"))).toBe(1);
  });
  it("recognises the same instructions in another file and adds no list", async () => {
    const again = await ingest("admin", doc(2), list("RUN-1", 1), rows());
    expect(again.status).toBe("duplicate_content");
    expect(await admin("SELECT status, reason FROM public.payroll_documents WHERE sha256 = '" + sha(2) + "'")).toEqual([{ status: "duplicate", reason: "same_instructions" }]);
    expect(await one<number>(admin("SELECT count(*)::int FROM public.payroll_order_rows r JOIN public.payroll_order_lists l ON l.id = r.list_id WHERE l.run_id = 'RUN-1'"))).toBe(3);
  });
  it("makes changed instructions a new version, keeps the old one visible but unusable", async () => {
    const v2 = await ingest("admin", doc(3), list("RUN-1", 3, rows(3, 100500)), rows(3, 100500));
    expect(v2).toMatchObject({ status: "created", version: 2 });
    expect(await admin("SELECT version, is_current, status FROM public.payroll_order_lists WHERE run_id = 'RUN-1' ORDER BY version")).toEqual([
      { version: 1, is_current: false, status: "superseded" }, { version: 2, is_current: true, status: "review" }]);
    expect(await one<unknown[]>(admin(`SELECT issues FROM public.payroll_order_lists WHERE id = '${v2.list_id}'`))).toEqual([{ code: "correction" }]);
    const old = await one<string>(admin("SELECT id FROM public.payroll_order_lists WHERE run_id = 'RUN-1' AND version = 1"));
    await denied(admin(`SELECT public.payroll_classify_rows('${old}', NULL, 'salary')`), "PAY_SUPERSEDED");
    await denied(admin(`SELECT public.payroll_approve_list('${old}', '2026-11-01', 'loon', 3, ${total()})`), "PAY_BLOCKED:superseded");
  });
});

describe("controle vóór een bestand", () => {
  it("blocks until every row is classified, totals reconcile and the owner retypes the control figures", async () => {
    const made = await ingest("admin", doc(10), list("RUN-10", 10), rows());
    const id = made.list_id;
    await denied(admin(`SELECT public.payroll_approve_list('${id}', '2026-11-01', 'loon', 3, ${total()})`), "PAY_BLOCKED:unclassified_rows");
    await denied(register(ids.admin, id, await today(), 3, total()), "PAY_NOT_READY");
    await admin(`SELECT public.payroll_classify_rows('${id}', NULL, 'salary')`);
    await denied(admin(`SELECT public.payroll_approve_list('${id}', '2026-11-01', 'loon', 2, ${total()})`), "PAY_CONTROL_MISMATCH");
    await denied(admin(`SELECT public.payroll_approve_list('${id}', '2026-11-01', 'loon', 3, ${total() + 1})`), "PAY_CONTROL_MISMATCH");
    await denied(admin(`SELECT public.payroll_approve_list('${id}', '2026-11-15', 'loon', 3, ${total()})`), "PAY_PERIOD_INVALID");
    await admin(`SELECT public.payroll_approve_list('${id}', '2026-11-01', 'loon', 3, ${total()})`);
    expect(await one<string>(admin(`SELECT status FROM public.payroll_order_lists WHERE id = '${id}'`))).toBe("ready");
    // Changing a classification afterwards sends the list back to review.
    const row = await one<string>(admin(`SELECT id FROM public.payroll_order_rows WHERE list_id = '${id}' AND seq = 2`));
    await admin(`SELECT public.payroll_classify_rows('${id}', ARRAY['${row}']::uuid[], 'director_fee')`);
    expect(await one<string>(admin(`SELECT status FROM public.payroll_order_lists WHERE id = '${id}'`))).toBe("review");
  });
  it.each([
    ["a missing total", { expected_total_cents: null }, {}, "total_or_count_missing"],
    ["a count that differs", { expected_count: 4 }, {}, "count_mismatch"],
    ["a total that differs", { expected_total_cents: 1 }, {}, "total_mismatch"],
    ["a parser issue", { issues: [{ code: "unexpected_line" }] }, {}, "open_issues"],
    ["an invalid IBAN", {}, { iban_valid: false }, "iban_invalid"],
    ["a missing run number", { run_id: "" }, {}, "run_id_missing"],
  ])("keeps a list with %s in review", async (_n, listOver, rowOver, blocker) => {
    const n = 20 + Math.floor(Math.random() * 1e6);
    const r = rows().map((x, i) => (i === 0 ? { ...x, ...rowOver } : x));
    const made = await ingest("admin", doc(n), list(`RUN-${n}`, n, r, listOver), r);
    await admin(`SELECT public.payroll_classify_rows('${made.list_id}', NULL, 'salary')`);
    await denied(admin(`SELECT public.payroll_approve_list('${made.list_id}', '2026-11-01', 'loon', 3, ${total(r)})`), blocker);
  });
  it("lets the owner accept identical rows or a correction, but no other issue", async () => {
    const made = await ingest("admin", doc(30), list("RUN-30", 30, rows(), { issues: [{ code: "duplicate_rows" }] }), rows());
    await admin(`SELECT public.payroll_classify_rows('${made.list_id}', NULL, 'salary')`);
    await denied(admin(`SELECT public.payroll_acknowledge_issue('${made.list_id}', 'total_mismatch')`), "PAY_ISSUE_BLOCKS");
    await denied(p.as(ids.userA, `SELECT public.payroll_acknowledge_issue('${made.list_id}', 'duplicate_rows')`), "PAY_FORBIDDEN");
    await admin(`SELECT public.payroll_acknowledge_issue('${made.list_id}', 'duplicate_rows')`);
    await admin(`SELECT public.payroll_approve_list('${made.list_id}', '2026-11-01', 'loon', 3, ${total()})`);
  });
});

describe("SEPA-bestand: één per lijst en uitvoering", () => {
  it("needs a confirmed payer account, a real near date and the exact control figures", async () => {
    const id = await readyList("RUN-40", 40);
    const day = await today();
    await denied(register(ids.admin, id, "2020-01-01", 3, total()), "PAY_DATE_INVALID");
    await denied(register(ids.admin, id, day, 2, total()), "PAY_CONTROL_MISMATCH");
    await denied(register(ids.admin, id, day, 3, total(), "<Document>pain.001.001.03</Document>"), "PAY_FILE_INVALID");
    await denied(register(ids.admin, id, day, 3, total(), XML().replace("false", "true")), "PAY_FILE_INVALID");
    await denied(register(ids.userA, id, day, 3, total()), "PAY_FORBIDDEN");
    await admin(`SELECT public.payroll_save_settings(${j({ payer_iban: "BE71096123456769" })})`);
    await denied(register(ids.admin, id, day, 3, total()), "PAY_PAYER_NOT_CONFIRMED");
    await admin(`SELECT public.payroll_save_settings(${j({ payer_iban: "BE32123456789002", payer_confirmed: true })})`);
    expect((await register(ids.admin, id, day, 3, total())).created).toBe(true);
  });
  it("returns the first file byte for byte on a repeat, also when asked twice at once, and logs it", async () => {
    const id = await readyList("RUN-41", 41);
    const day = await today();
    const [a, b] = await Promise.all([register(ids.admin, id, day, 3, total(), XML("a")), register(ids.admin, id, day, 3, total(), XML("b"))]);
    expect([a.created, b.created].sort()).toEqual([false, true]);
    expect(a.xml).toBe(b.xml);
    expect(a.file_id).toBe(b.file_id);
    const third = await register(ids.admin, id, day, 3, total(), XML("c"));
    expect(third).toMatchObject({ created: false, xml: a.xml, downloads: 3 });
    expect(await one<number>(admin(`SELECT count(*)::int FROM public.payroll_sepa_files WHERE list_id = '${id}'`))).toBe(1);
    expect(await admin(`SELECT action, count(*)::int AS n FROM public.payroll_audit WHERE list_id = '${id}' AND action LIKE 'sepa%' GROUP BY action ORDER BY action`)).toEqual([
      { action: "sepa_created", n: 1 }, { action: "sepa_downloaded_again", n: 2 }]);
    const again = await one<{ xml: string }>(admin(`SELECT public.payroll_download_sepa('${a.file_id}')`));
    expect(again.xml).toBe(a.xml);
    expect(await one<string>(admin(`SELECT xml_sha256 FROM public.payroll_sepa_files WHERE id = '${a.file_id}'`))).toMatch(/^[0-9a-f]{64}$/);
  });
  it("freezes the list once a file exists", async () => {
    const id = await readyList("RUN-42", 42);
    await register(ids.admin, id, await today(), 3, total());
    await denied(admin(`SELECT public.payroll_classify_rows('${id}', NULL, 'other')`), "PAY_FROZEN");
    await denied(admin(`SELECT public.payroll_approve_list('${id}', '2026-12-01', 'loon', 3, ${total()})`), "PAY_FROZEN");
  });
  it("gives no new file after 'ingediend' without an explicit reasoned exception", async () => {
    const id = await readyList("RUN-43", 43);
    const day = await today();
    const first = await register(ids.admin, id, day, 3, total());
    await denied(p.as(ids.userA, `SELECT public.payroll_mark_submitted('${first.file_id}')`), "PAY_FORBIDDEN");
    await admin(`SELECT public.payroll_mark_submitted('${first.file_id}')`);
    const other = await one<string>(p.server("SELECT ((now() AT TIME ZONE 'Europe/Brussels')::date + 5)::text"));
    await denied(register(ids.admin, id, other, 3, total()), "PAY_ALREADY_SUBMITTED");
    // The same configuration still returns the same file.
    expect((await register(ids.admin, id, day, 3, total(), XML("z"))).xml).toBe(first.xml);
    const exception = await register(ids.admin, id, other, 3, total(), XML("e"), "Bank weigerde het eerste bestand");
    expect(exception.created).toBe(true);
    expect(await admin(`SELECT detail FROM public.payroll_audit WHERE file_id = '${exception.file_id}' AND action = 'sepa_created'`)).toEqual([{ detail: "uitzondering: Bank weigerde het eerste bestand" }]);
    // Nothing anywhere says paid.
    const columns = await p.server<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name LIKE 'payroll_%'");
    expect(columns.some((c) => /paid|betaald/.test(c.column_name))).toBe(false);
  });
  it("refuses a file for a corrected version when an earlier version was already submitted", async () => {
    const id = await readyList("RUN-44", 44);
    const first = await register(ids.admin, id, await today(), 3, total());
    await admin(`SELECT public.payroll_mark_submitted('${first.file_id}')`);
    const r2 = rows(3, 100900);
    const v2 = await ingest("admin", doc(45), list("RUN-44", 45, r2), r2);
    await admin(`SELECT public.payroll_classify_rows('${v2.list_id}', NULL, 'salary')`);
    await admin(`SELECT public.payroll_acknowledge_issue('${v2.list_id}', 'correction')`);
    await admin(`SELECT public.payroll_approve_list('${v2.list_id}', '2026-11-01', 'loon', 3, ${total(r2)})`);
    await denied(register(ids.admin, v2.list_id, await today(), 3, total(r2)), "PAY_EARLIER_VERSION_SUBMITTED");
    // The superseded version can still be downloaded again, never regenerated.
    await denied(register(ids.admin, id, await one<string>(p.server("SELECT ((now() AT TIME ZONE 'Europe/Brussels')::date + 9)::text")), 3, total()), "PAY_");
    expect((await one<{ xml: string }>(admin(`SELECT public.payroll_download_sepa('${first.file_id}')`))).xml).toBe(first.xml);
  });
});

describe("loonbrieven: alleen de eigen, alleen na bevestigde koppeling", () => {
  const slipDoc = (n: number, over = {}) => ({ source: "mail", message_id: `m${n}`, attachment_id: `a${n}`, file_name: "Loonbrief_2026_11.pdf", sha256: sha(n), storage_path: `slips/src/${sha(n)}.pdf`, file_size: 999, page_count: 2, trusted: true, ...over });
  const slipRow = (n: number, worker: string, over = {}) => ({ employer_no: "000123", worker_no: worker, period_from: "2026-11-01", period_to: "2026-11-30", storage_path: `slips/${sha(n)}.pdf`, file_size: 500, page_count: 1, sha256: sha(n), ...over });
  const ingestSlips = (d: object, s: object[]) => one<{ status: string; slips: { id?: string; status: string }[] }>(p.server(`SELECT public.payroll_ingest_payslips(${j(d)}, ${j(s)})`));
  const mine = (user: string) => p.as<{ id: string; version: number; is_current: boolean }>(user, "SELECT id, version, is_current FROM public.tk_my_payslips()");
  let slipA = "", slipB = "";

  it("holds everything while no worker number is confirmed", async () => {
    const res = await ingestSlips(slipDoc(500), [slipRow(501, "0007"), slipRow(502, "0008")]);
    expect(res.slips.map((s) => s.status)).toEqual(["review", "review"]);
    expect(await mine(ids.userA)).toEqual([]);
    expect(await admin("SELECT reason FROM public.payroll_payslips ORDER BY worker_no")).toEqual([{ reason: "unknown_worker" }, { reason: "unknown_worker" }]);
    await p.server(`INSERT INTO storage.objects (bucket_id, name) VALUES ('payroll-private', 'slips/${sha(501)}.pdf'), ('payroll-private', 'slips/${sha(502)}.pdf'), ('payroll-private', 'slips/src/${sha(500)}.pdf')`);
  });
  it("publishes after the owner confirms the number, to that person only", async () => {
    expect(await one<number>(admin(`SELECT public.payroll_set_crosswalk('0007', '${ids.empA}')`))).toBe(1);
    expect(await one<number>(admin(`SELECT public.payroll_set_crosswalk('0008', '${ids.empB}')`))).toBe(1);
    const a = await mine(ids.userA), b = await mine(ids.userB);
    expect(a).toHaveLength(1); expect(b).toHaveLength(1);
    slipA = a[0]!.id; slipB = b[0]!.id;
    expect(slipA).not.toBe(slipB);
    for (const user of [ids.userCrew, ids.userMarketingOnly, ids.userMarketingEmployee, ids.stranger, ids.userInactive]) expect(await mine(user)).toEqual([]);
    await expect(p.anon("SELECT * FROM public.tk_my_payslips()")).rejects.toThrow();
  });
  it("refuses another person's payslip ID and file, also straight from storage", async () => {
    expect(await p.as(ids.userA, `SELECT * FROM public.tk_my_payslip_file('${slipB}')`)).toEqual([]);
    expect(await p.as(ids.userB, `SELECT * FROM public.tk_my_payslip_file('${slipB}')`)).toHaveLength(1);
    const seen = (user: string) => p.as<{ name: string }>(user, "SELECT name FROM storage.objects WHERE bucket_id = 'payroll-private' ORDER BY name");
    expect(await seen(ids.userA)).toEqual([{ name: `slips/${sha(501)}.pdf` }]);
    expect(await seen(ids.userB)).toEqual([{ name: `slips/${sha(502)}.pdf` }]);
    expect(await seen(ids.userCrew)).toEqual([]);
    expect(await seen(ids.userMarketingOnly)).toEqual([]);
    expect((await seen(ids.admin)).length).toBe(3);
    // The batch source file is never visible to an employee, and nobody but the admin can add or change files.
    expect((await seen(ids.userA)).some((o) => o.name.includes("/src/"))).toBe(false);
    await denied(p.as(ids.userA, "INSERT INTO storage.objects (bucket_id, name) VALUES ('payroll-private', 'x.pdf')"), "row-level security");
    expect(await p.as(ids.userA, "UPDATE storage.objects SET name = 'y' WHERE bucket_id = 'payroll-private' RETURNING name")).toEqual([]);
  });
  it("never rebinds a number to another person, nor a person to a second number", async () => {
    await denied(admin(`SELECT public.payroll_set_crosswalk('0007', '${ids.empB}')`), "PAY_WORKER_CONFLICT");
    await denied(admin(`SELECT public.payroll_set_crosswalk('0099', '${ids.empA}')`), "PAY_EMPLOYEE_HAS_OTHER_NUMBER");
  });
  it("holds a payslip of another employer and one from an unproven source", async () => {
    const other = await ingestSlips(slipDoc(510), [slipRow(511, "0007", { employer_no: "999999" })]);
    expect(other.slips[0]?.status).toBe("review");
    const untrusted = await ingestSlips(slipDoc(520, { trusted: false }), [slipRow(521, "0007", { period_from: "2026-10-01", period_to: "2026-10-31" })]);
    expect(untrusted.slips[0]?.status).toBe("review");
    expect(await admin("SELECT reason FROM public.payroll_payslips WHERE sha256 IN ('" + sha(511) + "','" + sha(521) + "') ORDER BY sha256")).toEqual([{ reason: "employer_mismatch" }, { reason: "untrusted_source" }]);
    expect(await mine(ids.userA)).toHaveLength(1);
    // The owner can release the unproven one after looking at it; the foreign employer stays held.
    await admin(`SELECT public.payroll_release_payslip('${untrusted.slips[0]!.id}')`);
    await denied(admin(`SELECT public.payroll_release_payslip('${other.slips[0]!.id}')`), "PAY_CANNOT_RELEASE");
    expect(await mine(ids.userA)).toHaveLength(2);
  });
  it("shows a correction as a new version next to the superseded one, and ignores the same file twice", async () => {
    const v2 = await ingestSlips(slipDoc(530), [slipRow(531, "0007")]);
    expect(v2.slips[0]?.status).toBe("published");
    expect((await mine(ids.userA)).filter((s) => s.id === slipA || s.id === v2.slips[0]!.id).map((s) => [s.version, s.is_current]).sort()).toEqual([[1, false], [2, true]]);
    expect((await ingestSlips(slipDoc(530), [slipRow(531, "0007")])).status).toBe("duplicate_file");
    expect((await ingestSlips(slipDoc(540), [slipRow(531, "0007")])).slips).toEqual([{ status: "duplicate" }]);
  });
  it("hides a revoked payslip at once and never brings an older one back as current", async () => {
    const current = (await mine(ids.userA)).find((s) => s.is_current && s.version === 2)!;
    await denied(p.as(ids.userA, `SELECT public.payroll_revoke_payslip('${current.id}')`), "PAY_FORBIDDEN");
    await admin(`SELECT public.payroll_revoke_payslip('${current.id}')`);
    expect((await mine(ids.userA)).some((s) => s.id === current.id)).toBe(false);
    expect(await p.as(ids.userA, `SELECT * FROM public.tk_my_payslip_file('${current.id}')`)).toEqual([]);
    expect((await mine(ids.userA)).find((s) => s.id === slipA)).toMatchObject({ is_current: false });
  });
  it("closes access the moment the employee is switched off, and keeps the files for the admin", async () => {
    await p.server(`UPDATE public.tk_employees SET active = false WHERE id = '${ids.empB}'`);
    expect(await mine(ids.userB)).toEqual([]);
    expect(await p.as(ids.userB, `SELECT * FROM public.tk_my_payslip_file('${slipB}')`)).toEqual([]);
    expect(await p.as(ids.userB, "SELECT name FROM storage.objects WHERE bucket_id = 'payroll-private'")).toEqual([]);
    expect(await one<number>(admin(`SELECT count(*)::int FROM public.payroll_payslips WHERE id = '${slipB}'`))).toBe(1);
    await p.server(`UPDATE public.tk_employees SET active = true WHERE id = '${ids.empB}'`);
  });
  it("stores a held document with a reason and nothing personal", async () => {
    const res = await one<{ status: string }>(p.server(`SELECT public.payroll_quarantine_document(${j({ kind: "payslip", ...slipDoc(550) })}, 'director_fee')`));
    expect(res.status).toBe("quarantined");
    expect(await one<number>(admin("SELECT count(*)::int FROM public.payroll_payslips WHERE document_id = (SELECT id FROM public.payroll_documents WHERE sha256 = '" + sha(550) + "')"))).toBe(0);
    const columns = (await p.server<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name LIKE 'payroll_%'")).map((c) => c.column_name);
    expect(columns.some((c) => /rijksregister|national|insz|birth|wage|gross|net/.test(c))).toBe(false);
    const audit = JSON.stringify(await admin("SELECT detail FROM public.payroll_audit"));
    expect(audit).not.toMatch(/BE\d{14}|Testpersoon/);
  });
});
