// Telling the customer when a staff support session opens (STAFF_VIEW_AS_NOTIFY): the decision, the message, delivery, audit, the
// per-session switch-off with a reason, and the staff-managed setting. Written for the owner to run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import { mountPage } from './support/mini-dom.js';
import * as va from '../worker/staff-view-as.js';
import * as notice from '../worker/staff-view-as-notice.js';
import * as ps from '../worker/platform-settings.js';
import { flushOutbox, emailHash } from '../worker/email.js';
import { listOrganizationAuditLog } from '../worker/audit-log.js';
import { configIssues } from '../worker/config-check.js';
import { setPermission } from '../worker/rbac.js';
import { handlePlatformDomainsRoute } from '../worker/platform-domains-routes.js';
import { renderStaffCustomerSitesPage } from '../worker/views/pages/staff-customer-sites.js';
import { logAudit } from '../worker/audit.js';

const q = (env, sql, ...a) => env.LUMMET_DB.prepare(sql).bind(...a).first();
const all = (env, sql, ...a) => env.LUMMET_DB.prepare(sql).bind(...a).all().then((r) => r.results);
const staff = { id: 1, role: 'support', email: 'staff@example.com' };
const root = { id: 9, role: 'super_admin', email: 'root@example.com' };
const REASON = 'ticket 4411 billing question';

async function setup(extra = {}) {
  const db = createTestDb(); applyMigrations(db);
  const env = { LUMMET_DB: db, STAFF_VIEW_AS: 'on', CREDENTIAL_KEK: btoa('k'.repeat(32)), PORTAL_BASE_URL: 'https://cp.test', EMAIL_PROVIDER: 'resend', RESEND_API_KEY: 'rk', EMAIL_FROM: 'Lummet <no-reply@cp.test>', ...extra };
  for (const [id, e] of [['u1', 'ann@example.com'], ['u2', 'bob@example.com'], ['u3', 'member@example.com']]) await db.prepare(`INSERT INTO customer_users (id, email, password_hash, full_name, status, email_verified_at) VALUES (?, ?, 'x', ?, 'active', CURRENT_TIMESTAMP)`).bind(id, e, id).run();
  await db.prepare(`INSERT INTO organizations (id, name, slug, status) VALUES ('o1', 'Ann <Org>', 'ann-org', 'active')`).run();
  await db.prepare(`INSERT INTO organization_users (organization_id, user_id, role) VALUES ('o1', 'u1', 'owner'), ('o1', 'u2', 'owner'), ('o1', 'u3', 'member')`).run();
  await db.prepare(`INSERT INTO lummet_admins (id, email, password_hash, role) VALUES (1, 'staff@example.com', 'x', 'support'), (9, 'root@example.com', 'x', 'super_admin')`).run();
  return { env, db };
}
const start = (t, over = {}) => va.startViewAs(t.env, { admin: staff, userId: 'u1', organizationId: 'o1', reason: REASON, requestId: 'r1', ...over });
async function sent(t) {
  const out = [];
  await flushOutbox(t.env, { limit: 50, fetchImpl: async (url, opts) => { out.push(JSON.parse(opts.body)); return { ok: true, status: 200, json: async () => ({ id: 'm' }) }; } });
  return out;
}
const noticeRows = (t) => all(t.env, `SELECT action, success, reason, admin_id, customer_user_id, organization_id, resource_id FROM lummet_audit_logs WHERE action LIKE 'view_as_request_notice%' ORDER BY id`);

// ---------- the decision ----------
test('policy: unset or invalid means on (a mistake can only tell the customer more), always and off are honoured', () => {
  assert.equal(notice.noticePolicy({}), 'on'); assert.equal(notice.noticePolicy({ STAFF_VIEW_AS_NOTIFY: 'bogus' }), 'on'); assert.equal(notice.noticePolicy({ STAFF_VIEW_AS_NOTIFY: '' }), 'on');
  assert.equal(notice.noticePolicy({ STAFF_VIEW_AS_NOTIFY: ' ALWAYS ' }), 'always'); assert.equal(notice.noticePolicy({ STAFF_VIEW_AS_NOTIFY: 'off' }), 'off');
});

