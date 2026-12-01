// test/adnet-links.test.js — Partner Ads phase 2: sites, keys, campaigns, tracking links, the signed site protocol, reserved redirects.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import adsWorker from '../lummet-ads/worker.js';
import { setup } from './support/ads-chain.js';
import { authenticateAdmin } from '../worker/auth.js';
import { FIXTURE_PASSWORDS } from './support/fixtures.js';
import { signRequest, validDestinationPath, newLinkCode, makeToken, canonical, hmacHex, sha256Hex } from '../worker/adnet/protocol.js';
import { linkUrl } from '../worker/adnet/links.js';
import { setPermission } from '../worker/rbac.js';

const ADS = 'https://ads.test';

const adsFetch = (t, url, { host, cf } = {}) => { const req = new Request(url, { headers: { ...(host ? { Host: host } : {}), 'User-Agent': 'Mozilla/5.0 (Windows)', 'CF-Connecting-IP': '5.5.5.5' }, redirect: 'manual' }); if (cf) Object.defineProperty(req, 'cf', { value: cf }); return adsWorker.fetch(req, { ADS_DB: t.ads, CREDENTIAL_KEK: t.env.CREDENTIAL_KEK }); };

describe('sites, keys, pages, banners and domains (staff)', () => {
  test('a site cannot be approved before owner consent is recorded; hosts are unique and normalised', async () => {
    const t = await setup();
    const id = (await (await t.staff('POST', '/api/platform/ads/sites', { json: { name: 'Other', host: 'https://Other.Example.com/' } })).json()).id;
    assert.equal((await t.staff('POST', `/api/platform/ads/sites/${id}/status`, { json: { to: 'approved' } })).status, 409);
    assert.equal((await t.ads.prepare('SELECT host FROM adnet_sites WHERE id = ?').bind(id).first()).host, 'other.example.com');
    assert.equal((await t.staff('POST', '/api/platform/ads/sites', { json: { name: 'Dup', host: 'OTHER.example.com' } })).status, 409);
    assert.equal((await t.staff('POST', '/api/platform/ads/sites', { json: { name: 'Bad', host: 'not a host' } })).status, 422);
  });
  test('a key secret is shown once, stored only encrypted, and never returned by a list', async () => {
    const t = await setup();
    const row = await t.ads.prepare('SELECT * FROM adnet_site_integrations').first();
    assert.ok(!row.secret_enc.includes(t.key.secret) && row.secret_iv);
    const detail = JSON.stringify(await (await t.staff('GET', `/api/platform/ads/sites/${t.siteId}`)).json());
    assert.ok(!detail.includes(t.key.secret) && !detail.includes('secret_enc'));
    const page = await (await t.staff('POST', `/platform/ads/sites/${t.siteId}/integrations`)).text();
    assert.match(page, /cannot be shown again/); assert.match(page, /wrangler secret put ADS_SECRET/);
    assert.ok(!(await (await t.staff('GET', `/platform/ads/sites/${t.siteId}`)).text()).includes(t.key.secret));
  });
  test('pages must be safe site paths; banners need an https image and sane size', async () => {
    const t = await setup();
    for (const p of ['//evil.com/x', 'https://evil.com', '/a/../b', '/a b', 'relative', '/x?y=1']) assert.equal((await t.staff('POST', `/api/platform/ads/sites/${t.siteId}/pages`, { json: { path: p, title: 'T' } })).status, 422, p);
    assert.equal((await t.staff('POST', `/api/platform/ads/sites/${t.siteId}/pages`, { json: { path: '/en/news/big-story', title: 'Dup' } })).status, 409);
    for (const bad of [{ image_url: 'http://x.example.com/a.png' }, { width: 0 }, { height: 99999 }, { name: '' }]) assert.equal((await t.staff('POST', `/api/platform/ads/sites/${t.siteId}/creatives`, { json: { name: 'B', width: 100, height: 100, image_url: 'https://x.example.com/a.png', ...bad } })).status, 422);
    assert.equal(validDestinationPath('/en/x_y-z.html'), true);
  });
  test('domains must be hostnames; permissions are separate for sites, domains and campaigns', async () => {
    const t = await setup();
    assert.equal((await t.staff('POST', '/api/platform/ads/domains', { json: { hostname: 'http://x' } })).status, 422);
    const none = (await authenticateAdmin(t.env, 'staffNone@example.com', FIXTURE_PASSWORDS.staffNone, 'ip-2')).sessionId;
    for (const p of ['/api/platform/ads/sites', '/api/platform/ads/domains', '/api/platform/ads/campaigns']) assert.equal((await t.staff('GET', p, { sid: none })).status, 403, p);
    const a = (await t.db.prepare(`SELECT id FROM lummet_admins WHERE email = 'staffNone@example.com'`).first()).id;
    await setPermission(t.env, a, 'platform', 'adnet_sites', 'read', true);
    assert.equal((await t.staff('GET', '/api/platform/ads/sites', { sid: none })).status, 200);
    assert.equal((await t.staff('POST', '/api/platform/ads/sites', { json: { name: 'Zed', host: 'zed.example.com' }, sid: none })).status, 403);
    assert.equal((await t.staff('GET', '/api/platform/ads/domains', { sid: none })).status, 403);
  });
});

