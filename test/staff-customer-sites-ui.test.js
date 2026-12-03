// Staff "Customer sites" screen: the page, its read endpoints, the Platform access permission card, nav and cross-links.
// The writes (create, assign) are covered in staff-customer-sites.test.js; here only what the screen added.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import * as svc from '../worker/staff-customer-sites.js';
import { handlePlatformDomainsRoute } from '../worker/platform-domains-routes.js';
import { publicHostingAccount } from '../worker/staff-customer-sites-ui-routes.js';
import { renderStaffCustomerSitesPage } from '../worker/views/pages/staff-customer-sites.js';
import { renderPlatformHostBindingsPage } from '../worker/views/pages/platform-host-bindings.js';
import { renderAdminDetail } from '../worker/views/pages/admins.js';
import { setPermission } from '../worker/rbac.js';
import * as pd from '../worker/platform-domains.js';
import { logAudit } from '../worker/audit.js';

const q = (env, sql, ...a) => env.LUMMET_DB.prepare(sql).bind(...a).first();

async function setup() {
  const db = createTestDb(); applyMigrations(db);
  const env = { LUMMET_DB: db, PLATFORM_DOMAIN_SUFFIX: 'lummet.app', CF_ZONE_ID: 'zone-default' };
  await pd.getDefaultDomain(env);
  const prod = await q(env, `SELECT id FROM products WHERE status = 'active' AND COALESCE(template_line, 'casino') = 'casino' LIMIT 1`);
  for (const [id, email] of [['u1', 'ann@example.com'], ['u2', 'bob@example.com']]) {
    await db.prepare(`INSERT INTO customer_users (id, email, password_hash, full_name, status) VALUES (?, ?, 'x', ?, 'active')`).bind(id, email, id).run();
  }
  for (const [id, name, slug] of [['o1', 'Ann Org', 'ann-org'], ['o2', 'Bob Org', 'bob-org'], ['o3', 'Bob Second', 'bob-second']]) {
    await db.prepare(`INSERT INTO organizations (id, name, slug, status) VALUES (?, ?, ?, 'active')`).bind(id, name, slug).run();
  }
  for (const [o, u] of [['o1', 'u1'], ['o2', 'u2'], ['o3', 'u2']]) {
    await db.prepare(`INSERT INTO organization_users (organization_id, user_id, role) VALUES (?, ?, 'owner')`).bind(o, u).run();
  }
  await db.prepare(`INSERT INTO lummet_admins (id, email, password_hash, role) VALUES (1, 'staff@example.com', 'x', 'support'), (9, 'root@example.com', 'x', 'super_admin')`).run();
  return { env, db, productId: prod.id };
}

const support = { id: 1, role: 'support' };
const root = { id: 9, role: 'super_admin' };
const grant = (t, ...actions) => Promise.all(actions.map((a) => setPermission(t.env, 1, 'platform', 'customer_sites', a, true)));

function runner(t, deps = {}) {
  const audits = [];
  const res = (status, body) => ({ status, body });
  const logger = async (env, e) => { audits.push(e); return logAudit(env, e); };
  const run = (admin, method, path, { body, search = '' } = {}) => {
    const url = new URL(`https://cp.example${path}${search}`);
    return handlePlatformDomainsRoute({
      env: t.env, request: { json: async () => body || {} }, url, method, path, admin, requestId: 'r', ipHash: 'h',
      json: (b, s = 200) => res(s, b), html: (h) => res(200, h), logAudit: logger
    }, deps);
  };
  return { run, audits };
}

const API = '/api/platform/customer-sites';