test('decision matrix: only policy on, with permission and a written reason, can switch the email off for one session', () => {
  const d = (o) => notice.decideNotice(o);
  assert.deepEqual({ ...d({ policy: 'on' }) }, { ok: true, send: true, silenced: false });
  assert.deepEqual({ ...d({ policy: 'always' }) }, { ok: true, send: true, silenced: false });
  assert.equal(d({ policy: 'off' }).send, false);
  assert.equal(d({ policy: 'off', notifyCustomer: false }).ok, true, 'nothing to switch off when it is off: no reason needed');
  assert.equal(d({ policy: 'always', notifyCustomer: false, canSilence: true, silenceReason: 'long enough reason' }).error, 'notice_required');
  assert.equal(d({ policy: 'on', notifyCustomer: false, canSilence: false, silenceReason: 'long enough reason' }).error, 'silence_not_permitted');
  assert.equal(d({ policy: 'on', notifyCustomer: false, canSilence: true, silenceReason: 'no' }).error, 'silence_reason_required');
  assert.equal(d({ policy: 'on', notifyCustomer: false, canSilence: true, silenceReason: 'x'.repeat(301) }).error, 'silence_reason_required');
  const ok = d({ policy: 'on', notifyCustomer: false, canSilence: true, silenceReason: '  customer   asked us not to  ' });
  assert.equal(ok.ok, true); assert.equal(ok.silenced, true); assert.equal(ok.send, false); assert.equal(ok.silenceReason, 'customer asked us not to');
});

// ---------- the message ----------
test('message: says who, when, until when, why and what is blocked; no staff name or address; everything is escaped', () => {
  const m = notice.renderNotice({ brand: 'Lummet', orgName: 'Ann <Org>', reason: '<script>x</script> ticket 9', startedAt: '2026-12-05T10:00:00Z', expiresAt: '2026-12-05T11:00:00Z', minutes: 60, sensitive: false, restrictions: va.RESTRICTED_RULES.map((r) => r.text), dashboardUrl: 'https://cp.test/app/overview' });
  assert.match(m.subject, /Lummet support opened your account/);
  assert.match(m.text, /2026-12-05 10:00 UTC/); assert.match(m.text, /2026-12-05 11:00 UTC/); assert.match(m.text, /at most 60 minutes/);
  assert.match(m.text, /Reason given: <script>x<\/script> ticket 9/); assert.match(m.text, /cannot:/); assert.match(m.text, /https:\/\/cp\.test\/app\/overview/);
  assert.doesNotMatch(m.html, /<script>/); assert.match(m.html, /&lt;script&gt;/); assert.match(m.html, /Ann &lt;Org&gt;/);
  assert.doesNotMatch(m.text + m.html, /staff@|@example/);
  const s = notice.renderNotice({ brand: 'Lummet', orgName: null, reason: 'r r r r', startedAt: '2026-12-05T10:00:00Z', expiresAt: '2026-12-05T11:00:00Z', minutes: 60, sensitive: true, restrictions: [] });
  assert.match(s.text, /approved to include security-sensitive actions/); assert.doesNotMatch(s.text, /cannot:/);
});

// ---------- delivery and audit ----------
test('default (on): owners and the viewed user are emailed once each, the session opens, and one staff-only audit row records it', async () => {
  const t = await setup();
  const r = await start(t, { userId: 'u3' });                           // staff open a plain member
  assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.notice.status, 'queued'); assert.equal(r.notice.recipients, 3);
  const mails = await sent(t);
  assert.deepEqual(mails.map((m) => m.to[0]).sort(), ['ann@example.com', 'bob@example.com', 'member@example.com']);
  for (const m of mails) { assert.match(m.subject, /support opened your account/); assert.match(m.text, /ticket 4411 billing question/); assert.doesNotMatch(m.text + m.html, /staff@example\.com/); }
  assert.equal(mails.length, 3, 'each address once');
  const rows = await noticeRows(t);
  assert.equal(rows.length, 1); assert.equal(rows[0].action, 'view_as_request_notice_queued'); assert.equal(rows[0].success, 1);
  assert.equal(rows[0].admin_id, 1); assert.equal(rows[0].organization_id, 'o1'); assert.equal(rows[0].resource_id, r.impersonationId); assert.match(rows[0].reason, /3 recipients/);
  assert.equal((await q(t.env, `SELECT COUNT(*) n FROM staff_view_as_sessions`)).n, 1);
  const again = await flushOutbox(t.env, { limit: 50, fetchImpl: async () => { throw new Error('nothing left to send'); } });
  assert.ok(again);
});

