// test/adnet-hardening.test.js — Partner Ads: fixes from the production-readiness review.
//   time the browser claims is bounded by the server clock; CSV keeps negative money as numbers; repeat detection no longer treats a shared
//   mobile address as one visitor; credits can be paid out; IPv6 networks are grouped by /64.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { csvCell, csvRow, csvMoney } from '../worker/adnet/payouts.js';
import { plausibleVisibleMs, pagesAllowed, TIME_SLACK_MS, PAGE_GAP_MS } from '../worker/adnet/ads-service.js';
import { ipKey, dayHashInput, prevDayHashInput } from '../worker/adnet/protocol.js';

const H = (n) => n.toString(16).padStart(64, '0');
const UA1 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36';
const UA2 = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/121 Safari/537.36';

async function ready() {
  const t = await setup(); const id = await t.activeCampaign(); const link = await t.link(id, 'site_short');
  t.id = id; t.code = link.code; let n = 1000;
  t.set = async (key, value) => assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key, value } })).status, 200, key);
  t.visit = async ({ click = {}, engage = { visible_ms: 12000, scroll_pct: 60, interactions: 2 }, elapsed } = {}) => {
    const a = await t.click(t.code, { ua: UA1, country: 'US', continent: 'NA', ip_hash: H(n++), asn: 7922, ...click });
    const events = [{ t: 'load' }, ...(engage ? [{ t: 'engage', ...engage }] : [])];
    await t.call('/v1/events', { token: a.token, events }, elapsed === undefined ? {} : { elapsed });
    return { token: a.token, row: await t.row(a.token) };
  };
  t.row = async (token) => { const tok = JSON.parse(atob(token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'))); return t.ads.prepare('SELECT * FROM adnet_visits WHERE id = ?').bind(tok.vid).first(); };
  return t;
}

describe('pure rules', () => {
  test('visible time and page views are bounded by the server clock', () => {
    assert.equal(plausibleVisibleMs(7200000, 0, 0), TIME_SLACK_MS, 'nothing has elapsed: only the slack');
    assert.equal(plausibleVisibleMs(12000, 0, 60000), 12000, 'a claim the clock allows is kept');
    assert.equal(plausibleVisibleMs(999999, 1000, 11000), 13000);
    assert.equal(plausibleVisibleMs(5000, 10000, 0), 0, 'a clock that went backwards never gives negative time');
    assert.equal(pagesAllowed(0, 0), 1); assert.equal(pagesAllowed(0, PAGE_GAP_MS - 1), 1); assert.equal(pagesAllowed(0, PAGE_GAP_MS * 3), 4);
  });
  test('CSV: money stays a number (reversals and debits are negative), text that looks like a formula is guarded', () => {
    assert.equal(csvCell(csvMoney(-10000)), '-0.01');
    assert.equal(csvCell('-0.01'), '-0.01'); assert.equal(csvCell('+5'), '+5'); assert.equal(csvCell('12.50'), '12.50');
    for (const bad of ['=1+1', '-1+2', '@SUM(A1)', '+cmd|calc', '-abc', '=-1', '-1e5', '\tx', '-1.']) assert.equal(csvCell(bad).replace(/^"/, '')[0], "'", bad);
    assert.equal(csvRow(['a', '-0.01', '=x']), "a,-0.01,'=x\r\n");
  });
  test('IPv6 is grouped by /64 and written the same however it is spelled; IPv4 is unchanged', () => {
    assert.equal(ipKey('203.0.113.7'), '203.0.113.7');
    const a = ipKey('2001:db8:85a3:0:0:8a2e:370:7334'), b = ipKey('2001:DB8:85A3::8A2E:370:7334'), c = ipKey('2001:db8:85a3::1');
    assert.equal(a, b); assert.equal(a, c, 'same /64, different interface identifiers');
    assert.notEqual(a, ipKey('2001:db8:85a3:1::1'), 'a different /64');
    assert.equal(ipKey('::ffff:9.9.9.9'), '9.9.9.9');
    assert.notEqual(dayHashInput('1.2.3.4', new Date('2026-11-30T10:00:00Z')), prevDayHashInput('1.2.3.4', new Date('2026-11-30T10:00:00Z')));
    assert.equal(prevDayHashInput('1.2.3.4', new Date('2026-11-30T10:00:00Z')), dayHashInput('1.2.3.4', new Date('2026-11-29T10:00:00Z')));
  });
});

describe('engagement cannot outrun the clock', () => {
  test('a visit that claims 10 seconds the moment it lands does not qualify; the same claim after the time has passed does', async () => {
    const t = await ready();
    const fast = await t.visit({ elapsed: 0 });
    assert.ok(fast.row.visible_ms <= 5000, `claimed 12000, stored ${fast.row.visible_ms}`); // slack 3 s + the click time is stored in whole seconds
    assert.equal(fast.row.status, 'landed', 'still waiting: not qualified, not rejected yet');
    await t.call('/v1/events', { token: fast.token, events: [{ t: 'engage', visible_ms: 12000, scroll_pct: 60, interactions: 2 }] }, { elapsed: 15000 });
    const later = await t.row(fast.token);
    assert.equal(later.visible_ms, 12000); assert.equal(later.status, 'qualified');
  });
  test('a burst of page views at once counts as one page', async () => {
    const t = await ready(); await t.set('verify_min_pages', '3');
    const a = await t.visit({ elapsed: 0, engage: null });
    await t.call('/v1/events', { token: a.token, events: Array(8).fill({ t: 'pv' }) }, { elapsed: 0 });
    assert.equal((await t.row(a.token)).pages, 1, 'eight page views in the same instant');
    await t.call('/v1/events', { token: a.token, events: [{ t: 'pv' }, { t: 'pv' }] }, { elapsed: 2 * PAGE_GAP_MS + 100 });
    assert.equal((await t.row(a.token)).pages, 3, 'with real time between them they count');
  });
});

describe('repeat detection', () => {
  test('same network and same browser is a repeat; the same network with another browser is a different visitor', async () => {
    const t = await ready();
    const first = await t.visit({ click: { ip_hash: H(1), ua: UA1 } }); assert.equal(first.row.status, 'qualified');
    const again = await t.visit({ click: { ip_hash: H(1), ua: UA1 } }); assert.deepEqual([again.row.status, again.row.reason], ['rejected', 'repeat_visit']);
    const other = await t.visit({ click: { ip_hash: H(1), ua: UA2 } }); assert.equal(other.row.status, 'qualified', 'a shared carrier address with a different browser');
    assert.match(other.row.ua_hash, /^[0-9a-f]{16}$/); assert.notEqual(other.row.ua_hash, first.row.ua_hash);
  });
  test('staff can switch to the stricter network-only rule', async () => {
    const t = await ready();
    await t.visit({ click: { ip_hash: H(2), ua: UA1 } });
    await t.set('verify_repeat_match', 'network_only');
    const other = await t.visit({ click: { ip_hash: H(2), ua: UA2 } }); assert.deepEqual([other.row.status, other.row.reason], ['rejected', 'repeat_visit']);
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'verify_repeat_match', value: 'anything' } })).status, 422);
  });
  test("a visit the next UTC day is matched through yesterday's hash", async () => {
    const t = await ready();
    await t.visit({ click: { ip_hash: H(10), ua: UA1 } });                        // yesterday: hash H(10)
    const next = await t.visit({ click: { ip_hash: H(11), ip_hash_prev: H(10), ua: UA1 } }); // today: new hash, but yesterday's is H(10)
    assert.deepEqual([next.row.status, next.row.reason], ['rejected', 'repeat_visit']);
    const stranger = await t.visit({ click: { ip_hash: H(12), ip_hash_prev: H(13), ua: UA1 } });
    assert.equal(stranger.row.status, 'qualified');
  });
});

describe('failed calls are visible', () => {
  test('a heartbeat that reports failed calls shows next to the key, and a clean one clears it', async () => {
    const t = await setup();
    const last = () => t.ads.prepare('SELECT last_error FROM adnet_site_integrations WHERE id = ?').bind(t.key.integrationId).first().then((r) => r.last_error);
    assert.equal((await t.call('/v1/heartbeat', { template_version: '2.7.0', failed_calls: 3, last_failure: '/v1/clicks:timeout' })).res.status, 200);
    assert.match(await last(), /^3 call\(s\) .*last: \/v1\/clicks:timeout$/);
    assert.equal((await t.call('/v1/heartbeat', { template_version: '2.7.0', failed_calls: 0 })).res.status, 200);
    assert.equal(await last(), null);
    await t.call('/v1/heartbeat', { failed_calls: 1, last_failure: '<script>alert(1)</script>' });
    assert.ok(!/[<>]/.test(await last()));
  });
});
