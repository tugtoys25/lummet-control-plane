// test/adnet-verification.test.js — Partner Ads phase 3: the verification steps, risk review, geography, blocked networks, reports. No money.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { authenticateAdmin } from '../worker/auth.js';
import { FIXTURE_PASSWORDS } from './support/fixtures.js';
import { setPermission } from '../worker/rbac.js';
import adsWorker from '../lummet-ads/worker.js';
import { sweepVerification, geoReason, hardRejectReason, engagementShortfall, clickSignals } from '../worker/adnet/verification.js';
import { normalizeSettingValue } from '../worker/adnet/config.js';

const H = (n) => n.toString(16).padStart(64, '0');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36';
async function ready(setupOpts) {
  const t = await setup(setupOpts); const id = await t.activeCampaign(); const link = await t.link(id, 'site_short');
  t.id = id; t.code = link.code; let n = 1;
  t.set = async (key, value) => assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key, value } })).status, 200, key);
  // one visit: click, then the page-load message and an engagement message. Returns the visit row.
  t.visit = async ({ click = {}, load = true, engage = { visible_ms: 12000, scroll_pct: 60, interactions: 2 }, extra = [], code = t.code } = {}) => {
    const a = await t.click(code, { ua: UA, country: 'US', continent: 'NA', ip_hash: H(n++), asn: 7922, ...click });
    if (!a.token) return { answer: a, row: null };
    const events = [...(load ? [{ t: 'load' }] : []), ...(engage ? [{ t: 'engage', ...engage }] : []), ...extra];
    if (events.length) await t.call('/v1/events', { token: a.token, events });
    const tok = JSON.parse(atob(a.token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/')));
    return { answer: a, token: a.token, row: await t.ads.prepare('SELECT * FROM adnet_visits WHERE id = ?').bind(tok.vid).first() };
  };
  t.row = async (token) => { const tok = JSON.parse(atob(token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'))); return t.ads.prepare('SELECT * FROM adnet_visits WHERE id = ?').bind(tok.vid).first(); };
  return t;
}

describe('pure rules', () => {
  const S = { verify_reject_replay: 'on', verify_reject_tor: 'on', verify_reject_prefetch: 'on', verify_reject_automation: 'on', verify_bot_score_min: '0', verify_reject_unknown_country: 'on', verify_allowed_devices: 'desktop,mobile,tablet', verify_blocked_referrers: '', verify_min_seconds: '10', verify_min_scroll_pct: '0', verify_min_pages: '1', verify_require_interaction: 'off' };
  const V = { load_count: 1, signals: null, country: 'US', device: 'desktop', referrer_host: null, bot_score: null, visible_ms: 0, scroll_pct: 0, pages: 1, interactions: 0 };
  test('hard rejects are checked in a fixed order and each has a stable reason', () => {
    const r = (v, extra = {}) => hardRejectReason({ ...V, ...v }, S, { blockedNetwork: false, earlierRepeat: 0, ...extra });
    assert.equal(r({}), null);
    assert.equal(r({ load_count: 2 }), 'replay'); assert.equal(r({ signals: 'tor' }), 'tor'); assert.equal(r({ signals: 'prefetch' }), 'prefetch'); assert.equal(r({ signals: 'automation' }), 'automation'); assert.equal(r({ signals: 'verified_bot' }), 'verified_bot');
    assert.equal(r({ country: null }), 'unknown_country'); assert.equal(r({ country: 'XX' }), 'unknown_country'); assert.equal(r({ device: 'unknown' }), 'device_not_allowed');
    assert.equal(r({}, { blockedNetwork: true }), 'blocked_network'); assert.equal(r({}, { earlierRepeat: 1 }), 'repeat_visit');
    assert.equal(r({ bot_score: 10 }), null, 'bot score rule is off at 0');
    assert.equal(hardRejectReason({ ...V, bot_score: 10 }, { ...S, verify_bot_score_min: '30' }, { earlierRepeat: 0 }), 'bot_score');
    assert.equal(hardRejectReason({ ...V, bot_score: null }, { ...S, verify_bot_score_min: '30' }, { earlierRepeat: 0 }), null, 'no score, no rule');
    assert.equal(hardRejectReason({ ...V, referrer_host: 'ads.trafficx.net' }, { ...S, verify_blocked_referrers: 'trafficx.net' }, { earlierRepeat: 0 }), 'blocked_source');
    assert.equal(r({ load_count: 2, signals: 'tor' }), 'replay');
  });
  test('engagement shortfall names what is missing; click signals read the browser', () => {
    assert.deepEqual(engagementShortfall(V, S), ['time']);
    assert.deepEqual(engagementShortfall({ ...V, visible_ms: 10000 }, S), []);
    assert.deepEqual(engagementShortfall({ ...V, visible_ms: 10000 }, { ...S, verify_min_scroll_pct: '50', verify_min_pages: '2', verify_require_interaction: 'on' }), ['scroll', 'pages', 'interaction']);
    assert.deepEqual(clickSignals({ ua: '', country: 'T1', prefetch: true, verifiedBot: true }), ['automation', 'prefetch', 'tor', 'verified_bot']);
    for (const bad of ['HeadlessChrome/120', 'python-requests/2.31', 'curl/8.1', 'Googlebot/2.1', 'Mozilla/5.0 (compatible; AhrefsBot/7.0)', 'node-fetch', 'Selenium']) assert.ok(clickSignals({ ua: bad }).includes('automation'), bad);
    for (const ok of [UA, 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) AppleWebKit/605.1.15 Mobile/15E148']) assert.deepEqual(clickSignals({ ua: ok, country: 'US' }), [], ok);
  });
  test('geography: every scope must pass; allow means only these; block beats allow; unknown country fails an allow list', () => {
    const g = (c, k, rules) => geoReason(c, k, rules);
    assert.equal(g('US', 'NA', []), null);
    assert.equal(g('DE', 'EU', [{ scope: 'global', mode: 'block', kind: 'country', value: 'DE' }]), 'country_blocked');
    assert.equal(g('FR', 'EU', [{ scope: 'global', mode: 'allow', kind: 'continent', value: 'EU' }]), null);
    assert.equal(g('US', 'NA', [{ scope: 'global', mode: 'allow', kind: 'continent', value: 'EU' }]), 'country_not_allowed');
    assert.equal(g('DE', 'EU', [{ scope: 'global', mode: 'allow', kind: 'continent', value: 'EU' }, { scope: 'global', mode: 'block', kind: 'country', value: 'DE' }]), 'country_blocked');
    assert.equal(g(null, null, [{ scope: 'site', mode: 'allow', kind: 'country', value: 'US' }]), 'country_not_allowed');
    assert.equal(g('XX', 'NA', [{ scope: 'campaign', mode: 'allow', kind: 'continent', value: 'NA' }]), null, 'a known continent can still match');
    assert.equal(g('US', 'NA', [{ scope: 'global', mode: 'allow', kind: 'country', value: 'US' }, { scope: 'site', mode: 'block', kind: 'continent', value: 'NA' }]), 'country_blocked', 'a narrower scope cannot lift a wider block');
  });
  test('rule settings are validated', () => {
    assert.equal(normalizeSettingValue('verify_min_seconds', '601').ok, false);
    assert.equal(normalizeSettingValue('verify_allowed_devices', 'desktop, robot').ok, false);
    assert.equal(normalizeSettingValue('verify_allowed_devices', '').ok, false);
    assert.deepEqual(normalizeSettingValue('verify_blocked_referrers', ' A.com ,a.com,b.org '), { ok: true, value: 'a.com,b.org' });
    assert.equal(normalizeSettingValue('verify_blocked_referrers', 'bad host!').ok, false);
    assert.equal(normalizeSettingValue('risk_spike_per_hour', '50000').ok, true);
  });
});

describe('the four test cases from the blueprint', () => {
  test('genuine visit: arrives, engages, qualifies', async () => {
    const t = await ready();
    const { row } = await t.visit();
    assert.equal(row.status, 'qualified'); assert.equal(row.reason, null); assert.equal(row.flags, null); assert.equal(row.visible_ms, 12000); assert.equal(row.scroll_pct, 60); assert.equal(row.interactions, 2); assert.ok(row.verified_at);
    const c = await (await t.staff('GET', `/api/platform/ads/campaigns/${t.id}`)).json();
    assert.equal(c.data.counts.qualified, 1); assert.equal(c.data.counts.rejected, 0);
  });
  test('bot: automation, no browser identity, verified bot, low Cloudflare score, prefetch and Tor are all rejected', async () => {
    const t = await ready();
    const rows = {};
    for (const [name, click] of Object.entries({ headless: { ua: 'Mozilla/5.0 HeadlessChrome/120' }, script: { ua: 'python-requests/2.31' }, empty: { ua: '' }, crawler: { ua: 'Googlebot/2.1' }, verified: { verified_bot: true }, prefetch: { prefetch: true }, tor: { country: 'T1', continent: '' } })) rows[name] = (await t.visit({ click })).row;
    assert.deepEqual(Object.fromEntries(Object.entries(rows).map(([k, r]) => [k, `${r.status}:${r.reason}`])), { headless: 'rejected:automation', script: 'rejected:automation', empty: 'rejected:automation', crawler: 'rejected:automation', verified: 'rejected:verified_bot', prefetch: 'rejected:prefetch', tor: 'rejected:tor' });
    await t.set('verify_bot_score_min', '30');
    assert.equal((await t.visit({ click: { bot_score: 5 } })).row.reason, 'bot_score');
    assert.equal((await t.visit({ click: { bot_score: 80 } })).row.status, 'qualified');
    assert.equal((await t.visit()).row.status, 'qualified', 'no score, rule does not apply');
    await t.set('verify_reject_automation', 'off'); assert.equal((await t.visit({ click: { ua: 'curl/8.0' } })).row.status, 'qualified', 'a rule that is switched off does not apply');
    assert.equal((await t.visit({ click: { ua: '' } })).row.reason, 'device_not_allowed', 'but a visit with no browser identity at all still fails the device rule');
  });
  test('repeat: a second visit from the same network to the same campaign inside the window is rejected', async () => {
    const t = await ready();
    const first = await t.visit({ click: { ip_hash: H(900) } });
    const second = await t.visit({ click: { ip_hash: H(900) } });
    assert.equal(first.row.status, 'qualified'); assert.equal(second.row.status, 'rejected'); assert.equal(second.row.reason, 'repeat_visit');
    assert.equal((await t.visit({ click: { ip_hash: H(901) } })).row.status, 'qualified', 'another network is a new visitor');
    const id2 = await t.activeCampaign({ name: 'Second' }); const l2 = await t.link(id2, 'site_short');
    assert.equal((await t.visit({ click: { ip_hash: H(900) }, code: l2.code })).row.status, 'qualified', 'another campaign is a new visit');
    await t.set('verify_repeat_window_hours', '0');
    assert.equal((await t.visit({ click: { ip_hash: H(900) } })).row.status, 'qualified', 'window 0 turns the rule off');
  });
  test('proxy list: visits from a blocked network number are rejected, unblocking restores them', async () => {
    const t = await ready();
    assert.equal((await t.staff('POST', '/api/platform/ads/rules/networks', { json: { asn: '64500', label: 'Example cloud provider' } })).status, 200);
    assert.equal((await t.staff('POST', '/api/platform/ads/rules/networks', { json: { asn: 64500, label: 'dup' } })).status, 409);
    assert.equal((await t.visit({ click: { asn: 64500 } })).row.reason, 'blocked_network');
    assert.equal((await t.visit({ click: { asn: 7922 } })).row.status, 'qualified');
    assert.equal((await t.visit({ click: { asn: null } })).row.status, 'qualified', 'no network number, nothing to match');
    assert.equal((await t.staff('POST', '/api/platform/ads/rules/networks/64500/delete', { json: {} })).status, 200);
    assert.equal((await t.visit({ click: { asn: 64500 } })).row.status, 'qualified');
    assert.deepEqual((await t.ads.prepare(`SELECT action FROM adnet_audit WHERE entity_type = 'network' ORDER BY id`).all()).results.map((r) => r.action), ['network.block', 'network.unblock']);
    for (const bad of [{ asn: 'abc', label: 'x1' }, { asn: 0, label: 'xx' }, { asn: 5, label: '' }]) assert.equal((await t.staff('POST', '/api/platform/ads/rules/networks', { json: bad })).status, 422);
  });
});

describe('repeat ordering', () => {
  test('two clicks in the same second are ordered by arrival, whatever their ids sort like', async () => {
    const t = await ready();
    const ins = (id) => t.ads.prepare(`INSERT INTO adnet_visits (id, link_id, partner_id, campaign_id, site_id, destination_path, ip_hash, country, device, status, landed_at, visible_ms, pages, load_count, clicked_at) VALUES (?, 'l', ?, ?, ?, '/x', ?, 'US', 'desktop', 'landed', CURRENT_TIMESTAMP, 20000, 1, 1, '2026-11-28 10:00:00')`).bind(id, t.partner.id, t.id, t.siteId, H(77)).run();
    await ins('zzzz-first'); await ins('aaaa-second');
    const { verifyVisit } = await import('../worker/adnet/verification.js');
    assert.equal((await verifyVisit(t.ads, 'zzzz-first')).status, 'qualified');
    const second = await verifyVisit(t.ads, 'aaaa-second');
    assert.deepEqual([second.status, second.reason], ['rejected', 'repeat_visit']);
  });
});

describe('arrival, replay, engagement and the sweep', () => {
  test('a second page-load report on the same token is a replay (unless the rule is off)', async () => {
    const t = await ready();
    const a = await t.visit({ engage: null });
    assert.equal(a.row.status, 'landed');
    await t.call('/v1/events', { token: a.token, events: [{ t: 'load' }] });
    assert.equal((await t.row(a.token)).reason, 'replay');
    await t.set('verify_reject_replay', 'off');
    const b = await t.visit({ engage: null }); await t.call('/v1/events', { token: b.token, events: [{ t: 'load' }] });
    assert.equal((await t.row(b.token)).status, 'landed');
  });
  test('engagement counts only go up; a final verdict is never changed by later messages', async () => {
    const t = await ready();
    const a = await t.visit({ engage: { visible_ms: 4000, scroll_pct: 30, interactions: 1 } });
    assert.equal(a.row.status, 'landed');
    await t.call('/v1/events', { token: a.token, events: [{ t: 'engage', visible_ms: 1000, scroll_pct: 10, interactions: 0 }] });
    let r = await t.row(a.token); assert.deepEqual([r.visible_ms, r.scroll_pct, r.interactions], [4000, 30, 1]);
    await t.call('/v1/events', { token: a.token, events: [{ t: 'engage', visible_ms: 99999999, scroll_pct: 500, interactions: 9999 }] });
    // 99,999,999 ms was claimed; the Worker's clock allows only the time since the click (60 s in this test, plus slack for a slow machine).
    r = await t.row(a.token); assert.ok(r.visible_ms >= 60000 && r.visible_ms <= 90000, `visible_ms bounded by real time: ${r.visible_ms}`);
    assert.deepEqual([r.scroll_pct, r.interactions, r.status], [100, 200, 'qualified'], 'clamped, then enough time: qualified');
    await t.call('/v1/events', { token: a.token, events: [{ t: 'load' }, { t: 'load' }] });
    r = await t.row(a.token); assert.equal(r.status, 'qualified', 'a qualified visit is final');
  });
  test('extra engagement rules: scroll, pages and interaction', async () => {
    const t = await ready();
    await t.set('verify_min_scroll_pct', '50'); await t.set('verify_min_pages', '2'); await t.set('verify_require_interaction', 'on');
    const a = await t.visit({ engage: { visible_ms: 20000, scroll_pct: 70, interactions: 0 } });
    assert.equal(a.row.status, 'landed');
    await t.call('/v1/events', { token: a.token, events: [{ t: 'pv' }, { t: 'engage', visible_ms: 20000, scroll_pct: 70, interactions: 3 }] });
    assert.equal((await t.row(a.token)).status, 'qualified');
  });
  test('the sweep rejects visits that never engaged enough and abandons visits that never arrived', async () => {
    const t = await ready();
    const lazy = await t.visit({ engage: { visible_ms: 2000, scroll_pct: 0, interactions: 0 } });
    const ghost = await t.visit({ load: false, engage: null });
    const fresh = await t.visit({ engage: { visible_ms: 2000, scroll_pct: 0, interactions: 0 } });
    assert.equal(lazy.row.status, 'landed'); assert.equal(ghost.row.status, 'new');
    let r = await sweepVerification(t.ads, { now: Date.now() + 5 * 60000 });
    assert.equal(r.abandoned + r.rejected, 0, 'too early: the token is still valid and the engagement window is open');
    r = await sweepVerification(t.ads, { now: Date.now() + 40 * 60000 });
    assert.equal(r.abandoned, 1); assert.equal(r.rejected, 2);
    const g = await t.row(ghost.token); assert.deepEqual([g.status, g.reason], ['abandoned', 'no_arrival']);
    const l = await t.row(lazy.token); assert.deepEqual([l.status, l.reason, l.flags], ['rejected', 'low_engagement', 'time']);
    assert.equal((await sweepVerification(t.ads, { now: Date.now() + 60 * 60000 })).checked, 0, 'nothing left to finish');
    assert.equal(fresh.row.status, 'landed');
  });
  test('the cron entry point runs the sweep, and so does the staff button', async () => {
    const t = await ready();
    const a = await t.visit({ engage: { visible_ms: 1000, scroll_pct: 0, interactions: 0 } });
    await t.ads.prepare(`UPDATE adnet_visits SET landed_at = datetime('now', '-2 hours'), clicked_at = datetime('now', '-2 hours')`).run();
    const pending = []; await adsWorker.scheduled({}, { ADS_DB: t.ads, CREDENTIAL_KEK: t.env.CREDENTIAL_KEK }, { waitUntil: (p) => pending.push(p) }); await Promise.all(pending);
    assert.equal((await t.row(a.token)).reason, 'low_engagement');
    const b = await t.visit({ engage: { visible_ms: 1000, scroll_pct: 0, interactions: 0 } });
    await t.ads.prepare(`UPDATE adnet_visits SET landed_at = datetime('now', '-2 hours') WHERE status = 'landed'`).run();
    const r = await (await t.staff('POST', '/api/platform/ads/review/sweep', { json: {} })).json();
    assert.equal(r.result.rejected, 1); assert.equal((await t.row(b.token)).status, 'rejected');
  });
  test('late reports: expired token before landing, closed window after', async () => {
    const t = await ready();
    const a = await t.visit({ load: false, engage: null });
    const tok = JSON.parse(atob(a.token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/')));
    const expired = await (await import('../worker/adnet/protocol.js')).makeToken({ visitId: tok.vid, integrationId: t.key.integrationId, secret: t.key.secret, now: Date.now() - 20 * 60000 });
    assert.equal((await (await t.call('/v1/events', { token: expired, events: [{ t: 'load' }] })).res.json()).error, 'token_expired');
    assert.equal((await (await t.call('/v1/events', { token: a.token, events: [{ t: 'engage', visible_ms: 5000 }] })).res.json()).error, 'load_first');
    assert.equal((await (await t.call('/v1/events', { token: a.token, events: [{ t: 'load' }] })).res.json()).landed, true);
    await t.ads.prepare(`UPDATE adnet_visits SET landed_at = datetime('now', '-3 hours')`).run();
    assert.equal((await (await t.call('/v1/events', { token: a.token, events: [{ t: 'engage', visible_ms: 5000 }] })).res.json()).error, 'engagement_window_closed');
    for (const bad of [[], new Array(9).fill({ t: 'pv' }), [{ t: 'keystrokes' }], [null]]) assert.equal((await t.call('/v1/events', { token: a.token, events: bad })).res.status, 422);
  });
});

describe('risk review', () => {
  test('a spike of clicks from one partner sends visits to review', async () => {
    const t = await ready(); await t.set('risk_spike_per_hour', '2');
    const s = []; for (let i = 0; i < 4; i++) s.push((await t.visit()).row.status);
    assert.deepEqual(s, ['qualified', 'qualified', 'in_review', 'in_review']);
    assert.match((await t.ads.prepare(`SELECT flags FROM adnet_visits WHERE status = 'in_review'`).first()).flags, /traffic_spike/);
  });
  test('many visits from one network, or identical behaviour, or a poor history, are flagged', async () => {
    let t = await ready(); await t.set('risk_network_visits', '3'); await t.set('risk_network_share_pct', '60');
    const s = []; for (let i = 0; i < 4; i++) s.push((await t.visit({ click: { asn: 64500 }, engage: { visible_ms: 10000 + i * 1000, scroll_pct: 10 * i, interactions: i } })).row.status);
    assert.deepEqual(s, ['qualified', 'qualified', 'in_review', 'in_review']);
    assert.match((await t.ads.prepare(`SELECT flags FROM adnet_visits WHERE status = 'in_review'`).first()).flags, /network_cluster/);
    t = await ready(); await t.set('risk_identical_visits', '3');
    const s2 = []; for (let i = 0; i < 4; i++) s2.push((await t.visit({ click: { asn: 100 + i } })).row.status);
    assert.deepEqual(s2, ['qualified', 'qualified', 'in_review', 'in_review']);
    assert.match((await t.ads.prepare(`SELECT flags FROM adnet_visits WHERE status = 'in_review'`).first()).flags, /identical_behaviour/);
    t = await ready();
    for (let i = 0; i < 20; i++) await t.ads.prepare(`INSERT INTO adnet_visits (id, link_id, partner_id, campaign_id, site_id, destination_path, status, clicked_at) VALUES (?, 'l', ?, ?, ?, '/x', ?, datetime('now', '-' || ? || ' minutes'))`).bind(`old-${i}`, t.partner.id, t.id, t.siteId, i < 17 ? 'rejected' : 'qualified', 100 + i).run();
    const v = await t.visit(); assert.equal(v.row.status, 'in_review'); assert.match(v.row.flags, /poor_history/);
  });
  test('an address change between click and load is noted but does not send a visit to review', async () => {
    const t = await ready();
    const a = await t.click(t.code, { ua: UA, country: 'US', continent: 'NA', ip_hash: H(7) });
    await t.call('/v1/events', { token: a.token, ip_hash: H(8), events: [{ t: 'load' }, { t: 'engage', visible_ms: 12000, scroll_pct: 50, interactions: 1 }] });
    const r = await t.row(a.token); assert.equal(r.status, 'qualified'); assert.equal(r.flags, 'ip_changed');
  });
  test('staff qualify or reject queued visits; every decision is audited and final', async () => {
    const t = await ready(); await t.set('risk_spike_per_hour', '1');
    await t.visit(); const q1 = (await t.visit()).row; const q2 = (await t.visit()).row;
    assert.equal(q1.status, 'in_review');
    const list = await (await t.staff('GET', '/api/platform/ads/review')).json(); assert.equal(list.total, 2);
    assert.match(await (await t.staff('GET', '/platform/ads/review')).text(), /traffic_spike/);
    const d = (id, body) => t.staff('POST', `/api/platform/ads/review/${id}/decision`, { json: body });
    assert.equal((await d(q1.id, { decision: 'reject' })).status, 422);
    assert.equal((await d(q1.id, { decision: 'maybe' })).status, 422);
    assert.equal((await d(q1.id, { decision: 'approve' })).status, 200);
    assert.equal((await d(q1.id, { decision: 'approve' })).status, 409);
    assert.equal((await d(q2.id, { decision: 'reject', reason: 'Looks scripted' })).status, 200);
    assert.equal((await t.ads.prepare('SELECT status FROM adnet_visits WHERE id = ?').bind(q1.id).first()).status, 'qualified');
    const r2 = await t.ads.prepare('SELECT * FROM adnet_visits WHERE id = ?').bind(q2.id).first(); assert.deepEqual([r2.status, r2.reason], ['rejected', 'staff_rejected']); assert.ok(r2.reviewed_by);
    const hist = (await t.ads.prepare(`SELECT action, reason FROM adnet_audit WHERE entity_type = 'visit' ORDER BY id`).all()).results;
    assert.deepEqual(hist.map((x) => x.action), ['visit.review_approve', 'visit.review_reject']); assert.equal(hist[1].reason, 'Looks scripted');
    assert.equal((await (await t.staff('GET', '/api/platform/ads/review')).json()).total, 0);
  });
});

describe('geography', () => {
  test('a blocked country is recorded as rejected, gets no token, and still tells the site where to send the visitor', async () => {
    const t = await ready();
    assert.equal((await t.staff('POST', '/api/platform/ads/rules/geo', { json: { scope: 'global', mode: 'block', kind: 'country', value: 'de' } })).status, 200);
    const a = await t.click(t.code, { ua: UA, country: 'DE', continent: 'EU' });
    assert.equal(a.eligible, false); assert.equal(a.reason, 'country_blocked'); assert.equal(a.token, undefined);
    const row = await t.ads.prepare('SELECT status, reason, country FROM adnet_visits').first(); assert.deepEqual([row.status, row.reason, row.country], ['rejected', 'country_blocked', 'DE']);
    assert.equal((await t.visit()).row.status, 'qualified');
  });
  test('allow lists by continent, site and campaign scopes; unknown country; removal', async () => {
    const t = await ready();
    const add = (b) => t.staff('POST', '/api/platform/ads/rules/geo', { json: b });
    const geo = await (await add({ scope: 'site', scope_id: t.siteId, mode: 'allow', kind: 'continent', value: 'EU' })).json();
    assert.equal((await t.visit({ click: { country: 'US', continent: 'NA' } })).answer.reason, 'country_not_allowed');
    assert.equal((await t.visit({ click: { country: 'FR', continent: 'EU' } })).row.status, 'qualified');
    assert.equal((await t.visit({ click: { country: 'XX', continent: '' } })).answer.reason, 'country_not_allowed');
    assert.equal((await add({ scope: 'campaign', scope_id: t.id, mode: 'block', kind: 'country', value: 'FR' })).status, 200);
    assert.equal((await t.visit({ click: { country: 'FR', continent: 'EU' } })).answer.reason, 'country_blocked');
    assert.equal((await t.visit({ click: { country: 'DE', continent: 'EU' } })).row.status, 'qualified');
    assert.equal((await t.staff('POST', `/api/platform/ads/rules/geo/${geo.id}/delete`, { json: {} })).status, 200);
    assert.equal((await t.visit({ click: { country: 'US', continent: 'NA' } })).row.status, 'qualified');
    for (const bad of [{ scope: 'site', scope_id: 'nope-nope-nope', mode: 'allow', kind: 'country', value: 'US' }, { scope: 'global', mode: 'allow', kind: 'country', value: 'USA' }, { scope: 'global', mode: 'allow', kind: 'country', value: 'XX' }, { scope: 'global', mode: 'allow', kind: 'continent', value: 'ZZ' }, { scope: 'x', mode: 'allow', kind: 'country', value: 'US' }]) assert.equal((await add(bad)).status, 422, JSON.stringify(bad));
    assert.equal((await add({ scope: 'campaign', scope_id: t.id, mode: 'block', kind: 'country', value: 'FR' })).status, 409);
    assert.deepEqual((await t.ads.prepare(`SELECT action FROM adnet_audit WHERE entity_type = 'geo_rule' ORDER BY id`).all()).results.map((r) => r.action), ['geo_rule.add', 'geo_rule.add', 'geo_rule.remove']);
  });
  test('a blocked country on a reserved domain redirects to the site root without a token', async () => {
    const t = await ready(); const link = await t.link(t.id, 'reserved', t.domainId);
    await t.staff('POST', '/api/platform/ads/rules/geo', { json: { scope: 'global', mode: 'block', kind: 'country', value: 'FR' } });
    const req = new Request(`https://supui.com/${link.code}`, { headers: { 'User-Agent': UA, 'CF-Connecting-IP': '5.5.5.5' }, redirect: 'manual' }); Object.defineProperty(req, 'cf', { value: { country: 'FR', continent: 'EU', asn: 3215 } });
    const res = await adsWorker.fetch(req, { ADS_DB: t.ads, CREDENTIAL_KEK: t.env.CREDENTIAL_KEK });
    assert.equal(res.headers.get('location'), 'https://level.casino/');
    assert.deepEqual({ ...(await t.ads.prepare('SELECT status, reason, asn FROM adnet_visits').first()) }, { status: 'rejected', reason: 'country_blocked', asn: 3215 });
    const ok = new Request(`https://supui.com/${link.code}`, { headers: { 'User-Agent': UA, 'Sec-Purpose': 'prefetch;prerender' }, redirect: 'manual' }); Object.defineProperty(ok, 'cf', { value: { country: 'US', continent: 'NA', botManagement: { score: 12, verifiedBot: false } } });
    const res2 = await adsWorker.fetch(ok, { ADS_DB: t.ads, CREDENTIAL_KEK: t.env.CREDENTIAL_KEK });
    assert.ok(new URL(res2.headers.get('location')).searchParams.get('_lv'));
    const v = await t.ads.prepare(`SELECT signals, bot_score FROM adnet_visits WHERE status = 'new'`).first(); assert.deepEqual([v.signals, v.bot_score], ['prefetch', 12]);
  });
});

describe('reports, permissions and partner view', () => {
  test('staff reports group by day, country, reason; filters narrow them; the partner page uses safe wording', async () => {
    const t = await ready();
    await t.visit({ click: { country: 'US', continent: 'NA' } }); await t.visit({ click: { country: 'FR', continent: 'EU' } }); await t.visit({ click: { country: 'FR', continent: 'EU', ua: 'curl/8' } }); await t.visit({ click: { asn: 7922 }, load: false, engage: null });
    await t.staff('POST', '/api/platform/ads/rules/networks', { json: { asn: 4242, label: 'Proxy' } }); await t.visit({ click: { asn: 4242 } });
    const get = async (q) => (await (await t.staff('GET', `/api/platform/ads/reports?${q}`)).json()).data;
    const byCountry = await get('by=country'); const fr = byCountry.find((r) => r.k === 'FR'); assert.deepEqual([fr.clicks, fr.qualified, fr.rejected], [2, 1, 1]);
    const byReason = await get('by=reason'); assert.deepEqual(byReason.filter((r) => r.k !== '—').map((r) => r.k).sort(), ['automation', 'blocked_network']);
    assert.equal((await get('by=day')).length, 1);
    assert.equal((await get(`by=campaign&partner=${t.partner.id}`)).length, 1);
    assert.equal((await get('by=country&campaign=bad%20id!')).length, byCountry.length, 'a malformed id is ignored, not an error');
    assert.equal((await t.staff('GET', '/api/platform/ads/reports?by=password')).status, 422);
    const page = await (await t.staff('GET', '/platform/ads/reports?days=7')).text();
    assert.match(page, /By country/); assert.match(page, /blocked_network/);
    const mine = await (await t.send('GET', '/partner-ads/reports', { cookie: t.cookie })).text();
    assert.match(mine, /Verified visits/); assert.match(mine, /Not a genuine visit/);
    for (const secret of ['automation', 'blocked_network', 'AS4242', 'bot_score']) assert.ok(!mine.includes(secret), `partner page must not spell out ${secret}`);
    assert.match(await (await t.send('GET', `/partner-ads/campaigns/${t.id}`, { cookie: t.cookie })).text(), /Verified visits<\/div><div class="k-value">2<\/div>/);
  });
  test('verification rules, review and reports have their own permissions', async () => {
    const t = await ready();
    const none = (await authenticateAdmin(t.env, 'staffNone@example.com', FIXTURE_PASSWORDS.staffNone, 'ip-9')).sessionId;
    const admin = (await t.db.prepare(`SELECT id FROM lummet_admins WHERE email = 'staffNone@example.com'`).first()).id;
    for (const p of ['review', 'rules', 'reports']) assert.equal((await t.staff('GET', `/api/platform/ads/${p}`, { sid: none })).status, 403, p);
    await setPermission(t.env, admin, 'platform', 'adnet_settings', 'update', true);
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'verify_min_seconds', value: '5' }, sid: none })).status, 403, 'module settings permission does not cover verification rules');
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'session_days', value: '7' }, sid: none })).status, 200);
    await setPermission(t.env, admin, 'platform', 'adnet_rules', 'read', true);
    assert.equal((await t.staff('GET', '/api/platform/ads/rules', { sid: none })).status, 200);
    assert.equal((await t.staff('POST', '/api/platform/ads/rules/networks', { json: { asn: 5, label: 'xx' }, sid: none })).status, 403);
    await setPermission(t.env, admin, 'platform', 'adnet_rules', 'update', true);
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'verify_min_seconds', value: '5' }, sid: none })).status, 200);
    const rules = await (await t.staff('GET', '/platform/ads/rules')).text(); assert.match(rules, /verify_min_seconds/); assert.ok(!(await (await t.staff('GET', '/platform/ads')).text()).includes('verify_min_seconds'), 'the overview shows module settings only');
  });
  test('the nav group shows Review, Rules and Reports to a super admin', async () => {
    const t = await ready(); const page = await (await t.staff('GET', '/platform/ads/review')).text();
    for (const h of ['/platform/ads/review', '/platform/ads/rules', '/platform/ads/reports']) assert.ok(page.includes(h), h);
  });
});
