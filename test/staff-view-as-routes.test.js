// Staff routes and screen for "view as customer" (migration 0119): permissions, the start/end/list API, the Platform access card,
// the nav link, the page tab, and the tab's script run against the real routes with a tiny fake DOM. Written for the owner to run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import { mountPage } from './support/mini-dom.js';
import { handlePlatformDomainsRoute } from '../worker/platform-domains-routes.js';
import { renderStaffCustomerSitesPage } from '../worker/views/pages/staff-customer-sites.js';
import { renderAdminDetail } from '../worker/views/pages/admins.js';
import { renderShell } from '../worker/views/layout.js';
import { setPermission } from '../worker/rbac.js';
import { configIssues } from '../worker/config-check.js';
import { SETTINGS } from '../worker/platform-settings.js';
import { logAudit } from '../worker/audit.js';

const q = (env, sql, ...a) => env.LUMMET_DB.prepare(sql).bind(...a).first();
const support = { id: 1, role: 'support', email: 'staff@example.com' };
const other = { id: 2, role: 'support', email: 'other@example.com' };
const root = { id: 9, role: 'super_admin', email: 'root@example.com' };
const API = '/api/platform/customer-access';

async function setup(flag = 'on') {
  const db = createTestDb(); applyMigrations(db);
  const env = { LUMMET_DB: db, STAFF_VIEW_AS: flag };
  for (const [id, e] of [['u1', 'ann@example.com'], ['u2', 'bob@example.com']]) await db.prepare(`INSERT INTO customer_users (id, email, password_hash, full_name, status) VALUES (?, ?, 'x', ?, 'active')`).bind(id, e, id).run();
  for (const [id, n, s] of [['o1', 'Ann Org', 'ann-org'], ['o2', 'Bob Org', 'bob-org']]) await db.prepare(`INSERT INTO organizations (id, name, slug, status) VALUES (?, ?, ?, 'active')`).bind(id, n, s).run();
  for (const [o, u] of [['o1', 'u1'], ['o2', 'u2']]) await db.prepare(`INSERT INTO organization_users (organization_id, user_id, role) VALUES (?, ?, 'owner')`).bind(o, u).run();
  await db.prepare(`INSERT INTO lummet_admins (id, email, password_hash, role) VALUES (1, 'staff@example.com', 'x', 'support'), (2, 'other@example.com', 'x', 'support'), (9, 'root@example.com', 'x', 'super_admin')`).run();
  return { env, db };
}
const grant = (t, adminId, resource, ...actions) => Promise.all(actions.map((a) => setPermission(t.env, adminId, 'platform', resource, a, true)));

function runner(t) {
  const audits = [];
  const run = (admin, method, path, { body, search = '' } = {}) => {
    const url = new URL(`https://cp.example${path}${search}`);
    return handlePlatformDomainsRoute({
      env: t.env, request: { json: async () => body || {} }, url, method, path, admin, requestId: 'r', ipHash: 'h',
      json: (b, s = 200, headers = {}) => ({ status: s, body: b, headers }), html: (h) => ({ status: 200, body: h, headers: {} }),
      logAudit: async (env, e) => { audits.push(e); return logAudit(env, e); }
    }, {});
  };
  return { run, audits };
}
const startBody = { userId: 'u1', organizationId: 'o1', reason: 'ticket 77 invoice check' };

test('no grant, no access: every route and the screen are forbidden', async () => {
  const t = await setup(); const { run } = runner(t);
  for (const [m, p] of [['GET', '/status'], ['GET', '/customers'], ['GET', '/sessions'], ['POST', '/start'], ['POST', '/sessions/abc/end']]) assert.equal((await run(support, m, API + p, { body: startBody })).status, 403, p);
});

