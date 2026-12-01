// test/adnet-foundation.test.js — Partner Ads phase 1: ADS_DB schema, partner sign-up and sign-in, staff approval, permissions, escaping.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../worker/index.js';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import { createAdsDb } from './support/ads-db.js';
import { seedFixtures, FIXTURE_PASSWORDS } from './support/fixtures.js';
import { authenticateAdmin } from '../worker/auth.js';
import { createAssets } from './support/public-env.js';
import { validateApplication, normalizeChannelUrl } from '../worker/adnet/validate.js';
import { setPermission } from '../worker/rbac.js';

const ORIGIN = 'https://lummet.test';
async function setup({ withAds = true } = {}) {
  const db = createTestDb(); applyMigrations(db); await seedFixtures(db);
  const ads = withAds ? createAdsDb() : null;
  const env = { LUMMET_DB: db, db, ASSETS: createAssets(), CONTACT_EMAIL: 'hello@example.test', CREDENTIAL_KEK: btoa('k'.repeat(32)), ...(ads ? { ADS_DB: ads } : {}) };
  const login = async (key) => (await authenticateAdmin(env, `${key}@example.com`, FIXTURE_PASSWORDS[key], 'ip-1')).sessionId;
  const sid = await login('superAdmin');
  const send = (method, path, { json, form, cookie, ip = '1.1.1.1', origin = ORIGIN } = {}) => worker.fetch(new Request(`${ORIGIN}${path}`, {
    method, redirect: 'manual',
    headers: { 'CF-Connecting-IP': ip, Origin: origin, ...(cookie ? { Cookie: cookie } : {}), ...(json ? { 'content-type': 'application/json' } : form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
    body: json ? JSON.stringify(json) : form ? new URLSearchParams(form).toString() : undefined
  }), env, { waitUntil() {} });
  const staff = (method, path, opts = {}) => send(method, path, { ...opts, cookie: `lummet_session=${opts.sid || sid}` });
  return { env, db, ads, send, staff, login, sid };
}
const application = (o = {}) => ({
  email: 'Ada@Example.com', password: 'a-long-passphrase', display_name: 'Ada Partner', business_name: 'Ada Media', country: 'us',
  strategy: 'Weekly newsletter and a YouTube channel about casino news.', traffic_sources: 'newsletter, youtube',
  accurate: 'on', terms: 'on', phone: '201 555 0123', contact_channel: 'email', contact_value: 'ada@example.com', channel_kind_0: 'youtube', channel_url_0: 'https://youtube.com/@ada', channel_size_0: '1200', ...o
});
const turnOn = async (t, { registration = true } = {}) => {
  assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'module_enabled', value: 'on' } })).status, 200);
  if (registration) assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'registration_open', value: 'on' } })).status, 200);
};
const cookieOf = (res) => (res.headers.get('set-cookie') || '').split(';')[0];
const applyAndFind = async (t, o) => { const r = await t.send('POST', '/partner-ads/register', { form: application(o) }); assert.equal(r.status, 200); return t.ads.prepare('SELECT * FROM adnet_partners ORDER BY created_at DESC, rowid DESC').first(); };

describe('ADS_DB schema', () => {
  test('history refuses edits and deletes', async () => {
    const ads = createAdsDb();
    await ads.prepare(`INSERT INTO adnet_audit (actor_type, action, entity_type, entity_id) VALUES ('system', 'x', 'partner', '1')`).run();
    await assert.rejects(() => ads.prepare(`UPDATE adnet_audit SET action = 'y'`).run(), /append-only/);
    await assert.rejects(() => ads.prepare(`DELETE FROM adnet_audit`).run(), /append-only/);
  });
  test('the migration is idempotent and uses only the adnet_ prefix', () => {
    const sql = readFileSync(new URL('../migrations-ads/0001_adnet_foundation.sql', import.meta.url), 'utf8');
    const names = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]);
    assert.ok(names.length >= 6 && names.every((n) => n.startsWith('adnet_')));
    const ads = createAdsDb(); ads._exec(sql);
  });
});

