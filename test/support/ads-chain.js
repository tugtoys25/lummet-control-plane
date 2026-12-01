// Test helper for the Partner Ads phase 2 tests: builds the whole chain (module on, approved partner, approved site with page, banner,
// key and reserved domain) on in-memory databases, and a signer that calls the real lummet-ads Worker the way a site would.
import assert from 'node:assert/strict';
import worker from '../../worker/index.js';
import adsWorker from '../../lummet-ads/worker.js';
import { createTestDb, applyMigrations } from './d1-shim.js';
import { createAdsDb } from './ads-db.js';
import { seedFixtures, FIXTURE_PASSWORDS } from './fixtures.js';
import { authenticateAdmin } from '../../worker/auth.js';
import { createAssets } from './public-env.js';
import { signRequest } from '../../worker/adnet/protocol.js';

const ORIGIN = 'https://lummet.test';
const ADS = 'https://ads.test';
export const ORIGIN_URL = 'https://lummet.test';
export async function setup() {
  const db = createTestDb(); applyMigrations(db); await seedFixtures(db);
  const ads = createAdsDb();
  const env = { LUMMET_DB: db, db, ASSETS: createAssets(), CONTACT_EMAIL: 'hello@example.test', CREDENTIAL_KEK: btoa('k'.repeat(32)), ADS_DB: ads };
  const sid = (await authenticateAdmin(env, 'superAdmin@example.com', FIXTURE_PASSWORDS.superAdmin, 'ip-1')).sessionId;
  const send = (method, path, { json, form, multipart, cookie, ip = '1.1.1.1' } = {}) => worker.fetch(new Request(`${ORIGIN}${path}`, {
    method, redirect: 'manual',
    headers: { 'CF-Connecting-IP': ip, Origin: ORIGIN, ...(cookie ? { Cookie: cookie } : {}), ...(json ? { 'content-type': 'application/json' } : form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
    body: json ? JSON.stringify(json) : multipart ? multipart : form ? new URLSearchParams(form).toString() : undefined
  }), env, { waitUntil() {} });
  const staff = (method, path, opts = {}) => send(method, path, { ...opts, cookie: `lummet_session=${opts.sid || sid}` });
  const t = { env, db, ads, send, staff, sid };
  // ---- the whole chain: module on, partner approved, site approved with page, banner, key and domain
  // require_campaign_budget is on by default in the product; the older (traffic) tests are not about money, so they start with it off.
  for (const [key, value] of [['module_enabled', 'on'], ['registration_open', 'on'], ['require_campaign_budget', 'off']]) await staff('PUT', '/api/platform/ads/settings', { json: { key, value } });
  await send('POST', '/partner-ads/register', { form: { email: 'ada@example.com', password: 'a-long-passphrase', display_name: 'Ada', country: 'US', phone: '201 555 0123', contact_channel: 'whatsapp', contact_value: '+1 201 555 0123', terms: 'on', strategy: 'Newsletter and a YouTube channel about casino news.', accurate: 'on', channel_kind_0: 'website', channel_url_0: 'https://ada.example.com' } });
  t.partner = await ads.prepare('SELECT * FROM adnet_partners').first();
  await staff('POST', `/api/platform/ads/partners/${t.partner.id}/decision`, { json: { decision: 'approve' } });
  t.siteId = (await (await staff('POST', '/api/platform/ads/sites', { json: { name: 'Level', host: 'Level.Casino' } })).json()).id;
  await staff('POST', `/api/platform/ads/sites/${t.siteId}/consent`, { json: { note: 'Owner agreed by email' } });
  assert.equal((await staff('POST', `/api/platform/ads/sites/${t.siteId}/status`, { json: { to: 'approved' } })).status, 200);
  t.pageId = (await (await staff('POST', `/api/platform/ads/sites/${t.siteId}/pages`, { json: { path: '/en/news/big-story', title: 'Big story', kind: 'post' } })).json()).id;
  await staff('POST', `/api/platform/ads/sites/${t.siteId}/creatives`, { json: { name: 'Leaderboard', width: 728, height: 90, image_url: 'https://cdn.example.com/b.png', alt: 'Level' } });
  const key = await (await staff('POST', `/api/platform/ads/sites/${t.siteId}/integrations`, { json: {} })).json();
  t.key = { integrationId: key.integration_id, secret: key.secret };
  t.domainId = (await (await staff('POST', '/api/platform/ads/domains', { json: { hostname: 'supui.com' } })).json()).id;
  await staff('POST', `/api/platform/ads/domains/${t.domainId}/status`, { json: { to: 'active' } });
  t.login = async () => { const r = await send('POST', '/partner-ads/login', { form: { email: 'ada@example.com', password: 'a-long-passphrase' } }); return (r.headers.get('set-cookie') || '').split(';')[0]; };
  t.cookie = await t.login();
  t.campaign = async (o = {}) => {
    const r = await send('POST', '/partner-ads/campaigns', { cookie: t.cookie, form: { site_id: t.siteId, page_id: t.pageId, name: 'Autumn push', description: 'Newsletter feature', ...o } });
    assert.equal(r.status, 302, await r.text()); return r.headers.get('location').match(/campaigns\/([\w-]+)/)[1];
  };
  t.activeCampaign = async (o) => { const id = await t.campaign(o); assert.equal((await staff('POST', `/api/platform/ads/campaigns/${id}/decision`, { json: { decision: 'approve' } })).status, 200); return id; };
  t.link = async (id, kind, domain_id = '') => { await send('POST', `/partner-ads/campaigns/${id}/links`, { cookie: t.cookie, form: { kind, domain_id } }); return ads.prepare('SELECT * FROM adnet_links WHERE campaign_id = ? AND kind = ?').bind(id, kind).first(); };
  // ---- the site side: sign a call to lummet-ads and run it through the real Worker
  // `elapsed` = how much later (ms) the Worker handles the call than the test makes it. The Worker bounds visible time and page views by its own
  // clock, so a test that reports "12 s on the page" says the visitor really stayed that long: events default to 60 s later, clicks to now.
  t.call = async (path, payload, { secret = t.key.secret, integrationId = t.key.integrationId, now, nonce, raw, elapsed = path === '/v1/events' ? 60000 : 0 } = {}) => {
    const body = raw ?? JSON.stringify(payload);
    const headers = await signRequest({ integrationId, secret, path, body, now, nonce });
    const real = Date.now; if (elapsed) Date.now = () => real() + elapsed;
    try { return { headers, body, res: await adsWorker.fetch(new Request(`${ADS}${path}`, { method: 'POST', body, headers: { 'content-type': 'application/json', ...headers } }), { ADS_DB: ads, CREDENTIAL_KEK: env.CREDENTIAL_KEK, ...(t.adsEnv || {}) }) }; } finally { Date.now = real; }
  };
  t.click = async (code, o) => { const { res } = await t.call('/v1/clicks', { code, country: 'DE', continent: 'EU', ua: 'Mozilla/5.0 (iPhone)', referrer: 'https://news.example.org/post', ...o }); return res.json(); };
  return t;
}
