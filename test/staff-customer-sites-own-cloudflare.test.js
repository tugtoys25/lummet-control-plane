// Staff create a site that runs in the CUSTOMER'S OWN Cloudflare account, then set it up and take it live: every Cloudflare call uses
// that account's credentials, never the platform's, and the refusals leave nothing behind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import { createFakeInfraProvider } from './support/fake-infra-provider.js';
import { createProvisioningService } from '../worker/provisioning.js';
import { createDeploymentService } from '../worker/deployments.js';
import * as customerAuth from '../worker/customer-auth.js';
import * as plans from '../worker/plans.js';
import * as sites from '../worker/sites.js';
import * as hosting from '../worker/custom-hosting.js';
import * as template from '../worker/tenant-template.js';
import * as staffSites from '../worker/staff-customer-sites.js';
import * as life from '../worker/staff-site-lifecycle.js';

const PLATFORM_ACCOUNT = 'platform-account';
const PLATFORM_TOKEN = 'platform-token-value';
const hex32 = () => crypto.randomUUID().replace(/-/g, '');
const TOKEN = 'tok_' + 'Ab9'.repeat(12);
const MIGS = [{ name: '0001_x.sql', sql: 'CREATE TABLE x (id INTEGER);' }];

function fakeR2() { const m = new Map(); return { async put(k, v) { m.set(k, v); }, async get(k) { return m.has(k) ? { async text() { return m.get(k); } } : null; } }; }

