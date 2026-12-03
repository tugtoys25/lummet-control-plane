// Platform host binding operations (worker/platform-host-binding-ops*.js): transfer, change primary, re-check, history, bulk.
// Built on top of the merged binding service, which these tests also prove is left alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import { createFakeInfraProvider } from './support/fake-infra-provider.js';
import { createPlatformHostBindingService } from '../worker/platform-host-bindings.js';
import { createPlatformHostBindingOps, parseHostList, MAX_BULK, CHECK_BATCH } from '../worker/platform-host-binding-ops.js';
import { handlePlatformDomainsRoute } from '../worker/platform-domains-routes.js';
import { repointWorkerRoute } from '../worker/infra-cloudflare.js';
import { logAudit } from '../worker/audit.js';
import { setPermission } from '../worker/rbac.js';
import * as pd from '../worker/platform-domains.js';
import * as siteResources from '../worker/repositories/site-resources.js';
import { renderPlatformHostBindingsPage } from '../worker/views/pages/platform-host-bindings.js';

const q = (env, sql, ...a) => env.LUMMET_DB.prepare(sql).bind(...a).first();
const run = (env, sql, ...a) => env.LUMMET_DB.prepare(sql).bind(...a).run();
const ZONE_APP = 'zone-default';
const ZONE_COM = 'zone-com';

async function setup() {
  const db = createTestDb(); applyMigrations(db);
  const env = { LUMMET_DB: db, PLATFORM_DOMAIN_SUFFIX: 'lummet.app', CF_ZONE_ID: ZONE_APP, PORTAL_BASE_URL: 'https://lummet.com', CF_SELF_WORKER_NAME: 'control-plane' };
  await pd.getDefaultDomain(env);
  await run(env, `INSERT INTO organizations (id, name, slug, status) VALUES ('o1','Org','org','active')`);
  const prod = await q(env, `SELECT id FROM products LIMIT 1`);
  const def = await pd.getDefaultDomain(env);
  for (const [sid, tid, name, slug, worker] of [['s1', 't1', 'Brand', 'brand', 'lummet-tenant-brand'], ['s2', 't2', 'Shop', 'shop', 'lummet-tenant-shop']]) {
    await run(env, `INSERT INTO tenants (id, name, host, api_base_url) VALUES (?,?,?,?)`, tid, name, `${slug}.lummet.app`, `https://${slug}.lummet.app`);
    await run(env, `INSERT INTO sites (id, organization_id, product_id, name, slug, status, tenant_id, primary_domain, platform_domain_id) VALUES (?,'o1',?,?,?,'active',?,?,?)`, sid, prod.id, name, slug, tid, `${slug}.lummet.app`, def.id);
    await run(env, `INSERT INTO site_resources (site_id, provider, resource_type, resource_id, resource_name) VALUES (?,'fake-cloudflare','worker',?,?)`, sid, `w-${slug}`, worker);
    await siteResources.saveRoute(env, { siteId: sid, provider: 'fake-cloudflare', routeId: `platform-route-${slug}`, pattern: `${slug}.lummet.app/*`, zoneId: null });
  }
  const infra = createFakeInfraProvider();
  infra._seedZone('lummet.com', { zoneId: ZONE_COM });
  const dns = new Map([[ZONE_APP, []], [ZONE_COM, []]]);
  let n = 1;
  infra._dns = dns; infra._health = { ok: true, statusCode: 200 };
  infra.listDnsRecords = async (_e, z) => [...(dns.get(z) || [])];
  infra.createDnsRecord = async (_e, z, r) => { infra._calls.push({ method: 'createDnsRecord', zoneId: z, name: r.name }); const rec = { id: `rec-${n++}`, ...r }; dns.set(z, [...(dns.get(z) || []), rec]); return rec; };
  infra.deleteDnsRecord = async (_e, z, id) => { infra._calls.push({ method: 'deleteDnsRecord', zoneId: z, id }); dns.set(z, (dns.get(z) || []).filter((r) => r.id !== id)); return { ok: true }; };
  infra.checkHealth = async (_e, { url }) => { infra._calls.push({ method: 'checkHealth', url }); return infra._healthByHost?.[new URL(url).hostname] || infra._health; };
  const ensure = infra.ensureWorkerRoute.bind(infra);
  infra.ensureWorkerRoute = async (e, a) => { const r = await ensure(e, a); infra._routes.set(a.zoneId, [...(infra._routes.get(a.zoneId) || []), { id: r.routeId, pattern: a.pattern, script: a.workerName }]); return r; };
  const delRoute = infra.deleteWorkerRoute.bind(infra);
  infra.deleteWorkerRoute = async (e, id, o = {}) => { await delRoute(e, id, o); infra._routes.set(o.zoneId, (infra._routes.get(o.zoneId) || []).filter((r) => r.id !== id)); return { ok: true }; };
  // the shared fake does not know repointWorkerRoute (added by this change), so the tests model it here, without editing the shared fake
  infra.repointWorkerRoute = async (_e, routeId, { pattern, workerName, zoneId }) => {
    infra._calls.push({ method: 'repointWorkerRoute', routeId, pattern, workerName, zoneId });
    if (infra._repointFailure) throw new Error(infra._repointFailure);
    const route = (infra._routes.get(zoneId) || []).find((r) => r.id === routeId);
    if (!route || route.pattern !== pattern) throw new Error('route changed');
    route.script = workerName;
    return { routeId };
  };

  const redeployed = [];
  const redeploy = async (_e, siteId) => { redeployed.push(siteId); return redeploy.result || { ok: true }; };
  const svc = createPlatformHostBindingService({ infra, redeploy });
  const ops = createPlatformHostBindingOps({ infra, redeploy, service: svc });
  const site = (id) => q(env, `SELECT primary_domain, status FROM sites WHERE id = ?`, id);
  const binding = (id) => q(env, `SELECT * FROM platform_host_bindings WHERE id = ?`, id);
  return { env, infra, svc, ops, redeployed, redeploy, dns, site, binding };
}
const bind = (t, hostname, extra = {}) => t.svc.bind(t.env, { siteId: 's1', hostname, confirmHostname: hostname, actorId: 'staff:1', ...extra });
const calls = (t, m) => t.infra._calls.filter((c) => c.method === m);
const MUTATING = ['ensureWorkerRoute', 'deleteWorkerRoute', 'repointWorkerRoute', 'createDnsRecord', 'deleteDnsRecord'];
const mutations = (t) => t.infra._calls.filter((c) => MUTATING.includes(c.method));
const routeOf = (t, zone, pattern) => (t.infra._routes.get(zone) || []).find((r) => r.pattern === pattern);
const codes = (r) => r.blockers.map((b) => b.code);

// ============================================================ the real Cloudflare helper

test('repointWorkerRoute: reads the route, then PUTs only that route id with the same pattern and the new Worker', async () => {
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ success: true, result: init.method === 'GET' ? { id: 'r1', pattern: 'lummet.app/*', script: 'old' } : { id: 'r1' } }), { status: 200 });
  };
  try {
    const env = { CF_API_TOKEN: 't', CF_ACCOUNT_ID: 'a', CF_ZONE_ID: 'zdef' };
    assert.deepEqual(await repointWorkerRoute(env, 'r1', { pattern: 'lummet.app/*', workerName: 'new', zoneId: 'z9' }), { routeId: 'r1' });
    assert.deepEqual(seen.map((s) => [s.method, s.url.replace('https://api.cloudflare.com/client/v4', '')]), [['GET', '/zones/z9/workers/routes/r1'], ['PUT', '/zones/z9/workers/routes/r1']]);
    assert.deepEqual(seen[1].body, { pattern: 'lummet.app/*', script: 'new' });
    seen.length = 0;
    await repointWorkerRoute(env, 'r1', { pattern: 'lummet.app/*', workerName: 'new' });
    assert.match(seen[0].url, /\/zones\/zdef\/workers\/routes\/r1$/, 'falls back to CF_ZONE_ID');
  } finally { globalThis.fetch = realFetch; }
});

