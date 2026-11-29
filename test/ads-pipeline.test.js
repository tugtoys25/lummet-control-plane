import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync, mkdtempSync, cpSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import * as p from "../scripts/ads-pipeline.mjs";
import { adsKeyEnv } from "../worker/adnet/key.js";
import { encryptSecret, decryptSecret } from "../worker/crypto.js";

const read = (f) => p.parseJsonc(readFileSync(path.join(p.ROOT, f), "utf8"));
const ID = "11111111-2222-4333-8444-555555555555";
const build = (env, extra = {}) => p.buildConfigs({ env, databaseId: ID, databaseName: env === "staging" ? "lummet-ads-db-staging" : "lummet-ads-db", cp: read("wrangler.jsonc"), ads: read("lummet-ads/wrangler.example.jsonc"), ...extra });

test("JSONC: comments and trailing commas go, strings stay", () => {
  assert.deepEqual(p.parseJsonc('{ // c\n "u":"https://x/*,}", /* b */ "a":[1,2,], }'), { u: "https://x/*,}", a: [1, 2] });
});

test("generated configs add ADS_DB only to the chosen environment", () => {
  const s = build("staging");
  assert.equal(s.control.env.staging.d1_databases.at(-1).binding, "ADS_DB");
  assert.ok(!s.control.d1_databases.some((d) => d.binding === "ADS_DB"));
  assert.equal(s.worker.name, "lummet-ads-staging");
  assert.deepEqual(s.worker.triggers.crons, ["*/10 * * * *"]);
  assert.equal(s.worker.vars.CREDENTIAL_ENCRYPTION_FORMAT, "v1");
  const prod = build("production");
  assert.equal(prod.control.d1_databases.at(-1).database_id, ID);
  assert.equal(prod.worker.name, "lummet-ads");
});

test("routes: parsed, and never the control plane", () => {
  assert.deepEqual(build("production", { routes: "go.example.net/*, r.example.org" }).worker.routes, ["go.example.net/*", { pattern: "r.example.org", custom_domain: true }]);
  assert.throws(() => build("production", { routes: "lummet.com/*" }), /control plane/);
  assert.throws(() => build("staging", { routes: "staging.lummet.com" }), /control plane/);
});

test("database is found by name, created only when allowed, and staging cannot use production", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push(init.method); return { ok: true, status: 200, json: async () => ({ success: true, result: init.method === "POST" ? { uuid: ID } : [] }) }; };
  const processEnv = { CLOUDFLARE_API_TOKEN: "t", CLOUDFLARE_ACCOUNT_ID: "a" };
  const cp = read("wrangler.jsonc");
  assert.equal((await p.resolveDatabase({ env: "staging", cp, processEnv, fetchImpl })).id, ID);
  assert.deepEqual(calls, ["GET", "POST"]);
  await assert.rejects(p.resolveDatabase({ env: "staging", cp, processEnv, fetchImpl, create: false }), /does not exist/);
  const bad = structuredClone(cp); bad.env.staging.d1_databases.push({ binding: "ADS_DB", database_name: "lummet-ads-db", database_id: ID });
  await assert.rejects(p.resolveDatabase({ env: "staging", cp: bad, processEnv, fetchImpl }), /production/);
});

test("shipped ADS migrations apply and are unchanged", () => { assert.ok(p.checkOffline(p.ROOT, { DatabaseSync }) >= 4); });

// End to end against a real sqlite file through a stand-in wrangler. Restore points need the Cloudflare API, so they are stubbed.
function project() {
  const root = mkdtempSync(path.join(tmpdir(), "ads-pipe-"));
  for (const d of ["scripts", "migrations-ads", "worker"]) cpSync(path.join(p.ROOT, d), path.join(root, d), { recursive: true });
  writeFileSync(path.join(root, "package.json"), '{"type":"module"}');
  const cfg = build("staging").control;
  writeFileSync(path.join(root, p.CP_OUT), JSON.stringify(cfg));
  const bin = path.join(root, "wrangler.mjs");
  writeFileSync(bin, `#!/usr/bin/env node
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
const a = process.argv.slice(2), db = new DatabaseSync(${JSON.stringify(path.join(root, "db.sqlite"))});
if (a[1] === "execute") console.log(JSON.stringify([{ results: db.prepare(a[a.indexOf("--command") + 1]).all() }]));
else {
  db.exec("CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE)");
  for (const f of readdirSync("migrations-ads").sort()) if (!db.prepare("SELECT 1 FROM d1_migrations WHERE name=?").get(f)) { db.exec(readFileSync("migrations-ads/" + f, "utf8")); db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").run(f); }
}
`);
  chmodSync(bin, 0o755);
  const stub = path.join(root, "stub.mjs");
  writeFileSync(stub, `globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ success: true, result: { bookmark: "b1" } }) });`);
  const run = (cmd) => execFileSync(process.execPath, ["--import", stub, "scripts/ads-pipeline.mjs", cmd, "--env", "staging"], { cwd: root, encoding: "utf8", stdio: "pipe", env: { ...process.env, ADS_WRANGLER_BIN: bin, CLOUDFLARE_API_TOKEN: "t", CLOUDFLARE_ACCOUNT_ID: "a" } });
  const sql = (fn) => { const db = new DatabaseSync(path.join(root, "db.sqlite")); try { return fn(db); } finally { db.close(); } };
  const apply = (db, f) => db.exec(readFileSync(path.join(root, "migrations-ads", f), "utf8"));
  return { root, run, sql, apply, files: p.migrationFiles(root) };
}

