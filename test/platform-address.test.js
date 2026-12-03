// Same-zone probe (worker/platform-host-probe.js) and the platform address switch (worker/platform-address.js, migration 0118).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import { createFakeInfraProvider } from './support/fake-infra-provider.js';
import { createPlatformHostBindingService } from '../worker/platform-host-bindings.js';
import { createPlatformHostBindingOps } from '../worker/platform-host-binding-ops.js';
import { createPlatformAddressService, platformAddressResponseFor, releaseAddressForSite } from '../worker/platform-address.js';
import { createSiteDomainMoveService } from '../worker/site-domain-moves.js';
import { handlePlatformDomainsRoute } from '../worker/platform-domains-routes.js';
import { isControlPlaneZone } from '../worker/platform-host-probe.js';
import { healthSiteFor } from '../worker/deployments.js';
import { logAudit } from '../worker/audit.js';
import { setPermission } from '../worker/rbac.js';
import * as pd from '../worker/platform-domains.js';
import * as siteResources from '../worker/repositories/site-resources.js';

const q = (env, sql, ...a) => env.LUMMET_DB.prepare(sql).bind(...a).first();
const run = (env, sql, ...a) => env.LUMMET_DB.prepare(sql).bind(...a).run();
const ZONE_APP = 'zone-default';   // lummet.app: where the platform addresses live (the control plane is NOT in this zone)
const ZONE_COM = 'zone-com';       // lummet.com: the portal's own zone
const PLATFORM_HOST = 'brand.lummet.app';

async function setup() {
  const db = createTestDb(); applyMigrations(db);
  const env = { LUMMET_DB: db, PLATFORM_DOMAIN_SUFFIX: 'lummet.app', CF_ZONE_ID: ZONE_APP, PORTAL_BASE_URL: 'https://lummet.com', CF_SELF_WORKER_NAME: 'control-plane' };
  await pd.getDefaultDomain(env);
  await run(env, `INSERT INTO organizations (id, name, slug, status) VALUES ('o1','Org','org','active')`);
  const prod = await q(env, `SELECT id FROM products LIMIT 1`);
  const def = await pd.getDefaultDomain(env);
  await run(env, `INSERT INTO tenants (id, name, host, api_base_url) VALUES ('t1','Brand','${PLATFORM_HOST}','https://${PLATFORM_HOST}')`);
  await run(env, `INSERT INTO sites (id, organization_id, product_id, name, slug, status, tenant_id, primary_domain, platform_domain_id) VALUES ('s1','o1',?,'Brand','brand','active','t1','${PLATFORM_HOST}',?)`, prod.id, def.id);
  await run(env, `INSERT INTO site_resources (site_id, provider, resource_type, resource_id, resource_name) VALUES ('s1','fake-cloudflare','worker','w-brand','lummet-tenant-brand')`);
  await siteResources.saveRoute(env, { siteId: 's1', provider: 'fake-cloudflare', routeId: 'platform-route', pattern: `${PLATFORM_HOST}/*`, zoneId: null });

  const infra = createFakeInfraProvider();
  infra._seedZone('lummet.com', { zoneId: ZONE_COM });
  infra._routes.set(ZONE_APP, [{ id: 'platform-route', pattern: `${PLATFORM_HOST}/*`, script: 'lummet-tenant-brand' }]);
  const dns = new Map([[ZONE_APP, []], [ZONE_COM, []]]);
  let n = 1;
  infra.PROVIDER_NAME = 'fake-cloudflare';
  infra._health = { ok: true, statusCode: 200 };
  infra.listDnsRecords = async (_e, z) => [...(dns.get(z) || [])];
  infra.createDnsRecord = async (_e, z, r) => { infra._calls.push({ method: 'createDnsRecord', zoneId: z, name: r.name }); const rec = { id: `rec-${n++}`, ...r }; dns.set(z, [...(dns.get(z) || []), rec]); return rec; };
  infra.deleteDnsRecord = async (_e, z, id) => { dns.set(z, (dns.get(z) || []).filter((r) => r.id !== id)); return { ok: true }; };
  infra.checkHealth = async (_e, { url }) => { infra._calls.push({ method: 'checkHealth', url }); return infra._healthByHost?.[new URL(url).hostname] || infra._health; };
  const ensure = infra.ensureWorkerRoute.bind(infra);
  infra.ensureWorkerRoute = async (e, a) => { const r = await ensure(e, a); infra._routes.set(a.zoneId, [...(infra._routes.get(a.zoneId) || []), { id: r.routeId, pattern: a.pattern, script: a.workerName }]); return r; };
  const delRoute = infra.deleteWorkerRoute.bind(infra);
  infra.deleteWorkerRoute = async (e, id, o = {}) => { await delRoute(e, id, o); infra._routes.set(o.zoneId, (infra._routes.get(o.zoneId) || []).filter((r) => r.id !== id)); return { ok: true }; };
  infra.repointWorkerRoute = async (_e, routeId, { pattern, workerName, zoneId }) => {
    infra._calls.push({ method: 'repointWorkerRoute', routeId, pattern, workerName, zoneId });
    if (infra._repointFailure) throw new Error(infra._repointFailure);
    const route = (infra._routes.get(zoneId) || []).find((r) => r.id === routeId);
    if (!route || route.pattern !== pattern) throw new Error('route changed');
    route.script = workerName;
    return { routeId };
  };
  const redeployed = [];
  const redeploy = async (_e, siteId) => { redeployed.push(siteId); return { ok: true }; };
  const svc = createPlatformHostBindingService({ infra, redeploy });
  const ops = createPlatformHostBindingOps({ infra, redeploy, service: svc });
  const addr = createPlatformAddressService({ infra });
  const site = () => q(env, `SELECT primary_domain FROM sites WHERE id = 's1'`);
  const route = (zone, pattern) => (infra._routes.get(zone) || []).find((r) => r.pattern === pattern);
  return { env, infra, svc, ops, addr, redeploy, redeployed, site, route, dns };
}
const bind = (t, hostname, extra = {}) => t.svc.bind(t.env, { siteId: 's1', hostname, confirmHostname: hostname, actorId: 'staff:1', ...extra });
const codes = (r) => r.blockers.map((b) => b.code);
const MUTATING = ['ensureWorkerRoute', 'deleteWorkerRoute', 'repointWorkerRoute', 'createDnsRecord', 'deleteDnsRecord'];
const GUARD = `${PLATFORM_HOST}/en/api/super/*`;

