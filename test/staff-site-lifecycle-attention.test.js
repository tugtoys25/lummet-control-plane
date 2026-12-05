// "Needs attention": every failed / stuck / not-live / never-set-up site across all organizations, the route, and the screen list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import { mountPage } from './support/mini-dom.js';
import * as svc from '../worker/staff-customer-sites.js';
import * as life from '../worker/staff-site-lifecycle.js';
import * as pd from '../worker/platform-domains.js';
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
  for (const [id, email] of [['u1', 'ann@example.com'], ['u2', 'bob@example.com']]) await db.prepare(`INSERT INTO customer_users (id, email, password_hash, full_name, status) VALUES (?, ?, 'x', ?, 'active')`).bind(id, email, id).run();
  for (const [id, name, slug] of [['o1', 'Ann Org', 'ann-org'], ['o2', 'Bob Org', 'bob-org']]) await db.prepare(`INSERT INTO organizations (id, name, slug, status) VALUES (?, ?, ?, 'active')`).bind(id, name, slug).run();
  for (const [o, u] of [['o1', 'u1'], ['o2', 'u2']]) await db.prepare(`INSERT INTO organization_users (organization_id, user_id, role) VALUES (?, ?, 'owner')`).bind(o, u).run();
  await db.prepare(`INSERT INTO lummet_admins (id, email, password_hash, role) VALUES (1, 'staff@example.com', 'x', 'support'), (9, 'root@example.com', 'x', 'super_admin')`).run();
  return { env, db, productId: prod.id };
}
const mk = async (t, name, organizationId = 'o1') => (await svc.createForCustomer(t.env, { organizationId, name, productId: t.productId, reason: 'support request', adminId: 1, overrideLimit: true })).siteId;
const setStatus = (t, id, status, ago = '-0 minutes') => run(t, `UPDATE sites SET status = ?, updated_at = datetime('now', ?) WHERE id = ?`, status, ago, id);

async function populate(t) {
  const ids = {
    failed: await mk(t, 'Failed Site'), stuck: await mk(t, 'Stuck Site', 'o2'), fresh: await mk(t, 'Fresh Site'),
    notLive: await mk(t, 'Not Live Site', 'o2'), live: await mk(t, 'Live Site'), waiting: await mk(t, 'Waiting Site'), newPending: await mk(t, 'New Pending'), gone: await mk(t, 'Gone Site')
  };
  await setStatus(t, ids.failed, 'failed', '-5 minutes');
  await run(t, `INSERT INTO jobs (id, type, site_id, status, error_message) VALUES ('jf', 'tenant_provisioning', ?, 'failed', 'quota exceeded')`, ids.failed);
  await run(t, `INSERT INTO job_steps (job_id, step_key, step_order, status, error_message) VALUES ('jf', 'validate_entitlement', 1, 'success', NULL), ('jf', 'create_database', 2, 'failed', 'quota exceeded')`);
  await setStatus(t, ids.stuck, 'provisioning', '-2 hours');
  await setStatus(t, ids.fresh, 'provisioning', '-3 minutes');
  await setStatus(t, ids.notLive, 'provisioned', '-3 hours');
  await setStatus(t, ids.live, 'active', '-9 hours');
  await run(t, `UPDATE sites SET created_at = datetime('now', '-2 days') WHERE id = ?`, ids.waiting);
  await setStatus(t, ids.gone, 'deleted', '-1 hours');
  return ids;
}

test('needsAttention lists failed, stuck, not-live and never-set-up sites across organizations, failed first, and skips healthy ones', async () => {
  const t = await setup(); const ids = await populate(t);
  const r = await life.needsAttention(t.env);
  assert.equal(r.ok, true);
  assert.deepEqual(r.items.map((i) => i.name), ['Failed Site', 'Stuck Site', 'Not Live Site', 'Waiting Site']);
  assert.deepEqual(r.items.map((i) => i.reason), ['failed', 'stuck', 'not_live', 'waiting']);
  assert.deepEqual({ ...r.counts }, { failed: 1, stuck: 1, not_live: 1, waiting: 1, total: 4 });
  assert.equal(r.truncated, false);
  const failed = r.items[0];
  assert.equal(failed.failedStep, 'create_database'); assert.equal(failed.error, 'quota exceeded'); assert.equal(failed.organizationName, 'Ann Org');
  assert.equal(r.items[1].organizationName, 'Bob Org', 'sites of other organizations are included');
  assert.ok(r.items[1].minutesInStatus >= 110 && r.items[1].minutesInStatus <= 130, String(r.items[1].minutesInStatus));
  assert.equal(r.items.some((i) => [ids.fresh, ids.live, ids.newPending, ids.gone].includes(i.id)), false);
});

test('thresholds can be tightened or loosened, are clamped, and a limit marks the list as truncated', async () => {
  const t = await setup(); await populate(t);
  const wide = await life.needsAttention(t.env, { stuckMinutes: 1440 });          // 3 hours is inside a day: no longer stuck
  assert.deepEqual(wide.items.map((i) => i.reason), ['failed', 'waiting']);
  const clamped = await life.needsAttention(t.env, { stuckMinutes: 1, waitingHours: 0 });
  assert.equal(clamped.thresholds.stuckMinutes, 10); assert.equal(clamped.thresholds.waitingHours, 1);
  assert.equal((await life.needsAttention(t.env, { stuckMinutes: 'abc' })).thresholds.stuckMinutes, 30);
  const one = await life.needsAttention(t.env, { limit: 1 });
  assert.equal(one.items.length, 1); assert.equal(one.truncated, true); assert.equal(one.counts.total, 4);
  assert.equal((await life.needsAttention(t.env, { now: Date.now() + 3 * 86400000, limit: 100 })).counts.stuck, 2, 'with a clock far ahead the fresh provisioning site has aged into stuck too');
});