test('repointWorkerRoute: changes nothing when the route no longer has the expected pattern, or the input is incomplete', async () => {
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { seen.push(init.method); return new Response(JSON.stringify({ success: true, result: { id: 'r1', pattern: 'other.example/*', script: 'x' } }), { status: 200 }); };
  try {
    const env = { CF_API_TOKEN: 't', CF_ACCOUNT_ID: 'a', CF_ZONE_ID: 'z' };
    await assert.rejects(() => repointWorkerRoute(env, 'r1', { pattern: 'lummet.app/*', workerName: 'new' }), /no longer has the pattern/);
    assert.deepEqual(seen, ['GET'], 'no PUT was sent');
    await assert.rejects(() => repointWorkerRoute(env, '', { pattern: 'a/*', workerName: 'w' }), /needs a route id/);
    await assert.rejects(() => repointWorkerRoute(env, 'r1', { pattern: 'a/*' }), /needs a route id/);
    await assert.rejects(() => repointWorkerRoute({ CF_API_TOKEN: 't', CF_ACCOUNT_ID: 'a' }, 'r1', { pattern: 'a/*', workerName: 'w' }), /CF_ZONE_ID/);
    assert.deepEqual(seen, ['GET']);
  } finally { globalThis.fetch = realFetch; }
});

test('the provider contract documents repointWorkerRoute as optional and the Cloudflare provider exports it', async () => {
  const provider = await import('../worker/infra-cloudflare.js');
  assert.equal(typeof provider.repointWorkerRoute, 'function');
  assert.match(readFileSync(new URL('../worker/infra-provider.js', import.meta.url), 'utf8'), /\[repointWorkerRoute\]/);
});

// ============================================================ the existing feature is left alone

test('the existing binding service, repository and release code do not import or know the new operations', () => {
  for (const f of ['../worker/platform-host-bindings.js', '../worker/repositories/platform-host-bindings.js', '../worker/platform-host-binding-release.js']) {
    assert.doesNotMatch(readFileSync(new URL(f, import.meta.url), 'utf8'), /binding-ops|repointWorkerRoute|createPlatformHostBindingOps/, f);
  }
});

test('bind, verify and remove behave exactly as before with the new code loaded (no new infra call, same state)', async () => {
  const t = await setup();
  const r = await bind(t, 'lummet.app');
  assert.deepEqual([r.ok, r.state], [true, 'active']);
  assert.deepEqual(calls(t, 'ensureWorkerRoute').map((c) => c.pattern), ['lummet.app/*']);
  assert.equal(calls(t, 'repointWorkerRoute').length, 0);
  assert.equal((await t.site('s1')).primary_domain, 'lummet.app');
  assert.equal((await t.svc.remove(t.env, r.bindingId, { confirmHostname: 'lummet.app' })).ok, true);
  assert.equal((await t.site('s1')).primary_domain, 'brand.lummet.app');
  assert.deepEqual(t.infra._routes.get(ZONE_APP), []);
});

// ============================================================ parseHostList

test('parseHostList: splits on commas, spaces and semicolons, normalizes, de-duplicates, reports invalid names', () => {
  assert.deepEqual(parseHostList('Lummet.App, www.lummet.app;  lummet.app'), { hosts: ['lummet.app', 'www.lummet.app'], invalid: [] });
  assert.deepEqual(parseHostList(['https://WWW.Lummet.App/x', '']).hosts, ['www.lummet.app']);
  const bad = parseHostList('lummet.app, *.lummet.app, not a host!');
  assert.deepEqual(bad.hosts, ['lummet.app']);
  assert.ok(bad.invalid.includes('*.lummet.app'));
  assert.deepEqual(parseHostList(''), { hosts: [], invalid: [] });
  assert.deepEqual(parseHostList(null), { hosts: [], invalid: [] });
});

// ============================================================ 1. transfer

test('transfer preview changes nothing and lists effects for both sites', async () => {
  const t = await setup();
  const b = await bind(t, 'lummet.app');
  t.infra._calls.length = 0; t.redeployed.length = 0;
  const before = [await t.binding(b.bindingId), await t.site('s1'), await t.site('s2')];
  const p = await t.ops.previewTransfer(t.env, b.bindingId, { toSiteId: 's2' });
  assert.equal(p.ok, true);
  assert.deepEqual(codes(p), []);
  assert.deepEqual([p.hostname, p.fromSiteId, p.toSiteId, p.makesPrimary, p.restoresOldPrimary], ['lummet.app', 's1', 's2', true, true]);
  assert.equal(p.route.action, 'repoint');
  assert.ok(p.effects.length >= 3);
  assert.deepEqual(mutations(t), []);
  assert.deepEqual(t.redeployed, []);
  assert.deepEqual([await t.binding(b.bindingId), await t.site('s1'), await t.site('s2')], before);
});

test('transfer: repoints the one route in place, no DNS change, both sites get the right primary address', async () => {
  const t = await setup();
  const b = await bind(t, 'lummet.app');
  const routeId = routeOf(t, ZONE_APP, 'lummet.app/*').id;
  const dnsBefore = JSON.stringify(t.dns.get(ZONE_APP));
  t.infra._calls.length = 0; t.redeployed.length = 0;

  const wrong = await t.ops.transfer(t.env, b.bindingId, { toSiteId: 's2', confirmHostname: 'nope' });
  assert.deepEqual([wrong.ok, wrong.error, wrong.status], [false, 'confirmation_required', 422]);
  assert.deepEqual(mutations(t), [], 'nothing happens without the typed host');

  const r = await t.ops.transfer(t.env, b.bindingId, { toSiteId: 's2', confirmHostname: ' LUMMET.app ' });
  assert.deepEqual([r.ok, r.state], [true, 'active']);
  assert.deepEqual(mutations(t).map((c) => [c.method, c.routeId, c.pattern, c.workerName]), [['repointWorkerRoute', routeId, 'lummet.app/*', 'lummet-tenant-shop']]);
  assert.equal(routeOf(t, ZONE_APP, 'lummet.app/*').id, routeId);
  assert.equal(routeOf(t, ZONE_APP, 'lummet.app/*').script, 'lummet-tenant-shop');
  assert.equal(JSON.stringify(t.dns.get(ZONE_APP)), dnsBefore);
  const row = await t.binding(b.bindingId);
  assert.deepEqual([row.site_id, row.worker_name, row.status, row.made_primary, row.previous_primary, row.route_id, row.route_created, row.dns_created], ['s2', 'lummet-tenant-shop', 'active', 1, 'shop.lummet.app', routeId, 1, 1]);
  assert.equal((await t.site('s1')).primary_domain, 'brand.lummet.app');
  assert.equal((await t.site('s2')).primary_domain, 'lummet.app');
  assert.deepEqual(t.redeployed, ['s1', 's2']);
  // the platform routes of both sites are untouched
  assert.equal((await siteResources.findActiveResource(t.env, 's1', 'route')).resource_id, 'platform-route-brand');
  assert.equal((await siteResources.findActiveResource(t.env, 's2', 'route')).resource_id, 'platform-route-shop');
  // removing it afterwards restores the NEW site's earlier address and cleans up what the binding created
  assert.equal((await t.svc.remove(t.env, b.bindingId, { confirmHostname: 'lummet.app' })).ok, true);
  assert.equal((await t.site('s2')).primary_domain, 'shop.lummet.app');
  assert.deepEqual(t.infra._routes.get(ZONE_APP), []);
  assert.deepEqual(t.dns.get(ZONE_APP), []);
});

test('transfer with makePrimary false leaves the new site primary alone but still gives the old site its address back', async () => {
  const t = await setup();
  const b = await bind(t, 'lummet.app');
  t.redeployed.length = 0;
  const r = await t.ops.transfer(t.env, b.bindingId, { toSiteId: 's2', makePrimary: false, confirmHostname: 'lummet.app' });
  assert.equal(r.state, 'active');
  assert.equal((await t.site('s2')).primary_domain, 'shop.lummet.app');
  assert.equal((await t.site('s1')).primary_domain, 'brand.lummet.app');
  assert.deepEqual(t.redeployed, ['s1']);
  const row = await t.binding(b.bindingId);
  assert.deepEqual([row.made_primary, row.previous_primary], [0, null]);
});