test("fresh database: migrate applies everything once, then does nothing", () => {
  const x = project();
  assert.match(x.run("migrate"), /migrated and verified/);
  assert.match(x.run("migrate"), /Nothing to do/);
  rmSync(x.root, { recursive: true, force: true });
});

test("hand-applied without history: migrate refuses, baseline records, migrate finishes the rest", () => {
  const x = project();
  x.sql((db) => x.files.slice(0, 3).forEach((f) => x.apply(db, f)));
  assert.throws(() => x.run("migrate"), /baseline/);
  assert.match(x.run("baseline"), /Recorded 0003/);
  assert.match(x.run("migrate"), /migrated and verified/);
  rmSync(x.root, { recursive: true, force: true });
});

test("half-applied migration: both migrate and baseline refuse", () => {
  const x = project();
  x.sql((db) => { x.files.slice(0, 2).forEach((f) => x.apply(db, f)); db.exec("ALTER TABLE adnet_visits ADD COLUMN status TEXT"); });
  assert.throws(() => x.run("migrate"), /disagree/);
  assert.throws(() => x.run("baseline"), /disagree/);
  rmSync(x.root, { recursive: true, force: true });
});

const newKey = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");

test("ads key: used alone when set, otherwise nothing changes", async () => {
  const master = newKey(), ads = newKey();
  const plainEnv = { CREDENTIAL_KEK: master };
  assert.equal(adsKeyEnv(plainEnv), plainEnv);
  const control = { CREDENTIAL_KEK: master, ADS_CREDENTIAL_KEK: ads };
  const enc = await encryptSecret(adsKeyEnv(control), "site-secret");
  // lummet-ads holds only the ads key
  assert.equal(await decryptSecret(adsKeyEnv({ ADS_CREDENTIAL_KEK: ads }), enc.encryptedSecret, enc.secretIv), "site-secret");
  await assert.rejects(decryptSecret(plainEnv, enc.encryptedSecret, enc.secretIv));
  const next = adsKeyEnv({ ADS_CREDENTIAL_KEK: newKey(), ADS_CREDENTIAL_KEK_PREVIOUS: ads, CREDENTIAL_KEK: master });
  assert.equal(await decryptSecret(next, enc.encryptedSecret, enc.secretIv), "site-secret");
});

// A stand-in wrangler that records which secret went to which Worker.
function secrets(env, vars, existing = { ads: [], control: [] }) {
  const root = mkdtempSync(path.join(tmpdir(), "ads-sec-"));
  for (const d of ["scripts", "worker"]) cpSync(path.join(p.ROOT, d), path.join(root, d), { recursive: true });
  writeFileSync(path.join(root, "package.json"), '{"type":"module"}');
  const log = path.join(root, "log"), bin = path.join(root, "wrangler.mjs");
  writeFileSync(log, "");
  writeFileSync(bin, `#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
const a = process.argv.slice(2), target = a.includes("lummet-ads/wrangler.generated.jsonc") ? "ads" : "control";
if (a[1] === "list") console.log(JSON.stringify(${JSON.stringify(existing)}[target].map((name) => ({ name }))));
else appendFileSync(${JSON.stringify(log)}, a[2] + " " + target + " " + readFileSync(0, "utf8").length + "\\n");
`);
  chmodSync(bin, 0o755);
  const clean = { ...process.env, ADS_WRANGLER_BIN: bin };
  for (const k of Object.keys(clean)) if (/CREDENTIAL_KEK/.test(k)) delete clean[k];
  try {
    const out = execFileSync(process.execPath, ["scripts/ads-pipeline.mjs", "secrets", "--env", env], { cwd: root, encoding: "utf8", stdio: "pipe", env: { ...clean, ...vars } });
    return { out, puts: readFileSync(log, "utf8").trim().split("\n").filter(Boolean) };
  } catch (e) {
    return { error: String(e.stderr), puts: readFileSync(log, "utf8").trim().split("\n").filter(Boolean) };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test("secrets: the ads key goes to both Workers, the master key is never written to the control plane", () => {
  const key = newKey();
  const r = secrets("production", { ADS_CREDENTIAL_KEK: key, CREDENTIAL_KEK: newKey() });
  assert.deepEqual(r.puts, ["ADS_CREDENTIAL_KEK ads 44", "ADS_CREDENTIAL_KEK control 44"]);
  assert.match(r.out, /key id: [0-9a-f]{8}/);
  assert.ok(!r.out.includes(key));
});

test("secrets: a bad value writes nothing", () => {
  for (const vars of [{ ADS_CREDENTIAL_KEK: "not-a-key" }, { ADS_CREDENTIAL_KEK: newKey(), ADS_CREDENTIAL_KEK_PREVIOUS: "short" }]) {
    const r = secrets("production", vars);
    assert.match(r.error, /not a usable key/);
    assert.deepEqual(r.puts, []);
  }
});

test("secrets: production needs its own key; staging keeps the shared-key route", () => {
  assert.match(secrets("production", { CREDENTIAL_KEK: newKey() }, { ads: ["CREDENTIAL_KEK"], control: ["CREDENTIAL_KEK"] }).error, /ADS_CREDENTIAL_KEK/);
  assert.match(secrets("production", {}, { ads: ["ADS_CREDENTIAL_KEK"], control: ["ADS_CREDENTIAL_KEK"] }).out, /left unchanged/);
  assert.deepEqual(secrets("staging", { CREDENTIAL_KEK: newKey() }).puts, ["CREDENTIAL_KEK ads 44"]);
  assert.match(secrets("staging", { CREDENTIAL_KEK: newKey() }, { ads: [], control: ["ADS_CREDENTIAL_KEK"] }).error, /not set on both/);
});
