// test/adnet-site-connect.test.js — Partner Ads: adding and removing the Lummet-site link, linking by address, and Connect (make the key and apply it).
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { __setPushInfraForTests } from '../worker/adnet/site-push.js';
import { connectionSteps, describeConnect } from '../worker/adnet/site-connect.js';

function recorder({ failOn = null } = {}) {
  const calls = [];
  return { calls, putWorkerSecret: async (env, a) => { if (failOn === 'put') throw new Error('Cloudflare is down'); calls.push(['put', a.workerName, a.name, a.text]); return { ok: true }; },
    deleteWorkerSecret: async (env, a) => { calls.push(['delete', a.workerName, a.name]); return { ok: true }; } };
}
async function addLummetSite(t, { tenant, slug, domain, status = 'active' }) {
  const db = t.env.LUMMET_DB;
  await db.prepare(`INSERT INTO tenants (id, name, host, api_base_url) VALUES (?, ?, ?, ?)`).bind(tenant, slug, domain, `https://${domain}`).run();
  await db.prepare(`INSERT INTO sites (id, organization_id, tenant_id, name, slug, product_id, status, primary_domain) VALUES (?, 'o-7', ?, ?, ?, 'p-7', ?, ?)`).bind(`s-${tenant}`, tenant, slug, slug, status, domain).run();
}
async function ready({ siteStatus = 'active', linked = false } = {}) {
  const t = await setup();
  await t.env.LUMMET_DB.prepare(`PRAGMA foreign_keys = OFF`).run().catch(() => {});
  await addLummetSite(t, { tenant: '7', slug: 'Seven', domain: 't.example', status: siteStatus });
  if (linked) await t.ads.prepare(`UPDATE adnet_sites SET tenant_id = '7' WHERE id = ?`).bind(t.siteId).run();
  await t.ads.prepare(`UPDATE adnet_site_integrations SET status = 'revoked'`).run();          // the key the shared setup made is not part of these tests
  await t.ads.prepare(`INSERT INTO adnet_settings (key, value, updated_by) VALUES ('ads_base_url', 'https://ads.test', 't') ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
  t.link = (json) => t.staff('POST', `/api/platform/ads/sites/${t.siteId}/link`, { json });
  t.connect = () => t.staff('POST', `/api/platform/ads/sites/${t.siteId}/connect`, { json: {} });
  t.activeKeys = async () => (await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_site_integrations WHERE status = 'active'`).first()).n;
  t.tenantOf = async () => (await t.ads.prepare(`SELECT tenant_id FROM adnet_sites WHERE id = ?`).bind(t.siteId).first()).tenant_id;
  return t;
}
afterEach(() => __setPushInfraForTests());

describe('adding and removing the link', () => {
  test('a link can be removed and added again, as many times as needed', async () => {
    const t = await ready(); __setPushInfraForTests(recorder());
    let r = await t.link({ tenant_id: '7', intent: 'add' }); assert.equal(r.status, 200); assert.equal(await t.tenantOf(), '7');
    r = await t.link({ intent: 'remove' }); assert.equal(r.status, 200); assert.equal(await t.tenantOf(), null);
    r = await t.link({ tenant_id: '7', intent: 'add' }); assert.equal(r.status, 200, 'linking again after a removal works'); assert.equal(await t.tenantOf(), '7');
    r = await t.link({ intent: 'remove', tenant_id: '7' }); assert.equal(r.status, 200, 'remove ignores any tenant_id that came along'); assert.equal(await t.tenantOf(), null);
  });
  test('"add" without a choice is refused instead of silently unlinking; removing what is not linked says so', async () => {
    const t = await ready({ linked: true }); __setPushInfraForTests(recorder());
    let r = await t.link({ tenant_id: '', intent: 'add' }); assert.equal(r.status, 422); assert.match((await r.json()).error, /choose_a_lummet_site/); assert.equal(await t.tenantOf(), '7', 'still linked');
    await t.link({ intent: 'remove' });
    r = await t.link({ intent: 'remove' }); assert.equal(r.status, 422); assert.match((await r.json()).error, /not_linked/);
    r = await t.link({ tenant_id: 'nope', intent: 'add' }); assert.equal(r.status, 422); assert.match((await r.json()).error, /unknown_lummet_site/);
  });
  test('callers that send no intent keep the old meaning: an empty tenant_id removes the link', async () => {
    const t = await ready({ linked: true }); __setPushInfraForTests(recorder());
    assert.equal((await t.link({ tenant_id: '' })).status, 200); assert.equal(await t.tenantOf(), null);
  });
  test('removing the link takes the key off that Worker; linking an approved site makes and applies a key by itself', async () => {
    const t = await ready(); const rec = recorder(); __setPushInfraForTests(rec);
    await t.link({ tenant_id: '7', intent: 'add' });
    assert.equal(await t.activeKeys(), 1, 'approved + deployed + no key: one was made');
    const put = Object.fromEntries(rec.calls.filter((c) => c[0] === 'put').map((c) => [c[2], c[3]]));
    assert.equal(put.ADS_BASE_URL, 'https://ads.test'); assert.match(put.ADS_INTEGRATION_ID, /^[0-9a-f-]{36}$/); assert.ok(put.ADS_SECRET.length >= 32);
    rec.calls.length = 0;
    await t.link({ intent: 'remove' });
    assert.equal(rec.calls.filter((c) => c[0] === 'delete').length, 3);
    rec.calls.length = 0;
    await t.link({ tenant_id: '7', intent: 'add' });
    assert.equal(await t.activeKeys(), 1, 'the key made earlier is reused, not duplicated');
    assert.equal(rec.calls.filter((c) => c[0] === 'put').length, 3, 'and it is put back on the Worker');
  });
  test('a site that is not approved yet is linked without a key, and says what happens next', async () => {
    const t = await ready(); __setPushInfraForTests(recorder());
    await t.ads.prepare(`UPDATE adnet_sites SET status = 'pending' WHERE id = ?`).bind(t.siteId).run();
    const r = await t.link({ tenant_id: '7', intent: 'add' }); const j = await r.json();
    assert.equal(j.success, true); assert.equal(await t.activeKeys(), 0);
  });
});

