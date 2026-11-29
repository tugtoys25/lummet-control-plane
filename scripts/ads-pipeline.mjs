#!/usr/bin/env node
// Partner Ads pipeline: everything docs/ADNET_PHASE*.md asked a person to do for ADS_DB and lummet-ads.
//
//   node scripts/ads-pipeline.mjs check                          offline: migrations apply to a scratch database and match the baseline
//   node scripts/ads-pipeline.mjs prepare  --env <e> [--no-create]  find or create ADS_DB, write the generated wrangler configs
//   node scripts/ads-pipeline.mjs status   --env <e>             read only: what is applied, pending or inconsistent
//   node scripts/ads-pipeline.mjs migrate  --env <e>             preflight, Time Travel bookmark, apply, verify
//   node scripts/ads-pipeline.mjs baseline --env <e>             record hand-applied migrations (only after checking their objects exist)
//   node scripts/ads-pipeline.mjs secrets  --env <e>             put the Partner Ads key on both Workers (deploy lummet-ads first)
//   node scripts/ads-pipeline.mjs smoke    --env <e>             the deployed lummet-ads Worker answers and has its database
// <e> is staging or production. History is wrangler's own d1_migrations table, so earlier manual `migrations apply` runs count.
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateKekMaterial, activeKeyId } from "../worker/crypto.js";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const CP_OUT = "wrangler.ads.generated.jsonc";
export const ADS_OUT = "lummet-ads/wrangler.generated.jsonc";
const MIG_DIR = "migrations-ads";
const BASELINE = "docs/ads-migrations-baseline.json";
const NAMES = { production: { db: "lummet-ads-db", worker: "lummet-ads" }, staging: { db: "lummet-ads-db-staging", worker: "lummet-ads-staging" } };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const realId = (id) => typeof id === "string" && UUID.test(id) && !/^0{8}-0{4}-0{4}-0{4}-/.test(id);

// ---------- config
export function parseJsonc(text) {
  let out = "", str = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (str) { out += c; if (c === "\\") out += text[++i]; else if (c === '"') str = false; continue; }
    if (c === '"') { str = true; out += c; continue; }
    if (c === "/" && text[i + 1] === "/") { while (i < text.length && text[i] !== "\n") i++; out += "\n"; continue; }
    if (c === "/" && text[i + 1] === "*") { const end = text.indexOf("*/", i + 2); i = end < 0 ? text.length : end + 1; continue; }
    if (c === "}" || c === "]") out = out.replace(/,(\s*)$/, "$1"); // trailing comma
    out += c;
  }
  return JSON.parse(out);
}
const readConfig = (root, file) => parseJsonc(readFileSync(path.join(root, file), "utf8"));
const section = (config, env) => {
  if (env === "production") return config;
  if (!config.env?.staging) throw new Error("wrangler.jsonc has no env.staging section");
  return config.env.staging;
};
const bindingIn = (sec, name) => (sec?.d1_databases || []).find((d) => d.binding === name);

export function parseRoutes(raw, forbiddenHosts) {
  return String(raw || "").split(",").map((s) => s.trim()).filter(Boolean).map((entry) => {
    const host = entry.split("/")[0].toLowerCase();
    if (!/^[a-z0-9*]([a-z0-9*.-]*[a-z0-9])?$/.test(host) || !host.includes(".")) throw new Error(`ADS_ROUTES entry is not a hostname or route pattern: ${entry}`);
    const bare = host.replace(/^\*\.?/, "");
    if (forbiddenHosts.includes(bare)) throw new Error(`ADS_ROUTES must never point at the control plane (${bare})`);
    return entry.includes("/") ? entry : { pattern: host, custom_domain: true };
  });
}

