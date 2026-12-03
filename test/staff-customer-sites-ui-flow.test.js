// Runs the Customer sites page script (create, assign, history) against the real routes and a real test database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import { mountPage } from './support/mini-dom.js';
import { handlePlatformDomainsRoute } from '../worker/platform-domains-routes.js';
import { renderStaffCustomerSitesPage } from '../worker/views/pages/staff-customer-sites.js';
import * as pd from '../worker/platform-domains.js';
import { logAudit } from '../worker/audit.js';

const root = { id: 9, role: 'super_admin' };

async function setup() {
  const db = createTestDb(); applyMigrations(db);
  const env = { LUMMET_DB: db, PLATFORM_DOMAIN_SUFFIX: 'lummet.app', CF_ZONE_ID: 'zone-default' };
  await pd.getDefaultDomain(env);
  for (const [id, e] of [['u1', 'ann@example.com'], ['u2', 'bob@example.com']]) await db.prepare(`INSERT INTO customer_users (id, email, password_hash, full_name, status) VALUES (?, ?, 'x', ?, 'active')`).bind(id, e, id).run();
  for (const [id, n, s] of [['o1', 'Ann Org', 'ann-org'], ['o2', 'Bob Org', 'bob-org']]) await db.prepare(`INSERT INTO organizations (id, name, slug, status) VALUES (?, ?, ?, 'active')`).bind(id, n, s).run();
  for (const [o, u] of [['o1', 'u1'], ['o2', 'u2']]) await db.prepare(`INSERT INTO organization_users (organization_id, user_id, role) VALUES (?, ?, 'owner')`).bind(o, u).run();
  await db.prepare(`INSERT INTO lummet_admins (id, email, password_hash, role) VALUES (9, 'root@example.com', 'x', 'super_admin')`).run();
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL('https://cp.example' + url); const method = opts.method || 'GET'; const body = opts.body ? JSON.parse(opts.body) : undefined;
    const r = await handlePlatformDomainsRoute({ env, request: { json: async () => body || {} }, url: u, method, path: u.pathname, admin: root, requestId: 'r', ipHash: 'h', json: (b, s = 200) => ({ status: s, body: b }), html: (h) => ({ status: 200, body: h }), logAudit }, {});
    return { json: async () => r.body };
  };
  const page = await mountPage(await renderStaffCustomerSitesPage(env, root, { canCreate: true, canAssign: true }), fetchImpl);
  return { env, db, ...page };
}

test('flow: staff finds a customer, creates a site, moves it to another customer, and sees the move in History', async () => {
  const t = await setup(); const { el, fn, sleep } = t;
  // create
  el('cs-q-create').value = 'ann'; fn('csSearch')(el('cs-q-create'), 'create'); await sleep(450);
  const found = el('cs-results-create').buttons(); assert.ok(found.length >= 1);
  found[0].click(); await sleep(400);
  assert.equal(el('cs-create-rest').style.display, '');
  assert.ok(el('cs-product').options.length > 0 && el('cs-preset').options.length > 0);
  el('cs-name').value = 'Flow Test Site'; fn('csNameInput')(); await sleep(450);
  assert.equal(el('cs-label').value, 'flow-test-site');
  assert.match(el('cs-addr-status').textContent, /^Available: flow-test-site\./);
  el('cs-reason').value = 'support request'; el('cs-over-limit').checked = true; fn('csReview')();
  fn('csCreate')(null); await sleep(600);
  assert.ok(el('cs-create-out').texts().includes('Site created: Flow Test Site'), el('cs-create-out').texts().join(' | '));
  const created = await t.db.prepare(`SELECT organization_id, status FROM sites WHERE name = 'Flow Test Site'`).first();
  assert.deepEqual({ ...created }, { organization_id: 'o1', status: 'pending' });
  assert.equal(el('cs-name').value, ''); // the form clears so a double click cannot make a twin
  // assign
  el('cs-site-q').value = 'Flow'; fn('csSiteSearch')(el('cs-site-q')); await sleep(450);
  el('cs-site-results').buttons()[0].click();
  el('cs-q-assign').value = 'bob'; fn('csSearch')(el('cs-q-assign'), 'assign'); await sleep(450);
  el('cs-results-assign').buttons()[0].click();
  el('cs-as-over').checked = true; fn('csAssignOptionChanged')();
  fn('csPreview')(); await sleep(600);
  assert.equal(el('cs-confirm-step').style.display, '');
  assert.ok(el('cs-preview-out').texts().some((x) => /Ann Org to Bob Org/.test(x)));
  fn('csAssignGate')(); assert.equal(el('cs-assign-btn').disabled, true); // reason and typed name are still missing
  el('cs-as-reason').value = 'customer request'; el('cs-as-confirm').value = 'wrong name'; fn('csAssignGate')();
  assert.equal(el('cs-assign-btn').disabled, true);
  el('cs-as-confirm').value = 'Flow Test Site'; fn('csAssignGate')();
  assert.equal(el('cs-assign-btn').disabled, false);
  fn('csAssign')(); await sleep(600);
  assert.ok(el('cs-assign-out').texts().includes('The site now belongs to Bob Org'), el('cs-assign-out').texts().join(' | '));
  assert.equal((await t.db.prepare(`SELECT organization_id o FROM sites WHERE name = 'Flow Test Site'`).first()).o, 'o2');
  // history
  fn('csTab')('history'); await sleep(400);
  assert.equal(el('cs-history-out').tree().filter((e) => e.tagName === 'tr').length, 2); // header + the one move
});

test('flow: moving a site to the organization it is already in is blocked at the preview and offers no confirmation', async () => {
  const t = await setup(); const { el, fn, sleep } = t;
  el('cs-q-create').value = 'ann'; fn('csSearch')(el('cs-q-create'), 'create'); await sleep(450);
  el('cs-results-create').buttons()[0].click(); await sleep(400);
  el('cs-name').value = 'Stay Put'; fn('csNameInput')(); await sleep(450);
  el('cs-reason').value = 'support request'; el('cs-over-limit').checked = true; fn('csCreate')(null); await sleep(600);
  el('cs-site-q').value = 'Stay'; fn('csSiteSearch')(el('cs-site-q')); await sleep(450);
  el('cs-site-results').buttons()[0].click();
  el('cs-q-assign').value = 'ann'; fn('csSearch')(el('cs-q-assign'), 'assign'); await sleep(450);
  el('cs-results-assign').buttons()[0].click();
  fn('csPreview')(); await sleep(600);
  assert.ok(el('cs-preview-out').texts().includes('The site already belongs to that organization.'));
  assert.equal(el('cs-confirm-step').style.display, 'none');
});

test('flow: an address that is taken shows the refusal and does not create a second site', async () => {
  const t = await setup(); const { el, fn, sleep } = t;
  const mk = async (name) => {
    el('cs-name').value = name; fn('csNameInput')(); await sleep(450);
    el('cs-reason').value = 'support request'; el('cs-over-limit').checked = true; fn('csCreate')(null); await sleep(600);
  };
  el('cs-q-create').value = 'ann'; fn('csSearch')(el('cs-q-create'), 'create'); await sleep(450);
  el('cs-results-create').buttons()[0].click(); await sleep(400);
  await mk('Twin Site');
  await mk('Twin Site');
  assert.match(el('cs-addr-status').textContent, /.+/);
  assert.equal((await t.db.prepare(`SELECT COUNT(*) c FROM sites WHERE name = 'Twin Site'`).first()).c, 1);
});
