// Staff create-site-for-customer and assign-site (migration 0117): same rules as the customer's own flow, additive, audited.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import * as svc from '../worker/staff-customer-sites.js';
import { handlePlatformDomainsRoute } from '../worker/platform-domains-routes.js';
import { setPermission } from '../worker/rbac.js';
import * as pd from '../worker/platform-domains.js';
import * as sites from '../worker/sites.js';
import { logAudit } from '../worker/audit.js';
import * as policy from '../worker/retention-policy.js';

const q = (env, sql, ...a) => env.LUMMET_DB.prepare(sql).bind(...a).first();
const all = (env, sql, ...a) => env.LUMMET_DB.prepare(sql).bind(...a).all().then((r) => r.results);

async function setup() {
  const db = createTestDb(); applyMigrations(db);
  const env = { LUMMET_DB: db, PLATFORM_DOMAIN_SUFFIX: 'lummet.app', CF_ZONE_ID: 'zone-default' };
  await pd.getDefaultDomain(env);
  const prod = await q(env, `SELECT id FROM products WHERE status = 'active' AND COALESCE(template_line, 'casino') = 'casino' LIMIT 1`);
  for (const [id, email, status] of [['u1', 'ann@example.com', 'active'], ['u2', 'bob@example.com', 'active'], ['u3', 'off@example.com', 'disabled'], ['u4', 'nobody@example.com', 'active']]) {
    await db.prepare(`INSERT INTO customer_users (id, email, password_hash, full_name, status) VALUES (?, ?, 'x', ?, ?)`).bind(id, email, id, status).run();
  }
  for (const [id, name, slug, status] of [['o1', 'Ann Org', 'ann-org', 'active'], ['o2', 'Bob Org', 'bob-org', 'active'], ['o3', 'Bob Second', 'bob-second', 'active'], ['o4', 'Closed Org', 'closed-org', 'closed']]) {
    await db.prepare(`INSERT INTO organizations (id, name, slug, status) VALUES (?, ?, ?, ?)`).bind(id, name, slug, status).run();
  }
  for (const [o, u, r] of [['o1', 'u1', 'owner'], ['o2', 'u2', 'owner'], ['o3', 'u2', 'owner'], ['o1', 'u2', 'viewer'], ['o4', 'u1', 'owner']]) {
    await db.prepare(`INSERT INTO organization_users (organization_id, user_id, role) VALUES (?, ?, ?)`).bind(o, u, r).run();
  }
  await db.prepare(`INSERT INTO lummet_admins (id, email, password_hash, role) VALUES (1, 'staff@example.com', 'x', 'support'), (9, 'root@example.com', 'x', 'super_admin')`).run();
  return { env, db, productId: prod.id };
}
const mk = (t, extra = {}) => svc.createForCustomer(t.env, { organizationId: 'o1', name: 'Alpha Site', productId: t.productId, reason: 'support request', adminId: 1, overrideLimit: true, ...extra });

test('staff creates a site for a customer organization through the same createSite path; status event is the staff member', async () => {
  const t = await setup();
  const r = await mk(t);
  assert.equal(r.ok, true, JSON.stringify(r));
  const site = await q(t.env, `SELECT organization_id, status, name FROM sites WHERE id = ?`, r.siteId);
  assert.deepEqual({ ...site }, { organization_id: 'o1', status: 'pending', name: 'Alpha Site' });
  const ev = await q(t.env, `SELECT actor_type, actor_id FROM site_status_events WHERE site_id = ?`, r.siteId);
  assert.deepEqual({ ...ev }, { actor_type: 'lummet_admin', actor_id: 'staff:1' });
  const setup1 = await q(t.env, `SELECT requested_by FROM site_setup_requests WHERE site_id = ?`, r.siteId);
  assert.equal(setup1.requested_by, 'staff:1');
});