test('transfer of a binding that was not primary leaves the old site primary alone', async () => {
  const t = await setup();
  const b = await bind(t, 'www.lummet.app', { makePrimary: false });
  t.redeployed.length = 0;
  const p = await t.ops.previewTransfer(t.env, b.bindingId, { toSiteId: 's2', makePrimary: false });
  assert.equal(p.restoresOldPrimary, false);
  const r = await t.ops.transfer(t.env, b.bindingId, { toSiteId: 's2', makePrimary: false, confirmHostname: 'www.lummet.app' });
  assert.equal(r.state, 'active');
  assert.equal((await t.site('s1')).primary_domain, 'brand.lummet.app');
  assert.deepEqual(t.redeployed, []);
});

test('transfer: every blocker is listed and nothing is changed', async () => {
  const t = await setup();
  const b = await bind(t, 'lummet.app');
  const id = b.bindingId;
  t.infra._calls.length = 0;

  assert.equal((await t.ops.previewTransfer(t.env, 'nope', { toSiteId: 's2' })).error, 'not_found');
  assert.equal((await t.ops.previewTransfer(t.env, id, { toSiteId: 'nope' })).error, 'site_not_found');
  assert.deepEqual(codes(await t.ops.previewTransfer(t.env, id, { toSiteId: 's1' })), ['same_site']);

  await run(t.env, `UPDATE sites SET status = 'suspended' WHERE id = 's2'`);
  assert.deepEqual(codes(await t.ops.previewTransfer(t.env, id, { toSiteId: 's2' })), ['site_not_active']);
  await run(t.env, `UPDATE sites SET status = 'active' WHERE id = 's2'`);

  await run(t.env, `UPDATE site_resources SET status = 'deleted' WHERE site_id = 's2' AND resource_type = 'worker'`);
  assert.ok(codes(await t.ops.previewTransfer(t.env, id, { toSiteId: 's2' })).includes('site_has_no_worker'));
  assert.equal((await t.ops.transfer(t.env, id, { toSiteId: 's2', confirmHostname: 'lummet.app' })).error, 'transfer_blocked');
  await run(t.env, `UPDATE site_resources SET status = 'active' WHERE site_id = 's2' AND resource_type = 'worker'`);

  await run(t.env, `UPDATE sites SET tenant_id = NULL WHERE id = 's2'`);
  assert.ok(codes(await t.ops.previewTransfer(t.env, id, { toSiteId: 's2' })).includes('site_not_provisioned'));
  await run(t.env, `UPDATE sites SET tenant_id = 't2' WHERE id = 's2'`);

  t.infra._accessMissing.set(ZONE_APP, ['Workers Routes: Edit']);
  const tok = await t.ops.previewTransfer(t.env, id, { toSiteId: 's2' });
  assert.deepEqual(codes(tok), ['token_permissions']);
  assert.match(tok.blockers[0].message, /Workers Routes: Edit/);
  t.infra._accessMissing.clear();

  const failed = await t.ops.transfer(t.env, id, { toSiteId: 's2', confirmHostname: 'lummet.app' });
  assert.equal(failed.ok, true, 'once every blocker is gone the transfer goes through');
});

test('transfer is refused for bindings that are not active, removed, or whose route is not the one this binding created', async () => {
  const t = await setup();
  t.infra._health = { ok: false, statusCode: null };
  const pending = await bind(t, 'lummet.app');
  assert.equal(pending.state, 'pending');
  assert.deepEqual(codes(await t.ops.previewTransfer(t.env, pending.bindingId, { toSiteId: 's2' })), ['binding_not_active']);
  t.infra._health = { ok: true, statusCode: 200 };
  await t.svc.remove(t.env, pending.bindingId, { confirmHostname: 'lummet.app' });
  assert.deepEqual([(await t.ops.previewTransfer(t.env, pending.bindingId, { toSiteId: 's2' })).error], ['binding_removed']);

  // a route that existed before the binding is never repointed
  const u = await setup();
  u.infra._routes.set(ZONE_APP, [{ id: 'mine-route', pattern: 'lummet.app/*', script: 'lummet-tenant-brand' }]);
  const reused = await bind(u, 'lummet.app', { makePrimary: false });
  assert.equal(reused.state, 'active');
  const p = await u.ops.previewTransfer(u.env, reused.bindingId, { toSiteId: 's2' });
  assert.deepEqual(codes(p), ['route_not_owned']);
  const r = await u.ops.transfer(u.env, reused.bindingId, { toSiteId: 's2', confirmHostname: 'lummet.app' });
  assert.deepEqual([r.error, r.status], ['transfer_blocked', 409]);
  assert.equal(calls(u, 'repointWorkerRoute').length, 0);
  assert.equal(routeOf(u, ZONE_APP, 'lummet.app/*').script, 'lummet-tenant-brand');
});

test('transfer: a route changed or deleted in Cloudflare is never touched', async () => {
  const t = await setup();
  const b = await bind(t, 'lummet.app');
  const route = routeOf(t, ZONE_APP, 'lummet.app/*');

  route.script = 'some-other-worker';
  assert.deepEqual(codes(await t.ops.previewTransfer(t.env, b.bindingId, { toSiteId: 's2' })), ['route_changed_outside']);
  route.script = 'lummet-tenant-brand';

  route.pattern = 'lummet.app/shop/*';
  assert.deepEqual(codes(await t.ops.previewTransfer(t.env, b.bindingId, { toSiteId: 's2' })), ['route_changed_outside']);
  route.pattern = 'lummet.app/*';

  t.infra._routes.set(ZONE_APP, [{ id: 'replacement', pattern: 'lummet.app/*', script: 'elsewhere' }]);
  assert.deepEqual(codes(await t.ops.previewTransfer(t.env, b.bindingId, { toSiteId: 's2' })), ['route_changed_outside']);

  t.infra._routes.set(ZONE_APP, []);
  assert.deepEqual(codes(await t.ops.previewTransfer(t.env, b.bindingId, { toSiteId: 's2' })), ['route_missing']);
  assert.equal(calls(t, 'repointWorkerRoute').length, 0);
  assert.equal((await t.binding(b.bindingId)).site_id, 's1');
});

test('transfer is blocked when the provider cannot repoint a route', async () => {
  const t = await setup();
  const b = await bind(t, 'lummet.app');
  delete t.infra.repointWorkerRoute;
  const p = await t.ops.previewTransfer(t.env, b.bindingId, { toSiteId: 's2' });
  assert.deepEqual(codes(p), ['transfer_unsupported']);
});

test('transfer: a Cloudflare failure while repointing changes nothing', async () => {
  const t = await setup();
  const b = await bind(t, 'lummet.app');
  t.infra._repointFailure = 'Cloudflare 500';
  t.redeployed.length = 0;
  const r = await t.ops.transfer(t.env, b.bindingId, { toSiteId: 's2', confirmHostname: 'lummet.app' });
  assert.deepEqual([r.ok, r.error, r.step, r.status], [false, 'provider_error', 'route', 502]);
  const row = await t.binding(b.bindingId);
  assert.deepEqual([row.site_id, row.status, row.made_primary], ['s1', 'active', 1]);
  assert.equal((await t.site('s1')).primary_domain, 'lummet.app');
  assert.equal((await t.site('s2')).primary_domain, 'shop.lummet.app');
  assert.deepEqual(t.redeployed, []);
});

test('transfer: a host that does not answer yet goes pending, the new primary is set by Verify', async () => {
  const t = await setup();
  const b = await bind(t, 'lummet.app');
  t.infra._health = { ok: false, statusCode: 521 };
  const r = await t.ops.transfer(t.env, b.bindingId, { toSiteId: 's2', confirmHostname: 'lummet.app' });
  assert.deepEqual([r.ok, r.state], [true, 'pending']);
  assert.match(r.detail, /521/);
  assert.equal((await t.binding(b.bindingId)).status, 'pending');
  assert.equal((await t.site('s1')).primary_domain, 'brand.lummet.app', 'the old site already has its address back');
  assert.equal((await t.site('s2')).primary_domain, 'shop.lummet.app', 'the new primary waits until the host answers');
  t.infra._health = { ok: true, statusCode: 200 };
  assert.equal((await t.svc.verify(t.env, b.bindingId)).state, 'active');
  assert.equal((await t.site('s2')).primary_domain, 'lummet.app');
  assert.equal(calls(t, 'repointWorkerRoute').length, 1, 'verify does not repoint again');
});

