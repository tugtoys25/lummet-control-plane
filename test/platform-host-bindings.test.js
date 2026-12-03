// Platform host bindings (migration 0116): staff can serve a site from the root of a platform domain or from a name in the
// portal's own zone, without changing any customer rule and without ever taking over or editing something that exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import { createFakeInfraProvider } from './support/fake-infra-provider.js';
import { createPlatformHostBindingService, normalizeBindingHost } from '../worker/platform-host-bindings.js';
import { handlePlatformDomainsRoute } from '../worker/platform-domains-routes.js';
import { normalizeDomainInput, normalizeSubdomainInput } from '../worker/zone-domains.js';
import { setPermission } from '../worker/rbac.js';
import * as pd from '../worker/platform-domains.js';
import * as siteResources from '../worker/repositories/site-resources.js';
import * as pdRepo from '../worker/repositories/platform-domains.js';
import { createPlatformDomainAdmin } from '../worker/platform-domains-admin.js';
import { releaseBindingsForSite } from '../worker/platform-host-binding-release.js';

const q = (env, sql, ...a) => env.LUMMET_DB.prepare(sql).bind(...a).first();
const ZONE_APP = 'zone-default';          // lummet.app (the platform domain's zone, from CF_ZONE_ID)
const ZONE_COM = 'zone-com';              // lummet.com (the portal's zone)

async function setup() {
  const db = createTestDb(); applyMigrations(db);
  const env = { LUMMET_DB: db, PLATFORM_DOMAIN_SUFFIX: 'lummet.app', CF_ZONE_ID: ZONE_APP, PORTAL_BASE_URL: 'https://lummet.com', CF_SELF_WORKER_NAME: 'control-plane' };
  await pd.getDefaultDomain(env);
  await db.prepare(`INSERT INTO organizations (id, name, slug, status) VALUES ('o1','Org','org','active')`).run();
  const prod = await q(env, `SELECT id FROM products LIMIT 1`);
  await db.prepare(`INSERT INTO tenants (id, name, host, api_base_url) VALUES ('t1','Brand','brand.lummet.app','https://brand.lummet.app')`).run();
  const def = await pd.getDefaultDomain(env);
  await db.prepare(`INSERT INTO sites (id, organization_id, product_id, name, slug, status, tenant_id, primary_domain, platform_domain_id) VALUES ('s1','o1',?,'Brand','brand','active','t1','brand.lummet.app',?)`).bind(prod.id, def.id).run();
  await db.prepare(`INSERT INTO site_resources (site_id, provider, resource_type, resource_id, resource_name) VALUES ('s1','fake-cloudflare','worker','w-brand','lummet-tenant-brand')`).run();
  await siteResources.saveRoute(env, { siteId: 's1', provider: 'fake-cloudflare', routeId: 'platform-route', pattern: 'brand.lummet.app/*', zoneId: null });

  const infra = createFakeInfraProvider();
  infra._seedZone('lummet.com', { zoneId: ZONE_COM });
  const dns = new Map([[ZONE_APP, []], [ZONE_COM, []]]);
  let n = 1;
  infra._dns = dns; infra._health = { ok: true, statusCode: 200 };
  infra.listDnsRecords = async (_e, z) => [...(dns.get(z) || [])];
  infra.createDnsRecord = async (_e, z, r) => { infra._calls.push({ method: 'createDnsRecord', zoneId: z, name: r.name }); const rec = { id: `rec-${n++}`, ...r }; dns.set(z, [...(dns.get(z) || []), rec]); return rec; };
  infra.deleteDnsRecord = async (_e, z, id) => { infra._calls.push({ method: 'deleteDnsRecord', zoneId: z, id }); dns.set(z, (dns.get(z) || []).filter((r) => r.id !== id)); return { ok: true }; };
  infra.checkHealth = async () => infra._health;
  const ensure = infra.ensureWorkerRoute.bind(infra);
  infra.ensureWorkerRoute = async (e, a) => { const r = await ensure(e, a); infra._routes.set(a.zoneId, [...(infra._routes.get(a.zoneId) || []), { id: r.routeId, pattern: a.pattern, script: a.workerName }]); return r; };
  const delRoute = infra.deleteWorkerRoute.bind(infra);
  infra.deleteWorkerRoute = async (e, id, o = {}) => { await delRoute(e, id, o); infra._routes.set(o.zoneId, (infra._routes.get(o.zoneId) || []).filter((r) => r.id !== id)); return { ok: true }; };

  const redeployed = [];
  const redeploy = async (_e, siteId) => { redeployed.push(siteId); return redeploy.result || { ok: true }; };
  const svc = createPlatformHostBindingService({ infra, redeploy });
  const snapshot = async () => ({
    tenant: await q(env, `SELECT host, api_base_url FROM tenants WHERE id = 't1'`),
    site: await q(env, `SELECT primary_domain, platform_domain_id, host_label FROM sites WHERE id = 's1'`),
    platformRoute: await siteResources.findActiveResource(env, 's1', 'route')
  });
  return { env, infra, svc, redeployed, redeploy, snapshot, dns };
}
const bind = (t, hostname, extra = {}) => t.svc.bind(t.env, { siteId: 's1', hostname, confirmHostname: hostname, actorId: 'staff:1', ...extra });
const calls = (t, m) => t.infra._calls.filter((c) => c.method === m);

