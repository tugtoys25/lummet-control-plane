#!/usr/bin/env node
// Restore drill for ADS_DB: load a SQL export into a scratch database and prove it is usable.
//   node scripts/ads-restore-drill.mjs --dump ads.sql [--report file.md]   a real export (wrangler d1 export)
//   node scripts/ads-restore-drill.mjs [--report file.md]                  self-test with generated data
import { readFileSync, writeFileSync } from "node:fs";
import { createTestDb } from "../test/support/d1-shim.js";
import { reconcile } from "../worker/repositories/adnet-payouts.js";
import { expectedObjects, ROOT } from "./ads-pipeline.mjs";

const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] : ""; };
const tables = (db) => db._raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'adnet_%' ORDER BY name").all().map((r) => r.name);
const counts = (db) => Object.fromEntries(tables(db).map((n) => [n, db._raw.prepare(`SELECT COUNT(*) AS n FROM ${n}`).get().n]));
const literal = (v) => (v === null ? "NULL" : typeof v === "number" || typeof v === "bigint" ? String(v) : v instanceof Uint8Array ? `X'${Buffer.from(v).toString("hex")}'` : `'${String(v).replaceAll("'", "''")}'`);

/** Schema (tables), rows, then indexes and triggers, the same order a database export uses. */
function dump(db) {
  const master = db._raw.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'").all();
  const out = master.filter((m) => m.type === "table").map((m) => `${m.sql};`);
  for (const m of master.filter((x) => x.type === "table")) for (const row of db._raw.prepare(`SELECT * FROM ${m.name}`).all()) out.push(`INSERT INTO ${m.name} (${Object.keys(row).join(",")}) VALUES (${Object.values(row).map(literal).join(",")});`);
  return out.concat(master.filter((m) => m.type !== "table").map((m) => `${m.sql};`)).join("\n");
}

let sql, source = null;
if (arg("dump")) sql = readFileSync(arg("dump"), "utf8");
else {
  const quiet = console.log; console.log = () => {}; console.warn = () => {};
  const { setup } = await import("../test/support/ads-chain.js");
  const t = await setup(); const code = (await t.link(await t.activeCampaign(), "site_long")).code;
  for (let i = 0; i < 25; i++) await t.click(code, { ip_hash: i.toString(16).padStart(64, "0") });
  console.log = quiet; source = counts(t.ads); sql = dump(t.ads);
}
const started = performance.now();
const db = createTestDb(); db._exec(sql);
const restored = counts(db), problems = [];
const present = new Set(db._raw.prepare("SELECT type, name FROM sqlite_master").all().map((r) => `${r.type}:${r.name}`));
for (const m of expectedObjects(ROOT)) for (const o of m.objects) {
  const found = o.type === "column" ? db._raw.prepare(`PRAGMA table_info(${o.table})`).all().some((c) => c.name === o.name) : present.has(`${o.type}:${o.name}`);
  if (!found) problems.push(`missing ${o.type} ${o.table ? `${o.table}.` : ""}${o.name} (${m.name})`);
}
if (source) for (const [name, n] of Object.entries(source)) if (restored[name] !== n) problems.push(`${name}: ${n} rows exported, ${restored[name] ?? 0} restored`);
let money = null;
if (!problems.length) { money = await reconcile(db); if (money.issues.length) problems.push(`money reconciliation: ${money.issues.length} mismatch(es)`); }
const text = `# Partner Ads restore drill

Run: ${new Date().toISOString()} · source: ${arg("dump") ? "SQL export file" : "generated self-test data (not a live database)"} · load and checks took ${((performance.now() - started) / 1000).toFixed(2)} s

Result: **${problems.length ? "FAIL" : "PASS"}** · tables: ${Object.keys(restored).length} · rows: ${Object.values(restored).reduce((a, b) => a + b, 0)} · reconciliation: ${money ? (money.issues.length ? "mismatch" : "all agree") : "not run"}
${problems.length ? `\n${problems.map((p) => `- ${p}`).join("\n")}\n` : ""}`;
console.log(text);
if (arg("report")) writeFileSync(arg("report"), text);
process.exit(problems.length ? 1 : 0);
