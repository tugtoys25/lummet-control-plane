// Staff live health check: one read-only GET to the site's own address; healthy / held / degraded / down; safe addresses only; route and screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import { mountPage } from './support/mini-dom.js';
import * as svc from '../worker/staff-customer-sites.js';
import * as health from '../worker/staff-site-health.js';
import * as pd from '../worker/platform-domains.js';
import { TEMPLATE_LINES } from '../worker/template-lines.js';
import { handlePlatformDomainsRoute } from '../worker/platform-domains-routes.js';
import { renderStaffCustomerSitesPage } from '../worker/views/pages/staff-customer-sites.js';
import { setPermission } from '../worker/rbac.js';
import { logAudit } from '../worker/audit.js';

const q = (env, sql, ...a) => env.LUMMET_DB.prepare(sql).bind(...a).first();
const run = (t, sql, ...a) => t.db.prepare(sql).bind(...a).run();

async function setup() {
  const db = createTestDb(); applyMigrations(db);
  const env = { LUMMET_DB: db, PLATFORM_DOMAIN_SUFFIX: 'lummet.app', CF_ZONE_ID: 'zone-default' };
  await pd.getDefaultDomain(env);
  const prod = await q(env, `SELECT id FROM products WHERE status = 'active' AND COALESCE(template_line, 'casino') = 'casino' LIMIT 1`);
  await db.prepare(`INSERT INTO customer_users (id, email, password_hash, full_name, status) VALUES ('u1', 'ann@example.com', 'x', 'u1', 'active')`).run();
  await db.prepare(`INSERT INTO organizations (id, name, slug, status) VALUES ('o1', 'Ann Org', 'ann-org', 'active')`).run();
  await db.prepare(`INSERT INTO organization_users (organization_id, user_id, role) VALUES ('o1', 'u1', 'owner')`).run();
  await db.prepare(`INSERT INTO lummet_admins (id, email, password_hash, role) VALUES (1, 'staff@example.com', 'x', 'support'), (9, 'root@example.com', 'x', 'super_admin')`).run();
  return { env, db, productId: prod.id };
}
let n = 0;
async function live(t, host = 'shop.example.com', status = 'active', name = `Site ${++n}`) {
  const r = await svc.createForCustomer(t.env, { organizationId: 'o1', name, productId: t.productId, reason: 'support request', adminId: 1, overrideLimit: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  await run(t, `UPDATE sites SET status = ?, primary_domain = ? WHERE id = ?`, status, host, r.siteId);
  return r.siteId;
}
// A response that has only what a probe may use: no body at all, so reading one fails the test.
const res = (status, headers = {}, extra = {}) => ({ status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, ...extra });
const fakeFetch = (reply, calls = []) => async (url, opts) => { calls.push({ url, opts }); if (typeof reply === 'function') return reply(url, opts); return reply; };

test('hostnames: only public DNS names are probed', () => {
  for (const ok of ['shop.example.com', 'a.b.c.example.co.uk', 'lummet-site-x.acme.workers.dev']) assert.equal(health.isPublicHostname(ok), true, ok);
  for (const bad of ['', 'localhost', '127.0.0.1', '10.0.0.5', '192.168.1.1', 'intranet', 'db.internal', 'printer.local', 'a..b.com', '-a.example.com', 'exa mple.com', 'example.com:8080', 'http://example.com', 'x'.repeat(260) + '.com', 'host.test']) assert.equal(health.isPublicHostname(bad), false, bad);
});

test('states: 2xx and 3xx healthy, maintenance header held, 4xx degraded, 5xx / timeout / unreachable down', async () => {
  const t = await setup(); const siteId = await live(t);
  const check = (reply) => health.checkSite(t.env, { siteId }, { fetchImpl: fakeFetch(reply), now: () => 1000 });
  assert.equal((await check(res(200))).state, 'healthy');
  assert.equal((await check(res(302))).state, 'healthy');
  assert.equal((await check(res(404))).state, 'degraded');
  assert.equal((await check(res(503))).state, 'down');
  const held = await check(res(503, { 'x-lummet-access': 'billing' })); assert.equal(held.state, 'held');
  const timeout = await check(() => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; });
  assert.equal(timeout.state, 'down'); assert.equal(timeout.error, 'timeout'); assert.equal(timeout.statusCode, null);
  const gone = await check(() => { throw new Error('connect failed'); });
  assert.equal(gone.state, 'down'); assert.equal(gone.error, 'unreachable');
  const ok = await check(res(204));
  assert.equal(ok.ok, true); assert.equal(ok.url, 'https://shop.example.com/'); assert.equal(ok.checkedAt, new Date(1000).toISOString());
  const opaque = await check({ type: 'opaqueredirect', status: 0, headers: { get: () => null } });
  assert.equal(opaque.state, 'healthy', 'an opaque redirect still proves the site answered');
});

test('the request is a plain GET that follows no redirect, has a timeout, and never reads the body; latency is measured', async () => {
  const t = await setup(); const siteId = await live(t); const calls = [];
  let tick = 0; const now = () => (tick += 40);
  const r = await health.checkSite(t.env, { siteId }, { fetchImpl: fakeFetch(res(200, {}, { text() { throw new Error('body read'); }, json() { throw new Error('body read'); } }), calls), now });
  assert.equal(r.ok, true); assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.method, 'GET'); assert.equal(calls[0].opts.redirect, 'manual'); assert.ok(calls[0].opts.signal, 'a timeout signal is attached');
  assert.equal(r.latencyMs, 40);
  assert.equal(Object.keys(r).some((k) => /body|text|header|cookie/i.test(k)), false);
});