// ============================================================ the same-zone probe

test('a host in the control plane\'s own zone answering 522 is proven by route and DNS, so it becomes active (not pending)', async () => {
  const t = await setup();
  t.infra._health = { ok: false, statusCode: 522 };
  const r = await bind(t, 'reviews.lummet.com');
  assert.equal(r.ok, true);
  assert.equal(r.state, 'active');
  assert.match(r.warnings.join(' '), /same Cloudflare zone as the control plane/);
  assert.equal((await q(t.env, `SELECT status, last_error FROM platform_host_bindings WHERE hostname = 'reviews.lummet.com'`)).status, 'active');
  assert.equal((await t.site()).primary_domain, 'reviews.lummet.com', 'it was made primary now that it is active');
  assert.deepEqual(t.redeployed, ['s1']);
});

test('a pending binding in the control plane\'s zone becomes active on Verify', async () => {
  const t = await setup();
  t.infra._health = { ok: false, statusCode: 522 };
  const id = (await q(t.env, `SELECT 1`)) && null;
  // simulate the state the staff page showed: route in place, status pending
  await run(t.env, `INSERT INTO platform_host_bindings (id, hostname, site_id, zone_id, zone_name, worker_name, status, want_primary, last_error) VALUES ('b1','reviews.lummet.com','s1',?, 'lummet.com','lummet-tenant-brand','pending',0,'check: 522')`, ZONE_COM);
  const v = await t.svc.verify(t.env, 'b1');
  assert.equal(v.state, 'active');
  assert.equal((await q(t.env, `SELECT status, last_error FROM platform_host_bindings WHERE id = 'b1'`)).last_error, null);
  assert.equal(id, null);
});

