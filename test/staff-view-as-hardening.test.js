// Hardening of staff "view as customer" (migration 0119): more blocked actions, staff attribution on customer-side audit rows,
// support rows kept out of the customer-facing feeds, support sessions labelled in the organization session list, and the
// organization prefill on the Customer sites page. Written for the owner to run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import { restrictedAction } from '../worker/staff-view-as.js';
import { logAudit } from '../worker/audit.js';
import { listOrganizationAuditLog } from '../worker/audit-log.js';
import * as orgAuditRepo from '../worker/repositories/org-audit-log.js';
import * as overviewRepo from '../worker/repositories/customer-overview.js';
import * as customerSessions from '../worker/customer-sessions.js';
import { renderStaffCustomerSitesPage } from '../worker/views/pages/staff-customer-sites.js';
import { handlePlatformDomainsRoute } from '../worker/platform-domains-routes.js';

const one = (env, sql, ...a) => env.LUMMET_DB.prepare(sql).bind(...a).first();
const root = { id: 9, role: 'super_admin', email: 'root@example.com' };

async function setup() {
  const db = createTestDb(); applyMigrations(db);
  const env = { LUMMET_DB: db, STAFF_VIEW_AS: 'on', CUSTOMER_SESSION_ADMIN: 'on' };
  await db.prepare(`INSERT INTO customer_users (id, email, password_hash, full_name, status) VALUES ('u1', 'ann@example.com', 'x', 'Ann', 'active')`).run();
  await db.prepare(`INSERT INTO organizations (id, name, slug, status) VALUES ('o1', 'Ann Org', 'ann-org', 'active')`).run();
  await db.prepare(`INSERT INTO organization_users (organization_id, user_id, role) VALUES ('o1', 'u1', 'owner')`).run();
  await db.prepare(`INSERT INTO lummet_admins (id, email, password_hash, role) VALUES (1, 'staff@example.com', 'x', 'support'), (9, 'root@example.com', 'x', 'super_admin')`).run();
  return { env, db };
}

test('more blocked actions: members, invitations, export, billing portal, webhooks and integrations; reading stays allowed', () => {
  const r = (m, p) => restrictedAction(m, p)?.code || null;
  assert.equal(r('POST', '/api/organizations/o1/invitations'), 'members');
  assert.equal(r('PUT', '/api/organizations/o1/members/u2/role'), 'members');
  assert.equal(r('DELETE', '/api/organizations/o1/members/u2'), 'members');
  assert.equal(r('GET', '/api/organizations/o1/members'), null);
  assert.equal(r('GET', '/api/organizations/o1/invitations'), null);
  assert.equal(r('GET', '/api/organizations/o1/export'), 'organization_export');
  assert.equal(r('POST', '/api/organizations/o1/billing/portal'), 'billing_portal');
  assert.equal(r('POST', '/api/organizations/o1/webhooks'), 'outbound');
  assert.equal(r('DELETE', '/api/organizations/o1/integrations/slack'), 'outbound');
  assert.equal(r('GET', '/api/organizations/o1/webhooks'), null);
  assert.equal(r('POST', '/api/organizations/o1/sites'), null);
  assert.equal(r('POST', '/api/organizations/o1/billing/change-plan'), null);
});

test('audit: a customer-side row written during a support session carries the staff member; nothing else changes', async () => {
  const { env } = await setup();
  const base = { actorType: 'customer_user', customerUserId: 'u1', organizationId: 'o1', resource: 'site', action: 'create', success: true, requestId: 'r1' };
  await logAudit({ ...env, SUPPORT_ACTOR: { adminId: 1, impersonationId: 'imp1' } }, base);
  await logAudit(env, { ...base, requestId: 'r2' });
  await logAudit({ ...env, SUPPORT_ACTOR: { adminId: 1, impersonationId: 'imp1' } }, { ...base, actorType: 'lummet_admin', adminId: 9, requestId: 'r3' });
  const a = await one(env, `SELECT admin_id, initiated_by, customer_user_id FROM lummet_audit_logs WHERE request_id = 'r1'`);
  assert.deepEqual({ ...a }, { admin_id: 1, initiated_by: 'support_session', customer_user_id: 'u1' });
  const b = await one(env, `SELECT admin_id, initiated_by FROM lummet_audit_logs WHERE request_id = 'r2'`);
  assert.deepEqual({ ...b }, { admin_id: null, initiated_by: 'dashboard' });
  const c = await one(env, `SELECT admin_id, initiated_by FROM lummet_audit_logs WHERE request_id = 'r3'`);
  assert.deepEqual({ ...c }, { admin_id: 9, initiated_by: 'dashboard' });
});