test('page: read-only staff get History only and a note; create and update unlock their own tabs; ?tab= is honoured', async () => {
  const t = await setup(); const { run } = runner(t);
  assert.equal((await run(support, 'GET', '/platform/customer-sites')).status, 403);
  await grant(t, 'read');
  let page = (await run(support, 'GET', '/platform/customer-sites')).body;
  assert.match(page, /id="cs-tab-history"/);
  assert.doesNotMatch(page, /id="cs-tab-create"|id="cs-tab-assign"|id="cs-panel-create"|id="cs-panel-assign"/);
  assert.match(page, /read-only access/);
  await grant(t, 'create');
  page = (await run(support, 'GET', '/platform/customer-sites')).body;
  assert.match(page, /id="cs-tab-create"/); assert.doesNotMatch(page, /id="cs-tab-assign"/);
  await grant(t, 'update');
  page = (await run(support, 'GET', '/platform/customer-sites', { search: '?tab=assign' })).body;
  assert.match(page, /class="csx-panel is-on" id="cs-panel-assign"/);
  assert.match(page, /aria-selected="true"[^>]*id="cs-tab-assign"|id="cs-tab-assign"[^>]*aria-selected="true"/);
});

test('without the read grant the page and every read endpoint are forbidden', async () => {
  const t = await setup(); const { run } = runner(t);
  for (const p of ['/setup-options', '/name-check', '/hosting', '/zones']) {
    assert.equal((await run(support, 'GET', API + p, { search: '?organizationId=o1&accountId=a1&label=abc' })).status, 403, p);
  }
});

test('hosting accounts and zones need the create grant; setup options and address check only need read', async () => {
  const t = await setup(); const { run } = runner(t);
  await grant(t, 'read');
  assert.equal((await run(support, 'GET', API + '/setup-options', { search: '?organizationId=o1' })).status, 200);
  assert.equal((await run(support, 'GET', API + '/name-check', { search: '?organizationId=o1&label=fresh-label' })).status, 200);
  assert.equal((await run(support, 'GET', API + '/hosting', { search: '?organizationId=o1' })).status, 403);
  assert.equal((await run(support, 'GET', API + '/zones', { search: '?organizationId=o1&accountId=a1' })).status, 403);
});

test('setup-options: what the customer would see; bad product id refused; target problems map to codes', async () => {
  const t = await setup(); const { run } = runner(t);
  const ok = await run(root, 'GET', API + '/setup-options', { search: '?organizationId=o1&userId=u1' });
  assert.equal(ok.status, 200);
  assert.ok(ok.body.data.presets.length > 0);
  assert.ok(Array.isArray(ok.body.data.cloneSources));
  assert.ok(ok.body.data.platformDomains.some((d) => d.isDefault));
  assert.equal((await run(root, 'GET', API + '/setup-options', { search: '?organizationId=o1&productId=bad%20id' })).body.error, 'invalid_product');
  assert.equal((await run(root, 'GET', API + '/setup-options')).body.error, 'target_required');
  const many = await run(root, 'GET', API + '/setup-options', { search: '?userId=u2' });
  assert.equal(many.status, 409); assert.equal(many.body.error, 'organization_required'); assert.equal(many.body.organizations.length, 2);
});

test('name-check: free, taken (with suggestions), too short, oversize and unknown domain', async () => {
  const t = await setup(); const { run } = runner(t);
  const made = await svc.createForCustomer(t.env, { organizationId: 'o1', name: 'Taken One', productId: t.productId, reason: 'seed site', adminId: 9, overrideLimit: true, subdomain: 'taken-one' });
  assert.equal(made.ok, true, JSON.stringify(made));
  const check = (label, extra = '') => run(root, 'GET', API + '/name-check', { search: `?organizationId=o1&label=${label}${extra}` });
  const free = await check('fresh-label');
  assert.equal(free.body.data.available, true); assert.match(free.body.data.host, /^fresh-label\./);
  const taken = await check('taken-one');
  assert.equal(taken.body.data.available, false); assert.equal(taken.body.data.reason, 'taken');
  assert.ok(Array.isArray(taken.body.data.suggestions) && taken.body.data.suggestions.every((s) => s.label && s.host));
  assert.equal((await check('ab')).body.data.available, false);
  assert.equal((await check('x'.repeat(201))).status, 422);
  const bad = await check('fresh-label', '&platformDomainId=nope');
  assert.equal(bad.status, 422); assert.equal(bad.body.error, 'invalid_platform_domain');
});