test('an empty system gives an empty list', async () => {
  const t = await setup();
  const r = await life.needsAttention(t.env);
  assert.deepEqual(r.items, []); assert.equal(r.counts.total, 0); assert.equal(r.truncated, false);
});

function runner(t) {
  return (admin, path, search = '') => {
    const url = new URL(`https://cp.example${path}${search}`);
    return handlePlatformDomainsRoute({ env: t.env, request: { json: async () => ({}) }, url, method: 'GET', path, admin, requestId: 'r', ipHash: 'h', json: (b, s = 200) => ({ status: s, body: b }), html: (h) => ({ status: 200, body: h }), logAudit, dispatchJob: async () => {} }, {});
  };
}

test('route: needs the customer-sites read grant, returns counts and items, never secrets', async () => {
  const t = await setup(); await populate(t); const get = runner(t);
  const P = '/api/platform/customer-sites/lifecycle/attention';
  assert.equal((await get({ id: 1, role: 'support' }, P)).status, 403);
  await setPermission(t.env, 1, 'platform', 'customer_sites', 'read', true);
  const r = await get({ id: 1, role: 'support' }, P, '?stuckMinutes=1440&limit=5');
  assert.equal(r.status, 200); assert.equal(r.body.data.counts.total, 2); assert.equal(r.body.data.thresholds.stuckMinutes, 1440);
  assert.doesNotMatch(JSON.stringify(r.body), /token|secret|password/i);
  assert.equal((await get({ id: 9, role: 'super_admin' }, P)).body.data.items.length, 4);
});

test('screen: the list loads with the tab, names the failed step in words, and Open this customer shows that organization\'s sites', async () => {
  const t = await setup(); await populate(t);
  const handler = runner(t);
  const fetchImpl = async (url, opts = {}) => { const u = new URL('https://cp.example' + url); const r = await handlePlatformDomainsRoute({ env: t.env, request: { json: async () => (opts.body ? JSON.parse(opts.body) : {}) }, url: u, method: opts.method || 'GET', path: u.pathname, admin: { id: 9, role: 'super_admin' }, requestId: 'r', ipHash: 'h', json: (b, s = 200) => ({ status: s, body: b }), html: (h) => ({ status: 200, body: h }), logAudit, dispatchJob: async () => {} }, {}); return { json: async () => r.body }; };
  void handler;
  const html = await renderStaffCustomerSitesPage(t.env, { id: 9, role: 'super_admin' }, { canRead: true, canCreate: true, canAssign: true, tab: 'status' });
  const { el, fn, sleep } = await mountPage(html, fetchImpl);
  await sleep(600);
  const texts = el('cs-attn-out').texts();
  assert.ok(texts.some((x) => /Failed Site - Ann Org/.test(x)), texts.join(' | '));
  assert.ok(texts.some((x) => /Failed at "Create the database": quota exceeded/.test(x)), texts.join(' | '));
  assert.ok(texts.some((x) => /Stuck Site - Bob Org/.test(x)));
  assert.ok(texts.some((x) => /Has been being set up for 2 hours/.test(x)), texts.join(' | '));
  assert.ok(texts.some((x) => /Created 2 days ago and nobody has pressed Set up/.test(x)));
  assert.match(el('cs-attn-note').textContent, /1 failed, 1 taking too long, 1 not live, 1 never set up/);
  const open = el('cs-attn-out').buttons().filter((b) => b.textContent === 'Open this customer')[1];   // Stuck Site is Bob Org's
  open.click(); await sleep(700);
  const st = el('cs-st-out').texts();
  assert.ok(st.includes('Stuck Site') && st.includes('Not Live Site'), st.join(' | '));
  assert.equal(st.includes('Failed Site'), false, 'only the chosen organization');
  fn('csTab')('history');
});

test('an empty list says so in words; the organization page links to the status tab', async () => {
  const t = await setup();
  const fetchImpl = async (url) => { const u = new URL('https://cp.example' + url); const r = await handlePlatformDomainsRoute({ env: t.env, request: { json: async () => ({}) }, url: u, method: 'GET', path: u.pathname, admin: { id: 9, role: 'super_admin' }, requestId: 'r', ipHash: 'h', json: (b, s = 200) => ({ status: s, body: b }), html: (h) => ({ status: 200, body: h }), logAudit, dispatchJob: async () => {} }, {}); return { json: async () => r.body }; };
  const html = await renderStaffCustomerSitesPage(t.env, { id: 9, role: 'super_admin' }, { canRead: true, canCreate: true, canAssign: true, tab: 'status' });
  const { el, sleep } = await mountPage(html, fetchImpl); await sleep(500);
  assert.ok(el('cs-attn-out').texts().some((x) => /Nothing needs attention/.test(x)));
  assert.match(readFileSync(new URL('../worker/views/pages/saas-admin.js', import.meta.url), 'utf8'), /tab=status&amp;organizationId=\$\{encodeURIComponent\(id\)\}">See its sites and status/);
});

test('SQL stays in the repository', () => {
  assert.doesNotMatch(readFileSync(new URL('../worker/staff-site-lifecycle.js', import.meta.url), 'utf8'), /\.prepare\(/);
});