describe('validation', () => {
  test('accepts a good application and normalises it', () => {
    const r = validateApplication({ email: ' Ada@Example.com ', password: 'a-long-passphrase', display_name: 'Ada', country: 'us', phone: '201 555 0123', contact_channel: 'telegram', contact_value: '@ada_promotes', terms: 'on', strategy: 'x'.repeat(30), accurate: 'on', channels: [{ kind: 'website', url: 'ada.example.com/blog', audience_size: '10' }, { kind: '', url: '' }] });
    assert.equal(r.ok, true); assert.equal(r.value.email, 'ada@example.com'); assert.equal(r.value.country, 'US'); assert.equal(r.value.channels.length, 1); assert.equal(r.value.channels[0].url, 'https://ada.example.com/blog');
  });
  test('refuses bad input with stable codes', () => {
    const r = validateApplication({ email: 'nope', password: 'short', display_name: 'A', country: 'USA', strategy: 'short', channels: [] });
    assert.deepEqual(Object.keys(r.errors).sort(), ['accurate', 'channels', 'contact_channel', 'country', 'display_name', 'email', 'password', 'phone', 'strategy', 'terms']);
  });
  test('channel addresses must be https, without credentials or spaces', () => {
    for (const bad of ['http://a.example.com', 'https://user:pw@a.example.com', 'javascript:alert(1)', 'https://a b.example.com', 'https://localhost', 'ftp://a.example.com']) assert.equal(normalizeChannelUrl(bad), null, bad);
  });
});

describe('module is off by default', () => {
  test('partner pages do not exist until staff switch the module on', async () => {
    const t = await setup();
    for (const p of ['/partner-ads', '/partner-ads/login', '/partner-ads/register']) assert.notEqual((await t.send('GET', p)).status, 200, p);
    assert.equal((await t.send('POST', '/partner-ads/register', { form: application() })).status === 200, false);
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_partners').first()).n, 0);
  });
  test('without ADS_DB bound nothing is reachable and staff are told why', async () => {
    const t = await setup({ withAds: false });
    assert.notEqual((await t.send('GET', '/partner-ads/login')).status, 200);
    const r = await t.staff('GET', '/api/platform/ads/status');
    assert.equal(r.status, 409); assert.equal((await r.json()).error, 'ads_db_not_configured');
    assert.match(await (await t.staff('GET', '/platform/ads')).text(), /ADS_DB database is not bound/);
  });
  test('switching a setting on is audited with the old and new value', async () => {
    const t = await setup();
    await turnOn(t, { registration: false });
    const row = await t.ads.prepare(`SELECT * FROM adnet_audit WHERE action = 'setting.update'`).first();
    assert.equal(row.entity_id, 'module_enabled'); assert.equal(row.old_value, null); assert.equal(row.new_value, 'on'); assert.equal(row.actor_type, 'staff');
    const bad = await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'session_days', value: '999' } });
    assert.equal(bad.status, 422);
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'nope', value: 'on' } })).status, 422);
  });
});

