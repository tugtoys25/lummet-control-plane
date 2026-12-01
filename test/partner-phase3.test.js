// Partner Ads phase 3: datacenter / VPN / proxy network rules, partner traffic claims with a staff queue, integration health and alerts.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { hardRejectReason } from '../worker/adnet/verification.js';
import { networkKind, HOSTING_NETWORKS } from '../worker/adnet/network-intel.js';
import { integrationHealth, siteHealth } from '../worker/adnet/integration-health.js';
import { runAdsNotifications } from '../worker/adnet/notify.js';

const H = (n) => n.toString(16).padStart(64, '0');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36';
async function ready() {
  const t = await setup(); const id = await t.activeCampaign(); const link = await t.link(id, 'site_short');
  t.id = id; t.code = link.code; let n = 1;
  t.set = async (key, value) => assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key, value } })).status, 200, key);
  t.visit = async ({ click = {} } = {}) => {
    const a = await t.click(t.code, { ua: UA, country: 'US', continent: 'NA', ip_hash: H(n++), asn: 7922, ...click });
    await t.call('/v1/events', { token: a.token, events: [{ t: 'load' }, { t: 'engage', visible_ms: 12000, scroll_pct: 60, interactions: 2 }] });
    const tok = JSON.parse(atob(a.token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/')));
    return t.ads.prepare('SELECT * FROM adnet_visits WHERE id = ?').bind(tok.vid).first();
  };
  return t;
}

describe('network kinds', () => {
  test('built-in hosting list, staff kinds and the allowed override', () => {
    assert.equal(networkKind(16509, null), 'datacenter'); assert.equal(networkKind(7922, null), null); assert.equal(networkKind(null, null), null);
    assert.equal(networkKind(16509, 'allowed'), null, 'staff can lift a built-in entry'); assert.equal(networkKind(7922, 'vpn'), 'vpn'); assert.equal(networkKind(7922, 'blocked'), 'blocked');
    assert.ok(Object.keys(HOSTING_NETWORKS).length >= 10);
  });
  test('pure rule: each kind follows its own switch', () => {
    const V = { signals: '', load_count: 1, bot_score: null, country: 'US', device: 'desktop', referrer_host: null };
    const S = { verify_reject_replay: 'on', verify_reject_tor: 'on', verify_reject_prefetch: 'on', verify_reject_automation: 'on', verify_bot_score_min: '0', verify_reject_unknown_country: 'on', verify_allowed_devices: 'desktop,mobile,tablet', verify_blocked_referrers: '', verify_reject_datacenter: 'on', verify_reject_vpn_proxy: 'on' };
    const r = (kind, s = S) => hardRejectReason(V, s, { blockedNetwork: false, earlierRepeat: 0, networkKind: kind });
    assert.equal(r('datacenter'), 'datacenter'); assert.equal(r('vpn'), 'vpn_proxy'); assert.equal(r('proxy'), 'vpn_proxy'); assert.equal(r(null), null);
    assert.equal(r('datacenter', { ...S, verify_reject_datacenter: 'off' }), null); assert.equal(r('vpn', { ...S, verify_reject_vpn_proxy: 'off' }), null);
  });
  test('end to end: a cloud network is rejected, a staff-listed VPN too, "allowed" lifts it, switches turn the rules off', async () => {
    const t = await ready();
    assert.equal((await t.visit({ click: { asn: 16509 } })).reason, 'datacenter');
    assert.equal((await t.visit()).status, 'qualified', 'an ordinary network still qualifies');
    assert.equal((await t.staff('POST', '/api/platform/ads/rules/networks', { json: { asn: '9999', label: 'Some VPN provider', kind: 'vpn' } })).status, 200);
    assert.equal((await t.visit({ click: { asn: 9999 } })).reason, 'vpn_proxy');
    assert.equal((await t.staff('POST', '/api/platform/ads/rules/networks', { json: { asn: '16509', label: 'Our own office on AWS', kind: 'allowed' } })).status, 200);
    assert.equal((await t.visit({ click: { asn: 16509 } })).status, 'qualified', 'allowed lifts the built-in entry');
    await t.set('verify_reject_vpn_proxy', 'off'); assert.equal((await t.visit({ click: { asn: 9999 } })).status, 'qualified');
    const page = await (await t.staff('GET', '/platform/ads/rules')).text();
    assert.match(page, /Built-in hosting networks/); assert.match(page, /AS9999/);
    const mine = await (await t.send('GET', '/partner-ads/reports?range=today', { cookie: t.cookie })).text();
    for (const secret of ['datacenter', 'vpn_proxy', 'AS9999']) assert.ok(!mine.includes(secret), `partner page must not spell out ${secret}`);
  });
  test('a listed network with the old default kind still blocks', async () => {
    const t = await ready();
    assert.equal((await t.staff('POST', '/api/platform/ads/rules/networks', { json: { asn: '4242', label: 'Plain block' } })).status, 200);
    assert.equal((await t.visit({ click: { asn: 4242 } })).reason, 'blocked_network');
    assert.equal((await t.staff('POST', '/api/platform/ads/rules/networks', { json: { asn: '4243', label: 'xx', kind: 'nonsense' } })).status, 200, 'an unknown kind falls back to blocked');
    assert.equal((await t.visit({ click: { asn: 4243 } })).reason, 'blocked_network');
  });
});

describe('claims', () => {
  const claim = (t, o = {}, cookie = t.cookie) => t.send('POST', '/partner-ads/claims', { cookie, form: { kind: 'automated_flagged', from: new Date(Date.now() - 86400000 * 3).toISOString().slice(0, 10), to: new Date().toISOString().slice(0, 10), message: 'My newsletter readers were flagged as automated.', ...o } });
  test('a partner files a claim, staff answer it once, the partner sees the answer and a notice', async () => {
    const t = await ready();
    await t.visit({ click: { ua: 'python-requests/2.31' } });
    const page = await (await t.send('GET', '/partner-ads/claims', { cookie: t.cookie })).text();
    assert.match(page, /Traffic claims/); assert.match(page, /<strong>1<\/strong> visit was not counted/);
    const res = await claim(t, { campaign_id: t.id }); assert.equal(res.status, 302, await res.clone().text());
    const row = await t.ads.prepare('SELECT * FROM adnet_claims').first();
    assert.equal(row.status, 'open'); assert.equal(row.visits_in_scope, 1); assert.equal(row.partner_id, t.partner.id);
    const queue = await (await t.staff('GET', '/platform/ads/claims')).text();
    assert.match(queue, /My newsletter readers/); assert.match(queue, /Ada/);
    assert.equal((await t.staff('POST', `/api/platform/ads/claims/${row.id}/decision`, { json: { decision: 'declined', note: 'x' } })).status, 422, 'an answer needs substance');
    assert.equal((await t.staff('POST', `/api/platform/ads/claims/${row.id}/decision`, { json: { decision: 'maybe', note: 'long enough answer' } })).status, 422);
    assert.equal((await t.staff('POST', `/api/platform/ads/claims/${row.id}/decision`, { json: { decision: 'upheld', note: 'Agreed: we will review those visits.' } })).status, 200);
    assert.equal((await t.staff('POST', `/api/platform/ads/claims/${row.id}/decision`, { json: { decision: 'declined', note: 'second answer here' } })).status, 409, 'one answer only');
    const after = await t.ads.prepare('SELECT * FROM adnet_claims').first(); assert.equal(after.status, 'upheld'); assert.equal(after.staff_note, 'Agreed: we will review those visits.');
    assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_notifications WHERE kind = 'claim.upheld'`).first()).n, 1);
    assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_audit WHERE entity_type = 'claim' AND action = 'claim.upheld'`).first()).n, 1);
    assert.match(await (await t.send('GET', '/partner-ads/claims', { cookie: t.cookie })).text(), /Agreed: we will review/);
  });
  test('bad input is refused with a message and nothing stored; open claims are capped', async () => {
    const t = await ready();
    for (const bad of [{ kind: 'x' }, { message: 'short' }, { from: '2026-13-01' }, { to: '2999-01-01' }, { from: '2026-12-31', to: '2026-01-01' }, { campaign_id: 'not-mine-0000' }]) assert.equal((await claim(t, bad)).status, 400, JSON.stringify(bad));
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_claims').first()).n, 0);
    for (let i = 0; i < 5; i++) assert.equal((await claim(t)).status, 302);
    assert.equal((await claim(t)).status, 400, 'the sixth open claim is refused');
  });
  test("a partner cannot file against another partner's campaign, and signed-out visitors are sent to sign in", async () => {
    const t = await ready();
    assert.equal((await t.send('GET', '/partner-ads/claims')).status, 302);
    assert.equal((await t.send('POST', '/partner-ads/claims', { form: { kind: 'other', message: 'hello there friend' } })).status, 302);
    await t.send('POST', '/partner-ads/register', { form: { email: 'bo@example.com', password: 'a-long-passphrase', display_name: 'Bo', country: 'US', phone: '201 555 0124', contact_channel: 'whatsapp', contact_value: '+1 201 555 0124', terms: 'on', strategy: 'Newsletter and social posts every week', accurate: 'on', channel_kind_0: 'website', channel_url_0: 'https://bo.example.com' } });
    const bo = await t.ads.prepare(`SELECT id FROM adnet_partners WHERE email = 'bo@example.com'`).first();
    await t.staff('POST', `/api/platform/ads/partners/${bo.id}/decision`, { json: { decision: 'approve' } });
    const other = (await t.send('POST', '/partner-ads/login', { form: { email: 'bo@example.com', password: 'a-long-passphrase' } })).headers.get('set-cookie').split(';')[0];
    assert.equal((await claim(t, { campaign_id: t.id }, other)).status, 400, 'campaign_not_found');
    assert.doesNotMatch(await (await t.send('GET', '/partner-ads/claims', { cookie: other })).text(), /Autumn push/);
  });
  test('escaping, and the staff queue needs the review permission', async () => {
    const t = await ready();
    await claim(t, { message: '<img src=x onerror=alert(1)> long enough' });
    assert.doesNotMatch(await (await t.staff('GET', '/platform/ads/claims')).text(), /<img src=x/);
    assert.doesNotMatch(await (await t.send('GET', '/partner-ads/claims', { cookie: t.cookie })).text(), /<img src=x/);
    assert.equal((await t.send('GET', '/platform/ads/claims')).status === 200, false, 'signed-out requests never reach the staff queue');
  });
});

