import JSZip from "jszip";

export type TrialRows = Record<string, Record<string, string>[]>;
export type TrialImport = { name: string; contactEmail: string; rows: TrialRows };

/** CSV parser retains source strings, including leading zeroes and embedded JSON. */
export function trialCsv(text: string): Record<string, string>[] {
  const records: string[][] = [];
  let row: string[] = [], value = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && (c === "," || c === "\n")) {
      row.push(value.replace(/\r$/, "")); value = "";
      if (c === "\n") { records.push(row); row = []; }
    } else value += c;
  }
  if (quoted) throw new Error("Beschadigde CSV-inhoud.");
  if (value || row.length) { row.push(value); records.push(row); }
  const headers = records.shift();
  if (!headers) return [];
  return records.filter((r) => r.some(Boolean)).map((r) => {
    if (r.length !== headers.length) throw new Error("Onvolledige CSV-rij.");
    return Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ""]));
  });
}

export function validateTrial(rows: TrialRows): TrialImport {
  const permitted = new Set(["tenant", "customers", "products", "suppliers", "stock_moves", "settings", "company_profile", "tenant_counters", "user_roles"]);
  for (const [table, values] of Object.entries(rows)) {
    if (values.length && !permitted.has(table)) throw new Error(`Deze proefimport ondersteunt geen gegevens in ${table}; niets is overgezet.`);
    for (const r of values) {
      if (Object.keys(r).some((k) => /password|ciphertext|token|secret/i.test(k) && r[k])) throw new Error("De export bevat geheime gegevens.");
    }
  }
  const tenant = rows['tenant']?.[0];
  if (!tenant || rows['tenant']?.length !== 1 || !tenant['name'] || !tenant['contact_email']) throw new Error("Bedrijfsgegevens ontbreken.");
  for (const table of ["customers", "products", "suppliers", "settings", "company_profile"]) {
    if (rows[table]?.length !== 1) throw new Error(`Deze proefimport verwacht één rij in ${table}.`);
  }
  const sourceId = tenant['id'];
  for (const values of Object.values(rows)) for (const r of values) {
    if (r['tenant_id'] && r['tenant_id'] !== sourceId) throw new Error("De export bevat gegevens van meer dan één bedrijf.");
  }
  const product = rows['products']?.[0];
  for (const move of rows['stock_moves'] ?? []) {
    if (move['product_id'] !== product?.['id'] || !move['delta'] || !Number.isFinite(Number(move['delta']))) throw new Error("Voorraad verwijst niet naar het geëxporteerde product.");
  }
  return { name: tenant['name'], contactEmail: tenant['contact_email'], rows };
}

/** Read a bounded, checksummed export; source instructions are data, never executable. */
export async function readTrialZip(bytes: Uint8Array): Promise<{ payload: TrialImport; hash: string }> {
  if (bytes.byteLength > 2_000_000) throw new Error("Deze proefexport is te groot.");
  const zip = await JSZip.loadAsync(bytes);
  const files = Object.values(zip.files).filter((f) => !f.dir);
  if (files.length > 200 || files.some((f) => f.name.startsWith("/") || f.name.split("/").includes(".."))) throw new Error("Onveilige export.");
  const manifestFile = files.find((f) => f.name.endsWith("/manifest.json"));
  if (!manifestFile) throw new Error("Exportmanifest ontbreekt.");
  const root = manifestFile.name.slice(0, -"manifest.json".length);
  const read = async (name: string) => {
    const file = zip.file(root + name);
    if (!file) throw new Error(`Bestand ontbreekt: ${name}`);
    // JSZip's loaded ZIP metadata is checked before allocating decompressed bytes.
    const size = (file as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize;
    if (typeof size !== "number" || size > 2_000_000) throw new Error("Uitgepakte export is te groot.");
    return await file.async("uint8array");
  };
  const decode = (b: Uint8Array) => new TextDecoder().decode(b);
  const hashBytes = async (b: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(b).buffer))).map((n) => n.toString(16).padStart(2, "0")).join("");
  const checksums = decode(await read("checksums.sha256")).trim().split(/\r?\n/);
  const checked = new Map<string, Uint8Array>(); let total = 0;
  for (const line of checksums) {
    const match = /^([a-f0-9]{64})\s+\*?(.+)$/.exec(line);
    const expected = match?.[1], name = match?.[2];
    if (!expected || !name || name.startsWith("/") || name.split("/").includes("..") || checked.has(name)) throw new Error("Ongeldige bestandscontrole.");
    const b = await read(name); total += b.byteLength;
    if (total > 2_000_000 || await hashBytes(b) !== expected) throw new Error("De export komt niet overeen met zijn bestandscontroles.");
    checked.set(name, b);
  }
  const manifestBytes = checked.get("manifest.json");
  if (!manifestBytes) throw new Error("Manifest is niet gecontroleerd.");
  const manifest: unknown = JSON.parse(decode(manifestBytes));
  if (!manifest || typeof manifest !== "object" || !("format" in manifest) || manifest.format !== "lovable-tenant-trial-export-v1" || !("tables" in manifest) || !Array.isArray(manifest.tables)) throw new Error("Onbekende exportindeling.");
  const rows: TrialRows = {};
  for (const entry of manifest.tables) {
    if (!entry || typeof entry !== "object" || typeof entry.table !== "string" || typeof entry.csv !== "string" || typeof entry.rows !== "number") throw new Error("Ongeldig manifest.");
    const b = checked.get(entry.csv);
    if (!b) throw new Error("Tabel is niet gecontroleerd.");
    rows[entry.table] = trialCsv(decode(b));
    if (rows[entry.table]?.length !== entry.rows) throw new Error("Aantal rijen klopt niet.");
  }
  const tenantBytes = checked.get("data/tenant.csv");
  if (!tenantBytes) throw new Error("Bedrijf ontbreekt.");
  rows['tenant'] = trialCsv(decode(tenantBytes));
  return { payload: validateTrial(rows), hash: await hashBytes(bytes) };
}