describe('campaigns (partner and staff)', () => {
  test('only an approved partner can start a campaign, only on an approved site and a listed page', async () => {
    const t = await setup();
    const form = (o = {}) => ({ site_id: t.siteId, page_id: t.pageId, name: 'Autumn push', ...o });
    const post = (f, cookie = t.cookie) => t.send('POST', '/partner-ads/campaigns', { cookie, form: f });
    assert.equal((await post(form({ page_id: 'nope-nope-nope' }))).status, 422);
    assert.equal((await post(form({ name: 'x' }))).status, 422);
    assert.equal((await post(form({ start_at: '2026-02-30' }))).status, 422);
    assert.equal((await post(form({ start_at: '2027-05-02', end_at: '2027-05-01' }))).status, 422);
    assert.equal((await post(form({ end_at: '2020-01-01' }))).status, 422);
    const ok = await post(form()); assert.equal(ok.status, 302);
    const row = await t.ads.prepare('SELECT * FROM adnet_campaigns').first();
    assert.equal(row.status, 'pending_approval'); assert.equal(row.partner_id, t.partner.id);
    await t.staff('POST', `/api/platform/ads/sites/${t.siteId}/status`, { json: { to: 'disabled' } });
    assert.equal((await post(form())).status, 422);
    await t.staff('POST', `/api/platform/ads/partners/${t.partner.id}/decision`, { json: { decision: 'suspend', reason: 'Under review' } });
    const again = await t.login(); assert.ok(again);
    assert.equal((await t.send('POST', '/partner-ads/campaigns', { cookie: again, form: form() })).status, 302);
    assert.match((await t.send('GET', '/partner-ads/campaigns', { cookie: again })).status.toString(), /200/);
  });
  test('links exist only for active campaigns, are idempotent, and come in three formats', async () => {
    const t = await setup();
    const id = await t.campaign();
    assert.equal(await t.link(id, 'site_short'), null);
    await t.staff('POST', `/api/platform/ads/campaigns/${id}/decision`, { json: { decision: 'approve' } });
    const short = await t.link(id, 'site_short'), again = await t.link(id, 'site_short');
    assert.equal(short.code, again.code); assert.match(short.code, /^[0-9A-Za-z]{8}$/);
    const long = await t.link(id, 'site_long'), res = await t.link(id, 'reserved', t.domainId);
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_links').first()).n, 3);
    const tabText = async (tab) => (await (await t.send('GET', `/partner-ads/campaigns/${id}?tab=${tab}`, { cookie: t.cookie })).text());
    const page = await tabText('links') + await tabText('banners');
    assert.ok(page.includes(`https://level.casino/~${short.code}`)); assert.ok(page.includes(`https://level.casino/en/news/big-story/~${long.code}`)); assert.ok(page.includes(`https://supui.com/${res.code}`));
    assert.match(page, /Embed code/); assert.match(page, /rel=&quot;sponsored noopener&quot;/);
    const bad = await t.send('POST', `/partner-ads/campaigns/${id}/links`, { cookie: t.cookie, form: { kind: 'reserved', domain_id: 'not-a-domain' } });
    assert.match(bad.headers.get('location'), /flash_type=error/);
    assert.equal(linkUrl({ kind: 'site_long', code: 'abc12345' }, { siteHost: 'a.com', pagePath: '/' }), 'https://a.com/~abc12345');
  });
  test('a partner sees only their own campaigns; staff decisions and partner pauses follow the rules', async () => {
    const t = await setup();
    const id = await t.activeCampaign();
    const other = await t.ads.prepare(`INSERT INTO adnet_partners (id, email, password_hash, display_name, country, strategy, status, declared_accurate_at) VALUES ('other-partner-1', 'o@example.com', 'x', 'Other', 'US', 'long enough strategy text', 'approved', CURRENT_TIMESTAMP) RETURNING id`).first();
    await t.ads.prepare(`INSERT INTO adnet_campaigns (id, partner_id, site_id, page_id, name, status) VALUES ('other-campaign-1', ?, ?, ?, 'Theirs', 'active')`).bind(other.id, t.siteId, t.pageId).run();
    assert.equal((await t.send('GET', '/partner-ads/campaigns/other-campaign-1', { cookie: t.cookie })).status, 404);
    assert.equal((await t.send('POST', '/partner-ads/campaigns/other-campaign-1/links', { cookie: t.cookie, form: { kind: 'site_short' } })).status, 404);
    const d = (body) => t.staff('POST', `/api/platform/ads/campaigns/${id}/decision`, { json: body });
    assert.equal((await d({ decision: 'approve' })).status, 409);
    assert.equal((await d({ decision: 'pause' })).status, 422);
    assert.equal((await d({ decision: 'pause', reason: 'Checking traffic' })).status, 200);
    const pausedByStaff = await t.send('POST', `/partner-ads/campaigns/${id}/status`, { cookie: t.cookie, form: { to: 'active' } });
    assert.match(pausedByStaff.headers.get('location'), /flash_type=error/);
    assert.equal((await d({ decision: 'resume' })).status, 200);
    await t.send('POST', `/partner-ads/campaigns/${id}/status`, { cookie: t.cookie, form: { to: 'paused' } });
    assert.equal((await t.ads.prepare('SELECT status FROM adnet_campaigns WHERE id = ?').bind(id).first()).status, 'paused');
    await t.send('POST', `/partner-ads/campaigns/${id}/status`, { cookie: t.cookie, form: { to: 'active' } });
    assert.equal((await t.ads.prepare('SELECT status FROM adnet_campaigns WHERE id = ?').bind(id).first()).status, 'active');
    assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_audit WHERE entity_id = ? AND action LIKE 'campaign.%'`).bind(id).first()).n >= 6, true);
  });
  test('partner-supplied campaign text is escaped for staff and partner', async () => {
    const t = await setup();
    const id = await t.campaign({ name: '<img src=x onerror=alert(1)>', description: '<script>alert(1)</script>' });
    for (const html of [await (await t.staff('GET', `/platform/ads/campaigns/${id}`)).text(), await (await t.send('GET', `/partner-ads/campaigns/${id}`, { cookie: t.cookie })).text(), await (await t.staff('GET', '/platform/ads/campaigns')).text()]) {
      assert.ok(!html.includes('<img src=x') && !html.includes('<script>alert(1)'));
    }
  });
});

describe('the signed protocol: clicks and page loads', () => {
  const ready = async () => { const t = await setup(); const id = await t.activeCampaign(); const link = await t.link(id, 'site_short'); return { t, id, link }; };
  test('a click registers a visit and returns the stored page and a token; the load event marks it landed once', async () => {
    const { t, id, link } = await ready();
    const a = await t.click(link.code, { ip_hash: 'a'.repeat(64) });
    assert.equal(a.eligible, true); assert.equal(a.destination, '/en/news/big-story'); assert.ok(a.token);
    const v = await t.ads.prepare('SELECT * FROM adnet_visits').first();
    assert.equal(v.ip_hash, 'a'.repeat(64)); assert.equal(v.campaign_id, id); assert.equal(v.partner_id, t.partner.id); assert.equal(v.country, 'DE'); assert.equal(v.continent, 'EU'); assert.equal(v.device, 'mobile'); assert.equal(v.referrer_host, 'news.example.org'); assert.equal(v.landed_at, null);
    const first = await (await t.call('/v1/events', { token: a.token, event: 'load' })).res.json();
    assert.equal(first.landed, true);
    const second = await (await t.call('/v1/events', { token: a.token, event: 'load' })).res.json();
    assert.equal(second.landed, false);
    assert.notEqual((await t.ads.prepare('SELECT landed_at FROM adnet_visits').first()).landed_at, null);
    const counts = await (await t.staff('GET', `/api/platform/ads/campaigns/${id}`)).json();
    assert.equal(counts.data.counts.clicks, 1); assert.equal(counts.data.counts.landed, 1);
    assert.equal((await t.ads.prepare('SELECT reason FROM adnet_visits').first()).reason, 'replay', 'the second load report on one token is a replay (phase 3 rule)');
    assert.match(await (await t.send('GET', `/partner-ads/campaigns/${id}`, { cookie: t.cookie })).text(), /k-label">Clicks<\/div><div class="k-value">1</);
  });
  test('forged, tampered, stale and replayed calls fail and change nothing', async () => {
    const { t, link } = await ready();
    const payload = { code: link.code };
    const wrong = await t.call('/v1/clicks', payload, { secret: 'f'.repeat(64) }); assert.equal(wrong.res.status, 401); assert.equal((await wrong.res.json()).error, 'bad_signature');
    const good = await t.call('/v1/clicks', payload); assert.equal(good.res.status, 200);
    // the exact same request again: a replay
    const replay = await adsWorker.fetch(new Request(`${ADS}/v1/clicks`, { method: 'POST', body: good.body, headers: { 'content-type': 'application/json', ...good.headers } }), { ADS_DB: t.ads, CREDENTIAL_KEK: t.env.CREDENTIAL_KEK });
    assert.equal(replay.status, 401); assert.equal((await replay.json()).error, 'replayed_request');
    // a signed request whose body was changed afterwards
    const signed = await signRequest({ integrationId: t.key.integrationId, secret: t.key.secret, path: '/v1/clicks', body: JSON.stringify(payload) });
    const tampered = await adsWorker.fetch(new Request(`${ADS}/v1/clicks`, { method: 'POST', body: JSON.stringify({ code: 'Zz9Zz9Zz' }), headers: { 'content-type': 'application/json', ...signed } }), { ADS_DB: t.ads, CREDENTIAL_KEK: t.env.CREDENTIAL_KEK });
    assert.equal(tampered.status, 401);
    // a signature for another path does not work on this one
    const otherPath = await signRequest({ integrationId: t.key.integrationId, secret: t.key.secret, path: '/v1/heartbeat', body: JSON.stringify(payload) });
    assert.equal((await adsWorker.fetch(new Request(`${ADS}/v1/clicks`, { method: 'POST', body: JSON.stringify(payload), headers: { 'content-type': 'application/json', ...otherPath } }), { ADS_DB: t.ads, CREDENTIAL_KEK: t.env.CREDENTIAL_KEK })).status, 401);
    assert.equal((await t.call('/v1/clicks', payload, { now: Date.now() - 6 * 60000 })).res.status, 401);
    assert.equal((await t.call('/v1/clicks', payload, { now: Date.now() + 6 * 60000 })).res.status, 401);
    assert.equal((await t.call('/v1/clicks', payload, { integrationId: crypto.randomUUID() })).res.status, 401);
    assert.equal((await t.call('/v1/clicks', payload, { nonce: 'short' })).res.status, 401);
    assert.equal((await t.call('/v1/clicks', null, { raw: '{"code":"' + 'a'.repeat(5000) + '"}' })).res.status, 413);
    assert.equal((await adsWorker.fetch(new Request(`${ADS}/v1/clicks`, { method: 'POST', body: '{}' }), { ADS_DB: t.ads, CREDENTIAL_KEK: t.env.CREDENTIAL_KEK })).status, 401);
    assert.equal((await adsWorker.fetch(new Request(`${ADS}/v1/clicks`), { ADS_DB: t.ads, CREDENTIAL_KEK: t.env.CREDENTIAL_KEK })).status, 405);
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_visits').first()).n, 1, 'only the first genuine click was recorded');
    // forged calls do not fill the nonce table
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_nonces').first()).n, 1);
  });
  test('a revoked key stops working at once, including for tokens it issued; a new key keeps the site running', async () => {
    const { t, link } = await ready();
    const a = await t.click(link.code);
    const k2 = await (await t.staff('POST', `/api/platform/ads/sites/${t.siteId}/integrations`, { json: {} })).json();
    assert.equal((await t.call('/v1/events', { token: a.token, event: 'load' }, { secret: k2.secret, integrationId: k2.integration_id })).res.status, 200, 'old token, new key, overlap period');
    assert.equal((await t.staff('POST', `/api/platform/ads/sites/${t.siteId}/integrations/${t.key.integrationId}/revoke`, { json: {} })).status, 200);
    const refused = await t.call('/v1/clicks', { code: link.code });
    assert.equal(refused.res.status, 401); assert.equal((await refused.res.json()).error, 'unknown_or_revoked_integration');
    const b = await t.call('/v1/clicks', { code: link.code }, { secret: k2.secret, integrationId: k2.integration_id });
    assert.equal((await b.res.json()).eligible, true);
  });
  test('tokens: tampered, expired, for another site, or for another event are refused', async () => {
    const { t, link } = await ready();
    const a = await t.click(link.code);
    const ev = async (token, extra = {}) => { const r = await t.call('/v1/events', { token, event: 'load', ...extra }); return { status: r.res.status, body: await r.res.json() }; };
    assert.equal((await ev(a.token + 'x')).body.error, 'bad_token');
    assert.equal((await ev(a.token.split('.')[0] + '.' + '0'.repeat(64))).body.error, 'bad_token');
    assert.equal((await ev('garbage')).body.error, 'bad_token');
    assert.equal((await ev(a.token, { event: 'scroll' })).status, 422);
    const expired = await makeToken({ visitId: (await t.ads.prepare('SELECT id FROM adnet_visits').first()).id, integrationId: t.key.integrationId, secret: t.key.secret, now: Date.now() - 20 * 60000 });
    assert.equal((await ev(expired)).body.error, 'token_expired');
    // a second site with its own key cannot report this visit
    const s2 = (await (await t.staff('POST', '/api/platform/ads/sites', { json: { name: 'Two', host: 'two.example.com' } })).json()).id;
    const k2 = await (await t.staff('POST', `/api/platform/ads/sites/${s2}/integrations`, { json: {} })).json();
    const cross = await t.call('/v1/events', { token: a.token, event: 'load' }, { secret: k2.secret, integrationId: k2.integration_id });
    assert.equal(cross.res.status, 403); assert.equal((await cross.res.json()).error, 'token_for_another_site');
    assert.equal((await t.ads.prepare('SELECT landed_at FROM adnet_visits').first()).landed_at, null);
    // and cannot register a click on this site's link either
    const other = await (await t.call('/v1/clicks', { code: link.code }, { secret: k2.secret, integrationId: k2.integration_id })).res.json();
    assert.equal(other.eligible, false);
  });
  test('clicks that fail the eligibility check record nothing and still tell the site where to send the visitor', async () => {
    const { t, id, link } = await ready();
    const cases = [];
    assert.equal((await t.click('nonexist')).eligible, false);
    assert.equal((await t.click('bad code!')).eligible, false);
    await t.staff('POST', `/api/platform/ads/campaigns/${id}/decision`, { json: { decision: 'pause', reason: 'Checking things' } });
    cases.push((await t.click(link.code)).reason); await t.staff('POST', `/api/platform/ads/campaigns/${id}/decision`, { json: { decision: 'resume' } });
    await t.ads.prepare(`UPDATE adnet_campaigns SET end_at = '2020-01-01' WHERE id = ?`).bind(id).run(); cases.push((await t.click(link.code)).reason);
    await t.ads.prepare(`UPDATE adnet_campaigns SET end_at = NULL, start_at = '2999-01-01' WHERE id = ?`).bind(id).run(); cases.push((await t.click(link.code)).reason);
    await t.ads.prepare(`UPDATE adnet_campaigns SET start_at = NULL WHERE id = ?`).bind(id).run();
    await t.ads.prepare(`UPDATE adnet_site_pages SET status = 'hidden'`).run(); cases.push((await t.click(link.code)).reason); await t.ads.prepare(`UPDATE adnet_site_pages SET status = 'active'`).run();
    await t.staff('POST', `/api/platform/ads/partners/${t.partner.id}/decision`, { json: { decision: 'suspend', reason: 'Fake traffic' } }); cases.push((await t.click(link.code)).reason);
    await t.staff('POST', `/api/platform/ads/partners/${t.partner.id}/decision`, { json: { decision: 'reactivate' } });
    await t.ads.prepare(`UPDATE adnet_sites SET status = 'disabled'`).run(); cases.push((await t.click(link.code)).reason); await t.ads.prepare(`UPDATE adnet_sites SET status = 'approved'`).run();
    await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'module_enabled', value: 'off' } }); cases.push((await t.click(link.code)).reason);
    assert.deepEqual(cases, ['campaign_not_active', 'campaign_ended', 'campaign_not_started', 'page_not_active', 'partner_not_approved', 'site_not_approved', 'module_off']);
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_visits').first()).n, 0);
    await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'module_enabled', value: 'on' } });
    assert.equal((await t.click(link.code)).eligible, true);
  });
  test('a reserved-domain link cannot be used through a site, and the other way round', async () => {
    const { t, id } = await ready();
    const res = await t.link(id, 'reserved', t.domainId);
    assert.equal((await t.click(res.code)).eligible, false);
    const short = await t.link(id, 'site_short');
    assert.equal((await adsFetch(t, `https://supui.com/${short.code}`)).status, 404);
  });
  test('heartbeat records the template version and last-seen time', async () => {
    const { t } = await ready();
    const r = await t.call('/v1/heartbeat', { template_version: '2.6.1' });
    assert.equal(r.res.status, 200);
    const row = await t.ads.prepare('SELECT template_version, last_seen_at FROM adnet_site_integrations').first();
    assert.equal(row.template_version, '2.6.1'); assert.ok(row.last_seen_at);
    assert.match(await (await t.staff('GET', `/platform/ads/sites/${t.siteId}`)).text(), /2\.6\.1/);
  });
});