test('each product line is probed on its own health path', async () => {
  const t = await setup();
  for (const [key, profile] of Object.entries(TEMPLATE_LINES)) {
    const siteId = await live(t, `${key}.example.com`);
    await run(t, `UPDATE products SET template_line = ? WHERE id = (SELECT product_id FROM sites WHERE id = ?)`, key, siteId);
    const calls = [];
    const r = await health.checkSite(t.env, { siteId }, { fetchImpl: fakeFetch(res(200), calls) });
    assert.equal(r.url, `https://${key}.example.com${profile.healthPath}`, key);
  }
});

test('refusals: only live or set-up sites, unknown or malformed ids, and unsafe addresses never trigger a request', async () => {
  const t = await setup(); const calls = [];
  const f = { fetchImpl: fakeFetch(res(200), calls) };
  assert.equal((await health.checkSite(t.env, { siteId: await live(t, 'shop.example.com', 'pending') }, f)).error, 'site_not_probeable');
  assert.equal((await health.checkSite(t.env, { siteId: await live(t, 'shop2.example.com', 'failed') }, f)).error, 'site_not_probeable');
  assert.equal((await health.checkSite(t.env, { siteId: await live(t, 'shop3.example.com', 'suspended') }, f)).error, 'site_not_probeable');
  assert.equal((await health.checkSite(t.env, { siteId: 'nope' }, f)).error, 'site_not_found');
  assert.equal((await health.checkSite(t.env, { siteId: 'bad id!' }, f)).error, 'site_required');
  for (const host of ['127.0.0.1', 'localhost', 'db.internal', '169.254.169.254']) {
    const r = await health.checkSite(t.env, { siteId: await live(t, host) }, f);
    assert.equal(r.ok, false, host); assert.equal(r.error, 'address_not_probeable', host);
  }
  assert.equal(calls.length, 0, 'nothing was requested for any refused site');
  const provisioned = await health.checkSite(t.env, { siteId: await live(t, 'ready.example.com', 'provisioned') }, f);
  assert.equal(provisioned.ok, true);
});

test('organization check: probes live sites only, lists the rest with the reason, and caps the number of requests', async () => {
  const t = await setup(); const calls = [];
  await live(t, 'a.example.com'); await live(t, 'b.example.com', 'pending'); await live(t, '127.0.0.1');
  const r = await health.checkOrganization(t.env, { organizationId: 'o1' }, { fetchImpl: fakeFetch(res(200), calls) });
  assert.equal(r.ok, true); assert.equal(r.results.length, 2);
  assert.deepEqual(r.results.map((x) => x.ok), [true, false]);
  assert.equal(calls.length, 1);
  for (let i = 0; i < health.PROBE_MAX_SITES + 1; i++) await live(t, `many${i}.example.com`);
  const calls2 = [];
  const big = await health.checkOrganization(t.env, { organizationId: 'o1' }, { fetchImpl: fakeFetch(res(200), calls2) });
  assert.equal(big.results.length, health.PROBE_MAX_SITES); assert.ok(big.skipped >= 1); assert.ok(calls2.length <= health.PROBE_MAX_SITES);
  assert.equal((await health.checkOrganization(t.env, { organizationId: 'zzz' })).error, 'organization_not_found');
  assert.equal((await health.checkOrganization(t.env, {})).error, 'target_required');
});