describe('partner sign-up and sign-in', () => {
  test('registration can be closed while the module is on', async () => {
    const t = await setup(); await turnOn(t, { registration: false });
    assert.equal((await t.send('POST', '/partner-ads/register', { form: application() })).status, 403);
    assert.match(await (await t.send('GET', '/partner-ads/register')).text(), /closed/);
  });
  test('an application is stored pending, with hashed password, channels and history', async () => {
    const t = await setup(); await turnOn(t);
    const p = await applyAndFind(t);
    assert.equal(p.status, 'pending'); assert.equal(p.email, 'ada@example.com'); assert.equal(p.country, 'US');
    assert.ok(!p.password_hash.includes('a-long-passphrase') && p.password_hash.length > 40);
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_channels WHERE partner_id = ?').bind(p.id).first()).n, 1);
    const h = await t.ads.prepare(`SELECT * FROM adnet_audit WHERE entity_id = ?`).bind(p.id).first();
    assert.equal(h.action, 'partner.apply'); assert.equal(h.actor_type, 'partner');
  });
  test('a second application with the same email gets the same answer and changes nothing', async () => {
    const t = await setup(); await turnOn(t); await applyAndFind(t);
    const again = await t.send('POST', '/partner-ads/register', { form: application({ display_name: 'Someone Else', password: 'another-long-pass' }) });
    assert.equal(again.status, 200);
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_partners').first()).n, 1);
    assert.equal((await t.ads.prepare('SELECT display_name FROM adnet_partners').first()).display_name, 'Ada Partner');
  });
  test('a bad form is refused with messages and nothing is stored', async () => {
    const t = await setup(); await turnOn(t);
    const r = await t.send('POST', '/partner-ads/register', { form: application({ email: 'x', channel_url_0: 'http://insecure.example.com' }) });
    assert.equal(r.status, 422); const body = await r.text();
    assert.match(body, /valid email/); assert.match(body, /https address/);
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_partners').first()).n, 0);
  });
  test('sign-in works for a pending partner, sets a hardened cookie and shows the status; logout ends the session', async () => {
    const t = await setup(); await turnOn(t); await applyAndFind(t);
    const bad = await t.send('POST', '/partner-ads/login', { form: { email: 'ada@example.com', password: 'wrong-password-x' } });
    assert.equal(bad.status, 401);
    const unknown = await t.send('POST', '/partner-ads/login', { form: { email: 'nobody@example.com', password: 'wrong-password-x' } });
    assert.equal(unknown.status, 401); assert.equal(await (await t.send('POST', '/partner-ads/login', { form: { email: 'ada@example.com', password: 'wrong-password-x' } })).text().then((x) => x.includes('Wrong email or password')), true);
    const ok = await t.send('POST', '/partner-ads/login', { form: { email: 'Ada@Example.com', password: 'a-long-passphrase' } });
    assert.equal(ok.status, 302);
    const set = ok.headers.get('set-cookie'); assert.match(set, /HttpOnly/); assert.match(set, /Secure/); assert.match(set, /SameSite=Lax/);
    const cookie = cookieOf(ok);
    const stored = await t.ads.prepare('SELECT token_hash FROM adnet_sessions').first();
    assert.ok(!cookie.includes(stored.token_hash) && stored.token_hash.length === 64);
    const dash = await t.send('GET', '/partner-ads', { cookie });
    assert.equal(dash.status, 200); assert.match(await dash.text(), /waiting for review/);
    assert.equal((await t.send('POST', '/partner-ads/logout', { cookie })).status, 302);
    assert.equal((await t.send('GET', '/partner-ads', { cookie })).status, 302);
  });
  test('a staff cookie is not a partner session and the other way round', async () => {
    const t = await setup(); await turnOn(t); await applyAndFind(t);
    assert.equal((await t.send('GET', '/partner-ads', { cookie: `lummet_session=${t.sid}` })).status, 302);
    const ok = await t.send('POST', '/partner-ads/login', { form: { email: 'ada@example.com', password: 'a-long-passphrase' } });
    assert.equal((await t.send('GET', '/api/platform/ads/status', { cookie: cookieOf(ok) })).status === 200, false);
  });
  test('repeated wrong passwords for one email are throttled', async () => {
    const t = await setup(); await turnOn(t); await applyAndFind(t);
    let last; for (let i = 0; i < 9; i++) last = await t.send('POST', '/partner-ads/login', { form: { email: 'ada@example.com', password: 'wrong-password-x' }, ip: `9.9.9.${i}` });
    assert.equal(last.status, 429);
    const right = await t.send('POST', '/partner-ads/login', { form: { email: 'ada@example.com', password: 'a-long-passphrase' }, ip: '8.8.8.8' });
    assert.equal(right.status, 429);
  });
  test('sign-ups from one address are throttled', async () => {
    const t = await setup(); await turnOn(t);
    let last; for (let i = 0; i < 6; i++) last = await t.send('POST', '/partner-ads/register', { form: application({ email: `p${i}@example.com` }), ip: '7.7.7.7' });
    assert.equal(last.status, 429);
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_partners').first()).n, 5);
  });
  test('a cross-site form post with a cookie is blocked by the control plane guard', async () => {
    const t = await setup(); await turnOn(t); await applyAndFind(t);
    const r = await t.send('POST', '/partner-ads/login', { form: { email: 'ada@example.com', password: 'a-long-passphrase' }, cookie: 'x=1', origin: 'https://evil.example' });
    assert.equal(r.status, 403);
  });
});