test('transfer resumes after a stop half-way: a route that already points at the new Worker is not repointed again', async () => {
  const t = await setup();
  const b = await bind(t, 'lummet.app');
  routeOf(t, ZONE_APP, 'lummet.app/*').script = 'lummet-tenant-shop';      // the repoint succeeded, the rest did not
  const p = await t.ops.previewTransfer(t.env, b.bindingId, { toSiteId: 's2' });
  assert.equal(p.route.action, 'already_pointing');
  t.infra._calls.length = 0;
  const r = await t.ops.transfer(t.env, b.bindingId, { toSiteId: 's2', confirmHostname: 'lummet.app' });
  assert.equal(r.state, 'active');
  assert.equal(calls(t, 'repointWorkerRoute').length, 0);
  assert.equal((await t.binding(b.bindingId)).site_id, 's2');
});

test('transfer: a primary custom domain on the new site is never replaced', async () => {
  const t = await setup();
  await run(t.env, `INSERT INTO domains (id, site_id, hostname, is_primary, status, verification_token) VALUES ('d1','s2','customer.com',1,'active','tok')`);
  await run(t.env, `UPDATE sites SET primary_domain = 'customer.com' WHERE id = 's2'`);
  const b = await bind(t, 'lummet.app');
  const r = await t.ops.transfer(t.env, b.bindingId, { toSiteId: 's2', makePrimary: true, confirmHostname: 'lummet.app' });
  assert.equal(r.state, 'active');
  assert.match(r.warnings.join(' '), /primary custom domain/);
  assert.equal((await t.site('s2')).primary_domain, 'customer.com');
  assert.equal((await q(t.env, `SELECT is_primary FROM domains WHERE id = 'd1'`)).is_primary, 1);
});

// ============================================================ 2. change primary

test('change primary: preview changes nothing; make primary and revert keep the binding, route and DNS untouched', async () => {
  const t = await setup();
  const b = await bind(t, 'lummet.app', { makePrimary: false });
  assert.equal((await t.site('s1')).primary_domain, 'brand.lummet.app');
  t.infra._calls.length = 0; t.redeployed.length = 0;

  const p = await t.ops.previewPrimary(t.env, b.bindingId, { primary: true });
  assert.deepEqual([p.ok, p.unchanged, p.blockers], [true, false, []]);
  assert.deepEqual(mutations(t), []);
  assert.equal((await t.site('s1')).primary_domain, 'brand.lummet.app');

  const wrong = await t.ops.setPrimary(t.env, b.bindingId, { primary: true, confirmHostname: 'x' });
  assert.deepEqual([wrong.error, wrong.status], ['confirmation_required', 422]);

  const on = await t.ops.setPrimary(t.env, b.bindingId, { primary: true, confirmHostname: 'lummet.app' });
  assert.deepEqual([on.ok, on.state], [true, 'active']);
  assert.equal((await t.site('s1')).primary_domain, 'lummet.app');
  let row = await t.binding(b.bindingId);
  assert.deepEqual([row.made_primary, row.want_primary, row.previous_primary], [1, 1, 'brand.lummet.app']);
  assert.deepEqual(t.redeployed, ['s1']);

  const again = await t.ops.setPrimary(t.env, b.bindingId, { primary: true, confirmHostname: 'lummet.app' });
  assert.equal(again.unchanged, true);
  assert.deepEqual(t.redeployed, ['s1'], 'no redeploy when nothing changes');

  const off = await t.ops.setPrimary(t.env, b.bindingId, { primary: false, confirmHostname: 'lummet.app' });
  assert.equal(off.ok, true);
  assert.equal((await t.site('s1')).primary_domain, 'brand.lummet.app');
  row = await t.binding(b.bindingId);
  assert.deepEqual([row.made_primary, row.want_primary, row.previous_primary, row.status], [0, 0, null, 'active']);
  assert.deepEqual(t.redeployed, ['s1', 's1']);
  assert.deepEqual(mutations(t), [], 'the route and DNS record were never touched');
  assert.equal((await t.ops.setPrimary(t.env, b.bindingId, { primary: false, confirmHostname: 'lummet.app' })).unchanged, true);
});

test('change primary: moving primary between two bound hosts keeps the original address', async () => {
  const t = await setup();
  const a = await bind(t, 'lummet.app');                       // primary, remembers brand.lummet.app
  const w = await bind(t, 'www.lummet.app', { makePrimary: false });
  const warn = await t.ops.previewPrimary(t.env, w.bindingId, { primary: true });
  assert.match(warn.warnings.join(' '), /replaces it/);
  assert.equal((await t.ops.setPrimary(t.env, w.bindingId, { primary: true, confirmHostname: 'www.lummet.app' })).ok, true);
  assert.equal((await t.site('s1')).primary_domain, 'www.lummet.app');
  let ra = await t.binding(a.bindingId); const rw = await t.binding(w.bindingId);
  assert.deepEqual([ra.made_primary, rw.made_primary, rw.previous_primary], [0, 1, 'brand.lummet.app']);
  // the first host is no longer the primary, so removing it leaves the primary alone
  assert.equal((await t.svc.remove(t.env, a.bindingId, { confirmHostname: 'lummet.app' })).ok, true);
  assert.equal((await t.site('s1')).primary_domain, 'www.lummet.app');
  // removing the current primary restores the ORIGINAL address
  assert.equal((await t.svc.remove(t.env, w.bindingId, { confirmHostname: 'www.lummet.app' })).ok, true);
  assert.equal((await t.site('s1')).primary_domain, 'brand.lummet.app');
});

test('change primary: blockers (not active, primary custom domain, set outside the binding, removed, unknown)', async () => {
  const t = await setup();
  assert.equal((await t.ops.previewPrimary(t.env, 'nope', { primary: true })).error, 'not_found');

  t.infra._health = { ok: false, statusCode: null };
  const pending = await bind(t, 'lummet.app');
  assert.deepEqual(codes(await t.ops.previewPrimary(t.env, pending.bindingId, { primary: true })), ['binding_not_active']);
  assert.equal((await t.ops.setPrimary(t.env, pending.bindingId, { primary: true, confirmHostname: 'lummet.app' })).error, 'primary_blocked');
  t.infra._health = { ok: true, statusCode: 200 };
  assert.equal((await t.svc.verify(t.env, pending.bindingId)).state, 'active');

  await run(t.env, `INSERT INTO domains (id, site_id, hostname, is_primary, status, verification_token) VALUES ('d1','s1','customer.com',1,'active','tok')`);
  const w = await bind(t, 'www.lummet.app', { makePrimary: false });
  assert.deepEqual(codes(await t.ops.previewPrimary(t.env, w.bindingId, { primary: true })), ['site_has_primary_custom_domain']);

  // primary set by hand (not by the binding): never reverted from here
  await run(t.env, `UPDATE platform_host_bindings SET made_primary = 0 WHERE id = ?`, w.bindingId);
  await run(t.env, `UPDATE sites SET primary_domain = 'www.lummet.app' WHERE id = 's1'`);
  assert.deepEqual(codes(await t.ops.previewPrimary(t.env, w.bindingId, { primary: false })), ['primary_not_set_by_binding']);
  assert.equal((await t.site('s1')).primary_domain, 'www.lummet.app');

  await t.svc.remove(t.env, w.bindingId, { confirmHostname: 'www.lummet.app' });
  assert.equal((await t.ops.previewPrimary(t.env, w.bindingId, { primary: true })).error, 'binding_removed');
});

