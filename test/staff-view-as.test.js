// Staff "view as customer" (migration 0119): the rules in worker/staff-view-as.js and the request gate in worker/staff-view-as-gate.js,
// exercised through the real Worker entry point against the migrated test database. Written to be run by the owner; nothing here
// needs the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import * as customerAuth from '../worker/customer-auth.js';
import * as va from '../worker/staff-view-as.js';
import { staffViewAsGate, CUSTOMER_PATH } from '../worker/staff-view-as-gate.js';
import { setPermission } from '../worker/rbac.js';
import { createTestDb, applyMigrations } from './support/d1-shim.js';

const ctx = { waitUntil(p) { Promise.resolve(p).catch(() => {}); } };
const PW = 'Correct-Horse-Battery-9';
const staff = { id: 1, role: 'support', email: 'staff@example.com' };
const root = { id: 9, role: 'super_admin', email: 'root@example.com' };
const one = (e, sql, ...a) => e.LUMMET_DB.prepare(sql).bind(...a).first();
const all = (e, sql, ...a) => e.LUMMET_DB.prepare(sql).bind(...a).all().then((r) => r.results);

function env(extra = {}) {
  const db = createTestDb(); applyMigrations(db);
  return { LUMMET_DB: db, CREDENTIAL_KEK: btoa('k'.repeat(32)), PORTAL_BASE_URL: 'https://cp.test', STAFF_VIEW_AS: 'on',
    EMAIL_FETCH: async () => new Response(JSON.stringify({ id: 'fake-email' }), { status: 200 }), ...extra };
}
let ipCounter = 0;
async function call(e, method, path, { body, cookie, headers = {} } = {}) {
  const h = new Headers({ 'CF-Connecting-IP': `203.0.113.${(++ipCounter % 250) + 1}`, ...headers });
  if (cookie) h.set('Cookie', cookie);
  if (body != null) h.set('Content-Type', 'application/json');
  const response = await worker.fetch(new Request('https://cp.test' + path, { method, headers: h, body: body == null ? undefined : JSON.stringify(body), redirect: 'manual' }), e, ctx);
  const text = await response.text(); let json = null; try { json = JSON.parse(text); } catch (_) { json = null; }
  return { status: response.status, json, text, headers: response.headers, setCookie: response.headers.get('Set-Cookie') || '' };
}
async function signup(e, email, org = 'Org ' + email) {
  const r = await call(e, 'POST', '/api/customer/signup', { body: { email, password: PW, organizationName: org } });
  assert.equal(r.status, 200, r.text);
  const userId = (await one(e, 'SELECT id FROM customer_users WHERE email = ?', email)).id;
  return { cookie: r.setCookie.split(';')[0], organizationId: r.json.organizationId, userId };
}
async function world(extra = {}) {
  const e = env(extra);
  await e.LUMMET_DB.prepare(`INSERT INTO lummet_admins (id, email, password_hash, role) VALUES (1, 'staff@example.com', 'x', 'support'), (9, 'root@example.com', 'x', 'super_admin')`).run();
  await setPermission(e, 1, 'platform', 'customer_access', 'create', true);
  await setPermission(e, 1, 'platform', 'customer_access', 'read', true);
  const ann = await signup(e, 'ann@example.test');
  return { e, ann };
}
const open = async (w, over = {}) => {
  const r = await va.startViewAs(w.e, { admin: staff, userId: w.ann.userId, organizationId: w.ann.organizationId, reason: 'ticket 4411 billing question', requestId: 'req-start', ...over });
  assert.equal(r.ok, true, JSON.stringify(r));
  return { ...r, cookieHeader: r.cookie.split(';')[0] };
};
const ORIGIN = { Origin: 'https://cp.test' };

// ---------- pure rules ----------

test('flag: unset or invalid is off; ttl is clamped to 5..240 and defaults to 60', () => {
  assert.equal(va.viewAsMode({}), 'off'); assert.equal(va.viewAsMode({ STAFF_VIEW_AS: 'bogus' }), 'off');
  assert.equal(va.viewAsMode({ STAFF_VIEW_AS: ' ON ' }), 'on'); assert.equal(va.viewAsMode({ STAFF_VIEW_AS: 'shadow' }), 'shadow');
  assert.equal(va.ttlMinutes({}), 60); assert.equal(va.ttlMinutes({ STAFF_VIEW_AS_TTL_MINUTES: '1' }), 5);
  assert.equal(va.ttlMinutes({ STAFF_VIEW_AS_TTL_MINUTES: '9999' }), 240); assert.equal(va.ttlMinutes({ STAFF_VIEW_AS_TTL_MINUTES: 'x' }), 60);
});