test('read lists and searches but cannot start; create can start; the start answers with a cookie and never puts the session id in the body', async () => {
  const t = await setup(); const { run, audits } = runner(t);
  await grant(t, 1, 'customer_access', 'read');
  assert.equal((await run(support, 'POST', API + '/start', { body: startBody })).status, 403);
  const st = await run(support, 'GET', API + '/status'); assert.equal(st.status, 200);
  assert.deepEqual({ enabled: st.body.data.enabled, canStart: st.body.data.canStart, canSensitive: st.body.data.canSensitive, canSeeAll: st.body.data.canSeeAll }, { enabled: true, canStart: false, canSensitive: false, canSeeAll: false });
  assert.ok(st.body.data.restrictions.length >= 7);
  const found = await run(support, 'GET', API + '/customers', { search: '?q=ann' }); assert.equal(found.status, 200); assert.ok(found.body.data.users.some((u) => u.email === 'ann@example.com'));
  assert.equal((await run(support, 'GET', API + '/customers', { search: '?q=a' })).status, 422);
  await grant(t, 1, 'customer_access', 'create');
  const r = await run(support, 'POST', API + '/start', { body: startBody });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.headers['Set-Cookie'], /^lummet_customer_session=/); assert.equal(r.body.redirectTo, '/app/overview?org=o1');
  const sid = (await q(t.env, 'SELECT id FROM customer_sessions WHERE impersonation_id = ?', r.body.impersonationId)).id;
  assert.equal(JSON.stringify(r.body).includes(sid), false);
  assert.equal((await q(t.env, "SELECT admin_id FROM lummet_audit_logs WHERE action = 'view_as_start' AND resource_id = ?", r.body.impersonationId)).admin_id, 1);
});

test('asking for sensitive actions needs the separate grant', async () => {
  const t = await setup(); const { run } = runner(t);
  await grant(t, 1, 'customer_access', 'read', 'create');
  const denied = await run(support, 'POST', API + '/start', { body: { ...startBody, allowSensitive: true } });
  assert.equal(denied.status, 403); assert.equal(denied.body.error, 'sensitive_not_permitted');
  await grant(t, 1, 'customer_access_sensitive', 'create');
  const ok = await run(support, 'POST', API + '/start', { body: { ...startBody, allowSensitive: true } });
  assert.equal(ok.status, 200); assert.equal(ok.body.sensitiveAllowed, true);
});

test('flag off answers 404 not_available; shadow answers a dry run with no cookie', async () => {
  let t = await setup('off'); let { run } = runner(t); await grant(t, 1, 'customer_access', 'read', 'create');
  const off = await run(support, 'POST', API + '/start', { body: startBody }); assert.deepEqual({ s: off.status, e: off.body.error }, { s: 404, e: 'not_available' });
  assert.equal((await run(support, 'GET', API + '/status')).body.data.enabled, false);
  t = await setup('shadow'); ({ run } = runner(t)); await grant(t, 1, 'customer_access', 'read', 'create');
  const dry = await run(support, 'POST', API + '/start', { body: startBody });
  assert.equal(dry.status, 200); assert.equal(dry.body.shadow, true); assert.equal(dry.headers['Set-Cookie'], undefined);
});

test('an organization with several choices returns them; bad ids and unknown targets map to codes', async () => {
  const t = await setup(); const { run } = runner(t); await grant(t, 1, 'customer_access', 'read', 'create');
  await t.db.prepare(`INSERT INTO organizations (id, name, slug, status) VALUES ('o3', 'Ann Two', 'ann-two', 'active')`).run();
  await t.db.prepare(`INSERT INTO organization_users (organization_id, user_id, role) VALUES ('o3', 'u1', 'owner')`).run();
  const many = await run(support, 'POST', API + '/start', { body: { userId: 'u1', reason: 'which one please' } });
  assert.equal(many.status, 409); assert.equal(many.body.error, 'organization_required'); assert.equal(many.body.organizations.length, 2);
  assert.equal((await run(support, 'POST', API + '/start', { body: { userId: 'nobody', reason: 'valid reason' } })).status, 404);
  assert.equal((await run(support, 'POST', API + '/start', { body: { userId: 'u1', organizationId: 'o1', reason: 'x' } })).body.error, 'reason_required');
  assert.equal((await run(support, 'GET', API + '/nothing')).status, 404);
});

