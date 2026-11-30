// test/adnet-sitepush.test.js — Partner Ads: a site's key is put on its Worker when staff make, revoke or relink it.
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { __setPushInfraForTests, syncAdsKeyToTenant, describePush, ADS_SECRET_NAMES } from '../worker/adnet/site-push.js';

function recorder({ failOn = null } = {}) {
  const calls = [];
  return { calls, putWorkerSecret: async (env, a) => { if (failOn === 'put') throw new Error('Cloudflare is down'); calls.push(['put', a.workerName, a.name, a.text]); return { ok: true }; },
    deleteWorkerSecret: async (env, a) => { calls.push(['delete', a.workerName, a.name]); return { ok: true }; } };
}
async function ready({ siteStatus = 'active', linked = true } = {}) {
  const t = await setup(); const db = t.env.LUMMET_DB;
  await db.prepare(`INSERT INTO tenants (id, name, host, api_base_url) VALUES ('7', 'T', 't.example', 'https://t.example')`).run();
  await db.prepare(`PRAGMA foreign_keys = OFF`).run().catch(() => {});
  await db.prepare(`INSERT INTO sites (id, organization_id, tenant_id, name, slug, product_id, status, primary_domain) VALUES ('s-7', 'o-7', '7', 'Seven', 'seven', 'p-7', ?, 't.example')`).bind(siteStatus).run();
  if (linked) await t.ads.prepare(`UPDATE adnet_sites SET tenant_id = '7' WHERE id = ?`).bind(t.siteId).run();
  await t.ads.prepare(`UPDATE adnet_site_integrations SET status = 'revoked'`).run(); // the key the shared setup made is not part of these tests
  await t.ads.prepare(`INSERT INTO adnet_settings (key, value, updated_by) VALUES ('ads_base_url', 'https://ads.test', 't') ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
  t.makeKey = async () => (await t.staff('POST', `/api/platform/ads/sites/${t.siteId}/integrations`, { json: {} })).json();
  return t;
}
afterEach(() => __setPushInfraForTests());

describe('automatic key on the site', () => {
  test('a new key is on the Worker before staff leave the page; revoking it removes the secrets; the next key replaces it', async () => {
    const t = await ready(); const rec = recorder(); __setPushInfraForTests(rec);
    const k1 = await t.makeKey();
    assert.equal(k1.applied_to_site, true); assert.match(k1.apply_note, /No redeploy needed/);
    const put = Object.fromEntries(rec.calls.filter((c) => c[0] === 'put').map((c) => [c[2], c[3]]));
    assert.deepEqual(Object.keys(put).sort(), [...ADS_SECRET_NAMES].sort());
    assert.equal(put.ADS_SECRET, k1.secret); assert.equal(put.ADS_INTEGRATION_ID, k1.integration_id); assert.equal(put.ADS_BASE_URL, 'https://ads.test');
    assert.ok(rec.calls.every((c) => /^lummet-|^[a-z0-9-]+$/.test(c[1])), 'a Worker name was resolved');
    rec.calls.length = 0;
    const k2 = await t.makeKey(); assert.equal(rec.calls.filter((c) => c[2] === 'ADS_INTEGRATION_ID')[0][3], k2.integration_id, 'the newest key wins');
    rec.calls.length = 0;
    assert.equal((await t.staff('POST', `/api/platform/ads/sites/${t.siteId}/integrations/${k2.integration_id}/revoke`, { json: {} })).status, 200);
    assert.equal(rec.calls.find((c) => c[2] === 'ADS_INTEGRATION_ID')[3], k1.integration_id, 'the older active key is back');
    rec.calls.length = 0;
    await t.staff('POST', `/api/platform/ads/sites/${t.siteId}/integrations/${k1.integration_id}/revoke`, { json: {} });
    assert.deepEqual(rec.calls.map((c) => c[0] + ':' + c[2]).sort(), ADS_SECRET_NAMES.map((n) => 'delete:' + n).sort(), 'no active key: nothing left on the Worker');
  });
  test('disabling the ads site takes the key off the Worker', async () => {
    const t = await ready(); const rec = recorder(); __setPushInfraForTests(rec);
    await t.makeKey(); rec.calls.length = 0;
    await t.ads.prepare(`UPDATE adnet_sites SET owner_consent_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(t.siteId).run();
    const r = await t.staff('POST', `/api/platform/ads/sites/${t.siteId}/status`, { json: { to: 'disabled', reason: 'Owner asked to stop' } });
    assert.equal(r.status, 200); assert.equal(rec.calls.filter((c) => c[0] === 'delete').length, 3);
  });
  test('unlinking removes the key from the site that had it', async () => {
    const t = await ready(); const rec = recorder(); __setPushInfraForTests(rec);
    await t.makeKey(); rec.calls.length = 0;
    assert.equal((await t.staff('POST', `/api/platform/ads/sites/${t.siteId}/link`, { json: { tenant_id: '' } })).status, 200);
    assert.equal(rec.calls.filter((c) => c[0] === 'delete').length, 3);
  });
  test('a site that is not deployed, not linked, or unreachable is reported, and the key is still made', async () => {
    let t = await ready({ siteStatus: 'provisioned' }); let rec = recorder(); __setPushInfraForTests(rec);
    let k = await t.makeKey(); assert.equal(k.success, true); assert.equal(k.applied_to_site, false); assert.match(k.apply_note, /not deployed yet/); assert.equal(rec.calls.length, 0);
    t = await ready({ linked: false }); rec = recorder(); __setPushInfraForTests(rec);
    k = await t.makeKey(); assert.equal(k.applied_to_site, false); assert.match(k.apply_note, /set the key on the site by hand/); assert.equal(rec.calls.length, 0);
    t = await ready(); __setPushInfraForTests(recorder({ failOn: 'put' }));
    k = await t.makeKey(); assert.equal(k.success, true, 'the key exists even though the push failed'); assert.equal(k.applied_to_site, false);
    assert.match(k.apply_note, /Redeploy the site/); assert.match(k.apply_note, /Cloudflare is down/);
    assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_site_integrations WHERE status = 'active'`).first()).n, 1);
  });
  test('the staff page tells the truth about what happened', async () => {
    const t = await ready(); __setPushInfraForTests(recorder());
    let page = await (await t.staff('POST', `/platform/ads/sites/${t.siteId}/integrations`, {})).text();
    assert.match(page, /Applied automatically/); assert.ok(!/wrangler secret put/.test(page), 'no manual steps when it was applied');
    __setPushInfraForTests(recorder({ failOn: 'put' }));
    page = await (await t.staff('POST', `/platform/ads/sites/${t.siteId}/integrations`, {})).text();
    assert.match(page, /Not applied automatically/); assert.match(page, /wrangler secret put ADS_SECRET/);
  });
  test('describePush wording and an unconfigured control plane', async () => {
    assert.match(describePush({ applied: false, reason: 'ads_not_configured' }), /redeploy/i);
    assert.deepEqual(await syncAdsKeyToTenant({}, '7'), { applied: false, reason: 'ads_not_configured' });
    assert.deepEqual(await syncAdsKeyToTenant({ ADS_DB: {} }, ''), { applied: false, reason: 'not_linked' });
  });
});