test('restricted actions: each sensitive route is named, ordinary customer work is not', () => {
  const r = (m, p) => va.restrictedAction(m, p)?.code || null;
  assert.equal(r('POST', '/api/customer/password/change'), 'credentials');
  assert.equal(r('POST', '/api/customer/email/change'), 'credentials');
  assert.equal(r('POST', '/api/customer/2fa/setup'), 'two_factor');
  assert.equal(r('GET', '/api/customer/2fa/status'), null);
  assert.equal(r('GET', '/app/security/2fa'), 'two_factor');
  assert.equal(r('POST', '/api/customer/webauthn/register/options'), 'passkeys');
  assert.equal(r('GET', '/api/customer/webauthn/credentials'), null);
  assert.equal(r('GET', '/api/customer/account/export'), 'account');
  assert.equal(r('POST', '/api/customer/account/delete'), 'account');
  assert.equal(r('POST', '/api/organizations/o1/transfer-ownership'), 'ownership');
  assert.equal(r('POST', '/api/organizations/o1/deactivate'), 'organization_lifecycle');
  assert.equal(r('POST', '/api/organizations/o1/request-deletion'), 'organization_lifecycle');
  assert.equal(r('PUT', '/api/organizations/o1/security-policy'), 'organization_security');
  assert.equal(r('PUT', '/api/organizations/o1/ip-allowlist'), 'organization_security');
  assert.equal(r('DELETE', '/api/organizations/o1/sso/connections/c1'), 'organization_security');
  assert.equal(r('POST', '/api/organizations/o1/api-keys'), 'api_keys');
  assert.equal(r('GET', '/api/organizations/o1/api-keys'), null);
  for (const [m, p] of [['GET', '/api/organizations'], ['POST', '/api/organizations/o1/sites'], ['GET', '/app/overview'], ['POST', '/api/sites/s1/setup'], ['GET', '/api/organizations/o1/members']]) assert.equal(r(m, p), null, `${m} ${p}`);
});

test('customer path matcher: customer routes only, never staff, public or tenant paths', () => {
  for (const p of ['/app', '/app/overview', '/api/customer/login', '/api/organizations', '/api/organizations/o1/sites', '/api/sites/s1', '/api/products', '/api/invitations/t/accept']) assert.ok(CUSTOMER_PATH.test(p), p);
  for (const p of ['/platform/customer-sites', '/api/platform/customer-access/start', '/api/auth/login', '/api/health', '/pricing', '/api/webhooks/stripe', '/application', '/api/customers']) assert.equal(CUSTOMER_PATH.test(p), false, p);
});

test('banner: escapes everything it shows, carries the exit form, and is inserted right after <body>', () => {
  const imp = { userName: '<b>Ann</b>', userEmail: 'a"@x.test', organizationName: "O'Brien & Co", adminEmail: 'staff@example.com', adminId: 1, reason: '<script>alert(1)</script>', expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(), sensitive: true };
  const b = va.renderBanner(imp);
  assert.doesNotMatch(b, /<script>|<b>Ann/); assert.match(b, /&lt;script&gt;/); assert.match(b, /action="\/app\/view-as\/exit"/); assert.match(b, /method="post"/);
  assert.match(b, /Sensitive actions are allowed/); assert.match(b, /Ends in about (9|10) min/);
  assert.equal(va.injectBanner('<html><body class="x"><p>hi</p></body></html>', '[B]'), '<html><body class="x">[B]<p>hi</p></body></html>');
  assert.equal(va.injectBanner('no body here', '[B]'), 'no body here');
});

// ---------- start ----------

test('off: nothing can be started and nothing is written', async () => {
  const w = await world({ STAFF_VIEW_AS: 'off' });
  const r = await va.startViewAs(w.e, { admin: staff, userId: w.ann.userId, organizationId: w.ann.organizationId, reason: 'a good reason' });
  assert.deepEqual({ ok: r.ok, error: r.error, status: r.status }, { ok: false, error: 'not_available', status: 404 });
  assert.equal((await one(w.e, 'SELECT COUNT(*) n FROM staff_view_as_sessions')).n, 0);
});

