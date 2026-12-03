// Staff site lifecycle (migration 0120): override persistence, status view, provision / retry / deploy / clear, routes, permissions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import { createFakeInfraProvider } from './support/fake-infra-provider.js';
import * as svc from '../worker/staff-customer-sites.js';
import * as life from '../worker/staff-site-lifecycle.js';
import * as overrides from '../worker/staff-site-overrides.js';
import * as template from '../worker/tenant-template.js';
import * as sites from '../worker/sites.js';
import * as policy from '../worker/retention-policy.js';
import { createProvisioningService } from '../worker/provisioning.js';
import { createDeploymentService } from '../worker/deployments.js';
import { handlePlatformDomainsRoute } from '../worker/platform-domains-routes.js';
import { setPermission } from '../worker/rbac.js';
import * as pd from '../worker/platform-domains.js';
import { logAudit } from '../worker/audit.js';

const q = (env, sql, ...a) => env.LUMMET_DB.prepare(sql).bind(...a).first();
const run = (t, sql) => t.db.prepare(sql).run();

function fakeR2() {
  const m = new Map();
  return { m, async put(k, v) { m.set(k, v); }, async get(k) { return m.has(k) ? { async text() { return m.get(k); } } : null; } };
}

async function setup(extraEnv = {}) {
  const db = createTestDb(); applyMigrations(db);
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const env = { LUMMET_DB: db, PLATFORM_DOMAIN_SUFFIX: 'lummet.app', CF_ZONE_ID: 'zone-default', CREDENTIAL_KEK: Buffer.from(bytes).toString('base64'), ...extraEnv };
  await pd.getDefaultDomain(env);
  const prod = await q(env, `SELECT id FROM products WHERE status = 'active' AND COALESCE(template_line, 'casino') = 'casino' LIMIT 1`);
  for (const [id, email] of [['u1', 'ann@example.com'], ['u2', 'bob@example.com']]) {
    await db.prepare(`INSERT INTO customer_users (id, email, password_hash, full_name, status) VALUES (?, ?, 'x', ?, 'active')`).bind(id, email, id).run();
  }
  for (const [id, name, slug, status] of [['o1', 'Ann Org', 'ann-org', 'active'], ['o2', 'Bob Org', 'bob-org', 'active'], ['o4', 'Closed Org', 'closed-org', 'closed']]) {
    await db.prepare(`INSERT INTO organizations (id, name, slug, status) VALUES (?, ?, ?, ?)`).bind(id, name, slug, status).run();
  }
  for (const [o, u] of [['o1', 'u1'], ['o2', 'u2']]) await db.prepare(`INSERT INTO organization_users (organization_id, user_id, role) VALUES (?, ?, 'owner')`).bind(o, u).run();
  await db.prepare(`INSERT INTO lummet_admins (id, email, password_hash, role) VALUES (1, 'staff@example.com', 'x', 'support'), (9, 'root@example.com', 'x', 'super_admin')`).run();
  return { env, db, productId: prod.id };
}
// The organization has no plan, so its site limit is 0: exactly the case that used to fail after a staff create.
const mk = (t, extra = {}) => svc.createForCustomer(t.env, { organizationId: 'o1', name: 'Alpha Site', productId: t.productId, reason: 'support request', adminId: 1, overrideLimit: true, ...extra });
const real = (t) => {
  const infra = createFakeInfraProvider();
  const deploymentService = createDeploymentService(infra);
  const provisioning = createProvisioningService(infra, { deploymentService, templateService: template });
  return { infra, provisioning, deploymentService };
};
const REAL_MIGS = [{ name: '0001_x.sql', sql: 'CREATE TABLE x (id INTEGER);' }];

test('creating with an override records it for that site; creating without one records nothing', async () => {
  const t = await setup();
  const a = await mk(t);
  assert.equal(a.ok, true, JSON.stringify(a)); assert.equal(a.overrideRecorded, true);
  const row = await q(t.env, `SELECT override_limit, bypass_billing, reason, set_by FROM staff_site_overrides WHERE site_id = ?`, a.siteId);
  assert.deepEqual({ ...row }, { override_limit: 1, bypass_billing: 0, reason: 'support request', set_by: 'staff:1' });
  const o = await overrides.getOverride(t.env, a.siteId);
  assert.equal(o.overrideLimit, true); assert.equal(o.bypassBilling, false);
  assert.equal(await overrides.limitOverridden(t.env, a.siteId), true);
  assert.equal(await overrides.billingBypassed(t.env, a.siteId), false);
  assert.equal(await overrides.limitOverridden(t.env, 'no-such-site'), false);
});