test('change primary: a failed redeploy is reported as a warning and Verify can retry', async () => {
  const t = await setup();
  const b = await bind(t, 'lummet.app', { makePrimary: false });
  t.redeploy.result = { ok: false, error: 'queue down' };
  const r = await t.ops.setPrimary(t.env, b.bindingId, { primary: true, confirmHostname: 'lummet.app' });
  assert.equal(r.ok, true);
  assert.match(r.warnings.join(' '), /queue down/);
  assert.equal((await t.site('s1')).primary_domain, 'lummet.app');
  assert.match((await t.binding(b.bindingId)).last_error, /redeploy: queue down/);
  t.redeploy.result = undefined;
});

// ============================================================ 3. re-check

test('re-check: a healthy binding has no findings and nothing is written or called that changes anything', async () => {
  const t = await setup();
  const b = await bind(t, 'lummet.app');
  t.infra._calls.length = 0;
  const before = await t.binding(b.bindingId);
  const r = await t.ops.check(t.env, b.bindingId);
  assert.deepEqual([r.ok, r.summary, r.hasMore], [true, { checked: 1, unhealthy: 0 }, false]);
  assert.deepEqual([r.results[0].healthy, r.results[0].findings], [true, []]);
  assert.deepEqual(mutations(t), []);
  assert.deepEqual(await t.binding(b.bindingId), before);
  assert.equal((await t.ops.check(t.env, 'nope')).error, 'not_found');
});

test('re-check flags a deleted route, a route pointing elsewhere, missing or grey DNS, a dead host and a changed primary', async () => {
  const t = await setup();
  const b = await bind(t, 'lummet.app');
  const f = async () => (await t.ops.check(t.env, b.bindingId)).results[0].findings.map((x) => x.code);
  const route = routeOf(t, ZONE_APP, 'lummet.app/*');

  route.script = 'other';
  assert.deepEqual(await f(), ['route_points_elsewhere']);
  route.script = 'lummet-tenant-brand';

  const dnsRows = t.dns.get(ZONE_APP);
  dnsRows[0].proxied = false;
  assert.deepEqual(await f(), ['dns_not_proxied']);
  dnsRows[0].proxied = true;

  t.dns.set(ZONE_APP, []);
  assert.deepEqual(await f(), ['dns_missing']);
  t.dns.set(ZONE_APP, dnsRows);

  t.infra._health = { ok: false, statusCode: 522 };
  const dead = (await t.ops.check(t.env, b.bindingId)).results[0];
  assert.deepEqual(dead.findings.map((x) => x.code), ['not_answering']);
  assert.equal(dead.healthy, false);
  assert.match(dead.findings[0].message, /522/);
  t.infra._health = { ok: true, statusCode: 200 };

  await run(t.env, `UPDATE sites SET primary_domain = 'brand.lummet.app' WHERE id = 's1'`);
  const moved = (await t.ops.check(t.env, b.bindingId)).results[0];
  assert.deepEqual(moved.findings.map((x) => [x.severity, x.code]), [['warning', 'primary_changed']]);
  assert.equal(moved.healthy, true, 'a warning alone is still healthy');

  t.infra._routes.set(ZONE_APP, []);
  assert.ok((await f()).includes('route_missing'));
  assert.equal(mutations(t).length, 2, 'only the two calls the bind itself made');
});

test('re-check: a recreated route or a replaced DNS record is a warning, a deleted site an error', async () => {
  const t = await setup();
  const b = await bind(t, 'lummet.app');
  const f = async () => (await t.ops.check(t.env, b.bindingId)).results[0].findings.map((x) => [x.severity, x.code]);
  routeOf(t, ZONE_APP, 'lummet.app/*').id = 'recreated';
  assert.deepEqual(await f(), [['warning', 'route_replaced']]);
  routeOf(t, ZONE_APP, 'lummet.app/*').id = (await t.binding(b.bindingId)).route_id;

  const rec = t.dns.get(ZONE_APP)[0];
  t.dns.set(ZONE_APP, [{ ...rec, id: 'another' }]);
  assert.deepEqual(await f(), [['warning', 'dns_record_replaced']]);
  t.dns.set(ZONE_APP, [rec]);

  await run(t.env, `UPDATE sites SET status = 'deleted' WHERE id = 's1'`);
  assert.ok((await f()).some(([s, c]) => s === 'error' && c === 'site_deleted'));
});

test('re-check reports pending/failed bindings and a Cloudflare read failure without throwing', async () => {
  const t = await setup();
  t.infra._health = { ok: false, statusCode: null };
  const b = await bind(t, 'lummet.app');
  const r = (await t.ops.check(t.env, b.bindingId)).results[0];
  assert.ok(r.findings.some((x) => x.code === 'binding_pending'));
  t.infra.listWorkerRoutes = async () => { throw new Error('Cloudflare 503'); };
  const down = (await t.ops.check(t.env, b.bindingId)).results[0];
  assert.ok(down.findings.some((x) => x.code === 'zone_unreachable' && /503/.test(x.message)));
  await run(t.env, `UPDATE platform_host_bindings SET status = 'failed', last_error = 'route: boom' WHERE id = ?`, b.bindingId);
  const failed = (await t.ops.check(t.env, b.bindingId)).results[0];
  assert.ok(failed.findings.some((x) => x.code === 'binding_failed' && /boom/.test(x.message)));
});

test('re-check all: pages through live bindings only, reading each zone once', async () => {
  const t = await setup();
  await bind(t, 'lummet.app');
  await bind(t, 'www.lummet.app', { makePrimary: false });
  const gone = await bind(t, 'shop.lummet.com', { makePrimary: false });
  await t.svc.remove(t.env, gone.bindingId, { confirmHostname: 'shop.lummet.com' });
  t.infra._calls.length = 0;
  const all = await t.ops.checkAll(t.env);
  assert.deepEqual([all.summary, all.hasMore, all.nextOffset], [{ checked: 2, unhealthy: 0 }, false, null]);
  assert.deepEqual(all.results.map((r) => r.hostname).sort(), ['lummet.app', 'www.lummet.app']);
  assert.equal(calls(t, 'listWorkerRoutes').length, 1, 'one read per zone, not per binding');

  const p1 = await t.ops.checkAll(t.env, { limit: 1 });
  assert.deepEqual([p1.results.length, p1.hasMore, p1.nextOffset], [1, true, 1]);
  const p2 = await t.ops.checkAll(t.env, { offset: p1.nextOffset, limit: 1 });
  assert.deepEqual([p2.results.length, p2.hasMore, p2.nextOffset], [1, false, null]);
  assert.notEqual(p1.results[0].hostname, p2.results[0].hostname);
  assert.equal(CHECK_BATCH, 20);
  assert.deepEqual((await t.ops.checkAll(t.env, { limit: 9999 })).summary.checked, 2, 'the page size is capped');
  assert.equal((await t.ops.check(t.env, gone.bindingId)).error, 'binding_removed');

  t.infra._health = { ok: false, statusCode: 500 };
  assert.deepEqual((await t.ops.checkAll(t.env)).summary, { checked: 2, unhealthy: 2 });
});

// ============================================================ 4. history