test('listing and ending: your own by default, everyone\'s with update or as super admin; ending someone else\'s needs update', async () => {
  const t = await setup(); const { run } = runner(t);
  await grant(t, 1, 'customer_access', 'read', 'create'); await grant(t, 2, 'customer_access', 'read', 'create');
  const mine = await run(support, 'POST', API + '/start', { body: startBody });
  const theirs = await run(other, 'POST', API + '/start', { body: { ...startBody, reason: 'other staff reason' } });
  const l1 = await run(support, 'GET', API + '/sessions'); assert.equal(l1.body.data.length, 1); assert.equal(l1.body.seeAll, false);
  assert.equal((await run(support, 'POST', `${API}/sessions/${theirs.body.impersonationId}/end`)).status, 403);
  assert.equal((await run(root, 'GET', API + '/sessions')).body.data.length, 2);
  await grant(t, 1, 'customer_access', 'update');
  assert.equal((await run(support, 'GET', API + '/sessions')).body.data.length, 2);
  const ended = await run(support, 'POST', `${API}/sessions/${theirs.body.impersonationId}/end`); assert.equal(ended.status, 200); assert.equal(ended.body.ended, true);
  const h = await q(t.env, 'SELECT ended_reason, ended_by_admin_id FROM staff_view_as_sessions WHERE id = ?', theirs.body.impersonationId);
  assert.deepEqual({ ...h }, { ended_reason: 'staff_ended', ended_by_admin_id: 1 });
  assert.equal((await run(other, 'POST', `${API}/sessions/${mine.body.impersonationId}/end`)).status, 403);
  assert.equal((await run(support, 'POST', `${API}/sessions/nope/end`)).status, 404);
  assert.equal((await run(support, 'POST', `${API}/sessions/bad id/end`)).status, 422);
});

test('page: a view-as-only holder reaches the screen and sees only that tab; the tab needs the grant; ?tab=viewas is honoured', async () => {
  const t = await setup(); const { run } = runner(t);
  assert.equal((await run(support, 'GET', '/platform/customer-sites')).status, 403);
  await grant(t, 1, 'customer_access', 'read');
  const page = (await run(support, 'GET', '/platform/customer-sites')).body;
  assert.match(page, /id="cs-tab-viewas"/); assert.match(page, /class="csx-panel is-on" id="cs-panel-viewas"/);
  assert.doesNotMatch(page, /id="cs-tab-history"|id="cs-tab-create"|id="cs-tab-assign"|id="cs-panel-history"/);
  // The sites API stays closed to them.
  assert.equal((await run(support, 'GET', '/api/platform/customer-sites/customers', { search: '?q=ann' })).status, 403);
  await grant(t, 1, 'customer_sites', 'read');
  const both = (await run(support, 'GET', '/platform/customer-sites', { search: '?tab=viewas' })).body;
  assert.match(both, /id="cs-tab-history"/); assert.match(both, /aria-selected="true"[^>]*id="cs-tab-viewas"|id="cs-tab-viewas"[^>]*aria-selected="true"/);
  assert.doesNotMatch((await renderStaffCustomerSitesPage(t.env, support, { canRead: true })), /id="cs-tab-viewas"/);
});

test('Platform access card lists both view-as rows; nav shows Customer sites to a view-as-only holder', async () => {
  const t = await setup();
  await grant(t, 1, 'customer_access', 'read');
  const card = await renderAdminDetail(t.env, root, 1);
  for (const r of ['customer_access', 'customer_access_sensitive']) assert.match(card, new RegExp(`data-area="platform" data-resource="${r}"`), r);
  assert.match(card, /data-resource="customer_access" data-action="read" checked/);
  const shell = await renderShell({ title: 'x', activeKey: 'platform-customer-sites', admin: support, env: t.env, bodyHtml: '' });
  assert.match(shell, /href="\/platform\/customer-sites"/);
  const bare = await renderShell({ title: 'x', activeKey: 'home', admin: other, env: t.env, bodyHtml: '' });
  assert.doesNotMatch(bare, /href="\/platform\/customer-sites"/);
});