test('the same 522 on a platform domain host (a different zone) is still reported: a real request is the proof there', async () => {
  const t = await setup();
  t.infra._health = { ok: false, statusCode: 522 };
  const r = await bind(t, 'www.lummet.app');
  assert.equal(r.state, 'pending');
  assert.match(r.detail, /status 522/);
});

test('in the control plane\'s zone a missing route is still a problem, and the check says which', async () => {
  const t = await setup();
  t.infra._health = { ok: false, statusCode: 522 };
  await bind(t, 'reviews.lummet.com');
  const b = await q(t.env, `SELECT * FROM platform_host_bindings WHERE hostname = 'reviews.lummet.com'`);
  t.infra._routes.set(ZONE_COM, []);
  const c = await t.ops.check(t.env, b.id);
  assert.equal(c.results[0].healthy, false);
  assert.ok(c.results[0].findings.some((f) => f.code === 'route_missing'));
  assert.ok(c.results[0].findings.some((f) => f.code === 'not_answering' && /does not exist/.test(f.message)));
});

test('re-check explains a configuration-verified host with an info finding and stays healthy', async () => {
  const t = await setup();
  t.infra._health = { ok: false, statusCode: 522 };
  await bind(t, 'reviews.lummet.com');
  const b = await q(t.env, `SELECT id FROM platform_host_bindings WHERE hostname = 'reviews.lummet.com'`);
  const c = await t.ops.check(t.env, b.id);
  assert.equal(c.results[0].healthy, true);
  assert.deepEqual(c.results[0].findings.map((f) => [f.severity, f.code]), [['info', 'verified_by_configuration']]);
});

test('isControlPlaneZone: the portal host zone only', () => {
  const env = { PORTAL_BASE_URL: 'https://portal.lummet.com' };
  assert.equal(isControlPlaneZone(env, 'lummet.com'), true);
  assert.equal(isControlPlaneZone(env, 'portal.lummet.com'), true);
  assert.equal(isControlPlaneZone(env, 'lummet.app'), false);
  assert.equal(isControlPlaneZone({}, 'lummet.com'), false);
  assert.equal(isControlPlaneZone(env, ''), false);
});

test('deploy health check uses the platform address when the primary is a host binding in the control plane\'s zone', async () => {
  const t = await setup();
  await bind(t, 'reviews.lummet.com');
  const site = await q(t.env, `SELECT * FROM sites WHERE id = 's1'`);
  assert.equal(site.primary_domain, 'reviews.lummet.com');
  assert.equal((await healthSiteFor(t.env, site, PLATFORM_HOST)).primary_domain, PLATFORM_HOST);
  assert.equal((await healthSiteFor(t.env, { ...site, primary_domain: 'www.example.com' }, PLATFORM_HOST)).primary_domain, 'www.example.com', 'a customer domain is untouched');
  await bind(t, 'www.lummet.app').catch(() => null);
  assert.equal((await healthSiteFor(t.env, { ...site, primary_domain: 'www.lummet.app' }, PLATFORM_HOST)).primary_domain, 'www.lummet.app', 'a binding in another zone is untouched');
});

// ============================================================ the platform address switch

async function primaryOnBinding(t, host = 'reviews.lummet.com') {
  const r = await bind(t, host);
  assert.equal(r.state, 'active');
  assert.equal((await t.site()).primary_domain, host);
}

test('address: while the platform address is the primary, it cannot be turned off', async () => {
  const t = await setup();
  const p = await t.addr.preview(t.env, 's1', 'redirect');
  assert.deepEqual(codes(p), ['platform_address_is_primary']);
  assert.equal((await t.addr.apply(t.env, 's1', { mode: 'redirect', confirmHostname: PLATFORM_HOST })).error, 'address_blocked');
  assert.equal(t.infra._calls.filter((c) => MUTATING.includes(c.method)).length, 0);
});

test('address: preview changes nothing; a typed confirmation is required to turn off', async () => {
  const t = await setup();
  await primaryOnBinding(t);
  const before = t.infra._calls.filter((c) => MUTATING.includes(c.method)).length;
  const p = await t.addr.preview(t.env, 's1', 'redirect');
  assert.deepEqual(p.blockers, []);
  assert.equal(p.current, 'on');
  assert.match(p.effects.join(' '), /temporary redirect to https:\/\/reviews\.lummet\.com/);
  assert.equal(t.infra._calls.filter((c) => MUTATING.includes(c.method)).length, before);
  assert.equal((await t.addr.apply(t.env, 's1', { mode: 'redirect' })).error, 'confirmation_required');
  assert.equal(await q(t.env, `SELECT 1 AS x FROM site_platform_address`), null);
});