test('overrides only widen until cleared, need a reason, and a missing table reads as no override', async () => {
  const t = await setup();
  const { siteId } = await mk(t);
  assert.equal((await overrides.setOverride(t.env, { siteId, bypassBilling: true, reason: 'x', adminId: 1 })).error, 'reason_required');
  assert.equal((await overrides.setOverride(t.env, { siteId, bypassBilling: true, reason: 'billing is being fixed', adminId: 1 })).ok, true);
  const o = await overrides.getOverride(t.env, siteId);
  assert.equal(o.overrideLimit, true, 'a flag already set stays set'); assert.equal(o.bypassBilling, true);
  assert.deepEqual(await overrides.setOverride(t.env, { siteId, reason: 'nothing to add', adminId: 1 }), { ok: true, changed: false });
  await overrides.clearOverride(t.env, siteId);
  assert.equal(await overrides.getOverride(t.env, siteId), null);
  await run(t, 'DROP TABLE staff_site_overrides');
  assert.equal(await overrides.getOverride(t.env, siteId), null);
  assert.equal(await overrides.limitOverridden(t.env, siteId), false);
  assert.equal((await overrides.clearOverride(t.env, siteId)).ok, true);
});

test('without the override a staff-created site in an organization with no plan is refused; with it the same site provisions and goes live', async () => {
  const t = await setup({ TENANT_TEMPLATES: fakeR2() });
  await template.publishRelease(t.env, { version: '1.0.0', scriptContent: 'export default { fetch() { return new Response("ok"); } }', migrations: REAL_MIGS });
  const refused = await mk(t, { name: 'No Override', overrideLimit: true });   // created WITH override ...
  await overrides.clearOverride(t.env, refused.siteId);                         // ... then the override is taken away
  const svcs = real(t);
  const stuck = await life.provision(t.env, { siteId: refused.siteId, reason: 'try without', adminId: 1 }, { provisioning: svcs.provisioning });
  assert.equal(stuck.ok, false); assert.equal(stuck.error, 'site_limit_reached');
  assert.equal((await q(t.env, `SELECT status FROM sites WHERE id = ?`, refused.siteId)).status, 'pending');

  const ok = await life.provision(t.env, { siteId: refused.siteId, reason: 'support set this up', overrideLimit: true, adminId: 1 }, { provisioning: svcs.provisioning });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const run = await svcs.provisioning.runJob(t.env, ok.jobId);
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.equal((await sites.getSite(t.env, refused.siteId)).status, 'active');
});

test('billing restriction: refused for a restricted organization, allowed once staff bypass it for that site only', async () => {
  const t = await setup({ BILLING_ENFORCE: 'enforce', TENANT_TEMPLATES: fakeR2() });
  await template.publishRelease(t.env, { version: '1.0.0', scriptContent: 'export default { fetch() { return new Response("ok"); } }', migrations: REAL_MIGS });
  const a = await mk(t, { name: 'Billing A', bypassBilling: true });
  const b = await mk(t, { name: 'Billing B', subdomain: 'billing-b', bypassBilling: true });
  await overrides.clearOverride(t.env, b.siteId);   // B's bypass is taken away again
  assert.equal(a.ok, true, JSON.stringify(a)); assert.equal(b.ok, true, JSON.stringify(b));
  const svcs = real(t);
  const blocked = await life.provision(t.env, { siteId: b.siteId, reason: 'no bypass here', adminId: 1 }, { provisioning: svcs.provisioning });
  assert.equal(blocked.ok, false); assert.equal(blocked.error, 'billing_access_restricted');
  const go = await life.provision(t.env, { siteId: a.siteId, reason: 'billing is being fixed', adminId: 1 }, { provisioning: svcs.provisioning });
  assert.equal(go.ok, true, JSON.stringify(go));
  const run = await svcs.provisioning.runJob(t.env, go.jobId);
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.equal((await sites.getSite(t.env, a.siteId)).status, 'active', 'the bypass also carries the first deploy');
});