test('shadow: a dry run checks everything, audits, and mints no session', async () => {
  const w = await world({ STAFF_VIEW_AS: 'shadow' });
  const r = await va.startViewAs(w.e, { admin: staff, userId: w.ann.userId, organizationId: w.ann.organizationId, reason: 'dry run please', requestId: 'rq' });
  assert.equal(r.ok, true); assert.equal(r.shadow, true); assert.equal(r.cookie, undefined);
  assert.equal((await one(w.e, 'SELECT COUNT(*) n FROM customer_sessions WHERE impersonator_admin_id IS NOT NULL')).n, 0);
  assert.equal((await one(w.e, 'SELECT COUNT(*) n FROM staff_view_as_sessions')).n, 0);
  assert.equal((await one(w.e, `SELECT COUNT(*) n FROM lummet_audit_logs WHERE action = 'view_as_start_shadow' AND admin_id = 1 AND customer_user_id = ?`, w.ann.userId)).n, 1);
});

test('on: a start writes the session row, the history row and one audit row; the secret never reaches history or audit', async () => {
  const w = await world();
  const r = await open(w);
  assert.match(r.cookie, /^lummet_customer_session=[^;]+; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=3600$/);
  assert.equal(r.redirectTo, `/app/overview?org=${encodeURIComponent(w.ann.organizationId)}`);
  const sess = await one(w.e, 'SELECT * FROM customer_sessions WHERE impersonation_id = ?', r.impersonationId);
  assert.equal(sess.impersonator_admin_id, 1); assert.equal(sess.auth_method, 'staff_view_as'); assert.equal(sess.user_id, w.ann.userId); assert.equal(sess.impersonation_sensitive, 0);
  const minutes = (Date.parse(sess.expires_at) - Date.now()) / 60_000; assert.ok(minutes > 55 && minutes <= 60, `expires in ${minutes} min, not the customer's 30 days`);
  const hist = await one(w.e, 'SELECT * FROM staff_view_as_sessions WHERE id = ?', r.impersonationId);
  assert.equal(hist.admin_id, 1); assert.equal(hist.customer_user_id, w.ann.userId); assert.equal(hist.reason, 'ticket 4411 billing question'); assert.equal(hist.ended_at, null);
  const secret = sess.id;
  const dump = JSON.stringify([...(await all(w.e, 'SELECT * FROM staff_view_as_sessions')), ...(await all(w.e, 'SELECT * FROM lummet_audit_logs'))]);
  assert.equal(dump.includes(secret), false, 'the session id is never stored outside customer_sessions');
  const a = await one(w.e, `SELECT * FROM lummet_audit_logs WHERE action = 'view_as_start'`);
  assert.equal(a.admin_id, 1); assert.equal(a.customer_user_id, w.ann.userId); assert.equal(a.organization_id, w.ann.organizationId); assert.equal(a.resource_id, r.impersonationId);
});

test('start refusals: reason, unknown or disabled people, organization choice and membership; every attempt is audited', async () => {
  const w = await world();
  const bob = await signup(w.e, 'bob@example.test');
  await w.e.LUMMET_DB.prepare(`INSERT INTO organizations (id, name, slug, status) VALUES ('o9', 'Second', 'second', 'active')`).run();
  await w.e.LUMMET_DB.prepare(`INSERT INTO organization_users (organization_id, user_id, role) VALUES ('o9', ?, 'owner')`).bind(bob.userId).run();
  const start = (o) => va.startViewAs(w.e, { admin: staff, reason: 'valid reason here', ...o });
  assert.equal((await start({ userId: w.ann.userId, reason: 'no' })).error, 'reason_required');
  assert.equal((await start({ userId: w.ann.userId, reason: 'x'.repeat(501) })).error, 'reason_required');
  assert.equal((await start({})).error, 'target_required');
  assert.equal((await start({ userId: 'nope' })).error, 'user_not_found');
  assert.equal((await start({ organizationId: 'nope' })).error, 'organization_not_found');
  const many = await start({ userId: bob.userId }); assert.equal(many.error, 'organization_required'); assert.equal(many.organizations.length, 2);
  assert.equal((await start({ userId: w.ann.userId, organizationId: bob.organizationId })).error, 'user_not_in_organization');
  await w.e.LUMMET_DB.prepare(`UPDATE customer_users SET status = 'disabled' WHERE id = ?`).bind(bob.userId).run();
  assert.equal((await start({ userId: bob.userId, organizationId: 'o9' })).error, 'user_disabled');
  assert.equal((await va.startViewAs(w.e, { admin: null, userId: w.ann.userId, reason: 'valid reason here' })).error, 'forbidden');
  assert.equal((await one(w.e, 'SELECT COUNT(*) n FROM staff_view_as_sessions')).n, 0);
  assert.ok((await one(w.e, `SELECT COUNT(*) n FROM lummet_audit_logs WHERE action = 'view_as_start_refused'`)).n >= 8);
});