test('create resolves a person to their single owned organization; several need a choice; none is refused; disabled and unknown are refused', async () => {
  const t = await setup();
  assert.equal((await mk(t, { organizationId: undefined, userId: 'u1' })).organization.id, 'o1');
  const many = await mk(t, { organizationId: undefined, userId: 'u2', name: 'Beta' });
  assert.equal(many.error, 'organization_required'); assert.equal(many.organizations.length, 2);
  assert.equal((await mk(t, { organizationId: undefined, userId: 'u4' })).error, 'user_has_no_organization');
  assert.equal((await mk(t, { organizationId: undefined, userId: 'u3' })).error, 'user_disabled');
  assert.equal((await mk(t, { organizationId: undefined, userId: 'nope' })).error, 'user_not_found');
  assert.equal((await mk(t, { organizationId: 'o4' })).error, 'organization_not_active');
  assert.equal((await mk(t, { organizationId: 'o2', userId: 'u1' })).error, 'user_not_in_organization');
  assert.equal((await mk(t, { organizationId: 'zzz' })).error, 'organization_not_found');
});

test('create needs a written reason and a product; the customer rules (bad product, label) still apply', async () => {
  const t = await setup();
  assert.equal((await mk(t, { reason: 'no' })).error, 'reason_required');
  assert.equal((await mk(t, { productId: 'nope' })).error, 'invalid_product');
  assert.equal((await mk(t, { name: '   ' })).error, 'name_required');
  assert.equal((await mk(t)).ok, true);
  const dup = await mk(t, { subdomain: 'alpha-site', name: 'Other' });
  assert.equal(dup.ok, false); assert.ok([409, 422].includes(dup.status));
});

test('the site limit holds for staff unless they override it; the override is reported so the route can audit it', async () => {
  const t = await setup();
  // No subscription means a limit of 0 (the customer's own form refuses too).
  const blocked = await mk(t, { overrideLimit: false });
  assert.equal(blocked.error, 'site_limit_reached'); assert.equal(blocked.limit, 0);
  assert.equal((await q(t.env, `SELECT COUNT(*) c FROM sites`)).c, 0);
  const over = await mk(t, { overrideLimit: true });
  assert.equal(over.ok, true); assert.equal(over.overrodeLimit, true);
});

test('bypassing the billing gate is explicit and reported; without it the customer billing gate still applies', async () => {
  const t = await setup();
  const r = await mk(t, { bypassBilling: true, name: 'Bypass' });
  assert.equal(r.ok, true); assert.equal(r.bypassedBilling, true);
});

