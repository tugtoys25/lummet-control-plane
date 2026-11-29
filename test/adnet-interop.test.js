// test/adnet-interop.test.js — the real casino-line site code (../lummet-tenant) talking to the real lummet-ads Worker.
// Skipped when the tenant folder is not next to this one (the two products can live in separate repositories).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { setup } from './support/ads-chain.js';
import adsWorker from '../lummet-ads/worker.js';

const TENANT = new URL('../../lummet-tenant/en/worker/ads/integration.js', import.meta.url);
const present = existsSync(TENANT);
const site = present ? await import(TENANT.href) : null;
const ADS = 'https://ads.test';

describe('site <-> lummet-ads', { skip: present ? false : 'lummet-tenant is not next to this repository' }, () => {
  test('a visitor follows a tracking link: click registered, redirected with a token, page load recorded once', async () => {
    const t = await setup();
    const id = await t.activeCampaign(); const link = await t.link(id, 'site_long');
    const adsEnv = { ADS_DB: t.ads, CREDENTIAL_KEK: t.env.CREDENTIAL_KEK };
    const toAds = (url, init) => adsWorker.fetch(new Request(url, init), adsEnv);
    const siteEnv = { ADS_BASE_URL: ADS, ADS_INTEGRATION_ID: t.key.integrationId, ADS_SECRET: t.key.secret, TEMPLATE_VERSION: '2.6.0-test' };
    const pending = []; const ctx = { waitUntil: (p) => pending.push(p) };
    const onSite = (path, init) => site.adsFront(new Request(`https://level.casino${path}`, init), siteEnv, ctx, toAds);

    const click = await onSite(`/en/news/big-story/~${link.code}`, { headers: { 'CF-Connecting-IP': '7.7.7.7', 'User-Agent': 'Mozilla/5.0 (Android) Mobile', Referer: 'https://news.example.org/a' } });
    assert.equal(click.status, 302);
    const loc = new URL(click.headers.get('location'));
    assert.equal(loc.origin, 'https://level.casino'); assert.equal(loc.pathname, '/en/news/big-story');
    const token = loc.searchParams.get('_lv'); assert.ok(token);
    const visit = await t.ads.prepare('SELECT * FROM adnet_visits').first();
    assert.equal(visit.device, 'mobile'); assert.equal(visit.referrer_host, 'news.example.org'); assert.match(visit.ip_hash, /^[0-9a-f]{64}$/); assert.equal(visit.landed_at, null);

    // the browser script posts to the site, the site forwards a signed event
    const collect = () => onSite('/ads/collect', { method: 'POST', body: JSON.stringify({ token, event: 'load' }), headers: { Origin: 'https://level.casino' } });
    assert.equal((await collect()).status, 204); await Promise.all(pending.splice(0));
    assert.notEqual((await t.ads.prepare('SELECT landed_at FROM adnet_visits').first()).landed_at, null);
    const stamp = (await t.ads.prepare('SELECT landed_at FROM adnet_visits').first()).landed_at;
    assert.equal((await collect()).status, 204); await Promise.all(pending.splice(0));
    assert.equal((await t.ads.prepare('SELECT landed_at FROM adnet_visits').first()).landed_at, stamp, 'a repeat changes nothing');
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_visits').first()).n, 1);
    const key = await t.ads.prepare('SELECT template_version, last_seen_at FROM adnet_site_integrations').first();
    assert.equal(key.template_version, '2.6.0-test'); assert.ok(key.last_seen_at, 'the first call also sent a heartbeat');
  });
  test('a site with a wrong secret is refused and its visitors still reach the page', async () => {
    const t = await setup();
    const id = await t.activeCampaign(); const link = await t.link(id, 'site_short');
    const toAds = (url, init) => adsWorker.fetch(new Request(url, init), { ADS_DB: t.ads, CREDENTIAL_KEK: t.env.CREDENTIAL_KEK });
    const bad = { ADS_BASE_URL: ADS, ADS_INTEGRATION_ID: t.key.integrationId, ADS_SECRET: 'f'.repeat(64) };
    const res = await site.adsFront(new Request(`https://level.casino/~${link.code}`), bad, null, toAds);
    assert.equal(res.status, 302); assert.equal(res.headers.get('location'), 'https://level.casino/');
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_visits').first()).n, 0);
  });
});