test('hosting: off by default; when on, only safe account fields leave the server', async () => {
  const t = await setup();
  const off = await runner(t).run(root, 'GET', API + '/hosting', { search: '?organizationId=o1' });
  assert.deepEqual(off.body.data, { enabled: false, accounts: [] });
  const customHosting = { createFormData: async () => ({ enabled: true, accounts: [
    { id: 'a1', label: 'Main', status: 'verified', workersSubdomain: 'acme', tokenHint: 'abcd...wxyz', accountId: 'cf-secret-id', r2AccessKeyId: 'AKIA' },
    { id: 'a2', label: 'New', status: 'pending', workersSubdomain: null }
  ] }) };
  const on = await runner(t, { customHosting }).run(root, 'GET', API + '/hosting', { search: '?organizationId=o1' });
  assert.deepEqual(on.body.data.accounts.map((a) => [a.id, a.usable]), [['a1', true], ['a2', false]]);
  const text = JSON.stringify(on.body);
  for (const leak of ['tokenHint', 'abcd', 'cf-secret-id', 'AKIA']) assert.ok(!text.includes(leak), leak);
});

test('publicHostingAccount exposes id, label, status, workers subdomain and usable only', () => {
  assert.deepEqual(Object.keys(publicHostingAccount({ id: 'a', label: 'L', status: 'verified', workersSubdomain: 'w', tokenHint: 'x' })).sort(), ['id', 'label', 'status', 'usable', 'workersSubdomain']);
  assert.equal(publicHostingAccount({ id: 'a', label: 'L', status: 'failed', workersSubdomain: 'w' }).usable, false);
});

test('zones: needs a safe account id, lists only active domains, uses the server infra, passes refusals through', async () => {
  const t = await setup();
  const infra = { marker: 1 }; let seen = null; let reply = { ok: true, zones: [{ id: 'z1', name: 'a.com', active: true }, { id: 'z2', name: 'b.com', active: false }] };
  const customHosting = { listZones: async (_e, args) => { seen = args; return reply; } };
  const { run } = runner(t, { customHosting, hostingInfra: infra });
  assert.equal((await run(root, 'GET', API + '/zones', { search: '?organizationId=o1' })).body.error, 'account_required');
  assert.equal((await run(root, 'GET', API + '/zones', { search: '?organizationId=o1&accountId=bad%20id!' })).status, 422);
  const ok = await run(root, 'GET', API + '/zones', { search: '?organizationId=o1&accountId=a1' });
  assert.deepEqual(ok.body.data, [{ id: 'z1', name: 'a.com' }]);
  assert.equal(seen.infra, infra); assert.equal(seen.organizationId, 'o1'); assert.equal(seen.id, 'a1');
  reply = { ok: false, status: 502, error: 'cloudflare_error', message: 'upstream said no' };
  const bad = await run(root, 'GET', API + '/zones', { search: '?organizationId=o1&accountId=a1' });
  assert.equal(bad.status, 502); assert.equal(bad.body.error, 'cloudflare_error'); assert.equal(bad.body.message, 'upstream said no');
});

test('create route: a hostingInfra in the request body is ignored; a refusal keeps its message; the write is audited', async () => {
  const t = await setup();
  const serverInfra = { server: true }; let seen = null; let reply;
  const staffCustomerSites = { createForCustomer: async (_e, input) => { seen = input; return reply; } };
  const { run, audits } = runner(t, { staffCustomerSites, hostingInfra: serverInfra });
  reply = { ok: true, siteId: 's-x', slug: 'x', label: 'x', organization: { id: 'o1', name: 'Ann Org' }, overrodeLimit: false };
  const body = { organizationId: 'o1', name: 'X', productId: 'p', reason: 'because', hostingInfra: { evil: true } };
  assert.equal((await run(root, 'POST', API, { body })).status, 200);
  assert.equal(seen.hostingInfra, serverInfra); assert.equal(seen.adminId, 9);
  assert.ok(audits.some((a) => a.action === 'staff_create_for_customer' && a.reason === 'because'));
  reply = { ok: false, status: 422, error: 'hosting_zone_required', message: 'Choose the domain the site should use.' };
  const refused = await run(root, 'POST', API, { body });
  assert.equal(refused.status, 422); assert.equal(refused.body.message, 'Choose the domain the site should use.');
});