function route(t, reply) {
  const deps = { staffSiteHealth: {
    checkSite: (e, i) => health.checkSite(e, i, { fetchImpl: fakeFetch(reply) }),
    checkOrganization: (e, i) => health.checkOrganization(e, i, { fetchImpl: fakeFetch(reply) })
  } };
  return (admin, search, path = '/api/platform/customer-sites/lifecycle/health') => {
    const url = new URL(`https://cp.example${path}${search}`);
    return handlePlatformDomainsRoute({ env: t.env, request: { json: async () => ({}) }, url, method: 'GET', path, admin, requestId: 'r', ipHash: 'h', json: (b, s = 200) => ({ status: s, body: b }), html: (h) => ({ status: 200, body: h }), logAudit, dispatchJob: async () => {} }, deps);
  };
}

test('route: needs the customer-sites read grant; returns the result; refusals keep their code; no audit noise and nothing leaks', async () => {
  const t = await setup(); const siteId = await live(t); const get = route(t, res(200));
  assert.equal((await get({ id: 1, role: 'support' }, `?siteId=${siteId}`)).status, 403);
  await setPermission(t.env, 1, 'platform', 'customer_sites', 'read', true);
  const ok = await get({ id: 1, role: 'support' }, `?siteId=${siteId}`);
  assert.equal(ok.status, 200); assert.equal(ok.body.data.results[0].state, 'healthy');
  const pending = await get({ id: 1, role: 'support' }, `?siteId=${await live(t, 'p.example.com', 'pending')}`);
  assert.equal(pending.status, 409); assert.equal(pending.body.error, 'site_not_probeable'); assert.equal(pending.body.currentStatus, 'pending');
  assert.equal((await get({ id: 1, role: 'support' }, '?siteId=nope')).status, 404);
  assert.equal((await get({ id: 1, role: 'support' }, '')).status, 422);
  const org = await get({ id: 9, role: 'super_admin' }, '?organizationId=o1');
  assert.equal(org.status, 200); assert.ok(org.body.data.results.length >= 1);
  assert.doesNotMatch(JSON.stringify(ok.body), /token|secret|password|cookie/i);
});

test('screen: Check now on a live site and Check all live sites show the answer in words', async () => {
  const t = await setup(); await live(t, 'shop.example.com', 'active', 'Shop One'); await live(t, 'dead.example.com', 'active', 'Shop Two');
  const reply = (url) => (url.includes('dead.') ? res(503) : res(200));
  const handler = route(t, reply);
  const fetchImpl = async (url, opts = {}) => { const u = new URL('https://cp.example' + url); const r = await handler({ id: 9, role: 'super_admin' }, u.search, u.pathname); return { json: async () => r.body }; };
  const html = await renderStaffCustomerSitesPage(t.env, { id: 9, role: 'super_admin' }, { canRead: true, canCreate: true, canAssign: true, tab: 'status', prefill: { organizationId: 'o1', label: 'Ann Org' } });
  const { el, fn, sleep } = await mountPage(html, fetchImpl); await sleep(700);
  const box = el('cs-st-out'); assert.ok(box.texts().includes('Shop One'), box.texts().join(' | '));
  const checks = box.buttons().filter((b) => b.textContent === 'Check now'); assert.equal(checks.length, 2);
  checks[0].click(); await sleep(400);
  assert.ok(box.texts().some((x) => /Answering normally - HTTP 200/.test(x) || /Not answering - HTTP 503/.test(x)), box.texts().join(' | '));
  fn('csHealthAll')(); await sleep(500);
  const all = el('cs-st-health-out').texts();
  assert.ok(all.some((x) => /Shop One: Answering normally - HTTP 200 in \d+ ms \(https:\/\/shop\.example\.com\/\)/.test(x)), all.join(' | '));
  assert.ok(all.some((x) => /Shop Two: Not answering - HTTP 503/.test(x)), all.join(' | '));
});

test('every code the health route can return has text on the page; SQL stays in repositories', async () => {
  const t = await setup();
  const html = await renderStaffCustomerSitesPage(t.env, { id: 9, role: 'super_admin' }, { canRead: true, canCreate: true, canAssign: true });
  for (const c of ['site_not_probeable', 'no_address', 'address_not_probeable', 'site_not_found', 'site_required', 'target_required', 'organization_not_found']) assert.ok(html.includes(`"${c}":`), c);
  for (const c of ['healthy', 'held', 'degraded', 'down']) assert.ok(html.includes(`"${c}":`), c);
  assert.doesNotMatch(readFileSync(new URL('../worker/staff-site-health.js', import.meta.url), 'utf8'), /\.prepare\(/);
});