describe('linking by address', () => {
  test('a site added by address is linked when exactly one Lummet site has that address', async () => {
    const t = await ready();
    const r = await t.staff('POST', '/api/platform/ads/sites', { json: { name: 'Seven again', host: 'www.t.example' } }); const j = await r.json();
    assert.equal(j.success, true); assert.equal(j.auto_linked, '7');
    const none = await (await t.staff('POST', '/api/platform/ads/sites', { json: { name: 'Elsewhere', host: 'elsewhere.example' } })).json();
    assert.equal(none.auto_linked, null);
    assert.equal((await t.ads.prepare(`SELECT tenant_id FROM adnet_sites WHERE id = ?`).bind(none.id).first()).tenant_id, null, 'no match: left for manual setup');
  });
  test('two Lummet sites with the same address are never guessed between', async () => {
    const t = await ready(); await addLummetSite(t, { tenant: '8', slug: 'Eight', domain: 'other.example' });
    await t.env.LUMMET_DB.prepare(`UPDATE sites SET primary_domain = 't.example' WHERE tenant_id = '8'`).run();
    const j = await (await t.staff('POST', '/api/platform/ads/sites', { json: { name: 'Dup', host: 't.example' } })).json();
    assert.equal(j.auto_linked, null);
  });
});

describe('Connect', () => {
  test('makes the key, applies it, never returns the secret, and does nothing twice', async () => {
    const t = await ready({ linked: true }); const rec = recorder(); __setPushInfraForTests(rec);
    const r = await t.connect(); const text = await r.text(); const j = JSON.parse(text);
    assert.equal(j.connected, true); assert.equal(j.made_key, true); assert.match(j.note, /applied/i);
    const secret = rec.calls.find((c) => c[2] === 'ADS_SECRET')[3];
    assert.ok(!text.includes(secret), 'the secret goes to the Worker, not into the response');
    assert.equal(await t.activeKeys(), 1);
    const j2 = await (await t.connect()).json(); assert.equal(j2.connected, true); assert.equal(j2.made_key, false); assert.equal(await t.activeKeys(), 1);
  });
  test('links an unlinked site by address first, then connects', async () => {
    const t = await ready(); __setPushInfraForTests(recorder());
    await t.ads.prepare(`UPDATE adnet_sites SET host = 't.example' WHERE id = ?`).bind(t.siteId).run();
    const j = await (await t.connect()).json();
    assert.equal(j.connected, true); assert.equal(j.linked, '7'); assert.equal(await t.tenantOf(), '7'); assert.equal(await t.activeKeys(), 1);
  });
  test('an address no Lummet site has is a clear answer, not a guess', async () => {
    const t = await ready(); __setPushInfraForTests(recorder());
    const r = await t.connect(); assert.equal(r.status, 409); assert.match((await r.json()).error, /no_lummet_site_has_this_address/);
  });
  test('if the key cannot reach the site it is taken back, so no unseen key is left behind', async () => {
    const t = await ready({ linked: true }); __setPushInfraForTests(recorder({ failOn: 'put' }));
    const j = await (await t.connect()).json();
    assert.equal(j.connected, false); assert.match(j.note, /could not be applied/i); assert.match(j.note, /Cloudflare is down/);
    assert.equal(await t.activeKeys(), 0, 'the key made for this attempt was revoked');
  });
  test('a site that is not deployed yet gets no key at all (its first deployment carries one)', async () => {
    const t = await ready({ siteStatus: 'provisioned', linked: true }); const rec = recorder(); __setPushInfraForTests(rec);
    const j = await (await t.connect()).json();
    assert.equal(j.connected, false); assert.match(j.note, /not deployed yet/); assert.equal(await t.activeKeys(), 0); assert.equal(rec.calls.length, 0);
  });
  test('not approved, or no lummet-ads address set: explained, nothing made', async () => {
    let t = await ready({ linked: true }); __setPushInfraForTests(recorder());
    await t.ads.prepare(`UPDATE adnet_sites SET status = 'pending' WHERE id = ?`).bind(t.siteId).run();
    let j = await (await t.connect()).json(); assert.equal(j.connected, false); assert.match(j.note, /Approve the site/); assert.equal(await t.activeKeys(), 0);
    t = await ready({ linked: true }); __setPushInfraForTests(recorder());
    await t.ads.prepare(`DELETE FROM adnet_settings WHERE key = 'ads_base_url'`).run();
    j = await (await t.connect()).json(); assert.equal(j.connected, false); assert.match(j.note, /ads_base_url/); assert.equal(await t.activeKeys(), 0);
  });
  test('approving a linked site makes and applies its key by itself', async () => {
    const t = await ready({ linked: true }); const rec = recorder(); __setPushInfraForTests(rec);
    await t.ads.prepare(`UPDATE adnet_sites SET status = 'pending' WHERE id = ?`).bind(t.siteId).run();
    const r = await t.staff('POST', `/api/platform/ads/sites/${t.siteId}/status`, { json: { to: 'approved' } }); const j = await r.json();
    assert.equal(r.status, 200); assert.equal(j.applied, true); assert.equal(await t.activeKeys(), 1); assert.equal(rec.calls.filter((c) => c[0] === 'put').length, 3);
  });
  test('needs the update permission like every other site action', async () => {
    const t = await ready({ linked: true }); __setPushInfraForTests(recorder());
    const r = await t.send('POST', `/api/platform/ads/sites/${t.siteId}/connect`, { json: {} }); assert.ok([401, 403].includes(r.status));
    assert.equal(await t.activeKeys(), 0);
  });
});

