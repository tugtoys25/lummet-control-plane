// The "Sites and status" tab and the "Set up now" step after create: the real page script against the real routes and a real test database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import { mountPage } from './support/mini-dom.js';
import { handlePlatformDomainsRoute } from '../worker/platform-domains-routes.js';
import { renderStaffCustomerSitesPage } from '../worker/views/pages/staff-customer-sites.js';
import { renderAdminDetail } from '../worker/views/pages/admins.js';
import * as pd from '../worker/platform-domains.js';
import { logAudit } from '../worker/audit.js';

const root = { id: 9, role: 'super_admin' };

async function setup(flags = { canRead: true, canCreate: true, canAssign: true }) {
  const db = createTestDb(); applyMigrations(db);
  const env = { LUMMET_DB: db, PLATFORM_DOMAIN_SUFFIX: 'lummet.app', CF_ZONE_ID: 'zone-default' };
  await pd.getDefaultDomain(env);
  for (const [id, e] of [['u1', 'ann@example.com']]) await db.prepare(`INSERT INTO customer_users (id, email, password_hash, full_name, status) VALUES (?, ?, 'x', ?, 'active')`).bind(id, e, id).run();
  await db.prepare(`INSERT INTO organizations (id, name, slug, status) VALUES ('o1', 'Ann Org', 'ann-org', 'active')`).run();
  await db.prepare(`INSERT INTO organization_users (organization_id, user_id, role) VALUES ('o1', 'u1', 'owner')`).run();
  await db.prepare(`INSERT INTO lummet_admins (id, email, password_hash, role) VALUES (9, 'root@example.com', 'x', 'super_admin')`).run();
  const dispatched = [];
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL('https://cp.example' + url); const method = opts.method || 'GET'; const body = opts.body ? JSON.parse(opts.body) : undefined;
    const r = await handlePlatformDomainsRoute({ env, request: { json: async () => body || {} }, url: u, method, path: u.pathname, admin: root, requestId: 'r', ipHash: 'h', json: (b, s = 200) => ({ status: s, body: b }), html: (h) => ({ status: 200, body: h }), logAudit, dispatchJob: async (id) => { dispatched.push(id); } }, {});
    return { json: async () => r.body };
  };
  const html = await renderStaffCustomerSitesPage(env, root, flags);
  return { env, db, html, dispatched, ...(await mountPage(html, fetchImpl)) };
}
const first = (db, sql) => db.prepare(sql).first();
const find = (node, tag) => node.tree().find((e) => e.tagName === tag);
const buttonNamed = (node, text) => node.buttons().find((b) => b.textContent === text);

test('flow: create a site, press Set up now, then follow it on Sites and status', async () => {
  const t = await setup(); const { el, fn, sleep } = t;
  el('cs-q-create').value = 'ann'; fn('csSearch')(el('cs-q-create'), 'create'); await sleep(450);
  el('cs-results-create').buttons()[0].click(); await sleep(400);
  el('cs-name').value = 'Lifecycle Site'; fn('csNameInput')(); await sleep(450);
  el('cs-reason').value = 'support request'; el('cs-over-limit').checked = true; fn('csReview')();
  fn('csCreate')(null); await sleep(600);
  const out = el('cs-create-out');
  assert.ok(out.texts().includes('The site is created but not set up yet.'), out.texts().join(' | '));
  const setUp = buttonNamed(out, 'Set up now'); assert.ok(setUp);
  assert.ok(buttonNamed(out, 'Open Sites and status'));
  setUp.click(); await sleep(600);
  assert.ok(out.texts().includes('Setup started.'), out.texts().join(' | '));
  const row = await first(t.db, `SELECT status FROM sites WHERE name = 'Lifecycle Site'`);
  assert.equal(row.status, 'provisioning');
  assert.equal(t.dispatched.length, 1, 'the job was handed to the runner');
  const ov = await first(t.db, `SELECT override_limit FROM staff_site_overrides WHERE site_id = (SELECT id FROM sites WHERE name = 'Lifecycle Site')`);
  assert.equal(ov.override_limit, 1);

  // the status tab
  fn('csTab')('status');
  el('cs-q-status').value = 'ann'; fn('csSearch')(el('cs-q-status'), 'status'); await sleep(450);
  el('cs-results-status').buttons()[0].click(); await sleep(600);
  const list = el('cs-st-out').texts();
  assert.ok(list.includes('Lifecycle Site'), list.join(' | '));
  assert.ok(list.includes('Being set up'));
  assert.ok(list.some((x) => /refreshes by itself/.test(x)));
  assert.ok(list.some((x) => /Staff lifted for this site: plan site limit/.test(x)));
  fn('csTab')('history');   // stops the refresh timer
});