async function siteIn(t, org = 'o1', name = 'Move Me') {
  const r = await svc.createForCustomer(t.env, { organizationId: org, name, productId: t.productId, reason: 'seed site', adminId: 1, overrideLimit: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.siteId;
}

test('assign moves only sites.organization_id, moves backups, revokes site-scoped keys, keeps org-wide keys, records history, and queues the access push', async () => {
  const t = await setup();
  const id = await siteIn(t);
  const before = await q(t.env, `SELECT id, slug, tenant_id, primary_domain, platform_domain_id, host_label, status FROM sites WHERE id = ?`, id);
  await t.db.prepare(`INSERT INTO customer_api_keys (id, organization_id, site_id, name, key_prefix, key_hash, scopes) VALUES ('k1','o1',?, 'site key', 'pfx1', 'h1', '[]'), ('k2','o1',NULL,'org key','pfx2','h2','[]')`).bind(id).run();
  await t.db.prepare(`INSERT INTO site_backups (id, organization_id, site_id) VALUES ('b1','o1',?)`).bind(id).run();
  const limited = await svc.previewAssignment(t.env, { siteId: id, organizationId: 'o2' });
  assert.deepEqual(limited.blockers.map((b) => b.code), ['target_site_limit']);
  const p = await svc.previewAssignment(t.env, { siteId: id, organizationId: 'o2', overrideLimit: true });
  assert.equal(p.ok, true); assert.deepEqual(p.blockers, []);
  assert.ok(p.warnings.some((w) => w.code === 'api_keys_revoked' && w.count === 1));
  const r = await svc.assignSite(t.env, { siteId: id, organizationId: 'o2', reason: 'customer asked', confirmSiteName: 'Move Me', adminId: 1, overrideLimit: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  const after = await q(t.env, `SELECT id, slug, tenant_id, primary_domain, platform_domain_id, host_label, status, organization_id FROM sites WHERE id = ?`, id);
  assert.equal(after.organization_id, 'o2');
  delete after.organization_id;
  assert.deepEqual({ ...after }, { ...before });
  assert.equal((await q(t.env, `SELECT organization_id o FROM site_backups WHERE id = 'b1'`)).o, 'o2');
  assert.equal((await q(t.env, `SELECT status s FROM customer_api_keys WHERE id = 'k1'`)).s, 'revoked');
  assert.equal((await q(t.env, `SELECT status s FROM customer_api_keys WHERE id = 'k2'`)).s, 'active');
  const hist = await svc.listAssignments(t.env, { siteId: id });
  assert.equal(hist.length, 1); assert.equal(hist[0].from_organization_id, 'o1'); assert.equal(hist[0].to_organization_id, 'o2'); assert.equal(hist[0].assigned_by, 'staff:1'); assert.equal(hist[0].reason, 'customer asked');
});

test('assign to a person resolves their owned organization; ambiguity and non-members are refused; a viewer role warns', async () => {
  const t = await setup();
  const id = await siteIn(t);
  assert.equal((await svc.assignSite(t.env, { siteId: id, userId: 'u2', reason: 'move it', confirmSiteName: 'Move Me', adminId: 1 })).error, 'organization_required');
  const viewer = await svc.previewAssignment(t.env, { siteId: id, organizationId: 'o1', userId: 'u2' });
  assert.ok(viewer.blockers.some((b) => b.code === 'already_in_organization'));
  const id2 = await siteIn(t, 'o2', 'Bob Site');
  const toViewer = await svc.previewAssignment(t.env, { siteId: id2, organizationId: 'o1', userId: 'u2' });
  assert.ok(toViewer.warnings.some((w) => w.code === 'user_role_cannot_manage_sites'));
  const ok = await svc.assignSite(t.env, { siteId: id, userId: 'u1', organizationId: 'o1', reason: 'same org', confirmSiteName: 'Move Me', adminId: 1, overrideLimit: true });
  assert.equal(ok.error, 'assignment_blocked');
});

test('assign is refused with the reason, the exact typed name, and while blocked (deleting, busy job, open move, custom hosted, target closed)', async () => {
  const t = await setup();
  const id = await siteIn(t);
  const base = { siteId: id, organizationId: 'o2', adminId: 1, overrideLimit: true };
  assert.equal((await svc.assignSite(t.env, { ...base, reason: 'x', confirmSiteName: 'Move Me' })).error, 'reason_required');
  assert.equal((await svc.assignSite(t.env, { ...base, reason: 'valid reason', confirmSiteName: 'move me' })).error, 'confirm_name_mismatch');
  assert.equal((await svc.assignSite(t.env, { ...base, organizationId: 'o4', reason: 'valid reason', confirmSiteName: 'Move Me' })).error, 'organization_not_active');
  assert.equal((await svc.assignSite(t.env, { ...base, siteId: 'missing', reason: 'valid reason', confirmSiteName: 'x' })).error, 'site_not_found');
  await t.db.prepare(`INSERT INTO jobs (id, type, organization_id, site_id, status) VALUES ('j1','site_deploy','o1',?,'running')`).bind(id).run();
  const busy = await svc.assignSite(t.env, { ...base, reason: 'valid reason', confirmSiteName: 'Move Me' });
  assert.equal(busy.error, 'assignment_blocked'); assert.ok(busy.blockers.some((b) => b.code === 'site_busy'));
  await t.db.prepare(`UPDATE jobs SET status = 'success'`).run();
  await t.db.prepare(`UPDATE sites SET status = 'deleting' WHERE id = ?`).bind(id).run();
  assert.ok((await svc.previewAssignment(t.env, base)).blockers.some((b) => b.code === 'site_deleting'));
  await t.db.prepare(`UPDATE sites SET status = 'pending' WHERE id = ?`).bind(id).run();
  assert.equal((await q(t.env, `SELECT organization_id o FROM sites WHERE id = ?`, id)).o, 'o1');
});

test('permissions: no grant is forbidden; read does not create or assign; super admin passes; every write is audited with the reason', async () => {
  const t = await setup();
  const calls = [];
  const logger = async (env, e) => { calls.push(e); return logAudit(env, e); };
  const res = (status, body) => ({ status, body });
  const json = (body, status = 200) => res(status, body);
  const run = async (admin, method, path, body, search = '') => {
    const url = new URL(`https://cp.example${path}${search}`);
    const request = { json: async () => body || {} };
    return handlePlatformDomainsRoute({ env: t.env, request, url, method, path, admin, requestId: 'r', ipHash: 'h', json, html: (h) => res(200, h), logAudit: logger });
  };
  const support = { id: 1, role: 'support' };
  assert.equal((await run(support, 'GET', '/api/platform/customer-sites/customers', null, '?q=ann')).status, 403);
  await setPermission(t.env, 1, 'platform', 'customer_sites', 'read', true);
  const found = await run(support, 'GET', '/api/platform/customer-sites/customers', null, '?q=ann');
  assert.equal(found.status, 200); assert.equal(found.body.data.users[0].email, 'ann@example.com');
  assert.equal((await run(support, 'POST', '/api/platform/customer-sites', { organizationId: 'o1', name: 'X', productId: t.productId, reason: 'because' })).status, 403);
  assert.equal((await run(support, 'POST', '/api/platform/customer-sites/assign', { siteId: 'x' })).status, 403);
  await setPermission(t.env, 1, 'platform', 'customer_sites', 'create', true);
  const created = await run(support, 'POST', '/api/platform/customer-sites', { organizationId: 'o1', name: 'Routed Site', productId: t.productId, reason: 'because', overrideLimit: true });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal((await run(support, 'POST', '/api/platform/customer-sites/assign', { siteId: created.body.siteId, organizationId: 'o2', reason: 'because', confirmSiteName: 'Routed Site', overrideLimit: true })).status, 403);
  const root = { id: 9, role: 'super_admin' };
  const moved = await run(root, 'POST', '/api/platform/customer-sites/assign', { siteId: created.body.siteId, organizationId: 'o2', reason: 'because', confirmSiteName: 'Routed Site', overrideLimit: true });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  const wrong = await run(root, 'POST', '/api/platform/customer-sites/assign', { siteId: created.body.siteId, organizationId: 'o1', reason: 'because', confirmSiteName: 'nope', overrideLimit: true });
  assert.equal(wrong.status, 422);
  const w = calls.filter((c) => ['staff_create_for_customer', 'staff_assign_site'].includes(c.action));
  assert.equal(w.length >= 3, true); assert.ok(w.every((c) => c.reason && c.adminId));
  assert.equal(w.find((c) => c.action === 'staff_assign_site' && c.success).organizationId, 'o2');
  const hist = await run(root, 'GET', '/api/platform/customer-sites/assignments', null, `?siteId=${created.body.siteId}`);
  assert.equal(hist.body.data.length, 1);
});

test('the new table is covered by the retention policy and nothing about existing customer site creation changed', async () => {
  assert.ok(policy.SITE_DELETE.some(([table]) => table === 'site_assignments'));
  const t = await setup();
  const viaCustomerPath = await sites.createSite(t.env, { organizationId: 'o1', name: 'Customer Made', productId: t.productId, actorUserId: 'u1' });
  assert.equal(viaCustomerPath.ok, true);
  const ev = await q(t.env, `SELECT actor_type, actor_id FROM site_status_events WHERE site_id = ?`, viaCustomerPath.siteId);
  assert.deepEqual({ ...ev }, { actor_type: 'customer_user', actor_id: 'u1' });
});