test('history: shows the audit trail of one binding, newest first, with who did what', async () => {
  const t = await setup();
  const b = await bind(t, 'lummet.app');
  const adminId = Number((await run(t.env, `INSERT INTO lummet_admins (email, password_hash, role) VALUES ('ann@x.test','x','admin')`)).meta.last_row_id);
  const log = (action, success, error, reason, admin = adminId) => logAudit(t.env, { adminId: admin, endpoint: '/x', method: 'POST', resource: 'platform_host_binding', resourceId: b.bindingId, action, reason, success, statusCode: success ? 200 : 409, errorMessage: error, requestId: 'r', ipHash: 'ip' });
  await log('bind', true, null, 's1 lummet.app');
  await log('transfer', false, 'transfer_blocked', 'to s2 transfer_blocked');
  await log('primary', true, null, 'make primary');
  await log('remove', true, null, '', null);
  await logAudit(t.env, { adminId, endpoint: '/x', method: 'POST', resource: 'platform_host_binding', resourceId: 'other-binding', action: 'bind', success: true, requestId: 'r', ipHash: 'ip' });
  await logAudit(t.env, { adminId, endpoint: '/x', method: 'POST', resource: 'something_else', resourceId: b.bindingId, action: 'bind', success: true, requestId: 'r', ipHash: 'ip' });

  const h = await t.ops.history(t.env, b.bindingId);
  assert.equal(h.ok, true);
  assert.deepEqual(h.events.map((e) => e.action), ['remove', 'primary', 'transfer', 'bind']);
  assert.deepEqual(h.events.map((e) => e.label), ['Removed', 'Primary address changed', 'Transferred', 'Bound']);
  assert.deepEqual(h.events.map((e) => e.by), ['system', 'ann@x.test', 'ann@x.test', 'ann@x.test']);
  assert.deepEqual([h.events[2].success, h.events[2].error, h.events[2].note], [false, 'transfer_blocked', 'to s2 transfer_blocked']);
  assert.deepEqual([h.binding.hostname, h.binding.siteId, h.binding.status], ['lummet.app', 's1', 'active']);
  assert.equal((await t.ops.history(t.env, 'nope')).error, 'not_found');
  // removed bindings keep their history
  await t.svc.remove(t.env, b.bindingId, { confirmHostname: 'lummet.app' });
  assert.equal((await t.ops.history(t.env, b.bindingId)).ok, true);
});

// ============================================================ 5. bulk

test('bulk preview: validates the list and the primary host before anything else', async () => {
  const t = await setup();
  const pv = (extra) => t.ops.previewBulkBind(t.env, { siteId: 's1', ...extra });
  assert.deepEqual([(await pv({ hostnames: '' })).error, (await pv({ hostnames: '' })).status], ['no_hosts', 422]);
  assert.equal((await pv({ hostnames: 'lummet.app, *.lummet.app' })).error, 'invalid_domain');
  const many = Array.from({ length: MAX_BULK + 1 }, (_, i) => `h${i}.lummet.app`).join(',');
  assert.equal((await pv({ hostnames: many })).error, 'too_many_hosts');
  assert.equal((await pv({ hostnames: 'lummet.app', primaryHost: 'www.lummet.app' })).error, 'primary_host_not_in_list');
  assert.equal((await t.ops.previewBulkBind(t.env, { siteId: 'nope', hostnames: 'lummet.app' })).error, 'site_not_found');
  assert.equal((await t.ops.previewBulkRemove(t.env, { hostnames: '' })).error, 'no_hosts');
});

test('bulk bind preview changes nothing; only the chosen host is made primary', async () => {
  const t = await setup();
  t.infra._calls.length = 0;
  const p = await t.ops.previewBulkBind(t.env, { siteId: 's1', hostnames: 'www.lummet.app, lummet.app', primaryHost: 'lummet.app' });
  assert.deepEqual([p.ok, p.canProceed, p.blocked, p.confirmPhrase], [true, true, 0, 'lummet.app, www.lummet.app']);
  assert.deepEqual(p.items.map((i) => [i.hostname, i.makesPrimary]), [['www.lummet.app', false], ['lummet.app', true]]);
  assert.deepEqual(mutations(t), []);
  assert.equal((await q(t.env, `SELECT COUNT(*) AS n FROM platform_host_bindings`)).n, 0);
});

test('bulk bind: the apex and www together, with the typed phrase in any order', async () => {
  const t = await setup();
  const wrong = await t.ops.bulkBind(t.env, { siteId: 's1', hostnames: 'lummet.app,www.lummet.app', confirmPhrase: 'lummet.app' });
  assert.deepEqual([wrong.error, wrong.status], ['confirmation_required', 422]);
  assert.equal((await q(t.env, `SELECT COUNT(*) AS n FROM platform_host_bindings`)).n, 0);
  assert.deepEqual(mutations(t), []);

  const r = await t.ops.bulkBind(t.env, { siteId: 's1', hostnames: 'lummet.app,www.lummet.app', primaryHost: 'lummet.app', confirmPhrase: 'WWW.lummet.app  lummet.app', actorId: 'staff:1' });
  assert.deepEqual([r.ok, r.partial], [true, false]);
  assert.deepEqual(r.results.map((x) => [x.hostname, x.ok, x.state]), [['lummet.app', true, 'active'], ['www.lummet.app', true, 'active']]);
  assert.deepEqual(calls(t, 'ensureWorkerRoute').map((c) => c.pattern), ['lummet.app/*', 'www.lummet.app/*']);
  assert.equal((await t.site('s1')).primary_domain, 'lummet.app');
  assert.deepEqual((await q(t.env, `SELECT COUNT(*) AS n FROM platform_host_bindings WHERE status = 'active'`)).n, 2);
});

test('bulk bind is all-or-nothing at the preview: one blocked host creates nothing', async () => {
  const t = await setup();
  t.infra._routes.set(ZONE_APP, [{ id: 'r-other', pattern: 'www.lummet.app/*', script: 'some-other-worker' }]);
  const r = await t.ops.bulkBind(t.env, { siteId: 's1', hostnames: 'lummet.app, www.lummet.app', confirmPhrase: 'lummet.app, www.lummet.app' });
  assert.deepEqual([r.ok, r.error, r.status], [false, 'binding_blocked', 409]);
  assert.deepEqual(r.items.map((i) => [i.hostname, i.blockers.map((b) => b.code)]), [['www.lummet.app', ['route_in_use']]]);
  assert.equal((await q(t.env, `SELECT COUNT(*) AS n FROM platform_host_bindings`)).n, 0);
  assert.deepEqual(mutations(t), []);
  assert.equal(routeOf(t, ZONE_APP, 'www.lummet.app/*').script, 'some-other-worker');
});

test('bulk bind: after the preflight each host stands on its own; one failure does not undo the others', async () => {
  const t = await setup();
  t.infra._routeFailByPattern.set('www.lummet.app/*', 'boom');
  const r = await t.ops.bulkBind(t.env, { siteId: 's1', hostnames: 'lummet.app, www.lummet.app', confirmPhrase: 'lummet.app, www.lummet.app' });
  assert.deepEqual([r.ok, r.partial], [true, true]);
  const byHost = Object.fromEntries(r.results.map((x) => [x.hostname, x]));
  assert.equal(byHost['lummet.app'].ok, true);
  assert.deepEqual([byHost['www.lummet.app'].ok, byHost['www.lummet.app'].error], [false, 'binding_failed']);
  assert.equal((await q(t.env, `SELECT status FROM platform_host_bindings WHERE hostname = 'lummet.app'`)).status, 'active');
  assert.equal((await q(t.env, `SELECT status FROM platform_host_bindings WHERE hostname = 'www.lummet.app'`)).status, 'failed');
  t.infra._routeFailByPattern.clear();
  assert.equal((await t.svc.verify(t.env, byHost['www.lummet.app'].bindingId)).state, 'active');

  const u = await setup();
  u.infra._routeFailByPattern.set('lummet.app/*', 'boom'); u.infra._routeFailByPattern.set('www.lummet.app/*', 'boom');
  const none = await u.ops.bulkBind(u.env, { siteId: 's1', hostnames: 'lummet.app, www.lummet.app', confirmPhrase: 'lummet.app, www.lummet.app' });
  assert.deepEqual([none.ok, none.error, none.status], [false, 'bulk_failed', 502]);
});