test('page script: parses, every id and handler it uses exists, no innerHTML, and every service code has plain text', async () => {
  const t = await setup();
  const page = await renderStaffCustomerSitesPage(t.env, root, { canCreate: true, canAssign: true, canViewAs: true });
  const src = [...page.matchAll(/<script nonce="[^"]*">([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((x) => x.includes('var CS ='));
  assert.ok(src); assert.doesNotThrow(() => new Function(src));
  assert.doesNotMatch(src, /innerHTML/);
  const ids = new Set([...page.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
  for (const id of new Set([...src.matchAll(/csId\('([^']+)'\)/g)].map((m) => m[1]))) assert.ok(ids.has(id), `missing id ${id}`);
  for (const fn of new Set([...page.matchAll(/data-on(?:click|input|change|submit)="(cs[A-Za-z]+)"/g)].map((m) => m[1]))) assert.match(src, new RegExp(`function ${fn}\\(`), fn);
  const service = readFileSync(new URL('../worker/staff-customer-sites.js', import.meta.url), 'utf8');
  for (const [, code] of service.matchAll(/code: "([a-z_]+)"/g)) assert.ok(page.includes(`"${code}":`), `no text for ${code}`);
  for (const [, code] of service.matchAll(/error: "([a-z_]+)"/g)) assert.ok(page.includes(`"${code}":`), `no text for ${code}`);
});

test('page: data is escaped, not interpreted (server side renders no customer data at all)', async () => {
  const t = await setup();
  const page = await renderStaffCustomerSitesPage(t.env, root, { canCreate: true, canAssign: true, tab: '"><script>x</script>' });
  assert.doesNotMatch(page, /<script>x<\/script>/);
});

test('Platform access card: four resources, grants shown as checked, no matrix for a super admin', async () => {
  const t = await setup();
  await setPermission(t.env, 1, 'platform', 'customer_sites', 'read', true);
  const page = await renderAdminDetail(t.env, root, 1);
  assert.match(page, /id="platformAccessCard"/);
  for (const r of ['platform_domains', 'platform_host_bindings', 'customer_sites', 'custom_hosting']) assert.match(page, new RegExp(`data-area="platform" data-resource="${r}"`), r);
  assert.match(page, /data-resource="customer_sites" data-action="read" checked/);
  assert.match(page, /data-resource="customer_sites" data-action="create"\s+\/>/);
  // A super admin already has everything, so the page shows no matrix for one.
  const sup = await renderAdminDetail(t.env, root, 9);
  assert.doesNotMatch(sup, /id="platformAccessCard"/);
});

test('nav and cross-links appear only for staff who may open the other page', async () => {
  const t = await setup();
  const bindings = (admin) => renderPlatformHostBindingsPage(t.env, admin, { canManage: false, bindings: [], sites: [] });
  assert.doesNotMatch(await bindings(support), /href="\/platform\/customer-sites"/);
  assert.doesNotMatch(await renderStaffCustomerSitesPage(t.env, support, {}), /href="\/platform\/host-bindings"/);
  await setPermission(t.env, 1, 'platform', 'customer_sites', 'read', true);
  await setPermission(t.env, 1, 'platform', 'platform_host_bindings', 'read', true);
  assert.match(await bindings(support), /href="\/platform\/customer-sites"/);
  assert.match(await renderStaffCustomerSitesPage(t.env, support, {}), /href="\/platform\/host-bindings"/);
});