test('the customer rules are unchanged: customers still cannot claim a platform domain or the portal host', async () => {
  const env = { PLATFORM_DOMAIN_SUFFIX: 'lummet.app', PORTAL_BASE_URL: 'https://lummet.com' };
  for (const host of ['lummet.app', 'www.lummet.app', 'x.lummet.app', 'lummet.com', 'shop.lummet.com']) {
    assert.equal(normalizeDomainInput(host, env, ['lummet.app']).error, 'domain_reserved', host);
    assert.equal(normalizeSubdomainInput(`a.${host}`, env, ['lummet.app']).error, 'domain_reserved', host);
  }
});

test('binds the root of a platform domain: route + proxied record added, nothing existing changed', async () => {
  const t = await setup();
  const before = await t.snapshot();
  const r = await bind(t, 'lummet.app');
  assert.deepEqual([r.ok, r.state], [true, 'active']);
  assert.deepEqual(calls(t, 'ensureWorkerRoute').map((c) => [c.pattern, c.workerName, c.zoneId]), [['lummet.app/*', 'lummet-tenant-brand', ZONE_APP]]);
  assert.deepEqual(t.dns.get(ZONE_APP).map((x) => [x.name, x.type, x.proxied]), [['lummet.app', 'AAAA', true]]);
  const after = await t.snapshot();
  // the site's platform address, tenant host, domain and route record are untouched; only the primary address changed
  assert.deepEqual(after.tenant, before.tenant);
  assert.deepEqual(after.platformRoute, before.platformRoute);
  assert.equal(after.site.platform_domain_id, before.site.platform_domain_id);
  assert.equal(after.site.primary_domain, 'lummet.app');
  assert.deepEqual(t.redeployed, ['s1']);
  const row = await q(t.env, `SELECT status, route_created, dns_created, made_primary, previous_primary FROM platform_host_bindings`);
  assert.deepEqual({ ...row }, { status: 'active', route_created: 1, dns_created: 1, made_primary: 1, previous_primary: 'brand.lummet.app' });
});

test('binds a subdomain of the portal zone, but never the portal host itself', async () => {
  const t = await setup();
  const r = await bind(t, 'shop.lummet.com');
  assert.deepEqual([r.ok, r.state], [true, 'active']);
  assert.equal(calls(t, 'ensureWorkerRoute')[0].zoneId, ZONE_COM);
  const p = await t.svc.preview(t.env, { siteId: 's1', hostname: 'lummet.com' });
  assert.deepEqual(p.blockers.map((b) => b.code), ['host_is_portal']);
  assert.equal(calls(t, 'findZoneByName').length >= 1, true);
  assert.equal((await bind(t, 'lummet.com')).error, 'binding_blocked');
});

