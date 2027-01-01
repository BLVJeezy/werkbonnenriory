/* eslint-disable @typescript-eslint/no-explicit-any */
/** Kleine databank in het geheugen met de filters die de tijdklok gebruikt, en net als de echte hoogstens 1000 rijen per antwoord. */
type Row = Record<string, any>;
const cmp = (a: any, b: any) => {
  const time = (v: any) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) ? Date.parse(v) : null);
  const x = time(a) ?? a, y = time(b) ?? b;
  return x < y ? -1 : x > y ? 1 : 0;
};
const OPS: Record<string, (v: any, w: any) => boolean> = {
  eq: (v, w) => v === w, neq: (v, w) => v !== w, is: (v, w) => (v ?? null) === (w === "null" ? null : w),
  gte: (v, w) => v != null && cmp(v, w) >= 0, gt: (v, w) => v != null && cmp(v, w) > 0, lte: (v, w) => v != null && cmp(v, w) <= 0, lt: (v, w) => v != null && cmp(v, w) < 0,
};
export function fakeDb(tables: Record<string, Row[]>, admins: string[] = []) {
  let next = 0;
  const writes: { table: string; kind: string; rows: Row[] }[] = [];
  const from = (table: string) => {
    const store = (tables[table] ??= []);
    const tests: ((r: Row) => boolean)[] = [], orders: [string, boolean][] = [];
    let span: [number, number] = [0, 999], one = false, run: (() => Row[]) | null = null;
    const hit = () => store.filter((r) => tests.every((t) => t(r)));
    const settle = () => {
      let rows = run ? run() : hit();
      for (const [c, asc] of [...orders].reverse()) rows = [...rows].sort((a, b) => cmp(a[c], b[c]) * (asc ? 1 : -1));
      rows = rows.slice(span[0], Math.min(span[1] + 1, span[0] + 1000)).map((r) => ({ ...r }));
      return { data: one ? rows[0] ?? null : rows, error: null };
    };
    const write = (kind: string, apply: () => Row[]) => { run = () => { const rows = apply(); writes.push({ table, kind, rows }); return rows; }; return q; };
    const q: any = {
      select: () => q, setHeader: () => q,
      filter: (c: string, op: string, w: any) => { const neg = op.startsWith("not."), name = op.replace("not.", ""); tests.push((r) => OPS[name]!(r[c], w) !== neg); return q; },
      not: (c: string, op: string, w: any) => { tests.push((r) => !OPS[op]!(r[c], w)); return q; },
      in: (c: string, list: any[]) => { tests.push((r) => list.includes(r[c])); return q; },
      or: (text: string) => {
        const parts = text.match(/\w+\.\w+\.("[^"]*"|[^,]+)/g)!.map((p) => { const [, c, op, v] = /^(\w+)\.(\w+)\.(.*)$/.exec(p)!; return (r: Row) => OPS[op!]!(typeof r[c!] === "boolean" ? String(r[c!]) : r[c!], v!.replace(/"/g, "")); });
        tests.push((r) => parts.some((p) => p(r))); return q;
      },
      order: (c: string, o?: { ascending?: boolean }) => { orders.push([c, o?.ascending !== false]); return q; },
      range: (a: number, b: number) => { span = [a, b]; return q; }, limit: (n: number) => { span = [0, n - 1]; return q; },
      maybeSingle: () => { one = true; return q; }, single: () => { one = true; return q; },
      insert: (v: Row | Row[]) => write("insert", () => { const rows = [v].flat().map((r) => ({ id: `new${++next}`, tenant_id: tables["tk_employees"]?.find((e) => e["id"] === r["employee_id"])?.["tenant_id"], ...r })); store.push(...rows); return rows; }),
      upsert: (v: Row | Row[], o?: { onConflict?: string; ignoreDuplicates?: boolean }) => write("upsert", () => [v].flat().flatMap((row) => {
        const have = o?.onConflict && store.find((r) => o.onConflict!.split(",").every((c) => r[c] === row[c]));
        if (have) return o?.ignoreDuplicates ? [] : [Object.assign(have, row)];
        store.push({ ...row }); return [row];
      })),
      update: (v: Row) => write("update", () => hit().map((r) => Object.assign(r, v))),
      delete: () => write("delete", () => { const gone = hit(); for (const r of gone) store.splice(store.indexOf(r), 1); return gone; }),
      then: (ok: any, fail: any) => Promise.resolve().then(settle).then(ok, fail),
    };
    for (const op of Object.keys(OPS)) q[op] = (c: string, w: any) => { tests.push((r) => OPS[op]!(r[c], w)); return q; };
    return q;
  };
  return { from, tables, writes, rpc: async (fn: string, args: Row) => ({ data: fn === "has_role" && admins.includes(args["_user_id"]), error: null }) };
}