test('an organization alone opens as its owner', async () => {
  const w = await world();
  const r = await va.startViewAs(w.e, { admin: staff, organizationId: w.ann.organizationId, reason: 'open as owner' });
  assert.equal(r.ok, true); assert.equal(r.user.id, w.ann.userId);
});

test('asking for sensitive actions without the separate permission is refused, not downgraded; with it the session is marked', async () => {
  const w = await world();
  const denied = await va.startViewAs(w.e, { admin: staff, userId: w.ann.userId, organizationId: w.ann.organizationId, reason: 'need to reset 2fa', allowSensitive: true, canSensitive: false });
  assert.deepEqual({ ok: denied.ok, error: denied.error, status: denied.status }, { ok: false, error: 'sensitive_not_permitted', status: 403 });
  const ok = await va.startViewAs(w.e, { admin: staff, userId: w.ann.userId, organizationId: w.ann.organizationId, reason: 'need to reset 2fa', allowSensitive: true, canSensitive: true });
  assert.equal(ok.ok, true); assert.equal(ok.sensitiveAllowed, true);
  assert.equal((await one(w.e, 'SELECT impersonation_sensitive s FROM customer_sessions WHERE impersonation_id = ?', ok.impersonationId)).s, 1);
});

test('a staff member can hold at most 5 open sessions; ending one frees a place', async () => {
  const w = await world();
  const ids = []; for (let i = 0; i < 5; i += 1) ids.push((await open(w)).impersonationId);
  const sixth = await va.startViewAs(w.e, { admin: staff, userId: w.ann.userId, organizationId: w.ann.organizationId, reason: 'one too many' });
  assert.deepEqual({ error: sixth.error, status: sixth.status }, { error: 'too_many_open_sessions', status: 429 });
  await va.endSession(w.e, { impersonationId: ids[0], endedReason: 'staff_ended', actorAdminId: 1 });
  assert.equal((await va.startViewAs(w.e, { admin: staff, userId: w.ann.userId, organizationId: w.ann.organizationId, reason: 'fits again' })).ok, true);
});

// ---------- through the Worker ----------

test('a support session works across the customer dashboard with no per-route changes; the banner is on every page and nothing is cached', async () => {
  const w = await world(); const s = await open(w);
  const api = await call(w.e, 'GET', '/api/organizations', { cookie: s.cookieHeader });
  assert.equal(api.status, 200, api.text); assert.ok(api.json.data.some((o) => o.id === w.ann.organizationId));
  assert.equal(api.headers.get('Cache-Control'), 'no-store');
  const page = await call(w.e, 'GET', s.redirectTo, { cookie: s.cookieHeader });
  assert.equal(page.status, 200, page.text.slice(0, 200)); assert.match(page.text, /id="lummet-view-as-banner"/); assert.match(page.text, /ann@example\.test/);
  assert.match(page.text, /ticket 4411 billing question/); assert.equal(page.headers.get('Cache-Control'), 'no-store');
  const other = await call(w.e, 'GET', '/app/billing', { cookie: s.cookieHeader });
  assert.match(other.text, /id="lummet-view-as-banner"/);
});

test('an ordinary customer session is untouched: no banner, no support audit rows, normal caching rules', async () => {
  const w = await world();
  const r = await call(w.e, 'GET', '/app/overview', { cookie: w.ann.cookie });
  assert.equal(r.status, 200); assert.doesNotMatch(r.text, /lummet-view-as-banner/);
  assert.equal((await one(w.e, `SELECT COUNT(*) n FROM lummet_audit_logs WHERE action LIKE 'view_as_request%'`)).n, 0);
});

