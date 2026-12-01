/** Test-only database client for the payroll server code: every call runs as the given fictional user against the in-memory database. */
import type { PortalDb } from "./employee-portal-db";
import type { PayrollClient } from "../lib/payroll/payroll.server";

const lit = (v: unknown): string =>
  v === null || v === undefined ? "NULL"
  : Array.isArray(v) && v.every((x) => typeof x === "string") && v.every((x) => /^[0-9a-f-]{36}$/.test(x as string)) ? `ARRAY[${v.map((x) => `'${x}'`).join(",")}]::uuid[]`
  : typeof v === "object" ? `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`
  : typeof v === "number" || typeof v === "boolean" ? String(v)
  : `'${String(v).replaceAll("'", "''")}'`;
const text = (v: unknown): unknown => (v instanceof Date ? (v.toISOString().endsWith("T00:00:00.000Z") ? v.toISOString().slice(0, 10) : v.toISOString()) : v);
const SCALAR = /^payroll_|^has_role$/;

export function payrollClient(p: PortalDb, user: string | "server", files = new Map<string, Uint8Array>()): PayrollClient & { files: Map<string, Uint8Array>; signed: string[] } {
  const run = <T,>(sql: string) => (user === "server" ? p.server<T>(sql) : p.as<T>(user, sql));
  const signed: string[] = [];
  return {
    files, signed,
    async rpc(name, args = {}) {
      try {
        const rows = await run<Record<string, unknown>>(`SELECT * FROM public.${name}(${Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}`).join(", ")})`);
        const plain = JSON.parse(JSON.stringify(rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, text(v)])))));
        return { data: SCALAR.test(name) ? plain[0]?.[name] ?? null : plain, error: null };
      } catch (e) { return { data: null, error: { message: String(e) } }; }
    },
    storage: { from: (bucket) => ({
      async upload(path, body) {
        try {
          if (files.has(path)) return { error: { message: "The resource already exists", statusCode: "409" } };
          await run(`INSERT INTO storage.objects (bucket_id, name) VALUES ('${bucket}', '${path}')`);
          files.set(path, body);
          return { error: null };
        } catch (e) { return { error: { message: String(e) } }; }
      },
      // Signing is checked like the real storage service: only an object the caller may read can be signed.
      async createSignedUrl(path, seconds, options) {
        const rows = await run(`SELECT 1 FROM storage.objects WHERE bucket_id = '${bucket}' AND name = '${path}'`);
        if (rows.length === 0) return { data: null, error: { message: "Object not found" } };
        signed.push(path);
        return { data: { signedUrl: `/fixture-file/${encodeURIComponent(path)}?t=${seconds}${options?.download ? `&download=${encodeURIComponent(options.download)}` : ""}` }, error: null };
      },
    }) },
  };
}