describe('integration health', () => {
  const NOW = Date.parse('2026-12-01T12:00:00Z');
  test('four states from last-seen, errors and key status', () => {
    const row = (o) => ({ status: 'active', last_seen_at: '2026-12-01 11:00:00', last_error: null, ...o });
    assert.equal(integrationHealth(row({}), NOW, 24), 'active');
    assert.equal(integrationHealth(row({ last_error: '3 call(s) failed' }), NOW, 24), 'erroring');
    assert.equal(integrationHealth(row({ last_seen_at: '2026-11-29 11:00:00' }), NOW, 24), 'disconnected');
    assert.equal(integrationHealth(row({ last_seen_at: null }), NOW, 24), 'inactive'); assert.equal(integrationHealth(row({ status: 'revoked' }), NOW, 24), 'inactive');
    assert.equal(siteHealth([row({}), row({ last_error: 'x' })], NOW, 24), 'erroring'); assert.equal(siteHealth([], NOW, 24), 'inactive');
    assert.equal(siteHealth([row({ status: 'revoked' }), row({})], NOW, 24), 'active', 'a revoked key does not count');
  });
  test('staff see health on the site list and key table; a stale or erroring site raises one email per day', async () => {
    const t = await ready();
    await t.set('notify_email_enabled', 'on'); await t.set('notify_staff_emails', 'ops@example.com');
    const mail = async () => (await t.db.prepare(`SELECT subject FROM email_outbox WHERE template = 'adnet_notice' AND subject LIKE '%Integration%'`).all()).results;
    await t.call('/v1/heartbeat', { template_version: '1.2.0', failed_calls: 0 });
    assert.match(await (await t.staff('GET', '/platform/ads/sites')).text(), /Active/);
    await runAdsNotifications(t.env); assert.equal((await mail()).length, 0, 'healthy: no alert');
    await t.call('/v1/heartbeat', { template_version: '1.2.0', failed_calls: 4, last_failure: 'timeout' });
    assert.match(await (await t.staff('GET', '/platform/ads/sites')).text(), /Erroring/);
    await runAdsNotifications(t.env); await runAdsNotifications(t.env);
    assert.deepEqual((await mail()).map((m) => /erroring/.test(m.subject)), [true], 'one email, not two');
    await t.ads.prepare(`UPDATE adnet_site_integrations SET last_seen_at = datetime('now', '-3 days'), last_error = NULL`).run();
    assert.match(await (await t.staff('GET', '/platform/ads/sites')).text(), /Disconnected/);
    await runAdsNotifications(t.env); assert.equal((await mail()).length, 2, 'a new state raises a new alert');
    assert.match(await (await t.staff('GET', `/platform/ads/sites/${t.siteId}`)).text(), /Disconnected/);
  });
});