test('bulk remove: previews, needs the typed phrase, removes each host and restores the primary address', async () => {
  const t = await setup();
  await bind(t, 'lummet.app');
  await bind(t, 'www.lummet.app', { makePrimary: false });
  t.infra._calls.length = 0;
  const p = await t.ops.previewBulkRemove(t.env, { hostnames: 'lummet.app, www.lummet.app' });
  assert.deepEqual([p.canProceed, p.blocked, p.confirmPhrase], [true, 0, 'lummet.app, www.lummet.app']);
  assert.ok(p.items[0].effects.some((e) => /earlier primary address is restored/.test(e)));
  assert.deepEqual(mutations(t), []);

  const wrong = await t.ops.bulkRemove(t.env, { hostnames: 'lummet.app, www.lummet.app', confirmPhrase: 'lummet.app' });
  assert.equal(wrong.error, 'confirmation_required');
  assert.deepEqual(mutations(t), []);

  const r = await t.ops.bulkRemove(t.env, { hostnames: 'lummet.app, www.lummet.app', confirmPhrase: 'www.lummet.app, lummet.app' });
  assert.deepEqual([r.ok, r.partial, r.results.map((x) => x.ok)], [true, false, [true, true]]);
  assert.deepEqual(t.infra._routes.get(ZONE_APP), []);
  assert.deepEqual(t.dns.get(ZONE_APP), []);
  assert.equal((await t.site('s1')).primary_domain, 'brand.lummet.app');
  assert.equal((await q(t.env, `SELECT COUNT(*) AS n FROM platform_host_bindings WHERE status != 'removed'`)).n, 0);
});

test('bulk remove: a host with no live binding blocks everything; partial failure is reported per host', async () => {
  const t = await setup();
  await bind(t, 'lummet.app');
  const blocked = await t.ops.bulkRemove(t.env, { hostnames: 'lummet.app, www.lummet.app', confirmPhrase: 'lummet.app, www.lummet.app' });
  assert.deepEqual([blocked.error, blocked.status, blocked.items.map((i) => [i.hostname, i.blockers[0].code])], ['removal_blocked', 409, [['www.lummet.app', 'not_bound']]]);
  assert.equal((await q(t.env, `SELECT status FROM platform_host_bindings WHERE hostname = 'lummet.app'`)).status, 'active');

  await bind(t, 'www.lummet.app', { makePrimary: false });
  const realDelete = t.infra.deleteWorkerRoute;
  t.infra.deleteWorkerRoute = async (e, id, o) => { if (routeOf(t, o.zoneId, 'www.lummet.app/*')?.id === id) throw new Error('Cloudflare 500'); return realDelete(e, id, o); };
  const r = await t.ops.bulkRemove(t.env, { hostnames: 'lummet.app, www.lummet.app', confirmPhrase: 'lummet.app, www.lummet.app' });
  assert.deepEqual([r.ok, r.partial], [true, true]);
  assert.deepEqual(r.results.map((x) => [x.hostname, x.ok]), [['lummet.app', true], ['www.lummet.app', false]]);
  assert.notEqual((await q(t.env, `SELECT status FROM platform_host_bindings WHERE hostname = 'www.lummet.app'`)).status, 'removed');
});

// ============================================================ staff API