test('feeds: per-request support rows stay out of the customer-facing reads; start and end rows stay in', async () => {
  const { env } = await setup();
  const row = (action, extra = {}) => logAudit(env, { actorType: 'customer_user', customerUserId: 'u1', organizationId: 'o1', resource: 'site', action, success: true, ...extra });
  await row('create'); await row('view_as_start'); await row('view_as_request'); await row('view_as_request_blocked', { success: false }); await row('view_as_end');
  const listed = (await listOrganizationAuditLog(env, 'o1')).map((x) => x.action).sort();
  assert.deepEqual(listed, ['create', 'view_as_end', 'view_as_start']);
  const exported = (await orgAuditRepo.page(env, { organizationId: 'o1', limit: 50, beforeId: null })).map((x) => x.action).sort();
  assert.deepEqual(exported, ['create', 'view_as_end', 'view_as_start']);
  const recent = (await overviewRepo.recentOrgAudit(env, 'o1', 20)).map((x) => x.action).sort();
  assert.deepEqual(recent, ['create', 'view_as_end', 'view_as_start']);
});

test('organization sessions: a support session is labelled, an ordinary one keeps its exact shape', async () => {
  const { env } = await setup();
  const future = new Date(Date.now() + 3600_000).toISOString();
  await env.LUMMET_DB.prepare(`INSERT INTO customer_sessions (id, user_id, active_organization_id, expires_at) VALUES ('s-ordinary', 'u1', 'o1', ?)`).bind(future).run();
  await env.LUMMET_DB.prepare(`INSERT INTO customer_sessions (id, user_id, active_organization_id, expires_at, auth_method, impersonator_admin_id, impersonation_id, impersonation_reason) VALUES ('s-support', 'u1', 'o1', ?, 'staff_view_as', 1, 'imp1', 'ticket 5')`).bind(future).run();
  const r = await customerSessions.listSessions(env, { organizationId: 'o1', actorUserId: 'u1', limit: 10 });
  assert.equal(r.ok, true); assert.equal(r.data.length, 2);
  const support = r.data.filter((x) => x.support === true); const plain = r.data.filter((x) => !('support' in x));
  assert.equal(support.length, 1); assert.equal(plain.length, 1);
  assert.deepEqual(Object.keys(plain[0]).sort(), ['createdAt', 'current', 'email', 'expiresAt', 'fullName', 'handle', 'role', 'userId']);
});

test('page: an organization named in the link is carried into the script, escaped; an unknown id is ignored', async () => {
  const { env } = await setup();
  const withOrg = await renderStaffCustomerSitesPage(env, root, { canCreate: true, canAssign: true, canViewAs: true, tab: 'viewas', prefill: { organizationId: 'o1', label: '</script><b>x' } });
  assert.match(withOrg, /var CS_PREFILL = \{"organizationId":"o1","label":"\\u003c\/script>/);
  assert.equal(withOrg.includes('</script><b>x'), false);
  const none = await renderStaffCustomerSitesPage(env, root, { canCreate: true, canViewAs: true });
  assert.match(none, /var CS_PREFILL = null;/);
  const run = (search) => handlePlatformDomainsRoute({
    env, request: { json: async () => ({}) }, url: new URL(`https://cp.example/platform/customer-sites${search}`), method: 'GET', path: '/platform/customer-sites', admin: root,
    requestId: 'r', ipHash: 'h', json: (b, s = 200) => ({ status: s, body: b }), html: (h) => ({ status: 200, body: h })
  }, {});
  assert.match((await run('?tab=viewas&organizationId=o1')).body, /var CS_PREFILL = \{"organizationId":"o1","label":"Ann Org"\}/);
  assert.match((await run('?tab=viewas&organizationId=nope')).body, /var CS_PREFILL = null;/);
  assert.match((await run('?tab=viewas&organizationId=a%22b')).body, /var CS_PREFILL = null;/);
});

test('staff organization page links to the three actions with the organization id', () => {
  const src = readFileSync(new URL('../worker/views/pages/saas-admin.js', import.meta.url), 'utf8');
  for (const tab of ['create', 'assign', 'viewas']) assert.ok(src.includes(`/platform/customer-sites?tab=${tab}&amp;organizationId=`), tab);
});