function makeEnv() {
  const db = createTestDb(); applyMigrations(db);
  return { LUMMET_DB: db, CREDENTIAL_KEK: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'), CF_ACCOUNT_ID: PLATFORM_ACCOUNT, CF_API_TOKEN: PLATFORM_TOKEN, CUSTOM_HOSTING: 'on', TENANT_TEMPLATES: fakeR2() };
}
function recordingInfra() {
  const fake = createFakeInfraProvider(); const seen = [];
  const infra = new Proxy(fake, { get(target, prop) { const v = target[prop]; if (typeof v !== 'function' || String(prop).startsWith('_')) return v; return (...args) => { seen.push({ method: prop, account: args[0]?.CF_ACCOUNT_ID, token: args[0]?.CF_API_TOKEN }); return v.apply(target, args); }; } });
  return { fake, infra, seen };
}
const signup = (email) => ({ async json() { return { email, password: 'correct-horse-battery', organizationName: 'Org' }; }, headers: { get: () => '203.0.113.40' } });
async function org(env, email, { allow = true } = {}) {
  const s = await customerAuth.signUp(signup(email), env);
  await plans.startTrialSubscription(env, s.organizationId, 'plan_casino_news_starter');
  if (allow) await hosting.setOrganizationAccess(env, { organization: s.organizationId, mode: 'allow', note: 'test', actorId: 1 });
  return s;
}
async function account(env, infra, o) {
  const r = await hosting.addAccount(env, { organizationId: o.organizationId, actorUserId: o.userId, infra, input: { label: 'Main', accountId: hex32(), apiToken: TOKEN } });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.account.id;
}
async function setup() {
  const env = makeEnv(); const r = recordingInfra();
  await env.LUMMET_DB.prepare(`INSERT INTO lummet_admins (id, email, password_hash, role) VALUES (1, 'staff@example.com', 'x', 'support')`).run();
  await template.publishRelease(env, { version: '1.0.0', scriptContent: 'export default { fetch() { return new Response("ok"); } }', migrations: MIGS });
  const o = await org(env, 'own@example.com');
  return { env, ...r, o, accountRef: await account(env, r.infra, o) };
}
const create = (t, extra = {}) => staffSites.createForCustomer(t.env, {
  organizationId: t.o.organizationId, name: 'Own CF Site', productId: 'prod_casino_news', reason: 'customer asked us to set it up', adminId: 1,
  hosting: { mode: 'custom', accountId: t.accountRef, landing: 'workers_dev' }, hostingInfra: t.infra, ...extra
});
const services = (infra) => { const deploymentService = createDeploymentService(infra); return { provisioning: createProvisioningService(infra, { deploymentService, templateService: template }), deploymentService }; };

test('staff create, set up and deploy a site in the customer\'s own Cloudflare account; no platform credentials are used', async () => {
  const t = await setup();
  const created = await create(t);
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.match(created.hosting.host, /\.fake-sub\.workers\.dev$/);
  assert.equal(await hosting.isCustomHosted(t.env, created.siteId), true);

  const status = (await life.siteStatus(t.env, { siteId: created.siteId })).site;
  assert.equal(status.customHosted, true); assert.equal(status.next, 'provision');

  const before = t.seen.length; const { provisioning } = services(t.infra);
  const started = await life.provision(t.env, { siteId: created.siteId, reason: 'set it up for them', adminId: 1 }, { provisioning });
  assert.equal(started.ok, true, JSON.stringify(started));
  const run = await provisioning.runJob(t.env, started.jobId);
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.equal((await sites.getSite(t.env, created.siteId)).status, 'active');

  const calls = t.seen.slice(before).filter((c) => c.account !== undefined);
  assert.ok(calls.length > 5);
  for (const c of calls) { assert.notEqual(c.account, PLATFORM_ACCOUNT, `${c.method} ran in the platform account`); assert.notEqual(c.token, PLATFORM_TOKEN, `${c.method} used the platform token`); }
  assert.equal((await life.siteStatus(t.env, { siteId: created.siteId })).site.next, 'live');
});

test('refusals leave nothing behind: no access, someone else\'s account, an unknown account', async () => {
  const t = await setup();
  const count = async () => (await t.env.LUMMET_DB.prepare(`SELECT COUNT(*) AS n FROM sites`).first()).n;
  const noAccess = await org(t.env, 'noaccess@example.com', { allow: false });
  const other = await create(t, { organizationId: noAccess.organizationId });   // an account that belongs to another organization
  assert.equal(other.ok, false, JSON.stringify(other));
  const unknown = await create(t, { hosting: { mode: 'custom', accountId: 'does-not-exist', landing: 'workers_dev' } });
  assert.equal(unknown.ok, false, JSON.stringify(unknown));
  assert.equal(await count(), 0, 'a refused create writes no site');
  assert.equal(await t.env.LUMMET_DB.prepare(`SELECT 1 AS x FROM staff_site_overrides`).first(), null);
});

test('a failure in the customer\'s account shows the failed step to staff, and retry finishes the site once the cause is gone', async () => {
  const t = await setup();
  const mine = await create(t);
  const { provisioning } = services(t.infra);
  t.fake._failNextCall('createDatabase', 'quota exceeded');
  const first = await life.provision(t.env, { siteId: mine.siteId, reason: 'first attempt', adminId: 1 }, { provisioning });
  assert.equal(first.ok, true, JSON.stringify(first));
  await provisioning.runJob(t.env, first.jobId);
  const failed = (await life.siteStatus(t.env, { siteId: mine.siteId })).site;
  assert.equal(failed.status, 'failed'); assert.equal(failed.customHosted, true);
  assert.equal(failed.provisioningJob.failedStep, 'create_database');
  const attention = await life.needsAttention(t.env);
  assert.ok(attention.items.some((i) => i.id === mine.siteId && i.reason === 'failed' && i.failedStep === 'create_database'));

  const retry = await life.retry(t.env, { siteId: mine.siteId, reason: 'cause is fixed', adminId: 1 }, { provisioning });
  assert.equal(retry.ok, true, JSON.stringify(retry));
  assert.equal((await provisioning.runJob(t.env, retry.jobId)).ok, true);
  assert.equal((await sites.getSite(t.env, mine.siteId)).status, 'active');
  assert.equal((await life.needsAttention(t.env)).items.some((i) => i.id === mine.siteId), false, 'a live site leaves the attention list');
});

test('the staff status view never exposes the customer\'s Cloudflare credentials', async () => {
  const t = await setup(); const created = await create(t);
  const text = JSON.stringify((await life.siteStatus(t.env, { siteId: created.siteId })).site) + JSON.stringify(await life.needsAttention(t.env));
  assert.doesNotMatch(text, /tok_|apiToken|api_token|secret|kek/i);
});
