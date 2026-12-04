// test/geo-site.test.js: the geo-aware public site. Snapshot and helper units, then the real router with real migrations:
// links, sections and anchors, pages and sitemap, banners and slides, hero / bar / header / footer overrides, cache buckets.
// Written without being run by the author: expect to adjust a selector or two on the first run.
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { handlePublicRoute } from '../worker/public-site/router.js';
import { loadSite } from '../worker/public-site/context.js';
import { createPublicEnv } from './support/public-env.js';
import { compileSnapshot, bucketOf, getSnapshot, geoContext, _resetGeoSnapshot, EMPTY_SNAPSHOT, TTL_MS } from '../worker/geo-snapshot.js';
import * as site from '../worker/geo-site.js';
import { slidesOf, renderAdSlider, validateSlider } from '../worker/ad-slider.js';
import * as slidesRepo from '../worker/repositories/ad-slider.js';

// ---------------------------------------------------------------- helpers

const geoOf = (rows, country) => {
  const snap = compileSnapshot(rows);
  const bucket = bucketOf(snap, country);
  return { active: !snap.empty, reliable: true, snap, visitor: country, bucket, country: bucket || country };
};
const request = (path, country, extra = {}) => new Request(`https://lummet.test${path}`, { method: 'GET', headers: country ? { 'cf-ipcountry': country } : {}, ...extra });