export function buildConfigs({ env, databaseId, databaseName, cp, ads, routes = "" }) {
  const control = structuredClone(cp);
  const sec = section(control, env);
  const entry = { binding: "ADS_DB", database_name: databaseName, database_id: databaseId, migrations_dir: MIG_DIR };
  const dbs = (sec.d1_databases || []).filter((d) => d.binding !== "ADS_DB");
  if (dbs.some((d) => d.database_id === databaseId || d.database_name === databaseName)) throw new Error("ADS_DB must be its own database, not the control-plane one");
  sec.d1_databases = [...dbs, entry];

  const forbidden = [cp, cp.env?.staging].flatMap((s) => (s?.routes || []).map((r) => String(r.pattern || r).split("/")[0]));
  const worker = structuredClone(ads);
  delete worker.env;
  worker.name = NAMES[env].worker;
  worker.workers_dev = true;
  worker.d1_databases = [{ ...entry, migrations_dir: `../${MIG_DIR}` }];
  // Must match the control plane, or lummet-ads cannot read the site keys it stored.
  const vars = {};
  for (const k of ["CREDENTIAL_ENCRYPTION_FORMAT", "CREDENTIAL_KEK_STRICT"]) if (sec.vars?.[k] !== undefined) vars[k] = sec.vars[k];
  worker.vars = { ...(env === "production" ? worker.vars : {}), ...vars };
  const wanted = parseRoutes(routes, forbidden);
  if (wanted.length) worker.routes = wanted;
  else if (env !== "production") delete worker.routes; // never let staging take over production domains
  return { control, worker };
}

