// test/geo-gaps.test.js: the follow-up to the geo-aware site (v2.15.0): private app pages and sign-in pages get the country's header and
// footer, the aftermarket calls pass geo, the homepage banner falls back to the next allowed banner, the Homepage settings rule boxes
// carry hints, and cached pages can never outlive a rule change (rule fingerprint in the cache key, refresh on save).
// Written without being run by the author: expect to adjust a selector or two on the first run.
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { handlePublicRoute } from '../worker/public-site/router.js';
import { createPublicEnv } from './support/public-env.js';
import { compileSnapshot, bucketOf, getSnapshot, geoContext, fingerprint, invalidateGeoSnapshot, _resetGeoSnapshot } from '../worker/geo-snapshot.js';
import * as site from '../worker/geo-site.js';
import { applySiteChrome, injectSiteChrome, MARKERS, CHROME_HEADER } from '../worker/site-chrome.js';
import { hostedGate } from '../worker/aftermarket-host.js';
import { setSiteSettings } from '../worker/cms.js';
import { renderSiteSettingsPage, geoRuleField, geoGroupsLegend } from '../worker/views/pages/cms.js';
import * as slidesRepo from '../worker/repositories/ad-slider.js';

// ---------------------------------------------------------------- helpers

const request = (path, country, extra = {}) => new Request(`https://lummet.test${path}`, { method: 'GET', headers: country ? { 'cf-ipcountry': country } : {}, ...extra });
const geoOf = (rows, country) => {
  const snap = compileSnapshot(rows); const bucket = bucketOf(snap, country);
  return { active: !snap.empty, reliable: true, snap, visitor: country, bucket, country: bucket || country, version: snap.empty ? '' : snap.version };
};
async function visit(env, path, country, { pending } = {}) {
  _resetGeoSnapshot(env);
  return handlePublicRoute({ request: request(path, country), env, ctx: { waitUntil: (p) => { if (pending) pending.push(p); } } });
}
const html = async (env, path, country) => (await visit(env, path, country)).text();
const setting = (db, key, value) => db.prepare('INSERT INTO lummet_site_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, value).run();
const navLink = (db, o) => db.prepare('INSERT INTO lummet_nav_links (placement, label, href, visible_when, status, sort_order, geo_allow, geo_deny) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id')
  .bind(o.placement || 'header', o.label, o.href || '/pricing', 'always', 'published', o.sort_order ?? 5, o.allow || null, o.deny || null).first();
const headerOverride = (db, { allow, label }) => db.prepare("INSERT INTO lummet_geo_overrides (name, target, geo_allow, status, sort_order) VALUES ('Probe header', 'header', ?, 'published', 0) RETURNING id").bind(allow).first()
  .then(({ id }) => db.prepare("INSERT INTO lummet_geo_override_links (override_id, placement, label, href, visible_when, status, sort_order) VALUES (?, 'header', ?, '/pricing', 'always', 'published', 0)").bind(id, label).run());
const addBanner = (db, name, { sort = 0, allow = null, deny = null } = {}) => db.prepare("INSERT INTO lummet_advertisements (name, placement, image_url, link_url, alt_text, status, sort_order, geo_allow, geo_deny) VALUES (?, 'homepage_banner', ?, ?, ?, 'active', ?, ?, ?) RETURNING id")
  .bind(name, `https://img.example.test/${name}.jpg`, `https://partner.example.test/${name}`, name, sort, allow, deny).first();
function memoryCache() {
  const m = new Map();
  return { m, default: { async match(k) { const r = m.get(k.url); return r ? r.clone() : undefined; }, async put(k, r) { m.set(k.url, r); } } };
}

const HERO = 'Build and run affiliate websites';

// ---------------------------------------------------------------- gap 1: private app pages and sign-in pages

describe('site chrome (sign-in pages, dashboard) is geo-aware', () => {
  const flagged = (body, cacheControl = 'no-store') => new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': cacheControl, [CHROME_HEADER]: '1' } });
  const chrome = async (env, country, cacheControl) => {
    _resetGeoSnapshot(env);
    const res = await applySiteChrome(flagged(`<body>${MARKERS.header}${MARKERS.footer}</body>`, cacheControl), env, request('/login', country));
    return { res, text: await res.text() };
  };

  test('a link restricted for the visitor is missing from the header of a sign-in page, and shown to other countries', async () => {
    const env = createPublicEnv(); await navLink(env.db, { label: 'Geo Probe Menu', deny: 'DE' });
    assert.ok(!(await chrome(env, 'DE')).text.includes('Geo Probe Menu'));
    assert.ok((await chrome(env, 'US')).text.includes('Geo Probe Menu'));
    assert.ok((await chrome(env, undefined)).text.includes('Geo Probe Menu'));
  });
  test('a header override is applied to sign-in pages for its countries only', async () => {
    const env = createPublicEnv(); await headerOverride(env.db, { allow: 'DE', label: 'Geo Probe Meine Seite' });
    assert.ok((await chrome(env, 'DE')).text.includes('Geo Probe Meine Seite'));
    assert.ok(!(await chrome(env, 'US')).text.includes('Geo Probe Meine Seite'));
  });
  test('the footer of the sign-in pages follows the country too', async () => {
    const env = createPublicEnv(); await navLink(env.db, { placement: 'footer_company', label: 'Geo Probe Footer', href: '/pricing', deny: 'DE' });
    assert.ok(!(await chrome(env, 'DE')).text.includes('Geo Probe Footer'));
    assert.ok((await chrome(env, 'FR')).text.includes('Geo Probe Footer'));
  });
  test('without rules nothing changes: every link shows and the cache header is left alone', async () => {
    const env = createPublicEnv(); await navLink(env.db, { label: 'Geo Probe Menu' });
    const { res, text } = await chrome(env, 'DE', 'public, max-age=60');
    assert.ok(text.includes('Geo Probe Menu')); assert.equal(res.headers.get('cache-control'), 'public, max-age=60'); assert.equal(res.headers.get(CHROME_HEADER), null);
  });
  test('with rules, a response that said public is made private; private and no-store stay as they were', async () => {
    const env = createPublicEnv(); await navLink(env.db, { label: 'Geo Probe Menu', deny: 'DE' });
    assert.match((await chrome(env, 'US', 'public, max-age=60, s-maxage=60')).res.headers.get('cache-control'), /^private/);
    assert.doesNotMatch((await chrome(env, 'US', 'public, s-maxage=300')).res.headers.get('cache-control'), /public|s-maxage/);
    assert.equal((await chrome(env, 'US', 'no-store')).res.headers.get('cache-control'), 'no-store');
  });
  test('injectSiteChrome without geo keeps the default chrome (callers that do not pass geo behave as before)', async () => {
    const env = createPublicEnv(); await navLink(env.db, { label: 'Geo Probe Menu', deny: 'DE' });
    const out = await injectSiteChrome(`<body>${MARKERS.header}</body>`, env, new URL('https://lummet.test/login'));
    assert.ok(out.includes('Geo Probe Menu'));
  });
  test('a response that is not flagged is returned untouched', async () => {
    const env = createPublicEnv(); const res = new Response('plain', { status: 200 });
    assert.equal(await applySiteChrome(res, env, request('/x', 'DE')), res);
  });
});

// ---------------------------------------------------------------- gap 2: aftermarket portal and host

describe('aftermarket host passes geo to the site load', () => {
  test('a hosted for-sale domain still redirects to the portal when country rules exist', async () => {
    const env = createPublicEnv(); env.PORTAL_BASE_URL = 'https://portal.lummet.test';
    await env.db.prepare("INSERT INTO lummet_aftermarket_domains (domain, status, source, hosted) VALUES ('geoprobe-sale.app','listed','seller',1)").run();
    await navLink(env.db, { label: 'Geo Probe Menu', deny: 'DE' });
    _resetGeoSnapshot(env);
    const res = await hostedGate(new Request('https://geoprobe-sale.app/app/overview', { headers: { 'cf-ipcountry': 'DE' } }), env);
    assert.equal(res.response.status, 301); assert.match(res.response.headers.get('location'), /^https:\/\/(?!geoprobe-sale\.app)[^/]+\/app\/overview/); // the configured public address (the site's canonical URL), never the sold domain itself
  });
});

// ---------------------------------------------------------------- gap 3: homepage banner falls back to the next allowed one

describe('pickBanner (pure)', () => {
  const ads = [{ id: 1, name: 'one' }, { id: 2, name: 'two' }, { id: 3, name: 'three' }];
  const snapRows = { ads: [{ id: 1, geo_allow: '', geo_deny: 'DE' }] };
  const render = ({ ad, slides }) => (slides && slides.length ? `<b>${ad.name}</b>` : '');
  const loader = (log, withSlides = new Set([1, 2, 3])) => async (ad) => { log.push(ad.id); return { slides: withSlides.has(ad.id) ? [{ key: 'a' }] : [], settings: {} }; };

  test('no rule: the first live banner only, exactly as before', async () => {
    const log = []; const out = await site.pickBanner(site.NO_GEO, ads, { load: loader(log), render });
    assert.equal(out.ad.id, 1); assert.deepEqual(log, [1]);
  });
  test('no rule and nothing to show: null, no second banner is tried', async () => {
    const log = []; assert.equal(await site.pickBanner(site.NO_GEO, ads, { load: loader(log, new Set()), render }), null); assert.deepEqual(log, [1]);
  });
  test('no banners at all: null', async () => { assert.equal(await site.pickBanner(site.NO_GEO, [], { load: async () => ({}), render }), null); });
  test('first banner hidden for the visitor: the next one takes its place; other countries keep the first', async () => {
    const de = await site.pickBanner(geoOf(snapRows, 'DE'), ads, { load: loader([]), render }); assert.equal(de.ad.id, 2);
    const us = await site.pickBanner(geoOf(snapRows, 'US'), ads, { load: loader([]), render }); assert.equal(us.ad.id, 1);
  });
  test('a hidden banner is never even read', async () => {
    const log = []; await site.pickBanner(geoOf(snapRows, 'DE'), ads, { load: loader(log), render }); assert.deepEqual(log, [2]);
  });
  test('an allowed banner with nothing left to show is skipped', async () => {
    const out = await site.pickBanner(geoOf(snapRows, 'US'), ads, { load: loader([], new Set([2, 3])), render }); assert.equal(out.ad.id, 2);
  });
  test('a banner whose read fails is skipped, not fatal', async () => {
    const load = async (ad) => { if (ad.id === 2) throw new Error('boom'); return { slides: [{ key: 'a' }], settings: {} }; };
    const out = await site.pickBanner(geoOf(snapRows, 'DE'), ads, { load, render }); assert.equal(out.ad.id, 3);
  });
  test('at most `max` banners are tried', async () => {
    const log = []; const out = await site.pickBanner(geoOf(snapRows, 'DE'), ads, { load: loader(log, new Set()), render, max: 1 }); assert.equal(out, null); assert.deepEqual(log, [2]);
  });
  test('allowedAds filters by the banner rule and returns the list untouched without rules', () => {
    assert.deepEqual(site.allowedAds(geoOf(snapRows, 'DE'), ads).map((a) => a.id), [2, 3]);
    assert.equal(site.allowedAds(site.NO_GEO, ads), ads);
  });
});

describe('homepage banner (real router)', () => {
  test('first banner denied for a country: that country sees the second banner, everyone else the first', async () => {
    const env = createPublicEnv(); await addBanner(env.db, 'geoprobe-first', { sort: 0, deny: 'DE' }); await addBanner(env.db, 'geoprobe-second', { sort: 1 });
    const de = await html(env, '/', 'DE'); assert.ok(de.includes('partner.example.test/geoprobe-second')); assert.ok(!de.includes('partner.example.test/geoprobe-first'));
    const us = await html(env, '/', 'US'); assert.ok(us.includes('partner.example.test/geoprobe-first')); assert.ok(!us.includes('partner.example.test/geoprobe-second'));
  });
  test('first banner whose every slide is restricted for the visitor: the next banner shows instead', async () => {
    const env = createPublicEnv(); const first = await addBanner(env.db, 'geoprobe-first', { sort: 0 }); await addBanner(env.db, 'geoprobe-second', { sort: 1 });
    await slidesRepo.saveSlider(env, first.id, {}, [{ key: 'de', image: '/brand-media/ads/de.jpg', url: '/go/geoprobe-de', title: 'Geo Probe DE only', geo_allow: 'DE' }]);
    const de = await html(env, '/', 'DE'); assert.ok(de.includes('Geo Probe DE only')); assert.ok(!de.includes('partner.example.test/geoprobe-second'));
    const us = await html(env, '/', 'US'); assert.ok(!us.includes('Geo Probe DE only')); assert.ok(us.includes('partner.example.test/geoprobe-second'));
  });
  test('allow-only first banner: an unknown country falls back to the second banner', async () => {
    const env = createPublicEnv(); await addBanner(env.db, 'geoprobe-first', { sort: 0, allow: 'US' }); await addBanner(env.db, 'geoprobe-second', { sort: 1 });
    assert.ok((await html(env, '/', undefined)).includes('partner.example.test/geoprobe-second'));
    assert.ok((await html(env, '/', 'US')).includes('partner.example.test/geoprobe-first'));
  });
  test('no rules at all: the first banner only, as before', async () => {
    const env = createPublicEnv(); await addBanner(env.db, 'geoprobe-first', { sort: 0 }); await addBanner(env.db, 'geoprobe-second', { sort: 1 });
    const page = await html(env, '/', 'DE'); assert.ok(page.includes('partner.example.test/geoprobe-first')); assert.ok(!page.includes('partner.example.test/geoprobe-second'));
  });
  test('every banner hidden for the visitor: no banner, the page still renders', async () => {
    const env = createPublicEnv(); await addBanner(env.db, 'geoprobe-first', { deny: 'DE' }); await addBanner(env.db, 'geoprobe-second', { sort: 1, deny: 'DE' });
    const res = await visit(env, '/', 'DE'); assert.equal(res.status, 200); const page = await res.text();
    assert.ok(!page.includes('partner.example.test/geoprobe-first')); assert.ok(!page.includes('partner.example.test/geoprobe-second'));
  });
});

// ---------------------------------------------------------------- gap 4: hints on the hero and bar rule boxes

describe('Homepage settings: hero and bar rule boxes', () => {
  const admin = { id: 'a', role: 'super_admin', email: 'x@y.z' };
  const page = async (env) => { env.LUMMET_DB = env.db; return renderSiteSettingsPage(env, admin, null); };

  test('each of the four boxes is a labelled textarea with a placeholder, a hint and the list of groups', async () => {
    const out = await page(createPublicEnv());
    for (const k of ['hero_geo_allow', 'hero_geo_deny', 'announce_geo_allow', 'announce_geo_deny']) {
      assert.match(out, new RegExp(`<label for="${k}">`), k); assert.match(out, new RegExp(`<textarea id="${k}" name="${k}"`), k); assert.match(out, new RegExp(`aria-describedby="${k}_help"`), k);
    }
    assert.match(out, /placeholder="DE, AT, @DACH"/); assert.match(out, /placeholder="RU, @GCC"/);
    assert.match(out, /Blank = everyone\. Only visitors from these countries see the hero/);
    assert.match(out, /Blank = everyone\. Only visitors from these countries see the bar above the header/);
    assert.match(out, /Always wins\. With the box above blank this means “everyone except these”/);
    assert.ok(out.includes('@EU') && out.includes('@DACH') && out.includes('Use XX for visitors whose country is unknown'));
    assert.ok(out.includes('href="/cms/geo-check"') && out.includes('href="/cms/geo_overrides"'));
  });
  test('the summary says what the saved rule does today', async () => {
    const env = createPublicEnv(); env.LUMMET_DB = env.db;
    assert.match(await page(env), /Saved rule today: <strong>Everyone<\/strong>/);
    await setSiteSettings(env, { hero_geo_allow: 'de at', hero_geo_deny: 'ch', announce_geo_deny: 'us' });
    const out = await page(env);
    assert.ok(out.includes('Saved rule today: <strong>Only DE, AT (not CH)</strong>')); assert.ok(out.includes('Saved rule today: <strong>Everyone except US</strong>'));
    assert.ok(out.includes('>DE, AT</textarea>'));
  });
  test('the bar and link hints that were never shown in the Homepage copy list now are', async () => {
    const out = await page(createPublicEnv());
    assert.ok(out.includes('Solid blue bar above the header on every public page')); assert.ok(out.includes('Shown as a link after the text'));
  });
  test('the field helper escapes what it shows and works with no settings', () => {
    const out = geoRuleField('hero_geo_deny', { hero_geo_deny: '"><script>' });
    assert.ok(!out.includes('<script>')); assert.ok(geoRuleField('announce_geo_allow', {}).includes('name="announce_geo_allow"'));
    assert.match(geoGroupsLegend(), /^Groups: @EU/);
  });
});

// ---------------------------------------------------------------- gap 5: caching

describe('rule fingerprint and snapshot refresh', () => {
  test('no rule = no version; the same rows give the same version; any rule change gives another', () => {
    assert.equal(compileSnapshot({}).version, '');
    const a = compileSnapshot({ pages: [{ slug: 'x', geo_allow: 'DE', geo_deny: '' }] }); const b = compileSnapshot({ pages: [{ slug: 'x', geo_allow: 'DE', geo_deny: '' }] }); const c = compileSnapshot({ pages: [{ slug: 'x', geo_allow: 'AT', geo_deny: '' }] });
    assert.ok(a.version); assert.equal(a.version, b.version); assert.notEqual(a.version, c.version);
  });
  test('an edit of override text changes the version too (the cached page shows the old text otherwise)', () => {
    const rows = (title) => ({ overrides: [{ id: 1, target: 'hero', status: 'published', geo_allow: 'DE', geo_deny: '', hero_title: title }] });
    assert.notEqual(compileSnapshot(rows('Hallo')).version, compileSnapshot(rows('Servus')).version);
  });
  test('fingerprint is short, stable and URL-safe', () => { assert.match(fingerprint({ a: 1 }), /^[a-z0-9]{1,8}$/); assert.equal(fingerprint({ a: 1 }), fingerprint({ a: 1 })); });
  test('geoContext carries the version, and "" when no rule exists', async () => {
    const env = createPublicEnv(); _resetGeoSnapshot(env);
    assert.equal((await geoContext(env, request('/', 'DE'))).version, '');
    await setting(env.db, 'hero_geo_allow', 'US'); _resetGeoSnapshot(env);
    assert.ok((await geoContext(env, request('/', 'DE'))).version);
  });
  test('invalidateGeoSnapshot makes the next read load the rules again; without it the cached rules stay for the TTL', async () => {
    const env = createPublicEnv(); _resetGeoSnapshot(env);
    assert.equal((await getSnapshot(env)).snap.empty, true);
    await setting(env.db, 'hero_geo_allow', 'DE');
    assert.equal((await getSnapshot(env)).snap.empty, true);
    invalidateGeoSnapshot(env);
    assert.equal((await getSnapshot(env)).snap.empty, false);
  });
  test('saving the Homepage settings refreshes the rules at once in this isolate', async () => {
    const env = createPublicEnv(); _resetGeoSnapshot(env);
    assert.equal((await getSnapshot(env)).snap.empty, true);
    await setSiteSettings(env, { hero_geo_allow: 'DE' });
    assert.equal((await getSnapshot(env)).snap.empty, false);
  });
  test('invalidate on an environment that was never read does not throw', () => { assert.doesNotThrow(() => invalidateGeoSnapshot({})); assert.doesNotThrow(() => invalidateGeoSnapshot(undefined)); });
});

describe('page cache keys follow the rules', () => {
  test('the cache key carries the rule fingerprint next to the country bucket', async () => {
    const env = createPublicEnv(); await setting(env.db, 'hero_geo_allow', 'DE'); const cache = memoryCache(); globalThis.caches = cache; const pending = [];
    await visit(env, '/', 'DE', { pending }); await Promise.all(pending);
    const [key] = [...cache.m.keys()]; assert.match(key, /geo=DE/); assert.match(key, /gv=[a-z0-9]+/);
  });
  test('a rule change never meets a copy rendered under the old rules, even a fresh one', async () => {
    const env = createPublicEnv(); await setting(env.db, 'hero_geo_allow', 'DE,US'); const cache = memoryCache(); globalThis.caches = cache; const pending = [];
    const first = await visit(env, '/', 'DE', { pending }); await Promise.all(pending);
    assert.ok((await first.text()).includes(HERO)); assert.equal(cache.m.size, 1);
    await setSiteSettings(env, { hero_geo_deny: 'DE' }); // the hero is now hidden for DE; the copy cached a moment ago is still fresh
    const second = await visit(env, '/', 'DE', { pending }); await Promise.all(pending);
    assert.ok(!(await second.text()).includes(HERO)); assert.equal(cache.m.size, 2);
  });
  test('unchanged rules: the second visit is served from the cache under the same key', async () => {
    const env = createPublicEnv(); await setting(env.db, 'hero_geo_allow', 'DE,US'); const cache = memoryCache(); globalThis.caches = cache; const pending = [];
    await visit(env, '/', 'DE', { pending }); await Promise.all(pending);
    await visit(env, '/', 'DE', { pending }); await Promise.all(pending);
    assert.equal(cache.m.size, 1);
  });
  test('no rules: the cache key has no country and no fingerprint, as before the feature', async () => {
    const env = createPublicEnv(); const cache = memoryCache(); globalThis.caches = cache; const pending = [];
    await visit(env, '/', 'DE', { pending }); await Promise.all(pending);
    const [key] = [...cache.m.keys()]; assert.doesNotMatch(key, /geo=|gv=/);
  });
});

afterEach(() => { delete globalThis.caches; });