test('the viewed user who is also an owner is not emailed twice', async () => {
  const t = await setup(); const r = await start(t);
  assert.equal(r.notice.recipients, 2);
  assert.equal((await sent(t)).length, 2);
});

test('unverified and suppressed addresses are never emailed; with nobody left the session still opens and says so', async () => {
  const t = await setup();
  await t.db.prepare(`UPDATE customer_users SET email_verified_at = NULL WHERE id = 'u2'`).run();
  await t.db.prepare(`INSERT INTO email_suppressions (email_hash, reason) VALUES (?, 'bounce')`).bind(await emailHash('ann@example.com')).run();
  const r = await start(t);
  assert.equal(r.ok, true); assert.equal(r.notice.status, 'no_recipient');
  assert.equal((await sent(t)).length, 0);
  assert.equal((await noticeRows(t))[0].action, 'view_as_request_notice_skipped');
});

test('a broken email queue never stops the session: it opens, the result says failed and the audit row records it', async () => {
  const t = await setup(); await t.db.prepare('DROP TABLE email_outbox').run();
  const errors = []; const orig = console.error; console.error = (...a) => errors.push(a.join(' '));
  let r; try { r = await start(t); } finally { console.error = orig; }
  assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.notice.status, 'failed'); assert.ok(r.cookie);
  assert.equal((await noticeRows(t))[0].action, 'view_as_request_notice_failed');
  assert.ok(errors.some((e) => /staff_view_as_notice_failed/.test(e)));
});

test('email provider not configured: the notice is queued and the result says it cannot be delivered yet', async () => {
  const t = await setup({ EMAIL_PROVIDER: undefined, RESEND_API_KEY: undefined, EMAIL_FROM: undefined });
  const r = await start(t);
  assert.equal(r.notice.status, 'queued'); assert.equal(r.notice.emailConfigured, false);
  assert.equal((await q(t.env, `SELECT COUNT(*) n FROM email_outbox WHERE template = 'staff_view_as_notice'`)).n, 2);
});

test('dry run (shadow) opens nothing and sends nothing', async () => {
  const t = await setup({ STAFF_VIEW_AS: 'shadow' });
  const r = await start(t);
  assert.equal(r.shadow, true); assert.equal(r.notice.status, 'dry_run');
  assert.equal((await q(t.env, `SELECT COUNT(*) n FROM email_outbox`)).n, 0); assert.equal((await noticeRows(t)).length, 0);
});

// ---------- switching it off ----------
test('switch off for one session: allowed with permission and a reason; nobody is emailed; the reason and the choice are audited', async () => {
  const t = await setup();
  const r = await start(t, { notifyCustomer: false, canSilence: true, silenceReason: 'customer asked for a quiet check of their invoice' });
  assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.notice.status, 'silenced');
  assert.equal((await q(t.env, `SELECT COUNT(*) n FROM email_outbox`)).n, 0);
  const row = (await noticeRows(t))[0];
  assert.equal(row.action, 'view_as_request_notice_silenced'); assert.equal(row.admin_id, 1); assert.equal(row.reason, 'customer asked for a quiet check of their invoice');
});

test('refused switch-off opens nothing and is audited: no permission, no reason, policy always', async () => {
  const t = await setup(); const sessions = () => q(t.env, `SELECT COUNT(*) n FROM staff_view_as_sessions`).then((r) => r.n);
  const noPerm = await start(t, { notifyCustomer: false, canSilence: false, silenceReason: 'long enough reason' });
  assert.equal(noPerm.ok, false); assert.equal(noPerm.error, 'silence_not_permitted'); assert.equal(noPerm.status, 403);
  const noWhy = await start(t, { notifyCustomer: false, canSilence: true, silenceReason: 'no' });
  assert.equal(noWhy.error, 'silence_reason_required'); assert.equal(noWhy.status, 422);
  const t2 = await setup({ STAFF_VIEW_AS_NOTIFY: 'always' });
  const always = await start(t2, { notifyCustomer: false, canSilence: true, silenceReason: 'long enough reason' });
  assert.equal(always.error, 'notice_required');
  assert.equal(await sessions(), 0); assert.equal((await q(t2.env, `SELECT COUNT(*) n FROM staff_view_as_sessions`)).n, 0);
  assert.ok((await all(t.env, `SELECT error_message FROM lummet_audit_logs WHERE action = 'view_as_start_refused'`)).length >= 2);
});