test('a proxied wildcard already covers www.<platform domain>: no DNS record is created', async () => {
  const t = await setup();
  t.dns.set(ZONE_APP, [{ id: 'wild', type: 'AAAA', name: '*.lummet.app', content: '100::', proxied: true }]);
  assert.equal((await bind(t, 'www.lummet.app')).state, 'active');
  assert.equal(calls(t, 'createDnsRecord').length, 0);
  assert.equal((await q(t.env, `SELECT dns_created FROM platform_host_bindings`)).dns_created, 0);
});

test('never takes over a route that points at another Worker, and never edits an unproxied record', async () => {
  const t = await setup();
  t.infra._routes.set(ZONE_APP, [{ id: 'r-other', pattern: 'lummet.app/*', script: 'some-other-worker' }]);
  const r = await bind(t, 'lummet.app');
  assert.deepEqual([r.error, r.blockers.map((b) => b.code)], ['binding_blocked', ['route_in_use']]);
  assert.equal(calls(t, 'ensureWorkerRoute').length, 0);
  assert.equal(t.infra._routes.get(ZONE_APP)[0].script, 'some-other-worker');

  const u = await setup();
  u.dns.set(ZONE_APP, [{ id: 'grey', type: 'A', name: 'lummet.app', content: '1.2.3.4', proxied: false }]);
  const r2 = await bind(u, 'lummet.app');
  assert.deepEqual(r2.blockers.map((b) => b.code), ['dns_not_proxied']);
  assert.deepEqual(u.dns.get(ZONE_APP).map((x) => x.id), ['grey']);
  assert.equal(calls(u, 'deleteDnsRecord').length + calls(u, 'createDnsRecord').length, 0);
  assert.equal((await q(u.env, `SELECT COUNT(*) AS n FROM platform_host_bindings`)).n, 0);
});

test('names that belong to something else are refused', async () => {
  const t = await setup();
  const codes = async (h) => (await t.svc.preview(t.env, { siteId: 's1', hostname: h })).blockers.map((b) => b.code);
  assert.deepEqual(await codes('customers.lummet.app'), ['host_is_fallback_origin']);
  assert.deepEqual(await codes('brand.lummet.app'), ['host_is_site_address', 'host_is_platform_address']);
  assert.deepEqual(await codes('x.workers.dev'), ['host_not_allowed']);
  await t.env.LUMMET_DB.prepare(`INSERT INTO domains (id, site_id, hostname, status, verification_token) VALUES ('d1','s1','shop.lummet.com','active','tok')`).run();
  assert.deepEqual(await codes('shop.lummet.com'), ['host_is_customer_domain']);
  assert.equal((await bind(t, 'lummet.app')).ok, true);
  assert.deepEqual(await codes('lummet.app'), ['host_already_bound']);
  assert.equal((await t.svc.preview(t.env, { siteId: 'nope', hostname: 'lummet.app' })).error, 'site_not_found');
  assert.equal(normalizeBindingHost('*.lummet.app').error, 'invalid_domain');
  assert.equal(normalizeBindingHost('https://WWW.Lummet.App/x').hostname, 'www.lummet.app');
});

test('a host that does not answer yet stays pending; verify finishes it', async () => {
  const t = await setup();
  t.infra._health = { ok: false, statusCode: null };
  const r = await bind(t, 'lummet.app');
  assert.deepEqual([r.ok, r.state], [true, 'pending']);
  assert.equal((await t.snapshot()).site.primary_domain, 'brand.lummet.app');       // nothing switched while it does not answer
  t.infra._health = { ok: true, statusCode: 200 };
  const id = r.bindingId;
  assert.equal((await t.svc.verify(t.env, id)).state, 'active');
  assert.equal((await t.snapshot()).site.primary_domain, 'lummet.app');
  assert.equal(calls(t, 'ensureWorkerRoute').length, 1, 'the route is created once, not again on verify');
});