describe('staff approval', () => {
  test('approve: status, history, notification and the partner sees it', async () => {
    const t = await setup(); await turnOn(t); const p = await applyAndFind(t);
    const r = await t.staff('POST', `/api/platform/ads/partners/${p.id}/decision`, { json: { decision: 'approve' } });
    assert.equal(r.status, 200);
    const row = await t.ads.prepare('SELECT * FROM adnet_partners WHERE id = ?').bind(p.id).first();
    assert.equal(row.status, 'approved'); assert.ok(row.decided_at && row.decided_by);
    const hist = (await t.ads.prepare(`SELECT * FROM adnet_audit WHERE entity_id = ? AND action = 'partner.approve'`).bind(p.id).all()).results;
    assert.equal(hist.length, 1); assert.equal(hist[0].old_value, 'pending'); assert.equal(hist[0].new_value, 'approved');
    const ok = await t.send('POST', '/partner-ads/login', { form: { email: 'ada@example.com', password: 'a-long-passphrase' } });
    const dash = await (await t.send('GET', '/partner-ads', { cookie: cookieOf(ok) })).text();
    assert.match(dash, /approved/); assert.match(dash, /Your application was approved/);
    assert.equal((await t.send('POST', '/partner-ads/notifications/read', { cookie: cookieOf(ok) })).status, 302);
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_notifications WHERE read_at IS NULL').first()).n, 0);
  });
  test('two approvals at once log once', async () => {
    const t = await setup(); await turnOn(t); const p = await applyAndFind(t);
    const rs = await Promise.all([1, 2].map(() => t.staff('POST', `/api/platform/ads/partners/${p.id}/decision`, { json: { decision: 'approve' } })));
    assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
    assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_audit WHERE action = 'partner.approve'`).first()).n, 1);
    assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_notifications WHERE kind = 'partner.approved'`).first()).n, 1);
  });
  test('reject, suspend and disable need a reason; moves outside the allowed paths are refused', async () => {
    const t = await setup(); await turnOn(t); const p = await applyAndFind(t);
    const d = (body) => t.staff('POST', `/api/platform/ads/partners/${p.id}/decision`, { json: body });
    assert.equal((await d({ decision: 'reject' })).status, 422);
    assert.equal((await d({ decision: 'suspend', reason: 'long enough reason' })).status, 409);
    assert.equal((await d({ decision: 'nonsense' })).status, 422);
    assert.equal((await d({ decision: 'approve' })).status, 200);
    assert.equal((await d({ decision: 'approve' })).status, 409);
    assert.equal((await d({ decision: 'suspend', reason: 'ab' })).status, 422);
    assert.equal((await d({ decision: 'suspend', reason: 'Traffic under review' })).status, 200);
    assert.equal((await d({ decision: 'reactivate' })).status, 200);
  });
  test('suspending ends live sessions; disabling is permanent and blocks sign-in', async () => {
    const t = await setup(); await turnOn(t); const p = await applyAndFind(t);
    const d = (body) => t.staff('POST', `/api/platform/ads/partners/${p.id}/decision`, { json: body });
    await d({ decision: 'approve' });
    const ok = await t.send('POST', '/partner-ads/login', { form: { email: 'ada@example.com', password: 'a-long-passphrase' } });
    const cookie = cookieOf(ok);
    assert.equal((await t.send('GET', '/partner-ads', { cookie })).status, 200);
    await d({ decision: 'suspend', reason: 'Fake traffic reported' });
    assert.equal((await t.send('GET', '/partner-ads', { cookie })).status, 302);
    const again = await t.send('POST', '/partner-ads/login', { form: { email: 'ada@example.com', password: 'a-long-passphrase' } });
    assert.match(await (await t.send('GET', '/partner-ads', { cookie: cookieOf(again) })).text(), /Fake traffic reported/);
    assert.equal((await d({ decision: 'disable', reason: 'Terms breach confirmed' })).status, 200);
    assert.equal((await t.send('POST', '/partner-ads/login', { form: { email: 'ada@example.com', password: 'a-long-passphrase' } })).status, 403);
    for (const x of ['approve', 'reactivate']) assert.equal((await d({ decision: x })).status, 409);
  });
  test('the list searches, filters and pages; the detail never exposes the password hash', async () => {
    const t = await setup(); await turnOn(t); const p = await applyAndFind(t);
    await t.send('POST', '/partner-ads/register', { form: application({ email: 'bob@example.com', display_name: 'Bob 100%_Media' }), ip: '2.2.2.2' });
    const all = await (await t.staff('GET', '/api/platform/ads/partners')).json(); assert.equal(all.total, 2);
    assert.equal((await (await t.staff('GET', '/api/platform/ads/partners?q=bob')).json()).total, 1);
    assert.equal((await (await t.staff('GET', '/api/platform/ads/partners?q=%25')).json()).total, 1); // a literal %, not a wildcard: only Bob matches
    assert.equal((await (await t.staff('GET', '/api/platform/ads/partners?status=approved')).json()).total, 0);
    const detail = await (await t.staff('GET', `/api/platform/ads/partners/${p.id}`)).json();
    assert.ok(!JSON.stringify(detail).includes('password_hash') && !JSON.stringify(detail).includes(p.password_hash));
    assert.equal(detail.data.channels.length, 1);
    const page = await (await t.staff('GET', `/platform/ads/partners/${p.id}`)).text();
    assert.ok(!page.includes(p.password_hash)); assert.match(page, /Decision/);
  });
  test('the staff page form applies a decision and redirects with a message', async () => {
    const t = await setup(); await turnOn(t); const p = await applyAndFind(t);
    const r = await t.staff('POST', `/platform/ads/partners/${p.id}/decision`, { form: { decision: 'reject', reason: 'Not a fit for now' } });
    assert.equal(r.status, 302); assert.match(r.headers.get('location'), /flash=Partner\+is\+now\+rejected|flash=Partner%20is%20now%20rejected/);
    assert.equal((await t.ads.prepare('SELECT status FROM adnet_partners').first()).status, 'rejected');
  });
});