test('address: off (redirect) keeps the management path on the site, repoints the public route, and redirects visitors', async () => {
  const t = await setup();
  await primaryOnBinding(t);
  const r = await t.addr.apply(t.env, 's1', { mode: 'redirect', confirmHostname: PLATFORM_HOST, actorId: 'staff:1' });
  assert.equal(r.ok, true); assert.equal(r.state, 'redirect');
  assert.equal(t.route(ZONE_APP, GUARD).script, 'lummet-tenant-brand', 'the signed management path still reaches the site');
  assert.equal(t.route(ZONE_APP, `${PLATFORM_HOST}/*`).script, 'control-plane');
  const row = await q(t.env, `SELECT * FROM site_platform_address WHERE site_id = 's1'`);
  assert.equal(row.mode, 'redirect'); assert.equal(row.redirect_to, 'reviews.lummet.com'); assert.equal(row.guard_created, 1);
  // nothing about the site changed
  assert.equal((await t.site()).primary_domain, 'reviews.lummet.com');
  assert.equal((await q(t.env, `SELECT host FROM tenants WHERE id = 't1'`)).host, PLATFORM_HOST);
  assert.equal((await q(t.env, `SELECT status FROM platform_host_bindings WHERE hostname = 'reviews.lummet.com'`)).status, 'active');
  // the request path
  const get = await platformAddressResponseFor(t.env, new Request(`https://${PLATFORM_HOST}/news/a?x=1`));
  assert.equal(get.status, 302); assert.equal(get.headers.get('Location'), 'https://reviews.lummet.com/news/a?x=1');
  const post = await platformAddressResponseFor(t.env, new Request(`https://${PLATFORM_HOST}/form`, { method: 'POST' }));
  assert.equal(post.status, 307);
  assert.equal(await platformAddressResponseFor(t.env, new Request('https://reviews.lummet.com/')), null, 'other hosts are not touched');
});

test('address: redirect -> gone -> removed -> on; turning on restores the route for the site and removes the management route', async () => {
  const t = await setup();
  await primaryOnBinding(t);
  await t.addr.apply(t.env, 's1', { mode: 'redirect', confirmHostname: PLATFORM_HOST });
  const g = await t.addr.apply(t.env, 's1', { mode: 'gone', confirmHostname: PLATFORM_HOST });
  assert.equal(g.state, 'gone');
  const gone = await platformAddressResponseFor(t.env, new Request(`https://${PLATFORM_HOST}/`));
  assert.equal(gone.status, 410);
  assert.equal(t.infra._calls.filter((c) => c.method === 'ensureWorkerRoute' && c.pattern === GUARD).length, 1, 'the management route is created once');

  const rm = await t.addr.apply(t.env, 's1', { mode: 'removed', confirmHostname: PLATFORM_HOST });
  assert.equal(rm.state, 'removed');
  assert.equal(t.route(ZONE_APP, `${PLATFORM_HOST}/*`), undefined, 'the public route is gone');
  assert.ok(t.route(ZONE_APP, GUARD), 'the management route stays');
  assert.equal(await platformAddressResponseFor(t.env, new Request(`https://${PLATFORM_HOST}/`)).then((x) => x.status), 410);

  const on = await t.addr.apply(t.env, 's1', { mode: 'on' });
  assert.equal(on.state, 'on');
  assert.equal(t.route(ZONE_APP, `${PLATFORM_HOST}/*`).script, 'lummet-tenant-brand');
  assert.equal(t.route(ZONE_APP, GUARD), undefined, 'the management route this feature made is removed');
  assert.equal(await q(t.env, `SELECT 1 AS x FROM site_platform_address`), null);
  const recorded = await siteResources.findActiveResource(t.env, 's1', 'route');
  assert.equal(recorded.resource_name, `${PLATFORM_HOST}/*`);
  assert.equal(recorded.resource_id, t.route(ZONE_APP, `${PLATFORM_HOST}/*`).id, 'the recorded route id follows the recreated route');
  assert.equal(await platformAddressResponseFor(t.env, new Request(`https://${PLATFORM_HOST}/`)), null);
  assert.equal((await t.addr.apply(t.env, 's1', { mode: 'on' })).unchanged, true);
});