test('every request is audited with the staff id and the customer id, and blocked ones are marked and answered with a plain reason', async () => {
  const w = await world(); const s = await open(w);
  await call(w.e, 'GET', '/api/organizations', { cookie: s.cookieHeader });
  const blocked = await call(w.e, 'POST', '/api/customer/password/change', { cookie: s.cookieHeader, body: { newPassword: 'Something-New-1234' }, headers: ORIGIN });
  assert.equal(blocked.status, 403); assert.equal(blocked.json.error, 'support_session_restricted'); assert.equal(blocked.json.code, 'credentials'); assert.match(blocked.json.message, /cannot be changed in a support session/);
  const page = await call(w.e, 'GET', '/app/security/2fa', { cookie: s.cookieHeader });
  assert.equal(page.status, 403); assert.match(page.text, /Two-factor settings cannot be changed/); assert.match(page.headers.get('content-type'), /text\/html/);
  const rows = await all(w.e, `SELECT action, admin_id, customer_user_id, organization_id, endpoint, method, success, error_message, reason, request_id FROM lummet_audit_logs WHERE action LIKE 'view_as_request%' AND action NOT LIKE 'view_as_request_notice%' ORDER BY id`);
  assert.equal(rows.length, 3);
  for (const r of rows) { assert.equal(r.admin_id, 1); assert.equal(r.customer_user_id, w.ann.userId); assert.equal(r.organization_id, w.ann.organizationId); assert.equal(r.reason, 'ticket 4411 billing question'); assert.ok(r.request_id); }
  assert.deepEqual(rows.map((r) => [r.action, r.success, r.error_message]), [['view_as_request', 1, null], ['view_as_request_blocked', 0, 'credentials'], ['view_as_request_blocked', 0, 'two_factor']]);
  assert.equal(rows[0].endpoint, '/api/organizations'); assert.equal(rows[0].method, 'GET');
});

test('with sensitive actions started and permitted the same route is no longer blocked by the gate; losing that grant blocks it again', async () => {
  const w = await world();
  await setPermission(w.e, 1, 'platform', 'customer_access_sensitive', 'create', true);
  const s = await open(w, { allowSensitive: true, canSensitive: true });
  const open1 = await call(w.e, 'POST', '/api/customer/password/change', { cookie: s.cookieHeader, body: {}, headers: ORIGIN });
  assert.notEqual(open1.json?.error, 'support_session_restricted');
  await setPermission(w.e, 1, 'platform', 'customer_access_sensitive', 'create', false);
  const again = await call(w.e, 'POST', '/api/customer/password/change', { cookie: s.cookieHeader, body: {}, headers: ORIGIN });
  assert.equal(again.json.error, 'support_session_restricted');
});

test('Exit: ends the session, clears the cookie, returns to the staff console, stamps the history, and the cookie is dead afterwards', async () => {
  const w = await world(); const s = await open(w);
  const exit = await call(w.e, 'POST', '/app/view-as/exit', { cookie: s.cookieHeader, headers: ORIGIN });
  assert.equal(exit.status, 303); assert.equal(exit.headers.get('Location'), '/platform/customer-sites?tab=viewas');
  assert.match(exit.setCookie, /^lummet_customer_session=; .*Max-Age=0/);
  assert.equal((await one(w.e, 'SELECT COUNT(*) n FROM customer_sessions WHERE impersonation_id = ?', s.impersonationId)).n, 0);
  const h = await one(w.e, 'SELECT ended_at, ended_reason FROM staff_view_as_sessions WHERE id = ?', s.impersonationId);
  assert.equal(h.ended_reason, 'exit'); assert.ok(h.ended_at);
  assert.equal((await call(w.e, 'GET', '/api/organizations', { cookie: s.cookieHeader })).status, 401);
  assert.equal((await one(w.e, `SELECT COUNT(*) n FROM lummet_audit_logs WHERE action = 'view_as_end'`)).n, 1);
  // A second tab pressing Exit again finishes quietly.
  const again = await call(w.e, 'POST', '/app/view-as/exit', { cookie: s.cookieHeader, headers: ORIGIN });
  assert.equal(again.status, 303);
});

test('Exit from another site is refused by the CSRF guard and ends nothing', async () => {
  const w = await world(); const s = await open(w);
  const r = await call(w.e, 'POST', '/app/view-as/exit', { cookie: s.cookieHeader, headers: { Origin: 'https://evil.test' } });
  assert.equal(r.status, 403);
  assert.equal((await one(w.e, 'SELECT COUNT(*) n FROM customer_sessions WHERE impersonation_id = ?', s.impersonationId)).n, 1);
});