test('a customer\'s primary custom domain is never overwritten', async () => {
  const t = await setup();
  await t.env.LUMMET_DB.prepare(`INSERT INTO domains (id, site_id, hostname, is_primary, status, verification_token) VALUES ('d1','s1','customer.com',1,'active','tok')`).run();
  await t.env.LUMMET_DB.prepare(`UPDATE sites SET primary_domain = 'customer.com' WHERE id = 's1'`).run();
  const r = await bind(t, 'lummet.app', { makePrimary: true });
  assert.equal(r.state, 'active');
  assert.match(r.warnings.join(' '), /primary custom domain/);
  assert.equal((await t.snapshot()).site.primary_domain, 'customer.com');
  assert.equal((await q(t.env, `SELECT is_primary FROM domains WHERE id = 'd1'`)).is_primary, 1);
  assert.equal(t.redeployed.length, 0);
});

test('remove: restores the old primary address, deletes only what it created', async () => {
  const t = await setup();
  const r = await bind(t, 'lummet.app');
  const bad = await t.svc.remove(t.env, r.bindingId, { confirmHostname: 'nope' });
  assert.equal(bad.error, 'confirmation_required');
  const out = await t.svc.remove(t.env, r.bindingId, { confirmHostname: 'lummet.app' });
  assert.equal(out.ok, true);
  assert.equal((await t.snapshot()).site.primary_domain, 'brand.lummet.app');
  assert.deepEqual(t.redeployed, ['s1', 's1']);
  assert.deepEqual(t.infra._routes.get(ZONE_APP), []);
  assert.deepEqual(t.dns.get(ZONE_APP), []);
  assert.equal((await t.svc.remove(t.env, r.bindingId, { confirmHostname: 'lummet.app' })).unchanged, true);
  // the name is free again
  assert.equal((await bind(t, 'lummet.app')).state, 'active');
});

test('remove keeps a record and a route that existed before the binding', async () => {
  const t = await setup();
  t.dns.set(ZONE_APP, [{ id: 'mine', type: 'AAAA', name: 'lummet.app', content: '100::', proxied: true }]);
  t.infra._routes.set(ZONE_APP, [{ id: 'mine-route', pattern: 'lummet.app/*', script: 'lummet-tenant-brand' }]);
  const r = await bind(t, 'lummet.app', { makePrimary: false });
  assert.equal(r.state, 'active');
  assert.equal(calls(t, 'ensureWorkerRoute').length + calls(t, 'createDnsRecord').length, 0);
  await t.svc.remove(t.env, r.bindingId, { confirmHostname: 'lummet.app' });
  assert.equal(calls(t, 'deleteWorkerRoute').length + calls(t, 'deleteDnsRecord').length, 0);
  assert.deepEqual(t.dns.get(ZONE_APP).map((x) => x.id), ['mine']);
  assert.equal((await t.snapshot()).site.primary_domain, 'brand.lummet.app');
});

test('a route failure is reported with its step and can be resumed', async () => {
  const t = await setup();
  t.infra._routeFailByPattern.set('lummet.app/*', 'boom');
  const r = await bind(t, 'lummet.app');
  assert.deepEqual([r.ok, r.error, r.step], [false, 'binding_failed', 'route']);
  t.infra._routeFailByPattern.clear();
  assert.equal((await t.svc.verify(t.env, r.bindingId)).state, 'active');
  assert.equal(calls(t, 'createDnsRecord').length, 1, 'the DNS record is not created twice');
});

test('a Cloudflare token missing a permission blocks with a plain message', async () => {
  const t = await setup();
  t.infra._accessMissing.set(ZONE_COM, ['Workers Routes: Edit']);
  const p = await t.svc.preview(t.env, { siteId: 's1', hostname: 'shop.lummet.com' });
  assert.deepEqual(p.blockers.map((b) => b.code), ['token_permissions']);
  assert.match(p.blockers[0].message, /Workers Routes: Edit/);
});

test('migration 0116 is idempotent and only adds a table', () => {
  const db = createTestDb(); applyMigrations(db);
  const sql = readFileSync(new URL('../migrations/0116_platform_host_bindings.sql', import.meta.url), 'utf8');
  db._exec(sql); db._exec(sql);
  assert.doesNotMatch(sql.replace(/--.*$/gm, ''), /\b(ALTER|DROP|DELETE|UPDATE)\b/i);
});