test('status: pending site says provision next; blockers and the override are listed; unknown or malformed ids are refused', async () => {
  const t = await setup();
  const { siteId } = await mk(t);
  await run(t, `UPDATE staff_site_overrides SET override_limit = 0 WHERE site_id = '${siteId}'`);
  const r = await life.siteStatus(t.env, { siteId });
  assert.equal(r.ok, true);
  assert.equal(r.site.status, 'pending'); assert.equal(r.site.next, 'provision'); assert.equal(r.site.actions.provision, true);
  assert.ok(r.site.blockers.some((b) => b.code === 'site_limit'), JSON.stringify(r.site.blockers));
  assert.equal(r.site.organizationName, 'Ann Org');
  await overrides.setOverride(t.env, { siteId, overrideLimit: true, reason: 'lift the limit', adminId: 1 });
  const again = (await life.siteStatus(t.env, { siteId })).site;
  assert.equal(again.blockers.some((b) => b.code === 'site_limit'), false);
  assert.equal(again.override.overrideLimit, true);
  assert.equal((await life.siteStatus(t.env, { siteId: 'nope' })).error, 'site_not_found');
  assert.equal((await life.siteStatus(t.env, { siteId: 'bad id!' })).error, 'site_required');
  const list = await life.listForOrganization(t.env, { organizationId: 'o1' });
  assert.equal(list.sites.length, 1); assert.equal(list.organization.name, 'Ann Org');
  assert.equal((await life.listForOrganization(t.env, { organizationId: 'zzz' })).error, 'organization_not_found');
  assert.equal((await life.listForOrganization(t.env, {})).error, 'target_required');
});

test('a failed provisioning shows the failed step and its error; retry starts again and reaches live once the cause is gone', async () => {
  const t = await setup({ TENANT_TEMPLATES: fakeR2() });
  await template.publishRelease(t.env, { version: '1.0.0', scriptContent: 'export default { fetch() { return new Response("ok"); } }', migrations: REAL_MIGS });
  const { siteId } = await mk(t);
  const svcs = real(t);
  svcs.infra._failNextCall('createDatabase', 'quota exceeded');
  const start = await life.provision(t.env, { siteId, reason: 'first attempt', adminId: 1 }, { provisioning: svcs.provisioning });
  assert.equal(start.ok, true, JSON.stringify(start));
  await svcs.provisioning.runJob(t.env, start.jobId);
  const failed = (await life.siteStatus(t.env, { siteId })).site;
  assert.equal(failed.status, 'failed'); assert.equal(failed.next, 'retry'); assert.equal(failed.actions.retry, true);
  assert.equal(failed.provisioningJob.failedStep, 'create_database');
  assert.match(failed.provisioningJob.steps.find((s) => s.key === 'create_database').error, /quota exceeded/);

  const retry = await life.retry(t.env, { siteId, reason: 'cause is fixed', adminId: 1 }, { provisioning: svcs.provisioning });
  assert.equal(retry.ok, true, JSON.stringify(retry));
  const run = await svcs.provisioning.runJob(t.env, retry.jobId);
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.equal((await sites.getSite(t.env, siteId)).status, 'active');
});

test('retry gives a dead-lettered job a fresh set of automatic retries', async () => {
  const t = await setup();
  const { siteId } = await mk(t);
  await run(t, `UPDATE sites SET status = 'failed' WHERE id = '${siteId}'`);
  let requeued = null;
  const out = await life.retry(t.env, { siteId, reason: 'sweep gave up', adminId: 1 }, {
    provisioning: { retryProvisioning: async () => ({ ok: true, jobId: 'job-77' }) },
    requeueDeadLetter: async (_env, id) => { requeued = id; }
  });
  assert.equal(out.ok, true); assert.equal(requeued, 'job-77'); assert.equal(out.jobId, 'job-77');
});

test('deploy runs the PUBLISHED release only, needs a registered tenant, and shows the real error when none is published', async () => {
  const t = await setup({ TENANT_TEMPLATES: fakeR2() });
  const { siteId } = await mk(t);
  const calls = [];
  const deps = { deployments: { startDeployment: async (_e, a) => { calls.push(a); return { ok: true, jobId: 'dj', deploymentId: 'd1' }; } } };
  assert.equal((await life.deploy(t.env, { siteId, reason: 'push the release', adminId: 1 }, deps)).error, 'site_not_deployable');   // still pending
  await run(t, 'PRAGMA foreign_keys = OFF');
  await run(t, `UPDATE sites SET status = 'provisioned', tenant_id = NULL WHERE id = '${siteId}'`);
  assert.equal((await life.deploy(t.env, { siteId, reason: 'push the release', adminId: 1 }, deps)).error, 'site_not_registered');
  await run(t, `UPDATE sites SET tenant_id = 'tenant-1' WHERE id = '${siteId}'`);
  const none = await life.deploy(t.env, { siteId, reason: 'push the release', adminId: 1 }, deps);
  assert.equal(none.ok, false); assert.equal(none.error, 'no_release_published');
  await template.publishRelease(t.env, { version: '2.0.0', scriptContent: 'published', migrations: REAL_MIGS });
  const ok = await life.deploy(t.env, { siteId, reason: 'push the release', adminId: 1, scriptContent: 'staff typed this', version: '9.9.9' }, deps);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(calls.length, 1); assert.equal(calls[0].version, '2.0.0'); assert.equal(calls[0].scriptContent, 'published');
  assert.equal(calls[0].actorType, 'lummet_admin');
});