test('config: the flag and the lifetime are settings, and production refuses invalid values', () => {
  const keys = SETTINGS.map((s) => s.key);
  assert.ok(keys.includes('STAFF_VIEW_AS') && keys.includes('STAFF_VIEW_AS_TTL_MINUTES'));
  const bad = (e) => configIssues({ ENVIRONMENT: 'production', ...e }).map((i) => i.key);
  assert.ok(bad({ STAFF_VIEW_AS: 'maybe' }).includes('STAFF_VIEW_AS'));
  assert.ok(!bad({ STAFF_VIEW_AS: 'on' }).includes('STAFF_VIEW_AS')); assert.ok(!bad({}).includes('STAFF_VIEW_AS'));
  for (const v of ['4', '241', 'abc', '1e2']) assert.ok(bad({ STAFF_VIEW_AS_TTL_MINUTES: v }).includes('STAFF_VIEW_AS_TTL_MINUTES'), v);
  for (const v of ['5', '60', '240']) assert.ok(!bad({ STAFF_VIEW_AS_TTL_MINUTES: v }).includes('STAFF_VIEW_AS_TTL_MINUTES'), v);
  const ex = readFileSync(new URL('../wrangler.example.jsonc', import.meta.url), 'utf8');
  assert.match(ex, /"STAFF_VIEW_AS": "off"/);
  assert.match(readFileSync(new URL('../docs/CONFIGURATION.md', import.meta.url), 'utf8'), /`STAFF_VIEW_AS`/);
});