// ---------- Cloudflare API
export async function cfApi(pathname, { env = process.env, fetchImpl = fetch, method = "GET", body } = {}) {
  const token = env.CLOUDFLARE_API_TOKEN, account = env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !account) throw new Error("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required");
  const r = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}${pathname}`, {
    method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20000),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }
  });
  const json = await r.json().catch(() => null);
  if (!r.ok || json?.success !== true) throw new Error(`Cloudflare API ${method} ${pathname.split("?")[0]} failed (HTTP ${r.status}; codes ${(json?.errors || []).map((e) => e.code).join(",") || "unknown"})`);
  return json.result;
}

export async function resolveDatabase({ env, cp, processEnv = process.env, fetchImpl = fetch, create = true }) {
  const committed = bindingIn(section(cp, env), "ADS_DB");
  const name = committed?.database_name || NAMES[env].db;
  let id = processEnv.ADS_D1_DATABASE_ID || (realId(committed?.database_id) ? committed.database_id : "");
  if (!id) {
    const call = { env: processEnv, fetchImpl };
    const listed = await cfApi(`/d1/database?name=${encodeURIComponent(name)}&per_page=100`, call);
    id = (listed || []).find((d) => d.name === name)?.uuid || "";
    if (!id) {
      if (!create) throw new Error(`D1 database ${name} does not exist yet (run the migrate action to create it)`);
      id = (await cfApi("/d1/database", { ...call, method: "POST", body: { name } }))?.uuid || "";
      console.log(`Created D1 database ${name}`);
    } else console.log(`Using existing D1 database ${name}`);
  }
  if (!realId(id)) throw new Error("Could not resolve a valid ADS_DB database id");
  if (env === "staging") {
    const prod = bindingIn(cp, "ADS_DB");
    if (name === NAMES.production.db || id === prod?.database_id) throw new Error("Staging must not use the production ADS_DB");
  }
  return { id, name };
}

// ---------- migrations
export const migrationFiles = (root) => readdirSync(path.join(root, MIG_DIR)).filter((f) => f.endsWith(".sql")).sort();

/** The schema objects each migration leaves behind: used to compare history with what is really in the database. */
export function expectedObjects(root) {
  const plan = migrationFiles(root).map((name) => {
    const sql = readFileSync(path.join(root, MIG_DIR, name), "utf8").replace(/--[^\n']*(?=\n|$)/g, "");
    if (/\b(DROP\s+(TABLE|INDEX|TRIGGER|COLUMN)|RENAME\s+(TO|COLUMN))\b/i.test(sql)) throw new Error(`${name}: DROP/RENAME is not allowed (ADS migrations are additive only)`);
    const objects = [];
    for (const m of sql.matchAll(/^\s*CREATE\s+(?:UNIQUE\s+)?(TABLE|INDEX|TRIGGER|VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?(\w+)/gim)) objects.push({ type: m[1].toLowerCase(), name: m[2] });
    for (const m of sql.matchAll(/^\s*ALTER\s+TABLE\s+(\w+)\s+ADD\s+(?:COLUMN\s+)?(\w+)/gim)) objects.push({ type: "column", table: m[1], name: m[2] });
    return { name, objects };
  });
  return plan;
}

/** applied | pending | needs-baseline | partial | drift (recorded but objects missing) */
export function classify(plan, { recorded, objects, columns }) {
  const unknown = [...recorded].filter((n) => !plan.some((p) => p.name === n));
  const rows = plan.map((p) => {
    const missing = p.objects.filter((o) => o.type === "column" ? !columns.get(o.table)?.has(o.name) : !objects.has(`${o.type}:${o.name}`));
    const present = p.objects.length - missing.length;
    let state;
    if (recorded.has(p.name)) state = missing.length ? "drift" : "applied";
    else if (!present) state = "pending";
    else state = missing.length ? "partial" : "needs-baseline";
    return { name: p.name, state, missing: missing.map((o) => o.table ? `${o.table}.${o.name}` : o.name) };
  });
  const errors = unknown.map((n) => `database records a migration this code does not have: ${n}`);
  for (const r of rows) if (r.state === "drift" || r.state === "partial") errors.push(`${r.name}: ${r.state}, missing ${r.missing.join(", ")}`);
  const firstOpen = rows.findIndex((r) => r.state === "pending");
  if (firstOpen >= 0) for (const r of rows.slice(firstOpen)) if (r.state === "applied" || r.state === "needs-baseline") errors.push(`${r.name} is in the database but the earlier ${rows[firstOpen].name} is not`);
  return { rows, errors };
}

function wrangler(args, { input, inherit = false } = {}) {
  const bin = process.env.ADS_WRANGLER_BIN;
  return execFileSync(bin || "npx", bin ? args : ["wrangler", ...args], { cwd: ROOT, encoding: "utf8", input, stdio: inherit ? "inherit" : ["pipe", "pipe", "pipe"] });
}
const scope = (env, config = CP_OUT) => ["--config", config, ...(env === "staging" && config === CP_OUT ? ["--env", "staging"] : [])];
const query = (env, sql) => JSON.parse(wrangler(["d1", "execute", "ADS_DB", "--remote", "--json", "--command", sql, ...scope(env)]))[0]?.results || [];

function inspect(env) {
  const plan = expectedObjects(ROOT);
  const master = query(env, "SELECT type, name FROM sqlite_master");
  const objects = new Set(master.map((r) => `${r.type}:${r.name}`));
  const recorded = new Set(objects.has("table:d1_migrations") ? query(env, "SELECT name FROM d1_migrations ORDER BY id").map((r) => r.name) : []);
  const columns = new Map();
  for (const table of new Set(plan.flatMap((p) => p.objects.filter((o) => o.type === "column").map((o) => o.table)))) {
    if (objects.has(`table:${table}`)) columns.set(table, new Set(query(env, `PRAGMA table_info(${table})`).map((r) => r.name)));
  }
  return classify(plan, { recorded, objects, columns });
}
function report(result) {
  for (const r of result.rows) console.log(`  ${r.state.padEnd(15)} ${r.name}`);
  for (const e of result.errors) console.error(`  PROBLEM: ${e}`);
}
function mustBeConsistent(result) {
  if (result.errors.length) throw new Error("ADS_DB history and schema disagree. Nothing was changed. Fix by hand (D1 Time Travel can restore) and run status again.");
}

async function bookmark(env) {
  const id = bindingIn(section(readConfig(ROOT, CP_OUT), env), "ADS_DB").database_id;
  const result = await cfApi(`/d1/database/${id}/time_travel/bookmark`);
  if (!result?.bookmark) throw new Error("No D1 Time Travel bookmark returned; not migrating without a restore point");
  writeFileSync(path.join(ROOT, `ads-d1-bookmark-${env}.json`), JSON.stringify({ databaseName: NAMES[env].db, bookmark: result.bookmark, recordedAt: new Date().toISOString() }, null, 2) + "\n");
  console.log(`Recorded restore point in ads-d1-bookmark-${env}.json`);
}

export function checkOffline(root, { DatabaseSync }) {
  const files = migrationFiles(root);
  files.forEach((f, i) => { if (Number(f.slice(0, 4)) !== i + 1) throw new Error(`ADS migrations must be numbered consecutively from 0001; found ${f}`); });
  const shipped = JSON.parse(readFileSync(path.join(root, BASELINE), "utf8")).migrations;
  for (const [f, hash] of Object.entries(shipped)) {
    const file = path.join(root, MIG_DIR, f);
    if (!existsSync(file)) throw new Error(`Shipped ADS migration was deleted: ${f}`);
    if (createHash("sha256").update(readFileSync(file)).digest("hex") !== hash) throw new Error(`Shipped ADS migration was modified: ${f} (add a new file instead)`);
  }
  const db = new DatabaseSync(":memory:");
  for (const f of files) db.exec(readFileSync(path.join(root, MIG_DIR, f), "utf8"));
  const objects = new Set(db.prepare("SELECT type, name FROM sqlite_master").all().map((r) => `${r.type}:${r.name}`));
  const columns = new Map([...objects].filter((o) => o.startsWith("table:")).map((o) => o.slice(6)).map((t) => [t, new Set(db.prepare(`PRAGMA table_info(${t})`).all().map((r) => r.name))]));
  const result = classify(expectedObjects(root), { recorded: new Set(files), objects, columns });
  db.close();
  if (result.errors.length) throw new Error(result.errors.join("; "));
  return files.length;
}

// ---------- secrets
/**
 * ADS_CREDENTIAL_KEK (its own key) goes to BOTH Workers from one value, so they cannot differ. It never touches
 * CREDENTIAL_KEK on the control plane. Production requires it. Staging may still share CREDENTIAL_KEK, as before.
 */
async function setSecrets(env) {
  const ads = ["--config", ADS_OUT], control = scope(env);
  const names = (target) => JSON.parse(wrangler(["secret", "list", ...target])).map((s) => s.name);
  const put = (key, target, worker) => { wrangler(["secret", "put", key, ...target], { input: process.env[key].trim() }); console.log(`Set ${key} on ${worker}`); };
  const githubName = env === "staging" ? "STAGING_ADS_CREDENTIAL_KEK" : "ADS_CREDENTIAL_KEK";
  const controlName = env === "staging" ? "lummet-control-plane-staging" : "lummet-control-plane";

  if (process.env.ADS_CREDENTIAL_KEK) {
    // Check every value before writing anything. The reason is shown, never the value.
    for (const key of ["ADS_CREDENTIAL_KEK", "ADS_CREDENTIAL_KEK_PREVIOUS"]) {
      if (!process.env[key]) continue;
      const check = validateKekMaterial(process.env[key]);
      if (!check.ok) throw new Error(`${key} is not a usable key (${check.reason}). Make one with: openssl rand -base64 32`);
    }
    console.log(`Partner Ads key id: ${await activeKeyId({ CREDENTIAL_KEK: process.env.ADS_CREDENTIAL_KEK.trim() })} (a fingerprint, not the key)`);
    for (const key of ["ADS_CREDENTIAL_KEK", "ADS_CREDENTIAL_KEK_PREVIOUS"]) {
      if (!process.env[key]) continue;
      put(key, ads, NAMES[env].worker);
      put(key, control, controlName);
    }
    return;
  }

  const onAds = names(ads), onControl = names(control);
  if (onAds.includes("ADS_CREDENTIAL_KEK") && onControl.includes("ADS_CREDENTIAL_KEK")) return console.log("ADS_CREDENTIAL_KEK already set on both Workers; left unchanged.");
  if (env === "production" || onAds.includes("ADS_CREDENTIAL_KEK") || onControl.includes("ADS_CREDENTIAL_KEK")) throw new Error(`The Partner Ads key is not set on both Workers. Add the ${githubName} GitHub secret (openssl rand -base64 32).`);

  // Staging without its own ads key: lummet-ads shares the control plane's CREDENTIAL_KEK.
  if (process.env.CREDENTIAL_KEK) {
    put("CREDENTIAL_KEK", ads, NAMES[env].worker);
    if (process.env.CREDENTIAL_KEK_PREVIOUS) put("CREDENTIAL_KEK_PREVIOUS", ads, NAMES[env].worker);
    return;
  }
  if (!onAds.includes("CREDENTIAL_KEK")) throw new Error(`${NAMES[env].worker} has no key. Add the ${githubName} GitHub secret (openssl rand -base64 32).`);
  console.log("CREDENTIAL_KEK already set on the Worker; left unchanged.");
}

// ---------- commands
async function main() {
  const [command] = process.argv.slice(2);
  if (command === "check") {
    const n = checkOffline(ROOT, await import("node:sqlite"));
    return console.log(`ADS migrations OK: ${n} files apply cleanly and shipped files are unchanged.`);
  }
  const at = process.argv.indexOf("--env");
  const env = at > -1 ? process.argv[at + 1] : "";
  if (!NAMES[env]) throw new Error("Usage: ads-pipeline.mjs <check|prepare|status|migrate|baseline|secrets|smoke> --env <staging|production>");

  if (command === "prepare") {
    const cp = readConfig(ROOT, "wrangler.jsonc");
    const { id, name } = await resolveDatabase({ env, cp, create: !process.argv.includes("--no-create") });
    const source = ["lummet-ads/wrangler.jsonc", "lummet-ads/wrangler.example.jsonc"].find((f) => existsSync(path.join(ROOT, f)));
    const { control, worker } = buildConfigs({ env, databaseId: id, databaseName: name, cp, ads: readConfig(ROOT, source), routes: process.env.ADS_ROUTES });
    writeFileSync(path.join(ROOT, CP_OUT), JSON.stringify(control, null, 2) + "\n");
    writeFileSync(path.join(ROOT, ADS_OUT), JSON.stringify(worker, null, 2) + "\n");
    return console.log(`Wrote ${CP_OUT} and ${ADS_OUT} for ${env}.`);
  }
  if (command === "status") { const r = inspect(env); report(r); if (r.errors.length) process.exitCode = 1; return; }
  if (command === "migrate") {
    const before = inspect(env); report(before); mustBeConsistent(before);
    if (before.rows.some((r) => r.state === "needs-baseline")) throw new Error("Some migrations were applied by hand without history. Run the baseline action first (it changes only the history table).");
    if (!before.rows.some((r) => r.state === "pending")) return console.log("ADS_DB is up to date. Nothing to do.");
    await bookmark(env);
    wrangler(["d1", "migrations", "apply", "ADS_DB", "--remote", ...scope(env)], { inherit: true });
    const after = inspect(env); report(after); mustBeConsistent(after);
    if (after.rows.some((r) => r.state !== "applied")) throw new Error("Migrations did not all apply");
    return console.log("ADS_DB migrated and verified.");
  }
  if (command === "baseline") {
    const before = inspect(env); report(before); mustBeConsistent(before);
    const todo = before.rows.filter((r) => r.state === "needs-baseline").map((r) => r.name);
    if (!todo.length) return console.log("Nothing to baseline.");
    await bookmark(env);
    query(env, "CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)");
    for (const name of todo) {
      if (!/^[\w.-]+$/.test(name)) throw new Error(`Unsafe migration file name: ${name}`);
      query(env, `INSERT OR IGNORE INTO d1_migrations (name) VALUES ('${name}')`);
      console.log(`Recorded ${name} (not re-run)`);
    }
    return;
  }
  if (command === "secrets") return setSecrets(env);
  if (command === "smoke") {
    let base = String(process.env.ADS_BASE_URL || "").replace(/\/+$/, "");
    if (!base) base = `https://${NAMES[env].worker}.${(await cfApi("/workers/subdomain")).subdomain}.workers.dev`;
    // An unsigned heartbeat must be refused with 401: proves the Worker runs and ADS_DB is bound (503 without it).
    let status = 0;
    for (let attempt = 1; attempt <= 5; attempt++) {
      try { status = (await fetch(`${base}/v1/heartbeat`, { method: "POST", body: "{}", signal: AbortSignal.timeout(15000) })).status; } catch { status = 0; }
      console.log(`${base}/v1/heartbeat HTTP ${status} (attempt ${attempt})`);
      if (status === 401) return console.log(`lummet-ads is up. If not set yet, enter this in Partner Ads > Overview as ads_base_url: ${base}`);
      if (attempt < 5) await new Promise((r) => setTimeout(r, 4000 * attempt));
    }
    throw new Error(`lummet-ads smoke check failed (expected 401, got ${status})`);
  }
  throw new Error(`Unknown command: ${command}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`ADS PIPELINE FAILED: ${e.message}`); process.exit(1); });
}