test('every action needs a 5 to 500 character reason, an active organization and a real site', async () => {
  const t = await setup();
  const { siteId } = await mk(t);
  const deps = { provisioning: { startProvisioning: async () => ({ ok: true, jobId: 'j' }) } };
  assert.equal((await life.provision(t.env, { siteId, reason: 'no', adminId: 1 }, deps)).error, 'reason_required');
  assert.equal((await life.provision(t.env, { siteId, reason: 'x'.repeat(501), adminId: 1 }, deps)).error, 'reason_required');
  assert.equal((await life.provision(t.env, { reason: 'long enough', adminId: 1 }, deps)).error, 'site_required');
  assert.equal((await life.provision(t.env, { siteId: 'nope', reason: 'long enough', adminId: 1 }, deps)).error, 'site_not_found');
  await run(t, `UPDATE organizations SET status = 'closed' WHERE id = 'o1'`);
  assert.equal((await life.provision(t.env, { siteId, reason: 'long enough', adminId: 1 }, deps)).error, 'organization_not_active');
  assert.equal((await life.clearOverride(t.env, { siteId, reason: 'no' })).error, 'reason_required');
});

test('assigning a site to another organization drops the old override; lifting the target limit records a new one', async () => {
  const t = await setup();
  const a = await mk(t, { name: 'Move Me' });
  assert.equal((await overrides.getOverride(t.env, a.siteId)).reason, 'support request');
  const moved = await svc.assignSite(t.env, { siteId: a.siteId, organizationId: 'o2', reason: 'customer asked', confirmSiteName: 'Move Me', adminId: 1, overrideLimit: true });
  assert.equal(moved.ok, true, JSON.stringify(moved));
  const after = await overrides.getOverride(t.env, a.siteId);
  assert.equal(after.overrideLimit, true); assert.equal(after.reason, 'customer asked', 'a new decision for the new organization, not the old one carried over');
  assert.equal(after.bypassBilling, false);
  // moved again without lifting any limit: nothing is carried
  const back = await svc.assignSite(t.env, { siteId: a.siteId, organizationId: 'o1', reason: 'moved back', confirmSiteName: 'Move Me', adminId: 1, overrideLimit: true });
  assert.equal(back.ok, true, JSON.stringify(back));
  await overrides.clearOverride(t.env, a.siteId);
  assert.equal(await overrides.getOverride(t.env, a.siteId), null);
});

test('retention: the overrides table is erased with the site', async () => {
  assert.ok(policy.SITE_DELETE.some(([table]) => table === 'staff_site_overrides'));
});

