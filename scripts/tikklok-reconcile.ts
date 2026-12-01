/**
 * Dry run only. Compares two exported JSON files and writes a report; it has no database
 * connection, no apply mode and reads no environment variables.
 *
 *   bun scripts/tikklok-reconcile.ts --source bron.json --target werkbonnen.json \
 *       [--crosswalk koppeling.json] [--files paden.json] --out rapport.json
 *
 * The exports are made by the owner with the existing admin export of each app and stay on the
 * owner's machine. Keep them outside the project: they hold personal data.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { planReconciliation, reconciliationReport, type Crosswalk, type Snapshot } from "../src/lib/tikklok/reconcile";

const SOURCE_COMMIT = "59da15ae2fb9a1340fdfefa8de1db3db843a34a2";
const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) {
  const name = process.argv[i] ?? "", value = process.argv[i + 1];
  if (!["--source", "--target", "--crosswalk", "--files", "--out"].includes(name) || !value) { console.error(`Onbekende of onvolledige optie: ${name}`); process.exit(2); }
  if (/^[a-z]+:\/\//i.test(value)) { console.error("Alleen lokale bestanden; een adres of verbinding wordt geweigerd."); process.exit(2); }
  args.set(name, value);
}
const need = (name: string) => { const v = args.get(name); if (!v) { console.error(`Verplicht: ${name}`); process.exit(2); } return resolve(v); };
const read = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;
const sourcePath = need("--source"), targetPath = need("--target"), outPath = need("--out");
const projectRoot = resolve(import.meta.dirname, "..") + sep;
for (const p of [sourcePath, targetPath, outPath]) if (p.startsWith(projectRoot)) { console.error("Bewaar exports en rapporten buiten het project: ze horen niet in de broncode."); process.exit(2); }
if (existsSync(outPath)) { console.error("Het rapport bestaat al; kies een nieuwe naam zodat een eerder rapport bewaard blijft."); process.exit(2); }

const crosswalkPath = args.get("--crosswalk"), filesPath = args.get("--files");
const plan = planReconciliation({
  source: read<Snapshot>(sourcePath), target: read<Snapshot>(targetPath),
  ...(crosswalkPath ? { crosswalk: read<Crosswalk>(resolve(crosswalkPath)) } : {}),
  ...(filesPath ? { targetFiles: read<string[]>(resolve(filesPath)) } : {}),
});
writeFileSync(outPath, JSON.stringify(reconciliationReport(plan, { sourceCommit: SOURCE_COMMIT, generatedAt: new Date().toISOString() }), null, 2), { flag: "wx" });
for (const t of plan.tables) console.log(`${t.table.padEnd(34)} bron ${String(t.source).padStart(5)}  doel ${String(t.target).padStart(5)}  gelijk ${String(t.identical).padStart(5)}  nieuw ${String(t.toInsert).padStart(5)}  afwijkend ${t.differing}  overgeslagen ${t.skipped}`);
console.log(plan.blockers.length ? `\n${plan.blockers.length} punt(en) om na te kijken. Er is niets geschreven.` : "\nGeen open punten. Er is niets geschreven: dit is alleen een proefrun.");
process.exit(plan.blockers.length ? 1 : 0);