test('policy off: nobody is emailed, a switch-off request is simply redundant, and the audit row says why', async () => {
  const t = await setup({ STAFF_VIEW_AS_NOTIFY: 'off' });
  const r = await start(t, { notifyCustomer: false, canSilence: false });
  assert.equal(r.ok, true); assert.equal(r.notice.status, 'off');
  assert.equal((await q(t.env, `SELECT COUNT(*) n FROM email_outbox`)).n, 0);
  assert.equal((await noticeRows(t))[0].action, 'view_as_request_notice_off');
});

test('the customer still sees the session in their activity log whatever the setting; the staff-only notice rows never appear there', async () => {
  const t = await setup();
  await start(t, { notifyCustomer: false, canSilence: true, silenceReason: 'customer asked for a quiet check' });
  const feed = await listOrganizationAuditLog(t.env, 'o1');
  assert.ok(feed.some((r) => r.action === 'view_as_start'), 'the start row stays visible to the customer');
  assert.equal(feed.some((r) => /notice/.test(r.action || '')), false, 'no notice or silence row reaches the customer');
});

// ---------- the staff-managed setting ----------
test('setting: manageable in the staff console, validated, defaulted to on, and a saved value takes effect without a deploy', async () => {
  const def = ps.getDef('STAFF_VIEW_AS_NOTIFY');
  assert.ok(def); assert.deepEqual(def.options, ['off', 'on', 'always']); assert.equal(def.default, 'on'); assert.equal(def.group, 'Security');
  assert.equal(ps.validateValue(def, 'always').ok, true); assert.equal(ps.validateValue(def, 'maybe').ok, false); assert.equal(ps.validateValue(def, '').ok, false);
  const t = await setup();
  assert.equal(notice.noticePolicy(await ps.withPlatformSettings(t.env, { fresh: true })), 'on');
  const saved = await ps.setSetting(t.env, { key: 'STAFF_VIEW_AS_NOTIFY', value: 'off', actorId: 9, reason: 'customers asked not to be emailed during audits' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(notice.noticePolicy(await ps.withPlatformSettings(t.env, { fresh: true })), 'off');
  await ps.clearSetting(t.env, { key: 'STAFF_VIEW_AS_NOTIFY', actorId: 9, reason: 'back to the default' });
  assert.equal(notice.noticePolicy(await ps.withPlatformSettings(t.env, { fresh: true })), 'on');
});

test('config check: a valid value passes and an invalid one is reported', () => {
  const bad = (e) => configIssues({ ENVIRONMENT: 'production', ...e }).map((i) => i.key).includes('STAFF_VIEW_AS_NOTIFY');
  assert.equal(bad({ STAFF_VIEW_AS_NOTIFY: 'always' }), false); assert.equal(bad({}), false); assert.equal(bad({ STAFF_VIEW_AS_NOTIFY: 'sometimes' }), true);
  assert.match(readFileSync(new URL('../wrangler.example.jsonc', import.meta.url), 'utf8'), /"STAFF_VIEW_AS_NOTIFY": "on"/);
  assert.match(readFileSync(new URL('../docs/CONFIGURATION.md', import.meta.url), 'utf8'), /`STAFF_VIEW_AS_NOTIFY`/);
});

// ---------- routes and screen ----------
function runner(t) {
  return (admin, method, path, body) => {
    const url = new URL(`https://cp.example${path}`);
    return handlePlatformDomainsRoute({ env: t.env, request: { json: async () => body || {} }, url, method, path, admin, requestId: 'r', ipHash: 'h',
      json: (b, s = 200, headers = {}) => ({ status: s, body: b, headers }), html: (h) => ({ status: 200, body: h, headers: {} }), logAudit }, {});
  };
}
const API = '/api/platform/customer-access';

test('routes: update access or super admin may switch it off; create-only staff may not; status tells the screen what to show', async () => {
  const t = await setup(); const run = runner(t);
  await setPermission(t.env, 1, 'platform', 'customer_access', 'create', true); await setPermission(t.env, 1, 'platform', 'customer_access', 'read', true);
  const st = await run(staff, 'GET', `${API}/status`);
  assert.equal(st.body.data.notice.policy, 'on'); assert.equal(st.body.data.notice.canSilence, false);
  const quiet = { userId: 'u1', organizationId: 'o1', reason: REASON, notifyCustomer: false, silenceReason: 'customer asked for a quiet check' };
  const denied = await run(staff, 'POST', `${API}/start`, quiet);
  assert.equal(denied.status, 403); assert.equal(denied.body.error, 'silence_not_permitted');
  await setPermission(t.env, 1, 'platform', 'customer_access', 'update', true);
  assert.equal((await run(staff, 'GET', `${API}/status`)).body.data.notice.canSilence, true);
  const ok = await run(staff, 'POST', `${API}/start`, quiet);
  assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.equal(ok.body.notice.status, 'silenced');
  const loud = await run(root, 'POST', `${API}/start`, { userId: 'u1', organizationId: 'o1', reason: REASON });
  assert.equal(loud.body.notice.status, 'queued'); assert.equal(loud.body.notice.recipients, 2);
  assert.equal((await run(root, 'GET', `${API}/status`)).body.data.notice.canSilence, true);
  const t2 = await setup({ STAFF_VIEW_AS_NOTIFY: 'always' });
  assert.equal((await runner(t2)(root, 'GET', `${API}/status`)).body.data.notice.canSilence, false, 'nothing to offer when it cannot be switched off');
});

async function screen(t, admin) {
  const run = runner(t);
  const fetchImpl = async (url, opts = {}) => { const u = new URL('https://cp.example' + url); const r = await run(admin, opts.method || 'GET', u.pathname, opts.body ? JSON.parse(opts.body) : undefined); return { json: async () => r.body }; };
  const html = await renderStaffCustomerSitesPage(t.env, admin, { canRead: true, canCreate: true, canAssign: true, canViewAs: true, tab: 'viewas' });
  return { html, ...(await mountPage(html, fetchImpl)) };
}

test('screen: the note follows the policy, the switch-off box needs a reason, and the result of the email is shown', async () => {
  const t = await setup(); const { html, el, fn, sleep } = await screen(t, root); await sleep(500);
  fn('csPick')('viewas', { organizationId: 'o1', userId: '', label: 'Ann Org' }); await sleep(200);
  assert.match(el('cs-va-notice-text').textContent, /customer is emailed when this session opens/); assert.match(el('cs-va-notice-text').textContent, /switch that off for this session if you write why/);
  el('cs-va-reason').value = REASON; fn('csVaGate')(); assert.equal(el('cs-va-btn').disabled, false);
  el('cs-va-silence').checked = true; fn('csVaGate')(); assert.equal(el('cs-va-btn').disabled, true, 'a reason for the silence is required');
  el('cs-va-silence-reason').value = 'customer asked for a quiet check'; fn('csVaGate')(); assert.equal(el('cs-va-btn').disabled, false);
  for (const code of ['notice_required', 'silence_not_permitted', 'silence_reason_required']) assert.ok(html.includes(`"${code}":`), code);
  for (const k of ['queued', 'queued_unconfigured', 'silenced', 'off', 'no_recipient', 'failed']) assert.ok(html.includes(`"${k}":`), k);

  const t2 = await setup({ STAFF_VIEW_AS_NOTIFY: 'always' }); const s2 = await screen(t2, root); await s2.sleep(500);
  s2.fn('csPick')('viewas', { organizationId: 'o1', userId: '', label: 'Ann Org' }); await s2.sleep(200);
  assert.match(s2.el('cs-va-notice-text').textContent, /always emailed/);
  const t3 = await setup({ STAFF_VIEW_AS_NOTIFY: 'off' }); const s3 = await screen(t3, root); await s3.sleep(500);
  s3.fn('csPick')('viewas', { organizationId: 'o1', userId: '', label: 'Ann Org' }); await s3.sleep(200);
  assert.match(s3.el('cs-va-notice-text').textContent, /not emailed/);
});

test('SQL stays in repositories', () => {
  assert.doesNotMatch(readFileSync(new URL('../worker/staff-view-as-notice.js', import.meta.url), 'utf8'), /\.prepare\(/);
});