test('Logging out inside a support session is the same as Exit', async () => {
  const w = await world(); const s = await open(w);
  const r = await call(w.e, 'POST', '/api/customer/logout', { cookie: s.cookieHeader, headers: ORIGIN });
  assert.equal(r.status, 200); assert.match(r.setCookie, /Max-Age=0/);
  assert.equal((await one(w.e, 'SELECT ended_reason r FROM staff_view_as_sessions WHERE id = ?', s.impersonationId)).r, 'exit');
});

test('removing the staff permission ends the session on the very next request', async () => {
  const w = await world(); const s = await open(w);
  assert.equal((await call(w.e, 'GET', '/api/organizations', { cookie: s.cookieHeader })).status, 200);
  await setPermission(w.e, 1, 'platform', 'customer_access', 'create', false);
  const r = await call(w.e, 'GET', '/api/organizations', { cookie: s.cookieHeader });
  assert.equal(r.status, 401); assert.equal(r.json.error, 'support_session_ended'); assert.equal(r.json.reason, 'permission_removed');
  assert.match(r.setCookie, /Max-Age=0/);
  assert.equal((await one(w.e, 'SELECT ended_reason r FROM staff_view_as_sessions WHERE id = ?', s.impersonationId)).r, 'permission_removed');
  // The session row is gone, so a later request with the stale cookie is simply signed out (the login redirect), not a second "ended" page.
  const page = await call(w.e, 'GET', '/app/overview', { cookie: s.cookieHeader });
  assert.equal(page.status, 302);
});

test('a disabled staff account, a disabled customer and the hard expiry each end the session', async () => {
  let w = await world(); let s = await open(w);
  await w.e.LUMMET_DB.prepare(`UPDATE lummet_admins SET status = 'disabled' WHERE id = 1`).run();
  assert.equal((await call(w.e, 'GET', '/api/organizations', { cookie: s.cookieHeader })).json.reason, 'admin_disabled');

  w = await world(); s = await open(w);
  await w.e.LUMMET_DB.prepare(`UPDATE customer_users SET status = 'disabled' WHERE id = ?`).bind(w.ann.userId).run();
  const r = await call(w.e, 'GET', '/api/organizations', { cookie: s.cookieHeader });
  assert.ok(r.status === 401); assert.ok(['user_disabled'].includes(r.json?.reason) || r.json?.error === 'unauthorized');

  w = await world(); s = await open(w);
  const late = await va.resolveForRequest(w.e, { sessionId: s.cookieHeader.split('=')[1], method: 'GET', path: '/api/organizations', nowMs: Date.now() + 61 * 60_000 });
  assert.deepEqual({ kind: late.kind, reason: late.reason }, { kind: 'ended', reason: 'expired' });
  assert.equal((await one(w.e, 'SELECT ended_reason r FROM staff_view_as_sessions WHERE id = ?', s.impersonationId)).r, 'expired');
});

test('kill switch: with the flag off a support session is dead on its next request, even though it was valid a moment ago', async () => {
  const w = await world(); const s = await open(w);
  assert.equal((await call(w.e, 'GET', '/api/organizations', { cookie: s.cookieHeader })).status, 200);
  const off = { ...w.e, STAFF_VIEW_AS: 'off' };
  assert.equal((await call(off, 'GET', '/api/organizations', { cookie: s.cookieHeader })).status, 401);
  assert.equal((await one(w.e, 'SELECT COUNT(*) n FROM customer_sessions WHERE impersonation_id = ?', s.impersonationId)).n, 0);
  assert.equal((await one(w.e, 'SELECT ended_reason r FROM staff_view_as_sessions WHERE id = ?', s.impersonationId)).r, 'flag_off');
  // And with the flag off the gate itself does no work at all.
  const r = await staffViewAsGate(new Request('https://cp.test/app/overview', { headers: { Cookie: s.cookieHeader } }), off, { path: '/app/overview', method: 'GET' });
  assert.deepEqual(r, {});
});

test('the customer changing their password ends the support session too, and the list says revoked', async () => {
  const w = await world(); const s = await open(w);
  await w.e.LUMMET_DB.prepare('DELETE FROM customer_sessions WHERE user_id = ?').bind(w.ann.userId).run();
  const list = await va.listSessions(w.e, { admin: staff });
  assert.equal(list.data[0].state, 'revoked');
  // A revoked session does not count against the limit of 5.
  for (let i = 0; i < 5; i += 1) await open(w);
});