test('page script (view-as tab): parses, ids and handlers exist, no innerHTML, every service code has plain text', async () => {
  const t = await setup();
  const page = await renderStaffCustomerSitesPage(t.env, root, { canRead: true, canCreate: true, canAssign: true, canViewAs: true });
  const src = [...page.matchAll(/<script nonce="[^"]*">([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((x) => x.includes('var CS ='));
  assert.doesNotThrow(() => new Function(src)); assert.doesNotMatch(src, /innerHTML/);
  const ids = new Set([...page.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
  for (const id of new Set([...src.matchAll(/csId\('([^']+)'\)/g)].map((m) => m[1]))) assert.ok(ids.has(id), `missing id ${id}`);
  for (const fn of new Set([...page.matchAll(/data-on(?:click|input|change|submit)="(cs[A-Za-z]+)"/g)].map((m) => m[1]))) assert.match(src, new RegExp(`function ${fn}\\(`), fn);
  for (const file of ['../worker/staff-view-as.js', '../worker/staff-view-as-routes.js']) {
    const code = readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const [, c] of code.matchAll(/(?:error|status: \d+, error): "([a-z_]+)"/g)) {
      if (['forbidden', 'not_found', 'invalid_reason', 'not_available'].includes(c) || page.includes(`"${c}":`)) continue;
      assert.fail(`no text for ${c} in ${file}`);
    }
  }
});

async function mount(t, admin = root) {
  const { run } = runner(t);
  const sent = []; const nav = []; const cookies = [];
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL('https://cp.example' + url); const method = opts.method || 'GET'; const body = opts.body ? JSON.parse(opts.body) : undefined;
    sent.push({ method, path: u.pathname });
    const r = await run(admin, method, u.pathname, { body, search: u.search });
    if (r.headers && r.headers['Set-Cookie']) cookies.push(r.headers['Set-Cookie']);
    return { json: async () => r.body };
  };
  const page = await mountPage(await renderStaffCustomerSitesPage(t.env, admin, { canRead: true, canViewAs: true, tab: 'viewas' }), fetchImpl, 'var CS =', { window: { location: { assign: (u) => nav.push(u) } }, confirm: () => true });
  return { ...page, sent, nav, cookies };
}

test('flow: staff finds a customer, gives a reason, opens the dashboard (the browser is sent to it), then sees and ends the session', async () => {
  const t = await setup(); const { el, fn, sleep, nav, sent } = await mount(t); await sleep(300);
  assert.ok(sent.some((s) => s.path === API + '/status') && sent.some((s) => s.path === API + '/sessions'), 'the tab loads on open');
  assert.equal(el('cs-va-btn').disabled, true);
  el('cs-q-viewas').value = 'ann'; fn('csSearch')(el('cs-q-viewas'), 'viewas'); await sleep(450);
  assert.ok(sent.some((s) => s.path === API + '/customers'), 'the picker uses the view-as search');
  el('cs-results-viewas').buttons()[0].click(); await sleep(50);
  assert.equal(el('cs-va-rest').style.display, '');
  fn('csVaGate')(); assert.equal(el('cs-va-btn').disabled, true, 'a reason is still missing');
  el('cs-va-reason').value = 'no'; fn('csVaGate')(); assert.equal(el('cs-va-btn').disabled, true);
  el('cs-va-reason').value = 'ticket 91 cannot see invoices'; fn('csVaGate')(); assert.equal(el('cs-va-btn').disabled, false);
  fn('csVaStart')(); await sleep(500);
  assert.deepEqual(nav, ['/app/overview?org=o1']);
  const row = await q(t.env, 'SELECT admin_id, reason FROM staff_view_as_sessions'); assert.deepEqual({ ...row }, { admin_id: 9, reason: 'ticket 91 cannot see invoices' });
  fn('csVaSessions')(); await sleep(400);
  const texts = el('cs-va-list').texts(); assert.ok(texts.includes('active'), texts.join(' | ')); assert.ok(texts.includes('End'));
  el('cs-va-list').buttons().find((b) => b.textContent === 'End').click(); await sleep(500);
  assert.equal((await q(t.env, 'SELECT ended_reason r FROM staff_view_as_sessions')).r, 'staff_ended');
  assert.ok(el('cs-va-list').texts().some((x) => /ended \(staff_ended\)/.test(x)));
});

test('flow: when support sessions are off the tab says so, explains why, and the button stays disabled', async () => {
  const t = await setup('off'); const { el, fn, sleep } = await mount(t); await sleep(300);
  assert.ok(el('cs-va-status').texts().some((x) => /switched off/.test(x)));
  el('cs-q-viewas').value = 'ann'; fn('csSearch')(el('cs-q-viewas'), 'viewas'); await sleep(450); el('cs-results-viewas').buttons()[0].click();
  el('cs-va-reason').value = 'a perfectly good reason'; fn('csVaGate')();
  assert.equal(el('cs-va-btn').disabled, true);
});

test('flow: a refused start shows the plain-language reason and nothing is opened', async () => {
  const t = await setup(); const { el, fn, sleep, nav } = await mount(t); await sleep(300);
  await t.db.prepare(`UPDATE customer_users SET status = 'disabled' WHERE id = 'u1'`).run();
  el('cs-q-viewas').value = 'bob'; fn('csSearch')(el('cs-q-viewas'), 'viewas'); await sleep(450); el('cs-results-viewas').buttons()[0].click();
  await t.db.prepare(`UPDATE customer_users SET status = 'disabled' WHERE id = 'u2'`).run();
  el('cs-va-reason').value = 'checking a ticket now'; fn('csVaGate')(); fn('csVaStart')(); await sleep(500);
  assert.ok(el('cs-va-out').texts().some((x) => /account is disabled/.test(x)), el('cs-va-out').texts().join(' | '));
  assert.deepEqual(nav, []);
});
