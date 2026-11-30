// test/adnet-reliability.test.js — Partner Ads: a call that failed on our side can be retried; old visits lose their network and browser hashes.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import adsWorker from '../lummet-ads/worker.js';
import { signRequest } from '../worker/adnet/protocol.js';
import { sweepAll } from '../worker/adnet/ads-service.js';
import { ADNET_SETTINGS } from '../worker/adnet/config.js';

const H = (n) => n.toString(16).padStart(64, '0');
async function ready() {
  const t = await setup(); const id = await t.activeCampaign(); const link = await t.link(id, 'site_short'); let n = 7000;
  t.visit = async (o = {}) => { const a = await t.click(link.code, { ua: 'Mozilla/5.0 Chrome/120', country: 'US', continent: 'NA', ip_hash: H(n++), asn: 7922, ...o }); await t.call('/v1/events', { token: a.token, events: [{ t: 'load' }, { t: 'engage', visible_ms: 12000, scroll_pct: 60, interactions: 2 }] }); return JSON.parse(atob(a.token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'))).vid; };
  t.row = (vid) => t.ads.prepare('SELECT * FROM adnet_visits WHERE id = ?').bind(vid).first();
  return t;
}
const age = (t, vid, days) => t.ads.prepare(`UPDATE adnet_visits SET clicked_at = datetime('now', ?) WHERE id = ?`).bind(`-${days} days`, vid).run();

describe('retry after a failure on our side', () => {
  test('a call that failed before the work is accepted again with the same signature; one that worked is refused as a replay', async () => {
    const t = await ready();
    const a = await t.click(t.link ? (await t.link(await t.activeCampaign(), 'site_short')).code : '', { ua: 'Mozilla/5.0 Chrome/120', country: 'US', continent: 'NA', ip_hash: H(1), asn: 7922 });
    const body = JSON.stringify({ token: a.token, events: [{ t: 'load' }] });
    const headers = await signRequest({ integrationId: t.key.integrationId, secret: t.key.secret, path: '/v1/events', body });
    let armed = true;
    const flaky = { prepare: (sql) => { if (armed && /UPDATE adnet_visits/.test(sql)) { armed = false; throw new Error('D1 unavailable'); } return t.ads.prepare(sql); }, batch: (x) => t.ads.batch(x), exec: (x) => t.ads.exec(x) };
    const send = (db) => adsWorker.fetch(new Request('https://ads.test/v1/events', { method: 'POST', body, headers: { 'content-type': 'application/json', ...headers } }), { ADS_DB: db, CREDENTIAL_KEK: t.env.CREDENTIAL_KEK });
    assert.equal((await send(flaky)).status, 500, 'the first attempt failed on our side');
    assert.equal((await send(t.ads)).status, 200, 'the same signed request is accepted: the nonce was handed back');
    const again = await send(t.ads);
    assert.equal(again.status, 401); assert.equal((await again.json()).error, 'replayed_request', 'now that it worked, a repeat is a replay (the site reads this as already delivered)');
  });
});

describe('retention', () => {
  test('visits older than the retention time lose network and browser hashes; counts, country, status and money stay', async () => {
    const t = await ready();
    const old = await t.visit(), fresh = await t.visit();
    const before = await t.row(old); assert.ok(before.ip_hash && before.ua_hash);
    await age(t, old, 200);
    const r = await sweepAll(t.ads); assert.equal(r.anonymised, 1);
    const after = await t.row(old);
    assert.deepEqual([after.ip_hash, after.ip_hash_prev, after.ua_hash, after.load_ip_hash], [null, null, null, null]);
    assert.deepEqual([after.status, after.country, after.device, after.visible_ms, after.rate_micro], [before.status, before.country, before.device, before.visible_ms, before.rate_micro]);
    assert.ok((await t.row(fresh)).ip_hash, 'a recent visit is untouched');
    assert.equal((await sweepAll(t.ads)).anonymised, 0, 'nothing left to do');
    assert.equal((await (await import('../worker/repositories/adnet-payouts.js')).reconcile(t.ads)).ok, true);
  });
  test('the retention time is a setting: 35 days at least, and it decides what is erased', async () => {
    const t = await ready();
    const put = (value) => t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'retention_days', value } });
    assert.equal((await put('34')).status, 422); assert.equal((await put('40')).status, 200);
    const a = await t.visit(), b = await t.visit(); await age(t, a, 39); await age(t, b, 41);
    assert.equal((await sweepAll(t.ads)).anonymised, 1);
    assert.ok((await t.row(a)).ip_hash); assert.equal((await t.row(b)).ip_hash, null);
    assert.equal(ADNET_SETTINGS.retention_days.min, 35);
  });
});