test('address: a failed repoint leaves the address on and removes the management route it just made', async () => {
  const t = await setup();
  await primaryOnBinding(t);
  t.infra._repointFailure = 'cloudflare said no';
  const r = await t.addr.apply(t.env, 's1', { mode: 'redirect', confirmHostname: PLATFORM_HOST });
  assert.equal(r.ok, false); assert.equal(r.error, 'provider_error'); assert.equal(r.step, 'route');
  assert.equal(await q(t.env, `SELECT 1 AS x FROM site_platform_address`), null);
  assert.equal(t.route(ZONE_APP, GUARD), undefined);
  assert.equal(t.route(ZONE_APP, `${PLATFORM_HOST}/*`).script, 'lummet-tenant-brand');
});

test('address: a management route that already points elsewhere, or a public route changed outside, blocks everything', async () => {
  const t = await setup();
  await primaryOnBinding(t);
  t.infra._routes.set(ZONE_APP, [...t.infra._routes.get(ZONE_APP), { id: 'other', pattern: GUARD, script: 'someone-elses-worker' }]);
  assert.ok(codes(await t.addr.preview(t.env, 's1', 'redirect')).includes('guard_route_in_use'));
  t.infra._routes.set(ZONE_APP, [{ id: 'platform-route', pattern: `${PLATFORM_HOST}/*`, script: 'another-worker' }]);
  assert.ok(codes(await t.addr.preview(t.env, 's1', 'gone')).includes('route_changed_outside'));
  assert.equal(t.infra._calls.filter((c) => ['repointWorkerRoute', 'deleteWorkerRoute'].includes(c.method)).length, 0);
});

test('address: while it is off, the binding cannot be removed, primary cannot be reverted, and the site cannot be moved', async () => {
  const t = await setup();
  await primaryOnBinding(t);
  await t.addr.apply(t.env, 's1', { mode: 'redirect', confirmHostname: PLATFORM_HOST });
  const b = await q(t.env, `SELECT id FROM platform_host_bindings WHERE hostname = 'reviews.lummet.com'`);
  const rm = await t.svc.remove(t.env, b.id, { confirmHostname: 'reviews.lummet.com' });
  assert.equal(rm.error, 'platform_address_off');
  assert.equal((await q(t.env, `SELECT status FROM platform_host_bindings WHERE id = ?`, b.id)).status, 'active');
  assert.ok(codes(await t.ops.previewPrimary(t.env, b.id, { primary: false })).includes('platform_address_off'));
  const moves = createSiteDomainMoveService({ infra: t.infra, redeploy: t.redeploy });
  const mv = await moves.preview(t.env, 's1', 'nope');
  assert.ok(mv.blockers.some((x) => /platform address is turned off/.test(x)));
  // turn it on and the removal works again
  await t.addr.apply(t.env, 's1', { mode: 'on' });
  assert.equal((await t.svc.remove(t.env, b.id, { confirmHostname: 'reviews.lummet.com' })).ok, true);
  assert.equal((await t.site()).primary_domain, PLATFORM_HOST);
});

test('address: deleting a site forgets the switch row and removes the management route', async () => {
  const t = await setup();
  await primaryOnBinding(t);
  await t.addr.apply(t.env, 's1', { mode: 'gone', confirmHostname: PLATFORM_HOST });
  assert.equal(await releaseAddressForSite(t.infra, t.env, 's1'), 1);
  assert.equal(await q(t.env, `SELECT 1 AS x FROM site_platform_address`), null);
  assert.equal(t.route(ZONE_APP, GUARD), undefined);
  assert.equal(await releaseAddressForSite(t.infra, t.env, 's1'), 0);
});