describe('what the staff pages say', () => {
  test('a linked site shows Remove link and the plain-language key explanation; an unlinked one offers to link', async () => {
    const t = await ready({ linked: true }); __setPushInfraForTests(recorder());
    let html = await (await t.staff('GET', `/platform/ads/sites/${t.siteId}`)).text();
    assert.match(html, /Remove link/); assert.match(html, /password to lummet-ads/); assert.match(html, /Connection/); assert.match(html, /Connect automatically/);
    await t.link({ intent: 'remove' });
    html = await (await t.staff('GET', `/platform/ads/sites/${t.siteId}`)).text();
    assert.doesNotMatch(html, /Remove link/); assert.match(html, /Link site/); assert.match(html, /Not linked/);
    assert.match(html, /Make a new key \(set by hand\)/);
  });
  test('after a successful connect the checklist says everything is done except the first report', async () => {
    const t = await ready({ linked: true }); __setPushInfraForTests(recorder()); await t.connect();
    const html = await (await t.staff('GET', `/platform/ads/sites/${t.siteId}`)).text();
    assert.match(html, /Key made and applied/); assert.match(html, /Appears here within an hour/);
  });
  test('the new-key page for a site that is not linked offers the link and keeps the manual steps as the alternative', async () => {
    const t = await ready(); __setPushInfraForTests(recorder());
    const html = await (await t.staff('POST', `/platform/ads/sites/${t.siteId}/integrations`, {})).text();
    assert.match(html, /Manual setup/); assert.match(html, /Link a Lummet site/); assert.match(html, /wrangler secret put ADS_SECRET/); assert.match(html, /overflow-wrap:anywhere/);
  });
});

describe('connectionSteps and describeConnect', () => {
  const site = { status: 'approved', owner_consent_at: 'x', tenant_id: '7' };
  test('the next step is the first thing still to do', () => {
    const none = connectionSteps({ site: { ...site, tenant_id: null, status: 'pending', owner_consent_at: null }, integrations: [], baseUrl: '', match: [] });
    assert.equal(none.next, 'Owner consent recorded'); assert.equal(none.canAuto, false);
    const ready = connectionSteps({ site, integrations: [], baseUrl: 'https://a', match: [] }); assert.equal(ready.next, 'Key made and applied'); assert.equal(ready.canAuto, true);
    const done = connectionSteps({ site, integrations: [{ status: 'active', last_seen_at: 'now' }], baseUrl: 'https://a', match: [] }); assert.equal(done.next, null); assert.equal(done.canAuto, false);
    const found = connectionSteps({ site: { ...site, tenant_id: null }, integrations: [], baseUrl: 'https://a', match: [{ name: 'Seven' }] }); assert.equal(found.canAuto, true);
  });
  test('every reason has words', () => {
    for (const reason of ['site_not_found', 'site_not_approved', 'not_linked', 'site_not_deployed', 'ads_base_url_not_set', 'encryption_key_not_configured', 'could_not_apply']) assert.ok(describeConnect({ done: false, reason }).length > 10);
    assert.match(describeConnect({ done: true, made: true }), /made/); assert.match(describeConnect({ done: true, made: false }), /existing key/);
  });
});