test('history survives the end of the session and lists state, reason and who', async () => {
  const w = await world(); const a = await open(w); const b = await open(w, { reason: 'second look at invoices' });
  await va.endSession(w.e, { impersonationId: a.impersonationId, endedReason: 'staff_ended', actorAdminId: 9 });
  const mine = await va.listSessions(w.e, { admin: staff });
  assert.equal(mine.data.length, 2);
  const byId = Object.fromEntries(mine.data.map((r) => [r.id, r]));
  assert.equal(byId[a.impersonationId].state, 'ended'); assert.equal(byId[a.impersonationId].endedReason, 'staff_ended');
  assert.equal(byId[b.impersonationId].state, 'active'); assert.equal(byId[b.impersonationId].reason, 'second look at invoices');
  assert.equal(byId[b.impersonationId].staff, 'staff@example.com'); assert.match(byId[b.impersonationId].customer, /ann@example\.test/);
  const audit = await one(w.e, `SELECT reason FROM lummet_audit_logs WHERE action = 'view_as_end'`);
  assert.match(audit.reason, /staff_ended by staff:9/);
  // Others see only their own unless allowed to see all.
  await va.startViewAs(w.e, { admin: root, userId: w.ann.userId, organizationId: w.ann.organizationId, reason: 'root looking' });
  assert.equal((await va.listSessions(w.e, { admin: staff })).data.every((r) => r.staffId === 1), true);
  assert.equal((await va.listSessions(w.e, { admin: root, seeAll: true })).data.length, 3);
});

test('endSession is idempotent and refuses bad input; sweepExpired closes and deletes only expired support sessions', async () => {
  const w = await world(); const s = await open(w);
  assert.equal((await va.endSession(w.e, { impersonationId: 'bad id!' })).error, 'invalid_id');
  assert.equal((await va.endSession(w.e, { impersonationId: s.impersonationId, endedReason: 'nonsense' })).error, 'invalid_reason');
  assert.equal((await va.endSession(w.e, { impersonationId: 'missing' })).error, 'session_not_found');
  const first = await va.endSession(w.e, { impersonationId: s.impersonationId, endedReason: 'exit' }); assert.equal(first.ended, true);
  const second = await va.endSession(w.e, { impersonationId: s.impersonationId, endedReason: 'staff_ended' }); assert.equal(second.ended, false);
  assert.equal((await one(w.e, 'SELECT ended_reason r FROM staff_view_as_sessions WHERE id = ?', s.impersonationId)).r, 'exit', 'the first reason is kept');

  const live = await open(w); const stale = await open(w);
  await w.e.LUMMET_DB.prepare(`UPDATE customer_sessions SET expires_at = ? WHERE impersonation_id = ?`).bind(new Date(Date.now() - 1000).toISOString(), stale.impersonationId).run();
  await w.e.LUMMET_DB.prepare(`UPDATE staff_view_as_sessions SET expires_at = ? WHERE id = ?`).bind(new Date(Date.now() - 1000).toISOString(), stale.impersonationId).run();
  const swept = await va.sweepExpired(w.e);
  assert.equal(swept.closed, 1); assert.equal(swept.deleted, 1);
  assert.equal((await one(w.e, 'SELECT COUNT(*) n FROM customer_sessions WHERE impersonation_id = ?', live.impersonationId)).n, 1);
  assert.equal((await one(w.e, 'SELECT ended_reason r FROM staff_view_as_sessions WHERE id = ?', stale.impersonationId)).r, 'expired');
});

test('the customer-side session list is not widened: ordinary sessions keep NULL in all four new columns', async () => {
  const w = await world();
  const row = await one(w.e, `SELECT impersonator_admin_id a, impersonation_id b, impersonation_reason c, impersonation_sensitive d FROM customer_sessions WHERE user_id = ?`, w.ann.userId);
  assert.deepEqual({ ...row }, { a: null, b: null, c: null, d: null });
  const made = await customerAuth.createSession(w.e, w.ann.userId, w.ann.organizationId);
  const r2 = await one(w.e, `SELECT impersonator_admin_id a FROM customer_sessions WHERE id = ?`, made.sessionId);
  assert.equal(r2.a, null);
});