test('flow: a failed site shows its failed step and Retry; actions need a reason; removing the override works', async () => {
  const t = await setup(); const { el, fn, sleep } = t;
  el('cs-q-create').value = 'ann'; fn('csSearch')(el('cs-q-create'), 'create'); await sleep(450);
  el('cs-results-create').buttons()[0].click(); await sleep(400);
  el('cs-name').value = 'Broken Site'; fn('csNameInput')(); await sleep(450);
  el('cs-reason').value = 'support request'; el('cs-over-limit').checked = true; fn('csReview')();
  fn('csCreate')(null); await sleep(600);
  const site = await first(t.db, `SELECT id FROM sites WHERE name = 'Broken Site'`);
  await t.db.prepare(`UPDATE sites SET status = 'failed' WHERE id = ?`).bind(site.id).run();
  await t.db.prepare(`INSERT INTO jobs (id, type, site_id, status, error_message) VALUES ('jf1', 'tenant_provisioning', ?, 'failed', 'quota exceeded')`).bind(site.id).run();
  await t.db.prepare(`INSERT INTO job_steps (job_id, step_key, step_order, status, error_message) VALUES ('jf1', 'validate_entitlement', 1, 'success', NULL), ('jf1', 'create_database', 2, 'failed', 'quota exceeded')`).run();

  fn('csTab')('status');
  el('cs-q-status').value = 'ann'; fn('csSearch')(el('cs-q-status'), 'status'); await sleep(450);
  el('cs-results-status').buttons()[0].click(); await sleep(600);
  const box = el('cs-st-out'); const texts = box.texts();
  assert.ok(texts.includes('Failed'), texts.join(' | '));
  assert.ok(texts.some((x) => /Create the database: quota exceeded/.test(x)), 'the failed step is named in plain words with its error');
  assert.ok(texts.some((x) => /check the failed step/i.test(x)));
  const retry = buttonNamed(box, 'Retry setup'); assert.ok(retry);
  retry.click(); await sleep(100);   // no reason written yet
  assert.ok(box.texts().some((x) => /reason of at least 5 characters/.test(x)), box.texts().join(' | '));
  assert.equal((await first(t.db, `SELECT status FROM sites WHERE id = '${site.id}'`)).status, 'failed', 'nothing ran without a reason');

  find(box, 'textarea').value = 'ok to clear'; 
  buttonNamed(box, 'Remove override').click(); await sleep(900);
  assert.equal(await first(t.db, `SELECT 1 AS x FROM staff_site_overrides WHERE site_id = '${site.id}'`), null);
  fn('csTab')('history');
});

test('read-only staff get the status tab but no action buttons; the script keeps its rules', async () => {
  const t = await setup({ canRead: true, canCreate: false, canAssign: false });
  assert.match(t.html, /id="cs-tab-status"/); assert.match(t.html, /var CS_CAN = \{"create":false\}/);
  assert.match(t.html, /read-only access/); assert.match(t.html, /needs the create permission/);
  const full = await renderStaffCustomerSitesPage(t.env, root, { canRead: true, canCreate: true, canAssign: true, canViewAs: true, tab: 'status' });
  assert.match(full, /class="csx-panel is-on" id="cs-panel-status"/);
  const src = [...full.matchAll(/<script nonce="[^"]*">([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((x) => x.includes('var CS ='));
  assert.doesNotThrow(() => new Function(src)); assert.doesNotMatch(src, /innerHTML/);
  const ids = new Set([...full.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
  for (const id of new Set([...src.matchAll(/csId\('([^']+)'\)/g)].map((m) => m[1]))) assert.ok(ids.has(id), `missing id ${id}`);
  for (const fn of new Set([...full.matchAll(/data-on(?:click|input|change|submit)="(cs[A-Za-z]+)"/g)].map((m) => m[1]))) assert.match(src, new RegExp(`function ${fn}\\(`), fn);
});

test('every code the lifecycle service and routes can return has plain-language text on the page', async () => {
  const t = await setup();
  for (const f of ['staff-site-lifecycle.js', 'staff-site-lifecycle-routes.js']) {
    const code = readFileSync(new URL(`../worker/${f}`, import.meta.url), 'utf8');
    for (const [, c] of code.matchAll(/error: "([a-z_]+)"/g)) assert.ok(t.html.includes(`"${c}":`), `no text for ${c} (${f})`);
  }
  // codes that come from the customer-side services the actions call
  for (const c of ['no_release_published', 'no_provisioning_job_found', 'site_not_provisionable', 'site_not_failed', 'site_not_deployable', 'site_suspended', 'billing_access_restricted', 'site_limit_reached']) assert.ok(t.html.includes(`"${c}":`), c);
  for (const c of ['billing_restricted', 'site_limit', 'suspended']) assert.ok(t.html.includes(`"${c}":`), c);
});

test('the permission card describes what create now covers', async () => {
  const t = await setup();
  await t.db.prepare(`INSERT INTO lummet_admins (id, email, password_hash, role) VALUES (1, 'staff@example.com', 'x', 'support')`).run();
  assert.match(await renderAdminDetail(t.env, root, 1), /set it up, retry it or deploy it/);
});