async function api(t) {
  const audits = [];
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  let n = 0;
  const mk = async (name, actions) => {
    const r = await run(t.env, `INSERT INTO lummet_admins (email, password_hash, role) VALUES (?, 'x', 'admin')`, `${name}${n++}@x.test`);
    for (const a of actions) await setPermission(t.env, Number(r.meta.last_row_id), 'platform', 'platform_host_bindings', a, true);
    return { id: Number(r.meta.last_row_id), role: 'admin' };
  };
  const call = async (admin, method, path, body) => {
    const request = new Request(`https://portal.test${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const res = await handlePlatformDomainsRoute({ env: t.env, request, url: new URL(request.url), method, path: new URL(request.url).pathname, admin, requestId: 'r', ipHash: 'ip', json, html: (c) => new Response(c, { headers: { 'content-type': 'text/html' } }), logAudit: async (_e, a) => { audits.push(a); await logAudit(t.env, a); }, redeploy: t.redeploy }, { hostBindingService: t.svc, hostBindingInfra: t.infra });
    return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text() };
  };
  return { call, mk, audits };
}

test('staff API: reads need read, every change needs manage, and all changes are audited', async () => {
  const t = await setup();
  const { call, mk, audits } = await api(t);
  const reader = await mk('reader', ['read']);
  const manager = await mk('manager', ['update']);
  const none = await mk('none', []);
  const b = await bind(t, 'lummet.app');
  const id = b.bindingId;

  for (const [m, p] of [['GET', '/api/platform/host-bindings/check'], ['GET', `/api/platform/host-bindings/${id}/check`], ['GET', `/api/platform/host-bindings/${id}/history`], ['GET', `/api/platform/host-bindings/${id}/transfer/preview?toSiteId=s2`], ['GET', `/api/platform/host-bindings/${id}/primary/preview?primary=0`], ['GET', '/api/platform/host-bindings/bulk/preview?action=remove&hostnames=lummet.app']]) {
    assert.equal((await call(none, m, p)).status, 403, `${m} ${p} needs a permission`);
    assert.equal((await call(reader, m, p)).status, 200, `${m} ${p} works for read-only staff`);
  }
  for (const [p, body] of [[`/api/platform/host-bindings/${id}/transfer`, { toSiteId: 's2', confirmHostname: 'lummet.app' }], [`/api/platform/host-bindings/${id}/primary`, { primary: false, confirmHostname: 'lummet.app' }], ['/api/platform/host-bindings/bulk/bind', { siteId: 's1', hostnames: 'www.lummet.app', confirmPhrase: 'www.lummet.app' }], ['/api/platform/host-bindings/bulk/remove', { hostnames: 'lummet.app', confirmPhrase: 'lummet.app' }]]) {
    assert.equal((await call(reader, 'POST', p, body)).status, 403, `POST ${p} is refused for read-only staff`);
  }
  assert.equal((await q(t.env, `SELECT site_id, status FROM platform_host_bindings WHERE id = ?`, id)).site_id, 's1');
  assert.equal(audits.length, 0, 'refused calls are not audited as changes');

  const wrong = await call(manager, 'POST', `/api/platform/host-bindings/${id}/transfer`, { toSiteId: 's2', confirmHostname: 'x' });
  assert.deepEqual([wrong.status, wrong.body.error], [422, 'confirmation_required']);
  const ok = await call(manager, 'POST', `/api/platform/host-bindings/${id}/transfer`, { toSiteId: 's2', confirmHostname: 'lummet.app' });
  assert.deepEqual([ok.status, ok.body.success, ok.body.state], [200, true, 'active']);
  assert.deepEqual(audits.map((a) => `${a.resource}:${a.action}:${a.success}:${a.resourceId}`), [`platform_host_binding:transfer:false:${id}`, `platform_host_binding:transfer:true:${id}`]);

  const blocked = await call(manager, 'POST', `/api/platform/host-bindings/${id}/transfer`, { toSiteId: 's2', confirmHostname: 'lummet.app' });
  assert.deepEqual([blocked.status, blocked.body.error, blocked.body.blockers.map((x) => x.code)], [409, 'transfer_blocked', ['same_site']]);

  const off = await call(manager, 'POST', `/api/platform/host-bindings/${id}/primary`, { primary: false, confirmHostname: 'lummet.app' });
  assert.deepEqual([off.status, off.body.success], [200, true]);
  assert.equal((await q(t.env, `SELECT primary_domain FROM sites WHERE id = 's2'`)).primary_domain, 'shop.lummet.app');
  const on = await call(manager, 'POST', `/api/platform/host-bindings/${id}/primary`, { primary: true, confirmHostname: 'lummet.app' });
  assert.deepEqual([on.status, on.body.success], [200, true]);
  assert.equal((await call(manager, 'POST', `/api/platform/host-bindings/${id}/primary`, { primary: true, confirmHostname: 'lummet.app' })).body.unchanged, true);
  assert.ok(audits.some((a) => a.action === 'primary' && /revert/.test(a.reason)));
  assert.ok(audits.some((a) => a.action === 'primary' && /make primary/.test(a.reason)));

  const hist = await call(reader, 'GET', `/api/platform/host-bindings/${id}/history`);
  assert.deepEqual(hist.body.events.map((e) => e.action).slice(0, 2), ['primary', 'primary']);
  assert.ok(hist.body.events.some((e) => e.action === 'transfer' && e.success));
});

test('staff API: re-check, previews and bulk through the routes; unknown paths still 404', async () => {
  const t = await setup();
  const { call, mk, audits } = await api(t);
  const manager = await mk('manager', ['update']);
  await bind(t, 'lummet.app');
  const all = await call(manager, 'GET', '/api/platform/host-bindings/check');
  assert.deepEqual([all.status, all.body.summary, all.body.hasMore], [200, { checked: 1, unhealthy: 0 }, false]);
  const one = await call(manager, 'GET', `/api/platform/host-bindings/${all.body.results[0].bindingId}/check`);
  assert.deepEqual([one.status, one.body.results[0].healthy], [200, true]);
  assert.equal((await call(manager, 'GET', '/api/platform/host-bindings/nope/check')).status, 404);
  assert.equal((await call(manager, 'GET', '/api/platform/host-bindings/nope/history')).status, 404);

  const tp = await call(manager, 'GET', `/api/platform/host-bindings/${all.body.results[0].bindingId}/transfer/preview?toSiteId=s2&makePrimary=0`);
  assert.deepEqual([tp.status, tp.body.data.makesPrimary, tp.body.data.blockers], [200, false, []]);
  assert.equal((await call(manager, 'GET', `/api/platform/host-bindings/${all.body.results[0].bindingId}/transfer/preview?toSiteId=nope`)).status, 404);

  const bp = await call(manager, 'GET', '/api/platform/host-bindings/bulk/preview?siteId=s1&hostnames=www.lummet.app,shop.lummet.com&primaryHost=shop.lummet.com');
  assert.deepEqual([bp.status, bp.body.data.canProceed, bp.body.data.items.length], [200, true, 2]);
  assert.equal((await call(manager, 'GET', '/api/platform/host-bindings/bulk/preview?siteId=s1&hostnames=')).status, 422);

  const bulk = await call(manager, 'POST', '/api/platform/host-bindings/bulk/bind', { siteId: 's1', hostnames: ['www.lummet.app', 'shop.lummet.com'], confirmPhrase: 'shop.lummet.com, www.lummet.app' });
  assert.deepEqual([bulk.status, bulk.body.success, bulk.body.partial, bulk.body.results.length], [200, true, false, 2]);
  assert.equal(audits.filter((a) => a.action === 'bind' && a.success).length, 2, 'one audit row per host');
  assert.ok(audits.every((a) => a.resourceId));

  const refused = await call(manager, 'POST', '/api/platform/host-bindings/bulk/remove', { hostnames: 'lummet.app, nothing.lummet.app', confirmPhrase: 'lummet.app, nothing.lummet.app' });
  assert.deepEqual([refused.status, refused.body.error], [409, 'removal_blocked']);
  assert.ok(audits.some((a) => a.action === 'bulk_remove' && !a.success), 'a refused bulk call is audited once');
  const removed = await call(manager, 'POST', '/api/platform/host-bindings/bulk/remove', { hostnames: 'lummet.app, www.lummet.app', confirmPhrase: 'lummet.app, www.lummet.app' });
  assert.deepEqual([removed.status, removed.body.success, removed.body.results.map((r) => r.ok)], [200, true, [true, true]]);
  assert.equal(audits.filter((a) => a.action === 'remove' && a.success).length, 2);

  for (const [m, p] of [['GET', '/api/platform/host-bindings/x/unknown'], ['GET', '/api/platform/host-bindings/bulk/other'], ['POST', '/api/platform/host-bindings/check'], ['PUT', '/api/platform/host-bindings/x/transfer']]) {
    const r = await call(manager, m, p, m === 'GET' ? undefined : {});
    assert.deepEqual([r.status, r.body.error], [404, 'not_found'], `${m} ${p}`);
  }
});

test('staff API: the existing endpoints answer exactly as before (list, preview, bind, verify, remove)', async () => {
  const t = await setup();
  const { call, mk } = await api(t);
  const manager = await mk('manager', ['update']);
  assert.deepEqual((await call(manager, 'GET', '/api/platform/host-bindings')).body, { success: true, data: [] });
  assert.deepEqual((await call(manager, 'GET', '/api/platform/host-bindings/preview?siteId=s1&hostname=lummet.app')).body.data.blockers, []);
  const ok = await call(manager, 'POST', '/api/platform/host-bindings', { siteId: 's1', hostname: 'lummet.app', confirmHostname: 'lummet.app' });
  assert.deepEqual([ok.status, ok.body.state, ok.body.warnings.length > 0], [200, 'active', true]);
  assert.equal((await call(manager, 'POST', `/api/platform/host-bindings/${ok.body.bindingId}/verify`)).status, 200);
  assert.equal((await call(manager, 'DELETE', `/api/platform/host-bindings/${ok.body.bindingId}`, { confirmHostname: 'lummet.app' })).status, 200);
  assert.equal((await call(manager, 'GET', '/api/platform/host-bindings?includeRemoved=1')).body.data.length, 1);
});

// ============================================================ staff page

test('page: read-only staff get Re-check and History only; managers also get Transfer, primary and bulk; data is escaped', async () => {
  const t = await setup();
  const { call, mk } = await api(t);
  const b = await bind(t, 'lummet.app');
  await run(t.env, `UPDATE sites SET name = ? WHERE id = 's1'`, '<img src=x onerror=alert(1)>');
  const reader = (await call(await mk('reader', ['read']), 'GET', '/platform/host-bindings')).body;
  assert.match(reader, />Re-check</);
  assert.match(reader, />History</);
  assert.match(reader, /Re-check all/);
  assert.doesNotMatch(reader, />Transfer</);
  assert.doesNotMatch(reader, />Revert primary</);
  assert.doesNotMatch(reader, />Make primary</);
  assert.doesNotMatch(reader, />Remove</);
  assert.doesNotMatch(reader, /id="hb-bulk"/);
  assert.doesNotMatch(reader, /<img src=x/);

  const manager = (await call(await mk('manager', ['update']), 'GET', '/platform/host-bindings')).body;
  assert.match(manager, />Transfer</);
  assert.match(manager, />Remove</);
  assert.match(manager, />Revert primary</);
  assert.match(manager, /id="hb-bulk"/);
  assert.match(manager, /id="hb-detail"/);

  await run(t.env, `UPDATE sites SET primary_domain = 'brand.lummet.app' WHERE id = 's1'`);
  await run(t.env, `UPDATE platform_host_bindings SET made_primary = 0 WHERE id = ?`, b.bindingId);
  assert.match((await call(await mk('manager', ['update']), 'GET', '/platform/host-bindings')).body, />Make primary</);

  await t.svc.remove(t.env, b.bindingId, { confirmHostname: 'lummet.app' });
  const removed = (await call(await mk('manager', ['update']), 'GET', '/platform/host-bindings?removed=1')).body;
  assert.match(removed, />History</);
  assert.doesNotMatch(removed, />Transfer</);
  assert.doesNotMatch(removed, />Re-check</);
});

test('page: the browser script, with the new functions, is valid JavaScript and the existing functions are still there', async () => {
  const t = await setup();
  const page = await renderPlatformHostBindingsPage(t.env, { id: 1, role: 'super_admin' }, { canManage: true, bindings: [] });
  const src = [...page.matchAll(/<script nonce="[^"]*">([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((x) => x.includes('var HB ='));
  assert.ok(src);
  assert.doesNotThrow(() => new Function(src));
  for (const fn of ['hbPreview', 'hbBind', 'hbVerify', 'hbRemove', 'hbCheck', 'hbCheckAll', 'hbHistory', 'hbTransfer', 'hbPrimary', 'hbBulkPreview']) assert.match(src, new RegExp(`function ${fn}\\(`), fn);
  assert.doesNotMatch(src, /\\\\[nu]/);
  assert.match(page, /<option value="auto">/, 'the existing form is unchanged');
  const readOnly = await renderPlatformHostBindingsPage(t.env, { id: 1, role: 'admin' }, { canManage: false, bindings: [] });
  assert.match(readOnly, /read-only access/);
  assert.doesNotMatch(readOnly, /id="hb-bulk"/);
});

test('docs: the operations are documented next to the existing feature', () => {
  const doc = readFileSync(new URL('../docs/PLATFORM_HOST_BINDINGS.md', import.meta.url), 'utf8');
  assert.match(doc, /[Tt]ransfer/);
  assert.match(doc, /[Hh]istory/);
});
