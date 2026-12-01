// test/partner-ipintel.test.js — VPN / proxy detection through an outside IP-data service (stubbed here; no network).
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { ipSignals, cleanIp, PROVIDERS, pruneIpintelCache } from '../worker/adnet/ipintel.js';

const H = (n) => n.toString(16).padStart(64, '0');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36';
const KEY = 'SECRETKEY123';
const realFetch = globalThis.fetch, realWarn = console.warn;
let calls, reply, warned;
beforeEach(() => {
  calls = []; warned = []; reply = { success: true, vpn: false, proxy: false, tor: false, active_vpn: false, active_tor: false };
  globalThis.fetch = async (url) => { if (!String(url).includes('ipqualityscore.com')) return new Response('', { status: 200 }); calls.push(String(url)); if (reply instanceof Error) throw reply; if (reply.__status) return new Response('{}', { status: reply.__status }); return new Response(JSON.stringify(reply), { status: 200 }); };
  console.warn = (...a) => warned.push(a.join(' '));
});
afterEach(() => { globalThis.fetch = realFetch; console.warn = realWarn; });

async function ready({ key = KEY, provider = 'ipqualityscore' } = {}) {
  const t = await setup(); t.adsEnv = key ? { IPINTEL_API_KEY: key } : {};
  const id = await t.activeCampaign(); const link = await t.link(id, 'site_short'); t.code = link.code;
  t.set = async (k, v) => assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: k, value: v } })).status, 200, k);
  if (provider) await t.set('ipintel_provider', provider);
  let n = 1;
  t.visit = async ({ ip = '203.0.113.7', hash = H(n++), click = {} } = {}) => {
    const a = await t.click(t.code, { ua: UA, country: 'US', continent: 'NA', ip_hash: hash, asn: 7922, ip, ...click });
    if (!a.token) return { answer: a, row: null };
    await t.call('/v1/events', { token: a.token, events: [{ t: 'load' }, { t: 'engage', visible_ms: 12000, scroll_pct: 60, interactions: 2 }] });
    const tok = JSON.parse(atob(a.token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/')));
    return { answer: a, row: await t.ads.prepare('SELECT * FROM adnet_visits WHERE id = ?').bind(tok.vid).first() };
  };
  return t;
}

describe('provider adapter', () => {
  test('url and parsing are conservative', () => {
    const p = PROVIDERS.ipqualityscore;
    assert.ok(p.url(KEY, '203.0.113.7').startsWith(`https://ipqualityscore.com/api/json/ip/${KEY}/203.0.113.7`));
    assert.deepEqual(p.parse({ success: true, active_vpn: true }), { vpn: true, tor: false, proxy: false });
    assert.deepEqual(p.parse({ success: true, vpn: true }), { vpn: false, tor: false, proxy: false }, 'a suspected VPN alone adds nothing');
    assert.deepEqual(p.parse({ success: true, proxy: true }), { vpn: false, tor: false, proxy: true });
    assert.equal(p.parse({ success: true, tor: true }).tor, true);
    assert.equal(p.parse({ success: true, active_tor: true }).tor, true);
    assert.equal(p.parse({ success: false, message: 'bad key' }), null);
    assert.equal(p.parse(null), null);
  });
  test('cleanIp accepts addresses, not hostnames', () => {
    assert.equal(cleanIp('203.0.113.7'), '203.0.113.7'); assert.equal(cleanIp('2001:db8::1'), '2001:db8::1');
    for (const bad of ['', null, 'example.com', '1.2.3.4/../x', '999.1.1.1 ', 'a'.repeat(60)]) assert.equal(cleanIp(bad), null, String(bad));
  });
});

describe('end to end through lummet-ads', () => {
  test('off by default, and with no key: no lookup at all', async () => {
    let t = await ready({ provider: null }); t.adsEnv = { IPINTEL_API_KEY: KEY };
    assert.equal((await t.visit()).row.status, 'qualified'); assert.equal(calls.length, 0, calls.join(' | '));
    t = await ready({ key: null }); assert.equal((await t.visit()).row.status, 'qualified'); assert.equal(calls.length, 0);
  });
  test('an active VPN is rejected; a clean address qualifies', async () => {
    const t = await ready();
    reply = { success: true, active_vpn: true };
    const bad = await t.visit({ ip: '198.51.100.9' }); assert.equal(bad.row.status, 'rejected'); assert.equal(bad.row.reason, 'vpn_proxy');
    reply = { success: true };
    assert.equal((await t.visit({ ip: '198.51.100.10' })).row.status, 'qualified');
    assert.ok(calls[0].includes(`/${KEY}/198.51.100.9`));
  });
  test('proxy is vpn_proxy, tor is tor, and the staff switch turns vpn_proxy off', async () => {
    const t = await ready();
    reply = { success: true, proxy: true }; assert.equal((await t.visit()).row.reason, 'vpn_proxy');
    reply = { success: true, active_tor: true }; assert.equal((await t.visit()).row.reason, 'tor');
    await t.set('verify_reject_vpn_proxy', 'off');
    reply = { success: true, active_vpn: true }; assert.equal((await t.visit()).row.status, 'qualified');
  });
  test('the verdict is cached by hashed address: one lookup for repeat clicks', async () => {
    const t = await ready(); await t.set('verify_repeat_window_hours', '0').catch(() => {});
    reply = { success: true, active_vpn: true };
    const h = H(500); await t.visit({ hash: h }); await t.visit({ hash: h });
    assert.equal(calls.length, 1);
    const c = await t.ads.prepare('SELECT * FROM adnet_ipintel_cache').all();
    assert.equal(c.results.length, 1); assert.equal(c.results[0].ip_hash, h); assert.equal(c.results[0].signals, 'vpn');
  });
  test('failure, timeout, bad key and 500 give no signal and are not cached', async () => {
    const t = await ready();
    for (const r of [new Error('boom'), { __status: 500 }, { success: false, message: 'invalid key' }]) {
      reply = r; assert.equal((await t.visit()).row.status, 'qualified');
    }
    assert.equal((await t.ads.prepare('SELECT COUNT(*) c FROM adnet_ipintel_cache').first()).c, 0);
    assert.ok(warned.length >= 1);
  });
  test('daily cap stops lookups, visits still go through', async () => {
    const t = await ready(); await t.ads.prepare(`INSERT OR REPLACE INTO adnet_settings (key, value) VALUES ('ipintel_daily_cap', '2')`).run().catch(() => {});
    reply = { success: true };
    for (let i = 0; i < 5; i++) assert.equal((await t.visit({ ip: `198.51.100.${20 + i}` })).row.status, 'qualified');
    assert.ok(calls.length <= 2, `lookups: ${calls.length}`);
  });
  test('an invalid address is never sent to the provider', async () => {
    const t = await ready(); await t.visit({ ip: 'not-an-ip.example.com' }); await t.visit({ ip: '' });
    assert.equal(calls.length, 0, calls.join(' | '));
  });
  test('the raw address and the key are never stored or logged', async () => {
    const t = await ready(); reply = { success: true, active_vpn: true };
    await t.visit({ ip: '198.51.100.77' });
    const tables = (await t.ads.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all()).results.map((r) => r.name);
    for (const name of tables) {
      const rows = (await t.ads.prepare(`SELECT * FROM ${name}`).all()).results;
      const dump = JSON.stringify(rows);
      assert.ok(!dump.includes('198.51.100.77'), `${name} holds the address`);
      assert.ok(!dump.includes(KEY), `${name} holds the key`);
    }
    assert.ok(!warned.join('\n').includes(KEY));
  });
  test('expired cache rows are pruned', async () => {
    const t = await ready();
    await t.ads.prepare(`INSERT INTO adnet_ipintel_cache (ip_hash, provider, signals, expires_at) VALUES (?, 'ipqualityscore', 'vpn', '2000-01-01 00:00:00')`).bind(H(9)).run();
    assert.equal(await pruneIpintelCache(t.ads), 1);
  });
  test('ipSignals never throws', async () => {
    const t = await ready();
    const r = await ipSignals({ IPINTEL_API_KEY: KEY }, t.ads, { ip: '203.0.113.7', ipHash: H(1), fetchImpl: () => { throw new Error('x'); } });
    assert.deepEqual(r.signals, []);
  });
});