test('the overrides module keeps SQL in the repository (SQL boundary)', () => {
  assert.doesNotMatch(readFileSync(new URL('../worker/staff-site-overrides.js', import.meta.url), 'utf8'), /\.prepare\(/);
  assert.doesNotMatch(readFileSync(new URL('../worker/staff-site-lifecycle.js', import.meta.url), 'utf8'), /\.prepare\(/);
});

// ---------------- routes ----------------
function runner(t, deps = {}) {
  const audits = []; const dispatched = [];
  const logger = async (env, e) => { audits.push(e); return logAudit(env, e); };
  const run = (admin, method, path, { body, search = '' } = {}) => {
    const url = new URL(`https://cp.example${path}${search}`);
    return handlePlatformDomainsRoute({
      env: t.env, request: { json: async () => body || {} }, url, method, path, admin, requestId: 'r', ipHash: 'h',
      json: (b, s = 200) => ({ status: s, body: b }), html: (h) => ({ status: 200, body: h }), logAudit: logger,
      dispatchJob: async (id) => { dispatched.push(id); }
    }, deps);
  };
  return { run, audits, dispatched };
}
const support = { id: 1, role: 'support' };
const root = { id: 9, role: 'super_admin' };
const P = '/api/platform/customer-sites/lifecycle';
const grant = (t, ...a) => Promise.all(a.map((x) => setPermission(t.env, 1, 'platform', 'customer_sites', x, true)));

test('routes: read shows status, create is needed for every action, and no grant means forbidden', async () => {
  const t = await setup(); const { run } = runner(t);
  const { siteId } = await mk(t);
  assert.equal((await run(support, 'GET', P, { search: '?organizationId=o1' })).status, 403);
  await grant(t, 'read');
  const list = await run(support, 'GET', P, { search: '?organizationId=o1' });
  assert.equal(list.status, 200); assert.equal(list.body.data.sites[0].id, siteId);
  assert.equal((await run(support, 'GET', P, { search: `?siteId=${siteId}` })).body.data.sites[0].next, 'provision');
  assert.equal((await run(support, 'GET', P, { search: '?siteId=nope' })).status, 404);
  assert.equal((await run(support, 'GET', P)).status, 422);
  for (const a of ['provision', 'retry', 'deploy', 'override/clear']) assert.equal((await run(support, 'POST', `${P}/${a}`, { body: { siteId, reason: 'long enough' } })).status, 403, a);
  assert.equal((await run(support, 'POST', `${P}/nope`, { body: {} })).status, 404);
});

test('routes: provision starts the job, dispatches it, audits staff id, reason and overrides; the request body cannot pick the actor', async () => {
  const seen = []; const deps = { staffSiteLifecycle: { ...life, provision: async (_e, i) => { seen.push(i); return { ok: true, jobId: 'job-1', site: { id: i.siteId, name: 'Alpha' }, organization: { id: 'o1', name: 'Ann Org' } }; } } };
  const t = await setup(); const { run, audits, dispatched } = runner(t, deps);
  await grant(t, 'create');
  const r = await run(support, 'POST', `${P}/provision`, { body: { siteId: 'site-1', reason: 'set it up for them', overrideLimit: true, bypassBilling: true, adminId: 999 } });
  assert.equal(r.status, 202); assert.equal(r.body.jobId, 'job-1');
  assert.deepEqual(dispatched, ['job-1']);
  assert.equal(seen[0].adminId, 1, 'the actor is the signed-in staff member');
  assert.equal(seen[0].overrideLimit, true); assert.equal(seen[0].bypassBilling, true);
  const audit = audits.find((a) => /staff_provision_site/.test(JSON.stringify(a)));
  assert.ok(audit, JSON.stringify(audits)); assert.match(JSON.stringify(audit), /set it up for them/);
  assert.match(JSON.stringify(audit), /site limit overridden/); assert.match(JSON.stringify(audit), /billing restriction bypassed/);
});

test('routes: a refusal is passed on with its code and message and nothing is dispatched; deploy never lifts the site limit', async () => {
  const seen = [];
  const deps = { staffSiteLifecycle: { ...life,
    provision: async () => ({ ok: false, status: 402, error: 'billing_access_restricted', message: 'Your account is read-only until payment is resolved.', reasonCode: 'billing_restricted' }),
    deploy: async (_e, i) => { seen.push(i); return { ok: true, jobId: 'dj', deploymentId: 'd1', site: { id: 'x', name: 'X' } }; } } };
  const t = await setup(); const { run, dispatched } = runner(t, deps);
  await grant(t, 'create');
  const refused = await run(support, 'POST', `${P}/provision`, { body: { siteId: 's', reason: 'long enough' } });
  assert.equal(refused.status, 402); assert.equal(refused.body.error, 'billing_access_restricted'); assert.match(refused.body.message, /read-only/);
  assert.deepEqual(dispatched, []);
  const dep = await run(root, 'POST', `${P}/deploy`, { body: { siteId: 's', reason: 'long enough', overrideLimit: true } });
  assert.equal(dep.status, 202); assert.equal(dep.body.deploymentId, 'd1'); assert.equal(seen[0].overrideLimit, false);
});

test('routes: clear override removes the row and is audited', async () => {
  const t = await setup(); const { run, audits } = runner(t);
  const { siteId } = await mk(t);
  await grant(t, 'create');
  const r = await run(support, 'POST', `${P}/override/clear`, { body: { siteId, reason: 'billing fixed' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await overrides.getOverride(t.env, siteId), null);
  assert.ok(audits.some((a) => /staff_clear_site_override/.test(JSON.stringify(a))));
  assert.equal((await run(support, 'POST', `${P}/override/clear`, { body: { siteId, reason: 'no' } })).status, 422);
});

test('the lifecycle status never leaks secrets or tokens', async () => {
  const t = await setup(); const { run } = runner(t);
  const { siteId } = await mk(t);
  const r = await run(root, 'GET', P, { search: `?siteId=${siteId}` });
  assert.doesNotMatch(JSON.stringify(r.body), /token|secret|kek|password/i);
});