test('staff API: own permission, read vs manage, audited', async () => {
  const t = await setup();
  const audits = [];
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  const call = async (admin, method, path, body) => {
    const request = new Request(`https://portal.test${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const res = await handlePlatformDomainsRoute({ env: t.env, request, url: new URL(request.url), method, path: new URL(request.url).pathname, admin, requestId: 'r', ipHash: 'ip', json, html: (c) => new Response(c), logAudit: async (_e, a) => { audits.push(a); } }, { hostBindingService: t.svc });
    return { status: res.status, body: await res.json() };
  };
  const mk = async (name, resource, actions) => {
    const r = await t.env.LUMMET_DB.prepare(`INSERT INTO lummet_admins (email, password_hash, role) VALUES (?, 'x', 'admin')`).bind(`${name}@x.test`).run();
    for (const a of actions) await setPermission(t.env, Number(r.meta.last_row_id), 'platform', resource, a, true);
    return { id: Number(r.meta.last_row_id), role: 'admin' };
  };
  const reader = await mk('reader', 'platform_host_bindings', ['read']);
  const manager = await mk('manager', 'platform_host_bindings', ['update']);
  const domainsOnly = await mk('domains', 'platform_domains', ['read', 'update']);   // the existing permission does NOT grant this
  const body = { siteId: 's1', hostname: 'lummet.app', confirmHostname: 'lummet.app' };
  assert.equal((await call(domainsOnly, 'GET', '/api/platform/host-bindings')).status, 403);
  assert.equal((await call(domainsOnly, 'POST', '/api/platform/host-bindings', body)).status, 403);
  const prev = await call(reader, 'GET', '/api/platform/host-bindings/preview?siteId=s1&hostname=lummet.app');
  assert.deepEqual([prev.status, prev.body.data.blockers], [200, []]);
  assert.equal((await call(reader, 'POST', '/api/platform/host-bindings', body)).status, 403);
  const wrong = await call(manager, 'POST', '/api/platform/host-bindings', { ...body, confirmHostname: 'x' });
  assert.deepEqual([wrong.status, wrong.body.error], [422, 'confirmation_required']);
  const ok = await call(manager, 'POST', '/api/platform/host-bindings', body);
  assert.deepEqual([ok.status, ok.body.state], [200, 'active']);
  assert.equal((await call(reader, 'GET', '/api/platform/host-bindings?siteId=s1')).body.data.length, 1);
  assert.equal((await call(reader, 'DELETE', `/api/platform/host-bindings/${ok.body.bindingId}`, { confirmHostname: 'lummet.app' })).status, 403);
  assert.equal((await call(manager, 'DELETE', `/api/platform/host-bindings/${ok.body.bindingId}`, { confirmHostname: 'lummet.app' })).status, 200);
  assert.deepEqual(audits.map((a) => `${a.resource}:${a.action}:${a.success}`), ['platform_host_binding:bind:false', 'platform_host_binding:bind:true', 'platform_host_binding:remove:true']);
});

test('staff page: own permission, lists bindings, escapes data, hides write controls from read-only staff, nav entry present', async () => {
  const t = await setup();
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  const page = async (admin) => {
    const request = new Request('https://portal.test/platform/host-bindings');
    const res = await handlePlatformDomainsRoute({ env: t.env, request, url: new URL(request.url), method: 'GET', path: '/platform/host-bindings', admin, requestId: 'r', ipHash: 'ip', json, html: (c) => new Response(c, { headers: { 'content-type': 'text/html' } }), logAudit: async () => {} }, { hostBindingService: t.svc });
    return { status: res.status, text: await res.text() };
  };
  const mk = async (name, resource, actions) => {
    const r = await t.env.LUMMET_DB.prepare(`INSERT INTO lummet_admins (email, password_hash, role) VALUES (?, 'x', 'admin')`).bind(`${name}@x.test`).run();
    for (const a of actions) await setPermission(t.env, Number(r.meta.last_row_id), 'platform', resource, a, true);
    return { id: Number(r.meta.last_row_id), role: 'admin' };
  };
  assert.equal((await page(await mk('none', 'platform_host_bindings', []))).status, 403);
  assert.equal((await page(await mk('domainsonly', 'platform_domains', ['read', 'update']))).status, 403);

  assert.equal((await bind(t, 'lummet.app')).ok, true);
  await t.env.LUMMET_DB.prepare(`UPDATE sites SET name = ? WHERE id = 's1'`).bind('<img src=x onerror=alert(1)>').run();

  const reader = await page(await mk('reader', 'platform_host_bindings', ['read']));
  assert.equal(reader.status, 200);
  assert.match(reader.text, /lummet\.app/);
  assert.doesNotMatch(reader.text, /<img src=x/);
  assert.match(reader.text, /&lt;img src=x/);
  assert.doesNotMatch(reader.text, />Remove</);          // no write controls for read-only staff
  assert.match(reader.text, /read-only access/);

  const manager = await page(await mk('manager', 'platform_host_bindings', ['update']));
  assert.equal(manager.status, 200);
  assert.match(manager.text, />Remove</);
  assert.match(manager.text, /Preview/);

  const nav = readFileSync(new URL('../worker/views/layout.js', import.meta.url), 'utf8');
  assert.match(nav, /href: "\/platform\/host-bindings"[^}]*resource: "platform_host_bindings"/);
});

test('staff page script is valid JS and emits real newlines and ellipses, not literal escapes; makePrimary is omitted when automatic', async () => {
  const t = await setup();
  const { renderPlatformHostBindingsPage } = await import('../worker/views/pages/platform-host-bindings.js');
  const page = await renderPlatformHostBindingsPage(t.env, { id: 1, role: 'super_admin' }, { canManage: true, bindings: [] });
  const src = [...page.matchAll(/<script nonce="[^"]*">([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((x) => x.includes('var HB ='));
  assert.ok(src, 'page script found');
  assert.doesNotThrow(() => new Function(src));
  assert.doesNotMatch(src, /\\\\[nu]/);                       // no doubled escapes
  assert.match(src, /'Checking\\u2026'/);
  assert.match(src, /join\('\\n'\)/);
  assert.match(src, /mp === 'auto' \? ''/);
  assert.match(page, /<option value="auto">/);
});

test('a platform domain cannot be removed while a host binding uses its root; it can once the binding is removed', async () => {
  const t = await setup();
  await pdRepo.insert(t.env, { id: 'pd2', hostname: 'second.app', label: 'Second', cfZoneId: 'zone-second', status: 'active', sortOrder: 5 });
  t.infra._seedZone('second.app', { zoneId: 'zone-second' });
  t.dns.set('zone-second', []);
  const admin = createPlatformDomainAdmin({ infra: t.infra });
  const b = await bind(t, 'second.app');
  assert.equal(b.ok, true, JSON.stringify(b));
  const refused = await admin.remove(t.env, 'pd2');
  assert.deepEqual([refused.ok, refused.error, refused.status], [false, 'domain_has_host_bindings', 409]);
  assert.ok(await pdRepo.get(t.env, 'pd2'));
  await t.svc.remove(t.env, b.bindingId, { confirmHostname: 'second.app' });
  assert.equal((await admin.remove(t.env, 'pd2')).ok, true);
});

test('releasing a deleted site removes only what the binding created and never redeploys', async () => {
  const t = await setup();
  const b = await bind(t, 'lummet.app');
  assert.equal(b.ok, true);
  t.redeployed.length = 0;
  t.infra._calls.length = 0;
  assert.equal(await releaseBindingsForSite(t.infra, t.env, 's1'), 1);
  assert.equal(calls(t, 'deleteWorkerRoute').length, 1);
  assert.equal(calls(t, 'deleteDnsRecord').length, 1);
  assert.deepEqual(t.redeployed, []);
  assert.equal((await q(t.env, `SELECT status FROM platform_host_bindings`)).status, 'removed');
  assert.equal(await releaseBindingsForSite(t.infra, t.env, 's1'), 0);            // second run is a no-op
  // a route/record that existed before the binding is left alone
  t.infra._routes.set(ZONE_COM, [{ id: 'pre-route', pattern: 'shop.lummet.com/*', script: 'lummet-tenant-brand' }]);
  t.dns.set(ZONE_COM, [{ id: 'pre-dns', name: 'shop.lummet.com', type: 'AAAA', content: '100::', proxied: true }]);
  const b2 = await bind(t, 'shop.lummet.com');
  assert.equal(b2.ok, true, JSON.stringify(b2));
  t.infra._calls.length = 0;
  assert.equal(await releaseBindingsForSite(t.infra, t.env, 's1'), 1);
  assert.equal(calls(t, 'deleteWorkerRoute').length, 0);
  assert.equal(calls(t, 'deleteDnsRecord').length, 0);
});

test('a provider failure while releasing throws so the teardown job retries, and the binding stays live', async () => {
  const t = await setup();
  await bind(t, 'lummet.app');
  t.infra._deleteFailures.set('deleteWorkerRoute', 'Cloudflare 500');
  await assert.rejects(() => releaseBindingsForSite(t.infra, t.env, 's1'), /host binding route lummet\.app/);
  assert.notEqual((await q(t.env, `SELECT status FROM platform_host_bindings`)).status, 'removed');
});

test('preview warns about cookies on the root of a platform domain, not on a portal-zone subdomain', async () => {
  const t = await setup();
  const root = await t.svc.preview(t.env, { siteId: 's1', hostname: 'lummet.app' });
  assert.ok(root.warnings.some((w) => /cookies for every customer site/.test(w)));
  const www = await t.svc.preview(t.env, { siteId: 's1', hostname: 'www.lummet.app' });
  assert.ok(www.warnings.some((w) => /cookies for every customer site/.test(w)));
  const sub = await t.svc.preview(t.env, { siteId: 's1', hostname: 'shop.lummet.com' });
  assert.ok(!sub.warnings.some((w) => /cookies/.test(w)));
});

test('page: site picker lists sites (escaped); removed bindings hidden unless asked; paging works', async () => {
  const t = await setup();
  const json = (d, st = 200) => new Response(JSON.stringify(d), { status: st, headers: { 'content-type': 'application/json' } });
  const get = async (path) => {
    const request = new Request(`https://portal.test${path}`);
    const res = await handlePlatformDomainsRoute({ env: t.env, request, url: new URL(request.url), method: 'GET', path: new URL(request.url).pathname, admin: { id: 'root', role: 'super_admin' }, requestId: 'r', ipHash: 'ip', json, html: (c) => new Response(c, { headers: { 'content-type': 'text/html' } }), logAudit: async () => {} }, { hostBindingService: t.svc });
    return res.text();
  };
  await t.env.LUMMET_DB.prepare(`UPDATE sites SET name = ? WHERE id = 's1'`).bind('<b>Evil</b>').run();
  const b = await bind(t, 'lummet.app');
  const first = await get('/platform/host-bindings');
  assert.match(first, /<datalist id="hb-sites"><option value="s1">&lt;b&gt;Evil&lt;\/b&gt; \(brand\)/);
  assert.match(first, /Show removed/);
  await t.svc.remove(t.env, b.bindingId, { confirmHostname: 'lummet.app' });
  assert.doesNotMatch(await get('/platform/host-bindings'), /<strong>lummet\.app<\/strong>/);
  assert.match(await get('/platform/host-bindings?removed=1'), /<strong>lummet\.app<\/strong>/);
  assert.match(await get('/platform/host-bindings?removed=1&page=2'), /No host bindings yet/);
});

test('releasing on site deletion is a no-op when migration 0116 has not run (the table is missing), so deletion never breaks', async () => {
  const t = await setup();
  await t.env.LUMMET_DB.prepare('DROP TABLE platform_host_bindings').run();
  assert.equal(await releaseBindingsForSite(t.infra, t.env, 's1'), 0);
});