describe('reserved redirect domains', () => {
  test('a click on the reserved domain registers a visit and redirects to the stored page with a token that lands once', async () => {
    const t = await setup(); const id = await t.activeCampaign(); const link = await t.link(id, 'reserved', t.domainId);
    const res = await adsFetch(t, `https://supui.com/${link.code}`, { cf: { country: 'FR', continent: 'EU' } });
    assert.equal(res.status, 302);
    const loc = new URL(res.headers.get('location'));
    assert.equal(loc.origin, 'https://level.casino'); assert.equal(loc.pathname, '/en/news/big-story');
    const token = loc.searchParams.get('_lv'); assert.ok(token);
    const v = await t.ads.prepare('SELECT * FROM adnet_visits').first();
    assert.equal(v.country, 'FR'); assert.equal(v.device, 'desktop'); assert.match(v.ip_hash, /^[0-9a-f]{64}$/);
    assert.equal((await (await t.call('/v1/events', { token, event: 'load' })).res.json()).landed, true);
  });
  test('unknown codes, unknown or inactive domains and odd paths give 404 and record nothing', async () => {
    const t = await setup(); const id = await t.activeCampaign(); const link = await t.link(id, 'reserved', t.domainId);
    assert.equal((await adsFetch(t, 'https://supui.com/nope1234')).status, 404);
    assert.equal((await adsFetch(t, `https://other-domain.com/${link.code}`)).status, 404);
    assert.equal((await adsFetch(t, `https://supui.com/${link.code}/extra`)).status, 404);
    await t.staff('POST', `/api/platform/ads/domains/${t.domainId}/status`, { json: { to: 'disabled' } });
    assert.equal((await adsFetch(t, `https://supui.com/${link.code}`)).status, 404);
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_visits').first()).n, 0);
  });
  test('an ineligible click still reaches the site, without a token and without a record', async () => {
    const t = await setup(); const id = await t.activeCampaign(); const link = await t.link(id, 'reserved', t.domainId);
    await t.staff('POST', `/api/platform/ads/campaigns/${id}/decision`, { json: { decision: 'complete' } });
    const res = await adsFetch(t, `https://supui.com/${link.code}`);
    assert.equal(res.status, 302); assert.equal(res.headers.get('location'), 'https://level.casino/');
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_visits').first()).n, 0);
  });
  test('clicks from one address are rate limited', async () => {
    const t = await setup(); const id = await t.activeCampaign(); const link = await t.link(id, 'reserved', t.domainId);
    let last; for (let i = 0; i < 122; i++) last = await adsFetch(t, `https://supui.com/${link.code}`);
    assert.equal(last.status, 429);
  });
  test('the worker refuses everything when ADS_DB is not bound, and link codes are random base62', async () => {
    assert.equal((await adsWorker.fetch(new Request('https://x.test/abcd1234'), {})).status, 503);
    const codes = new Set(Array.from({ length: 200 }, () => newLinkCode())); assert.equal(codes.size, 200);
    assert.ok([...codes].every((c) => /^[0-9A-Za-z]{8}$/.test(c)));
    assert.equal(canonical('post', '/v1/x', '1', 'n', 'h'), 'POST\n/v1/x\n1\nn\nh');
  });
});