/** One request through the real public router, as a visitor from `country` (no country = unknown). */
async function visit(env, path, country, { pending } = {}) {
  _resetGeoSnapshot(env);
  const ctx = { waitUntil: (p) => { if (pending) pending.push(p); } };
  return handlePublicRoute({ request: request(path, country), env, ctx });
}
const html = async (env, path, country) => (await visit(env, path, country)).text();
const setting = (db, key, value) => db.prepare('INSERT INTO lummet_site_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, value).run();
const navLink = (db, o) => db.prepare('INSERT INTO lummet_nav_links (placement, label, href, visible_when, status, sort_order, geo_allow, geo_deny) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id')
  .bind(o.placement || 'header', o.label, o.href || '/pricing', o.visible_when || 'always', o.status || 'published', o.sort_order ?? 5, o.allow || null, o.deny || null).first();
const section = (db, key, title, o = {}) => db.prepare("INSERT INTO lummet_homepage_sections (section_key, kind, title, status, sort_order, geo_allow, geo_deny) VALUES (?, 'text', ?, 'published', ?, ?, ?) RETURNING id")
  .bind(key, title, o.sort_order ?? 1, o.allow || null, o.deny || null).first();
const override = (db, o) => db.prepare(`INSERT INTO lummet_geo_overrides (name, target, geo_allow, geo_deny, status, sort_order, hero_eyebrow, hero_title, hero_subtitle, hero_cta_primary_label, hero_cta_primary_href,
  announce_text, announce_link_text, announce_url, footer_text, footer_copyright, footer_note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
  .bind(o.name || 'Override', o.target, o.allow || null, o.deny || null, o.status || 'published', o.sort_order ?? 0, o.hero_eyebrow || null, o.hero_title || null, o.hero_subtitle || null,
    o.hero_cta_primary_label || null, o.hero_cta_primary_href || null, o.announce_text || null, o.announce_link_text || null, o.announce_url || null, o.footer_text || null, o.footer_copyright || null, o.footer_note || null).first();
const overrideLink = (db, id, o) => db.prepare('INSERT INTO lummet_geo_override_links (override_id, placement, label, href, visible_when, status, sort_order, geo_allow, geo_deny) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
  .bind(id, o.placement, o.label, o.href || '/pricing', o.visible_when || 'always', o.status || 'published', o.sort_order ?? 0, o.allow || null, o.deny || null).run();
const addAd = (db, name, o = {}) => db.prepare("INSERT INTO lummet_advertisements (name, placement, image_url, link_url, alt_text, status, sort_order, geo_allow, geo_deny) VALUES (?, 'homepage_banner', ?, ?, ?, 'active', 0, ?, ?) RETURNING id")
  .bind(name, o.image || `https://img.example.test/${name}.jpg`, o.link || `https://partner.example.test/${name}`, o.alt || name, o.allow || null, o.deny || null).first();
const place = (db, adId, location = 'below_header') => db.prepare("INSERT INTO lummet_banner_slots (ad_id, location, target, scope, scope_value, width, sort_order) VALUES (?, ?, '', 'all', '', 'contained', 0)").bind(adId, location).run();

const HERO = 'Build and run affiliate websites';

// ---------------------------------------------------------------- snapshot (pure)

describe('snapshot compilation', () => {
  test('no rows = an empty snapshot: no bucket, nothing active', () => {
    const snap = compileSnapshot({});
    assert.equal(snap.empty, true); assert.equal(snap.countries.size, 0);
    assert.equal(bucketOf(snap, 'DE'), ''); assert.equal(bucketOf(null, 'DE'), '');
    assert.equal(EMPTY_SNAPSHOT.empty, true);
  });
  test('rows that carry only blank rules still count as empty', () => {
    const snap = compileSnapshot({ nav: [{ id: 1, geo_allow: '', geo_deny: '' }], pages: [{ slug: 'about', geo_allow: null, geo_deny: null }] });
    assert.equal(snap.empty, true);
  });
  test('rules are indexed by id, key, slug and slide, and the mentioned countries are collected', () => {
    const snap = compileSnapshot({
      nav: [{ id: 3, geo_allow: 'DE', geo_deny: '' }],
      sections: [{ id: 7, section_key: 'faq', geo_allow: '', geo_deny: 'US' }],
      pages: [{ slug: 'about', geo_allow: 'AT', geo_deny: '' }],
      ads: [{ id: 9, geo_allow: '', geo_deny: 'FR' }],
      slides: [{ ad_id: 9, slide_key: 'a', geo_allow: 'SE', geo_deny: '' }],
      settings: { hero_geo_allow: 'NO', hero_geo_deny: '', announce_geo_allow: '', announce_geo_deny: 'IT' }
    });
    assert.ok(snap.nav.has(3) && snap.sectionsById.has(7) && snap.sectionsByKey.has('faq') && snap.pages.has('about') && snap.ads.has(9) && snap.slides.has('9|a'));
    assert.deepEqual([...snap.countries].sort(), ['AT', 'DE', 'FR', 'IT', 'NO', 'SE', 'US']);
    assert.equal(snap.empty, false);
  });
  test('an override alone makes the snapshot active, and its links hang under it', () => {
    const snap = compileSnapshot({ overrides: [{ id: 1, target: 'header', status: 'published', geo_allow: 'DE', geo_deny: '' }], links: [{ override_id: 1, placement: 'header', label: 'A', href: '/a', geo_allow: 'AT', geo_deny: '' }] });
    assert.equal(snap.empty, false); assert.equal(snap.overrides[0].links.length, 1);
    assert.deepEqual([...snap.countries].sort(), ['AT', 'DE']);
  });
  test('bucket: the visitor country if some rule mentions it, else one shared other-bucket', () => {
    const snap = compileSnapshot({ pages: [{ slug: 'x', geo_allow: 'DE', geo_deny: '' }] });
    assert.equal(bucketOf(snap, 'DE'), 'DE'); assert.equal(bucketOf(snap, 'FR'), '-'); assert.equal(bucketOf(snap, 'XX'), '-');
  });
});

describe('snapshot cache', () => {
  test('rules are read once inside the TTL and again after it', async () => {
    const env = createPublicEnv(); _resetGeoSnapshot(env);
    let reads = 0; const real = env.LUMMET_DB.batch.bind(env.LUMMET_DB);
    env.LUMMET_DB.batch = async (s) => { if (s.some((x) => /lummet_geo_overrides/.test(x._sql || ''))) reads++; return real(s); };
    const t0 = 1_000_000;
    await getSnapshot(env, { now: t0 }); await getSnapshot(env, { now: t0 + TTL_MS - 1 }); assert.equal(reads, 1);
    await getSnapshot(env, { now: t0 + TTL_MS + 1 }); assert.equal(reads, 2);
  });
  test('a database without migration 0121 means no rules, and the page is still cacheable', async () => {
    const env = createPublicEnv(); _resetGeoSnapshot(env);
    env.db._exec('DROP TABLE lummet_geo_override_links'); env.db._exec('DROP TABLE lummet_geo_overrides');
    const { snap, reliable } = await getSnapshot(env); assert.equal(reliable, true); assert.equal(snap.empty, true);
  });
  test('an unreadable database is reported as unreliable, with no rules', async () => {
    const env = createPublicEnv(); _resetGeoSnapshot(env);
    const real = env.LUMMET_DB; const broken = new Proxy(real, { get: (t, k) => (k === 'batch' ? async () => { throw new Error('D1 exploded'); } : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
    const e = { ...env, LUMMET_DB: broken }; _resetGeoSnapshot(e);
    const log = console.error; console.error = () => {};
    try { const r = await getSnapshot(e); assert.equal(r.reliable, false); assert.equal(r.snap.empty, true); } finally { console.error = log; }
  });
  test('a failed refresh serves the last good snapshot', async () => {
    const env = createPublicEnv(); _resetGeoSnapshot(env);
    await env.db.prepare("UPDATE lummet_pages SET geo_deny = 'DE' WHERE slug = 'about'").run();
    const first = await getSnapshot(env, { now: 5_000_000 }); assert.equal(first.snap.pages.has('about'), true);
    const real = env.LUMMET_DB.batch.bind(env.LUMMET_DB); env.LUMMET_DB.batch = async () => { throw new Error('D1 exploded'); };
    const log = console.error; console.error = () => {};
    try { const later = await getSnapshot(env, { now: 5_000_000 + TTL_MS + 10 }); assert.equal(later.reliable, true); assert.equal(later.snap.pages.has('about'), true); } finally { console.error = log; env.LUMMET_DB.batch = real; }
  });
  test('geoContext: country from the request, bucket from the rules', async () => {
    const env = createPublicEnv(); _resetGeoSnapshot(env);
    await env.db.prepare("UPDATE lummet_pages SET geo_allow = 'DE' WHERE slug = 'about'").run();
    const de = await geoContext(env, request('/', 'de')); assert.deepEqual([de.active, de.visitor, de.bucket, de.country], [true, 'DE', 'DE', 'DE']);
    const fr = await geoContext(env, request('/', 'FR')); assert.deepEqual([fr.visitor, fr.bucket, fr.country], ['FR', '-', '-']);
    const none = await geoContext(env, request('/')); assert.equal(none.visitor, 'XX');
  });
});

// ---------------------------------------------------------------- helpers (pure)

describe('apply helpers with no rules', () => {
  test('everything passes through untouched', () => {
    const links = [{ id: 1, placement: 'header', label: 'A', href: '/a' }];
    assert.equal(site.filterNav(site.NO_GEO, links), links); assert.equal(site.filterNav(null, links), links);
    assert.equal(site.applyOverrideLinks(site.NO_GEO, links), links);
    const s = { hero_title: 'T' }; assert.equal(site.applySettings(site.NO_GEO, s), s);
    assert.equal(site.pageAllowed(site.NO_GEO, 'about'), true); assert.equal(site.adAllowed(site.NO_GEO, 1), true);
    assert.equal(site.pickOverride(site.NO_GEO, 'hero'), null);
  });
});

describe('apply helpers with rules', () => {
  const rows = {
    nav: [{ id: 1, geo_allow: 'DE', geo_deny: '' }, { id: 2, geo_allow: '', geo_deny: 'DE' }],
    sections: [{ id: 5, section_key: 'faq', geo_allow: 'US', geo_deny: '' }],
    pages: [{ slug: 'about', geo_allow: '', geo_deny: 'DE' }],
    ads: [{ id: 9, geo_allow: '', geo_deny: 'DE' }],
    settings: { hero_geo_allow: 'US', hero_geo_deny: '', announce_geo_allow: '', announce_geo_deny: 'DE' }
  };
  test('links: allow list, deny list, and untouched links', () => {
    const links = [{ id: 1 }, { id: 2 }, { id: 3 }];
    assert.deepEqual(site.filterNav(geoOf(rows, 'DE'), links).map((l) => l.id), [1, 3]);
    assert.deepEqual(site.filterNav(geoOf(rows, 'US'), links).map((l) => l.id), [2, 3]);
  });
  test('sections and the anchors that point at them', () => {
    assert.deepEqual(site.filterSections(geoOf(rows, 'DE'), [{ id: 5 }, { id: 6 }]).map((r) => r.id), [6]);
    assert.deepEqual(site.filterSections(geoOf(rows, 'US'), [{ id: 5 }, { id: 6 }]).map((r) => r.id), [5, 6]);
    assert.deepEqual(site.filterAnchors(geoOf(rows, 'DE'), [{ section_key: 'faq' }, { section_key: 'other' }]).map((r) => r.section_key), ['other']);
  });
  test('pages, slugs and banners', () => {
    assert.equal(site.pageAllowed(geoOf(rows, 'DE'), 'about'), false); assert.equal(site.pageAllowed(geoOf(rows, 'US'), 'about'), true); assert.equal(site.pageAllowed(geoOf(rows, 'DE'), 'other'), true);
    assert.deepEqual([...site.allowedSlugs(geoOf(rows, 'DE'), new Set(['about', 'other']))], ['other']);
    assert.equal(site.adAllowed(geoOf(rows, 'DE'), 9), false); assert.equal(site.adAllowed(geoOf(rows, 'FR'), 9), true);
  });
  test('hero and bar rules blank the hero title / bar text for restricted countries', () => {
    const base = { hero_title: 'H', announce_text: 'A' };
    assert.deepEqual(site.applySettings(geoOf(rows, 'DE'), base), { hero_title: '', announce_text: '' });
    assert.deepEqual(site.applySettings(geoOf(rows, 'US'), base), { hero_title: 'H', announce_text: 'A' });
    assert.equal(base.hero_title, 'H'); // the stored settings object is never mutated
  });
  test('overrides: first published match by order wins; drafts and other countries are ignored', () => {
    const o = (id, allow, status = 'published', title = `t${id}`) => ({ id, target: 'hero', status, geo_allow: allow, geo_deny: '', hero_title: title });
    const geo = geoOf({ overrides: [o(1, 'US', 'draft'), o(2, 'DE'), o(3, 'DE')] }, 'DE');
    assert.equal(site.pickOverride(geo, 'hero').id, 2); assert.equal(site.pickOverride(geo, 'footer'), null);
    assert.equal(site.pickOverride(geoOf({ overrides: [o(2, 'DE')] }, 'FR'), 'hero'), null);
  });
  test('hero override replaces filled fields only; a blank field keeps the default; it beats a restriction on the default hero', () => {
    const geo = geoOf({ overrides: [{ id: 1, target: 'hero', status: 'published', geo_allow: 'DE', geo_deny: '', hero_title: 'Hallo', hero_subtitle: '  ', hero_cta_primary_label: 'Los' }], settings: { hero_geo_allow: 'US' } }, 'DE');
    const out = site.applySettings(geo, { hero_title: 'Hello', hero_subtitle: 'Sub', hero_cta_primary_label: 'Go', hero_cta_primary_href: '/pricing' });
    assert.deepEqual([out.hero_title, out.hero_subtitle, out.hero_cta_primary_label, out.hero_cta_primary_href], ['Hallo', 'Sub', 'Los', '/pricing']);
  });
  test('header override replaces a placement it defines and leaves the others; footer likewise', () => {
    const geo = geoOf({
      overrides: [{ id: 1, target: 'header', status: 'published', geo_allow: 'DE', geo_deny: '' }, { id: 2, target: 'footer', status: 'published', geo_allow: 'DE', geo_deny: '' }],
      links: [
        { override_id: 1, placement: 'header', label: 'Preise', href: '/pricing', visible_when: 'always' },
        { override_id: 1, placement: 'header', label: 'Nur AT', href: '/at', geo_allow: 'AT' },
        { override_id: 2, placement: 'footer_legal', label: 'Impressum', href: '/impressum' },
        { override_id: 1, placement: 'footer_legal', label: 'Wrong owner for target', href: '/x' }
      ]
    }, 'DE');
    const defaults = [
      { placement: 'header', label: 'Brands', href: '/brands', visible_when: 'always' }, { placement: 'header_cta', label: 'Sign in', href: '/login', visible_when: 'always' },
      { placement: 'footer_legal', label: 'Privacy', href: '/privacy', visible_when: 'always' }, { placement: 'footer_company', label: 'About', href: '/about', visible_when: 'always' }
    ];
    const out = site.applyOverrideLinks(geo, defaults);
    assert.deepEqual(out.filter((l) => l.placement === 'header').map((l) => l.label), ['Preise']); // 'Nur AT' has its own country rule
    assert.ok(out.some((l) => l.placement === 'header_cta' && l.label === 'Sign in')); assert.ok(out.some((l) => l.placement === 'footer_company'));
    assert.deepEqual(out.filter((l) => l.placement === 'footer_legal').map((l) => l.label), ['Impressum']);
  });
  test('an override with no links for a placement keeps the default links', () => {
    const geo = geoOf({ overrides: [{ id: 1, target: 'header', status: 'published', geo_allow: 'DE', geo_deny: '' }], links: [] }, 'DE');
    const defaults = [{ placement: 'header', label: 'Brands', href: '/brands' }];
    assert.deepEqual(site.applyOverrideLinks(geo, defaults), defaults);
  });
});

describe('check a country (pure)', () => {
  const listed = {
    nav: [{ placement: 'header', name: 'Brands', geo_allow: 'DE', geo_deny: '' }], sections: [{ name: 'FAQ', geo_allow: '', geo_deny: 'DE' }], pages: [{ name: 'About', geo_allow: '', geo_deny: 'DE' }],
    ads: [{ name: 'Spring', geo_allow: 'US', geo_deny: '' }], slides: [{ name: 'Spring: first', geo_allow: 'SE', geo_deny: '' }],
    settings: { hero_geo_allow: 'US' }, overrides: [{ id: 1, name: 'DE hero', target: 'hero', status: 'published', sort_order: 0, geo_allow: 'DE', geo_deny: '' }, { id: 2, name: 'Draft', target: 'footer', status: 'draft', sort_order: 0, geo_allow: 'DE', geo_deny: '' }]
  };
  test('lists shown / hidden per element and the winning published override', () => {
    const rows = site.checkCountry('de', listed); const by = (g) => rows.filter((r) => r.group.startsWith(g));
    assert.equal(by('Link')[0].state, 'shown'); assert.equal(by('Homepage section')[0].state, 'hidden'); assert.equal(by('Page')[0].state, 'hidden');
    assert.equal(by('Banner')[0].state, 'hidden'); assert.equal(by('Banner slide')[0].state, 'hidden'); assert.equal(by('Hero')[0].state, 'hidden');
    assert.equal(by('Override').length, 1); assert.equal(by('Override')[0].state, 'override'); assert.match(by('Override')[0].name, /DE hero \(hero\)/);
  });
  test('a country no rule mentions sees the allowed-for-everyone items only', () => {
    const rows = site.checkCountry('FR', listed);
    assert.equal(rows.find((r) => r.group === 'Homepage section').state, 'shown'); assert.equal(rows.find((r) => r.group === 'Link (header)').state, 'hidden');
    assert.ok(!rows.some((r) => r.group === 'Override'));
  });
});

// ---------------------------------------------------------------- slides and banners (unit)

describe('per-slide countries', () => {
  const stored = [{ key: 'a', image: '/brand-media/ads/a.jpg', url: '/p/a', geo_allow: 'DE' }, { key: 'b', image: '/brand-media/ads/b.jpg', url: '/p/b', geo_deny: 'DE' }, { key: 'c', image: '/brand-media/ads/c.jpg', url: '/p/c' }];
  test('with no country every slide stays (editor preview); with one, restricted slides drop out', () => {
    assert.equal(slidesOf({}, stored, null).length, 3);
    assert.deepEqual(slidesOf({}, stored, null, 'DE').map((s) => s.key), ['a', 'c']);
    assert.deepEqual(slidesOf({}, stored, null, 'FR').map((s) => s.key), ['b', 'c']);
  });
  test('a banner whose slides are all restricted renders nothing', () => {
    const only = [{ key: 'a', image: '/brand-media/ads/a.jpg', url: '/p/a', geo_allow: 'DE' }];
    assert.equal(renderAdSlider({ ad: { id: 1, name: 'x' }, slides: only, settings: {}, country: 'FR' }), '');
    assert.ok(renderAdSlider({ ad: { id: 1, name: 'x' }, slides: only, settings: {}, country: 'DE' }).includes('/brand-media/ads/a.jpg'));
  });
  test('validateSlider expands groups, keeps codes, rejects junk, and stores nothing for a blank rule', () => {
    const slide = (o) => ({ key: 'a', image: '/brand-media/ads/a.jpg', url: '/p/a', ...o });
    const ok = validateSlider({ slides: [slide({ geo_allow: '@DACH', geo_deny: 'ch' })] });
    assert.ok(ok.ok, ok.errors.join()); assert.equal(ok.slides[0].geo_allow, 'DE,AT,CH'); assert.equal(ok.slides[0].geo_deny, 'CH');
    const bad = validateSlider({ slides: [slide({ geo_allow: 'Germany' })] }); assert.equal(bad.ok, false); assert.match(bad.errors.join(' '), /Slide 1/); assert.match(bad.errors.join(' '), /Germany/);
    const blank = validateSlider({ slides: [slide({ geo_allow: '  ' })] }); assert.ok(blank.ok); assert.ok(!('geo_allow' in blank.slides[0]) || !blank.slides[0].geo_allow);
  });
});

// ---------------------------------------------------------------- the real public site

describe('with no rules the site is exactly as before', () => {
  test('same page for every country, no geo in the cache key, normal cache header', async () => {
    const env = createPublicEnv(); const puts = []; const pending = [];
    globalThis.caches = { default: { async match() { return undefined; }, async put(k) { puts.push(k.url); } } };
    try {
      const a = await visit(env, '/', 'DE', { pending }); const b = await visit(env, '/', 'US', { pending }); await Promise.all(pending);
      assert.equal(a.status, 200); assert.equal(b.status, 200);
      const [ta, tb] = [await a.text(), await b.text()]; assert.ok(ta.includes(HERO) && tb.includes(HERO)); assert.equal(ta.length, tb.length);
      assert.ok(puts.length >= 1 && puts.every((u) => !/geo=/.test(u)), puts.join());
      assert.ok(!/private/.test(a.headers.get('cache-control') || ''));
    } finally { delete globalThis.caches; }
  });
});

describe('links, sections and anchors', () => {
  test('a restricted header link shows only to its countries', async () => {
    const env = createPublicEnv();
    await navLink(env.db, { label: 'Geo Probe Menu', allow: 'DE,AT' });
    assert.ok((await html(env, '/', 'DE')).includes('Geo Probe Menu'));
    assert.ok(!(await html(env, '/', 'US')).includes('Geo Probe Menu'));
    assert.ok(!(await html(env, '/', undefined)).includes('Geo Probe Menu')); // unknown country is not in an allow list
  });
  test('deny list: everyone except', async () => {
    const env = createPublicEnv();
    await navLink(env.db, { label: 'Geo Probe Menu', deny: 'US' });
    assert.ok(!(await html(env, '/', 'US')).includes('Geo Probe Menu')); assert.ok((await html(env, '/', 'DE')).includes('Geo Probe Menu')); assert.ok((await html(env, '/', undefined)).includes('Geo Probe Menu'));
  });
  test('a restricted footer link is hidden the same way', async () => {
    const env = createPublicEnv();
    await navLink(env.db, { placement: 'footer_company', label: 'Geo Probe Footer', deny: 'DE' });
    assert.ok(!(await html(env, '/', 'DE')).includes('Geo Probe Footer')); assert.ok((await html(env, '/', 'FR')).includes('Geo Probe Footer'));
  });
  test('a restricted section is left out, and the link to its anchor goes with it', async () => {
    const env = createPublicEnv();
    await section(env.db, 'geo-probe', 'Geo Probe Section', { allow: 'US' });
    await navLink(env.db, { label: 'Probe Anchor', href: '/#geo-probe' });
    const us = await html(env, '/', 'US'); assert.ok(us.includes('Geo Probe Section')); assert.ok(us.includes('Probe Anchor'));
    const de = await html(env, '/', 'DE'); assert.ok(!de.includes('Geo Probe Section')); assert.ok(!de.includes('Probe Anchor'));
  });
  test('sections and links with no rule are untouched for every country', async () => {
    const env = createPublicEnv();
    await section(env.db, 'geo-probe', 'Geo Probe Section', { allow: 'US' });
    const de = await html(env, '/', 'DE'); assert.ok(de.includes('Questions, answered')); assert.ok(de.includes('Brands already running on Lummet'));
  });
});

describe('pages and sitemap', () => {
  test('a restricted page answers 404 for other countries and is left out of their sitemap', async () => {
    const env = createPublicEnv();
    await env.db.prepare("UPDATE lummet_pages SET geo_allow = 'US' WHERE slug = 'start-affiliate-business'").run();
    assert.equal((await visit(env, '/p/start-affiliate-business', 'US')).status, 200);
    assert.equal((await visit(env, '/p/start-affiliate-business', 'DE')).status, 404);
    assert.equal((await visit(env, '/p/start-affiliate-business', undefined)).status, 404);
    assert.ok((await html(env, '/sitemap.xml', 'US')).includes('/p/start-affiliate-business'));
    assert.ok(!(await html(env, '/sitemap.xml', 'DE')).includes('/p/start-affiliate-business'));
    assert.ok((await html(env, '/sitemap.xml', 'DE')).includes('/p/affiliate-niches')); // other pages stay
  });
  test('links to a hidden page hide by themselves (the page leaves the live slugs)', async () => {
    const env = createPublicEnv();
    await env.db.prepare("UPDATE lummet_pages SET geo_deny = 'DE' WHERE slug = 'about'").run();
    for (const [country, expected] of [['DE', false], ['US', true]]) {
      const geo = await geoContext(env, request('/', country)); const ctx = await loadSite(env, new URL('https://lummet.test/'), { geo });
      assert.equal(ctx.counts.pageSlugs.has('about'), expected, country);
    }
  });
  test('the 404 page itself still renders for a restricted visitor', async () => {
    const env = createPublicEnv();
    await env.db.prepare("UPDATE lummet_pages SET geo_deny = 'DE' WHERE slug = 'about'").run();
    const res = await visit(env, '/about', 'DE'); assert.equal(res.status, 404); assert.ok((await res.text()).length > 200);
  });
});

describe('hero', () => {
  test('a hero rule hides the hero title for other countries', async () => {
    const env = createPublicEnv(); await setting(env.db, 'hero_geo_allow', 'US');
    assert.ok((await html(env, '/', 'US')).includes(HERO)); assert.ok(!(await html(env, '/', 'DE')).includes(HERO));
  });
  test('a hero override replaces filled fields for its countries and keeps the rest', async () => {
    const env = createPublicEnv();
    await override(env.db, { target: 'hero', allow: 'DE,AT', hero_title: 'Affiliate-Websites aus einer Hand' });
    const de = await html(env, '/', 'DE'); assert.ok(de.includes('Affiliate-Websites aus einer Hand')); assert.ok(!de.includes(HERO));
    assert.ok(de.includes('SEO-ready sites')); // the subtitle was left blank in the override: the default stays
    const us = await html(env, '/', 'US'); assert.ok(us.includes(HERO)); assert.ok(!us.includes('Affiliate-Websites aus einer Hand'));
  });
  test('a draft override is not shown, and an override wins over a restriction on the default hero', async () => {
    const env = createPublicEnv();
    await override(env.db, { target: 'hero', allow: 'DE', hero_title: 'Draft Title', status: 'draft' });
    assert.ok(!(await html(env, '/', 'DE')).includes('Draft Title'));
    await override(env.db, { target: 'hero', allow: 'DE', hero_title: 'Published Title' }); await setting(env.db, 'hero_geo_allow', 'US');
    assert.ok((await html(env, '/', 'DE')).includes('Published Title'));
    assert.ok(!(await html(env, '/', 'FR')).includes(HERO)); // restricted to US, no override for FR
  });
  test('two overrides for one country: the lower order wins', async () => {
    const env = createPublicEnv();
    await override(env.db, { target: 'hero', allow: 'DE', hero_title: 'Second', sort_order: 5 }); await override(env.db, { target: 'hero', allow: 'DE', hero_title: 'First', sort_order: 1 });
    const de = await html(env, '/', 'DE'); assert.ok(de.includes('First')); assert.ok(!de.includes('Second'));
  });
});

describe('bar above the header', () => {
  test('a bar rule hides the bar; an override swaps its text', async () => {
    const env = createPublicEnv(); await setting(env.db, 'announce_text', 'Geo Probe Bar Default');
    assert.ok((await html(env, '/', 'DE')).includes('Geo Probe Bar Default'));
    await setting(env.db, 'announce_geo_deny', 'DE');
    assert.ok(!(await html(env, '/', 'DE')).includes('Geo Probe Bar Default')); assert.ok((await html(env, '/', 'US')).includes('Geo Probe Bar Default'));
    await override(env.db, { target: 'announce', allow: 'DE', announce_text: 'Geo Probe Bar Deutsch' });
    const de = await html(env, '/', 'DE'); assert.ok(de.includes('Geo Probe Bar Deutsch')); assert.ok(!de.includes('Geo Probe Bar Default'));
  });
  test('an override can show a bar where the default has none', async () => {
    const env = createPublicEnv();
    await override(env.db, { target: 'announce', allow: 'AT', announce_text: 'Nur fuer Oesterreich' });
    assert.ok((await html(env, '/', 'AT')).includes('Nur fuer Oesterreich')); assert.ok(!(await html(env, '/', 'DE')).includes('Nur fuer Oesterreich'));
  });
});

describe('header and footer overrides', () => {
  test('a header override replaces the menu links for its countries (same link format as Navigation links)', async () => {
    const env = createPublicEnv();
    const { id } = await override(env.db, { target: 'header', allow: 'DE' });
    await overrideLink(env.db, id, { placement: 'header', label: 'Geo Probe Preise', href: '/pricing' });
    const de = await html(env, '/', 'DE'); assert.ok(de.includes('Geo Probe Preise'));
    const us = await html(env, '/', 'US'); assert.ok(!us.includes('Geo Probe Preise'));
    assert.ok(!de.includes('>Start an Affiliate Business<')); // the default menu placement was replaced
    assert.ok(de.includes('Get a Demo')); // header buttons were not defined by the override: they stay
  });
  test('a header override link with its own country rule respects it', async () => {
    const env = createPublicEnv();
    const { id } = await override(env.db, { target: 'header', allow: '@DACH' });
    await overrideLink(env.db, id, { placement: 'header', label: 'Geo Probe Alle', href: '/pricing' });
    await overrideLink(env.db, id, { placement: 'header', label: 'Geo Probe Nur AT', href: '/pricing', allow: 'AT' });
    const de = await html(env, '/', 'DE'); assert.ok(de.includes('Geo Probe Alle')); assert.ok(!de.includes('Geo Probe Nur AT'));
    assert.ok((await html(env, '/', 'AT')).includes('Geo Probe Nur AT'));
  });
  test('a footer override replaces a column and the footer text', async () => {
    const env = createPublicEnv();
    const { id } = await override(env.db, { target: 'footer', allow: 'DE', footer_text: 'Geo Probe Fusszeile' });
    await overrideLink(env.db, id, { placement: 'footer_legal', label: 'Geo Probe Impressum', href: '/privacy', visible_when: 'always' });
    const de = await html(env, '/', 'DE'); assert.ok(de.includes('Geo Probe Impressum')); assert.ok(de.includes('Geo Probe Fusszeile'));
    const us = await html(env, '/', 'US'); assert.ok(!us.includes('Geo Probe Impressum')); assert.ok(!us.includes('Geo Probe Fusszeile'));
  });
  test('a default link restricted for the visitor is not brought back by an override of another placement', async () => {
    const env = createPublicEnv();
    await navLink(env.db, { label: 'Geo Probe Menu', deny: 'DE' });
    const { id } = await override(env.db, { target: 'footer', allow: 'DE' });
    await overrideLink(env.db, id, { placement: 'footer_legal', label: 'Geo Probe Impressum', href: '/privacy' });
    assert.ok(!(await html(env, '/', 'DE')).includes('Geo Probe Menu'));
  });
});

describe('banners', () => {
  test('a whole banner placed below the header is restricted by country', async () => {
    const env = createPublicEnv(); const { id } = await addAd(env.db, 'geoprobe-wide', { deny: 'DE' }); await place(env.db, id);
    assert.ok((await html(env, '/', 'US')).includes('partner.example.test/geoprobe-wide'));
    assert.ok(!(await html(env, '/', 'DE')).includes('partner.example.test/geoprobe-wide'));
  });
  test('allow-only banner: unknown country does not see it', async () => {
    const env = createPublicEnv(); const { id } = await addAd(env.db, 'geoprobe-only', { allow: 'US' }); await place(env.db, id);
    assert.ok((await html(env, '/', 'US')).includes('geoprobe-only')); assert.ok(!(await html(env, '/', undefined)).includes('geoprobe-only'));
  });
  test('a restricted slide is dropped from a banner that still has other slides', async () => {
    const env = createPublicEnv(); const { id } = await addAd(env.db, 'geoprobe-slides'); await place(env.db, id);
    await slidesRepo.saveSlider(env, id, {}, [
      { key: 'de', image: '/brand-media/ads/de.jpg', url: '/go/geoprobe-de', title: 'Geo Probe DE slide', geo_allow: 'DE' },
      { key: 'all', image: '/brand-media/ads/all.jpg', url: '/go/geoprobe-all', title: 'Geo Probe everyone slide' }
    ]);
    const de = await html(env, '/', 'DE'); assert.ok(de.includes('Geo Probe DE slide')); assert.ok(de.includes('Geo Probe everyone slide'));
    const us = await html(env, '/', 'US'); assert.ok(!us.includes('Geo Probe DE slide')); assert.ok(us.includes('Geo Probe everyone slide'));
  });
  test('a banner whose every slide is restricted for the visitor is left out entirely', async () => {
    const env = createPublicEnv(); const { id } = await addAd(env.db, 'geoprobe-none'); await place(env.db, id);
    await slidesRepo.saveSlider(env, id, {}, [{ key: 'de', image: '/brand-media/ads/de.jpg', url: '/go/geoprobe-de', title: 'Geo Probe DE only', geo_allow: 'DE' }]);
    assert.ok((await html(env, '/', 'DE')).includes('Geo Probe DE only')); assert.ok(!(await html(env, '/', 'US')).includes('Geo Probe DE only'));
  });
});

describe('router cache and headers', () => {
  test('one cached copy per mentioned country plus one for all others, and a private cache header', async () => {
    const env = createPublicEnv(); await env.db.prepare("UPDATE lummet_pages SET geo_allow = 'DE' WHERE slug = 'about'").run();
    const puts = []; const pending = [];
    globalThis.caches = { default: { async match() { return undefined; }, async put(k) { puts.push(k.url); } } };
    try {
      const de = await visit(env, '/', 'DE', { pending }); await visit(env, '/', 'FR', { pending }); await visit(env, '/', 'BR', { pending }); await Promise.all(pending);
      assert.ok(puts.some((u) => /geo=DE/.test(u))); assert.ok(puts.filter((u) => /geo=-/.test(u)).length >= 1); assert.ok(!puts.some((u) => /geo=(FR|BR)/.test(u)));
      assert.match(de.headers.get('cache-control'), /private/);
    } finally { delete globalThis.caches; }
  });
  test('rules that cannot be read: the page renders, is private, and is stored nowhere', async () => {
    const env = createPublicEnv(); const real = env.LUMMET_DB; const puts = []; const pending = [];
    const broken = new Proxy(real, { get: (t, k) => (k === 'batch' ? async (s) => { if (s.some((x) => /lummet_geo_overrides/.test(x._sql || ''))) throw new Error('D1 exploded'); return t.batch(s); } : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
    const e = { ...env, LUMMET_DB: broken }; _resetGeoSnapshot(e);
    globalThis.caches = { default: { async match() { return undefined; }, async put(k) { puts.push(k.url); } } };
    const log = console.error; console.error = () => {};
    try {
      const res = await handlePublicRoute({ request: request('/', 'DE'), env: e, ctx: { waitUntil: (p) => pending.push(p) } }); await Promise.all(pending);
      assert.equal(res.status, 200); assert.match(res.headers.get('cache-control'), /no-store/); assert.equal(puts.length, 0);
    } finally { console.error = log; delete globalThis.caches; }
  });
});

afterEach(() => { delete globalThis.caches; });