test('address: a missing table means "on" everywhere and never breaks the request path', async () => {
  const db = createTestDb(); applyMigrations(db);
  await db.prepare('DROP TABLE site_platform_address').run();
  const env = { LUMMET_DB: db };
  assert.equal(await platformAddressResponseFor(env, new Request('https://x.lummet.app/')), null);
  assert.equal(await releaseAddressForSite({}, env, 's1'), 0);
});

// ============================================================ staff API

async function api(t) {
  const audits = [];
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  let n = 0;
  const mk = async (actions) => {
    const r = await run(t.env, `INSERT INTO lummet_admins (email, password_hash, role) VALUES (?, 'x', 'admin')`, `a${n++}@x.test`);
    for (const a of actions) await setPermission(t.env, Number(r.meta.last_row_id), 'platform', 'platform_host_bindings', a, true);
    return { id: Number(r.meta.last_row_id), role: 'admin' };
  };
  const call = async (admin, method, path, body) => {
    const request = new Request(`https://portal.test${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const res = await handlePlatformDomainsRoute({ env: t.env, request, url: new URL(request.url), method, path: new URL(request.url).pathname, admin, requestId: 'r', ipHash: 'ip', json, html: (c) => new Response(c), logAudit: async (_e, a) => { audits.push(a); await logAudit(t.env, a); }, redeploy: t.redeploy }, { hostBindingService: t.svc, hostBindingInfra: t.infra, platformAddressService: t.addr });
    return { status: res.status, body: await res.json() };
  };
  return { call, mk, audits };
}

test('address API: reads need read, the change needs manage and is audited, blockers come back as 409', async () => {
  const t = await setup();
  const { call, mk, audits } = await api(t);
  const reader = await mk(['read']); const manager = await mk(['update']); const none = await mk([]);
  assert.equal((await call(none, 'GET', '/api/platform/host-bindings/address/s1')).status, 403);
  assert.equal((await call(reader, 'GET', '/api/platform/host-bindings/address/s1')).body.data.state, 'on');
  assert.equal((await call(reader, 'POST', '/api/platform/host-bindings/address/s1', { mode: 'gone', confirmHostname: PLATFORM_HOST })).status, 403);
  const blocked = await call(manager, 'POST', '/api/platform/host-bindings/address/s1', { mode: 'gone', confirmHostname: PLATFORM_HOST });
  assert.equal(blocked.status, 409); assert.equal(blocked.body.blockers[0].code, 'platform_address_is_primary');
  await primaryOnBinding(t);
  assert.equal((await call(reader, 'GET', '/api/platform/host-bindings/address/s1/preview?mode=gone')).body.data.blockers.length, 0);
  assert.equal((await call(reader, 'GET', '/api/platform/host-bindings/address/s1/preview?mode=bogus')).status, 422);
  const ok = await call(manager, 'POST', '/api/platform/host-bindings/address/s1', { mode: 'gone', confirmHostname: PLATFORM_HOST });
  assert.equal(ok.status, 200); assert.equal(ok.body.state, 'gone');
  assert.equal((await call(reader, 'GET', '/api/platform/host-bindings/address/s1')).body.data.state, 'gone');
  assert.ok(audits.some((a) => a.action === 'address' && a.success === true && a.resourceId === 's1'));
  assert.equal((await call(manager, 'GET', '/api/platform/host-bindings/address/')).status, 404);
});

// ============================================================ the staff page

test('page: the Platform address button is shown for a live binding and the page script still parses', async () => {
  const { renderPlatformHostBindingsPage } = await import('../worker/views/pages/platform-host-bindings.js');
  const { Script } = await import('node:vm');
  const t = await setup();
  await bind(t, 'reviews.lummet.com');
  const rows = await t.svc.list(t.env, {});
  for (const canManage of [true, false]) {
    const html = String(await renderPlatformHostBindingsPage(t.env, { id: 1, email: 'a@b.c' }, { canManage, bindings: rows, sites: [] }));
    assert.match(html, /Platform address<\/button>/);
    assert.ok(html.includes(`var HB_CAN = ${canManage};`));
    const scripts = [...html.matchAll(/<script nonce[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    assert.ok(scripts.length >= 1);
    for (const code of scripts) new Script(code);            // throws on a syntax error
  }
});