describe('staff permissions', () => {
  test('a staff member with no grant is refused; read lets them look but not decide; update lets them decide', async () => {
    const t = await setup(); await turnOn(t); const p = await applyAndFind(t);
    const none = await t.login('staffNone'); const a = await t.login('staffA');
    for (const path of ['/api/platform/ads/partners', '/api/platform/ads/status', '/api/platform/ads/audit', '/api/platform/ads/settings']) assert.equal((await t.staff('GET', path, { sid: none })).status, 403, path);
    assert.equal((await t.staff('GET', '/platform/ads/partners', { sid: none })).status, 403);
    await setPermission(t.env, 2, 'platform', 'adnet_partners', 'read', true); // staffA is admin id 2 in the fixtures
    const adminA = (await t.db.prepare(`SELECT id FROM lummet_admins WHERE email = 'staffA@example.com'`).first()).id;
    await setPermission(t.env, adminA, 'platform', 'adnet_partners', 'read', true);
    assert.equal((await t.staff('GET', '/api/platform/ads/partners', { sid: a })).status, 200);
    assert.equal((await t.staff('POST', `/api/platform/ads/partners/${p.id}/decision`, { json: { decision: 'approve' }, sid: a })).status, 403);
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'module_enabled', value: 'off' }, sid: a })).status, 403);
    assert.equal((await t.staff('GET', '/api/platform/ads/audit', { sid: a })).status, 403);
    await setPermission(t.env, adminA, 'platform', 'adnet_partners', 'update', true);
    assert.equal((await t.staff('POST', `/api/platform/ads/partners/${p.id}/decision`, { json: { decision: 'approve' }, sid: a })).status, 200);
    assert.equal((await t.ads.prepare(`SELECT actor_id FROM adnet_audit WHERE action = 'partner.approve'`).first()).actor_id, String(adminA));
  });
  test('signed-out requests never reach the staff routes', async () => {
    const t = await setup(); await turnOn(t);
    for (const path of ['/api/platform/ads/partners', '/platform/ads']) assert.ok([301, 302, 401, 403].includes((await t.send('GET', path)).status), path);
  });
  test('the Partner Ads menu group shows for super admins', async () => {
    const t = await setup();
    const page = await (await t.staff('GET', '/platform/ads')).text();
    assert.match(page, /data-group="partner-ads"/); assert.match(page, /\/platform\/ads\/partners/);
  });
});

describe('escaping', () => {
  test('partner-supplied text is escaped on the staff pages and the partner dashboard', async () => {
    const t = await setup(); await turnOn(t);
    const p = await applyAndFind(t, { display_name: '<img src=x onerror=alert(1)>', strategy: 'Plan: <script>alert(1)</script> and more text here', channel_url_0: 'https://a.example.com/?q="><svg/onload=1>' });
    const staffPage = await (await t.staff('GET', `/platform/ads/partners/${p.id}`)).text();
    for (const bad of ['<img src=x', '<script>alert(1)', '<svg/onload']) assert.ok(!staffPage.includes(bad), `staff page leaks ${bad}: ${staffPage.slice(Math.max(0, staffPage.indexOf(bad) - 80), staffPage.indexOf(bad) + 80)}`);
    assert.match(staffPage, /&lt;img src=x/);
    const ok = await t.send('POST', '/partner-ads/login', { form: { email: 'ada@example.com', password: 'a-long-passphrase' } });
    const dash = await (await t.send('GET', '/partner-ads', { cookie: cookieOf(ok) })).text();
    assert.ok(!dash.includes('<img src=x')); assert.match(dash, /&lt;img src=x/);
    const list = await (await t.staff('GET', '/platform/ads/partners?q=%3Cimg')).text(); assert.ok(!list.includes('<img src=x'));
  });
});
