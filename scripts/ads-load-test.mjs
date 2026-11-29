#!/usr/bin/env node
// Local load test: real lummet-ads Worker code, in-memory SQLite standing in for D1. It measures code cost, errors,
// double-counting and storage per visit. It does NOT measure D1 or network latency, so it is not a capacity figure.
//   node scripts/ads-load-test.mjs [--visits 2000] [--concurrency 25] [--report docs/ADNET_LOAD_RESULTS.md]
import { writeFileSync } from "node:fs";
import { setup } from "../test/support/ads-chain.js";

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] : fallback; };
const visits = Number(arg("visits", 2000)), concurrency = Number(arg("concurrency", 25)), report = arg("report", "");
const quiet = console.log; console.log = () => {}; console.warn = () => {};
const t = await setup();
const code = (await t.link(await t.activeCampaign(), "site_long")).code;
const size = () => t.ads._raw.prepare("PRAGMA page_count").get().page_count * t.ads._raw.prepare("PRAGMA page_size").get().page_size;
const before = size(), times = { click: [], event: [] };
let errors = 0, ineligible = 0, next = 0;
const timed = async (kind, path, payload) => { const s = performance.now(); const { res } = await t.call(path, payload); times[kind].push(performance.now() - s); if (res.status !== 200) errors++; return res.status === 200 ? res.json() : null; };
const started = performance.now();
await Promise.all(Array.from({ length: concurrency }, async () => {
  while (next < visits) {
    const ip = (next++).toString(16).padStart(64, "0");
    const click = await timed("click", "/v1/clicks", { code, country: "DE", continent: "EU", ua: "Mozilla/5.0 (iPhone)", ip_hash: ip });
    if (!click?.token) { ineligible++; continue; }
    await timed("event", "/v1/events", { token: click.token, ip_hash: ip, events: [{ t: "load" }] });
    await timed("event", "/v1/events", { token: click.token, ip_hash: ip, events: [{ t: "engage", visible_ms: 20000, scroll_pct: 60, interactions: 3 }] });
  }
}));
const seconds = (performance.now() - started) / 1000;
const stored = t.ads._raw.prepare("SELECT COUNT(*) AS n, COUNT(DISTINCT id) AS d FROM adnet_visits").get();
const doublePaid = t.ads._raw.prepare("SELECT COUNT(*) AS n FROM (SELECT visit_id FROM adnet_earnings GROUP BY visit_id HAVING COUNT(*) > 1)").get().n;
const p = (list, q) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))].toFixed(1) : "n/a"; };
const perVisit = Math.round((size() - before) / Math.max(1, stored.n));
const ok = errors === 0 && ineligible === 0 && stored.n === visits && stored.d === visits && doublePaid === 0;
const text = `# Partner Ads load test (local)

Run: ${new Date().toISOString()} · Node ${process.version} · in-memory SQLite, **not D1**. Not a production capacity figure.

| Measure | Result |
|---|---|
| Visits / concurrency | ${visits} / ${concurrency} |
| Signed calls | ${times.click.length + times.event.length} in ${seconds.toFixed(1)} s (${Math.round((times.click.length + times.event.length) / seconds)}/s) |
| Click latency p50 / p95 / p99 (ms) | ${p(times.click, 0.5)} / ${p(times.click, 0.95)} / ${p(times.click, 0.99)} |
| Event latency p50 / p95 / p99 (ms) | ${p(times.event, 0.5)} / ${p(times.event, 0.95)} / ${p(times.event, 0.99)} |
| Errors / ineligible | ${errors} / ${ineligible} |
| Visits stored / double earnings | ${stored.n} / ${doublePaid} |
| Storage growth per visit | about ${perVisit} bytes |
| Visits that would fill 10 GB at that rate | about ${(1e10 / Math.max(1, perVisit) / 1e6).toFixed(1)} million (before reports, ledger growth and other rows) |
| Verdict | ${ok ? "PASS" : "FAIL"} |
`;
console.log = quiet;
console.log(text);
if (report) writeFileSync(report, text);
process.exit(ok ? 0 : 1);
