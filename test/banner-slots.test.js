// test/banner-slots.test.js — reusable banners placed anywhere: above / below the header, above the footer, behind the hero,
// around and behind homepage sections, per page type or path; staff pickers; fail-soft rendering.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../worker/index.js';
import { handlePublicRoute } from '../worker/public-site/router.js';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import { seedFixtures, FIXTURE_PASSWORDS } from './support/fixtures.js';
import { authenticateAdmin } from '../worker/auth.js';
import { createAssets, get } from './support/public-env.js';
import { validateSlots, pathMatches, scopeOf, decorateSections, NO_BANNERS } from '../worker/banner-slots.js';
import { renderAdSlider } from '../worker/ad-slider.js';
import * as repo from '../worker/repositories/ad-slider.js';
import { AD_SLOTS_CLIENT, SECTION_BANNERS_CLIENT } from '../worker/views/pages/banner-slots-client.js';

const be32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const png = (w, h) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...be32(w), ...be32(h), 8, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
function fakeR2() {
  const m = new Map();
  return { m, async put(k, v, o) { m.set(k, { body: v, o }); }, async get(k) { const e = m.get(k); return e ? { body: e.body, httpMetadata: e.o?.httpMetadata } : null; }, async head(k) { const e = m.get(k); return e ? { size: e.body.length } : null; }, async delete(k) { m.delete(k); } };
}



async function setup() {
  const db = createTestDb(); applyMigrations(db); await seedFixtures(db);
  const env = { LUMMET_DB: db, db, ASSETS: createAssets(), PLATFORM_MEDIA: fakeR2(), CONTACT_EMAIL: 'hello@example.test', CREDENTIAL_KEK: btoa('k'.repeat(32)) };
  const r = await authenticateAdmin(env, 'superAdmin@example.com', FIXTURE_PASSWORDS.superAdmin, 'ip-1');
  const call = (method, path, { json, sid = r.sessionId } = {}) => worker.fetch(new Request(`https://lummet.test${path}`, { method, redirect: 'manual', headers: { ...(sid ? { Cookie: `lummet_session=${sid}` } : {}), ...(json ? { 'content-type': 'application/json' } : {}) }, body: json ? JSON.stringify(json) : undefined }), env, { waitUntil() {} });
  return { env, db, call };
}
const page = async (env, path) => (await get(handlePublicRoute, env, path)).text();
const banner = async (db, { name = 'Promo', status = 'active', start = null, end = null, slides = 1 } = {}) => {
  const id = (await db.prepare("INSERT INTO lummet_advertisements (name, placement, status, start_date, end_date) VALUES (?, 'slots', ?, ?, ?) RETURNING id").bind(name, status, start, end).first()).id;
  await repo.saveSlider({ LUMMET_DB: db }, id, {}, Array.from({ length: slides }, (_, i) => ({ key: `s${i}`, image: `/brand-media/ads/${name}-${i}.jpg`, url: `/go/${name}-${i}`, title: `${name} headline ${i}` })));
  return id;
};
const slot = (db, adId, o = {}) => db.prepare('INSERT INTO lummet_banner_slots (ad_id, location, target, scope, scope_value, width, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(adId, o.location || 'below_header', o.target || '', o.scope || 'all', o.scope_value || '', o.width || 'contained', o.sort_order || 0).run();
const section = (db, key, title = 'Features', order = 1) => db.prepare("INSERT INTO lummet_homepage_sections (section_key, kind, title, status, sort_order) VALUES (?, 'text', ?, 'published', ?)").bind(key, title, order).run();
const at = (html, needle) => { const i = html.indexOf(needle); assert.ok(i >= 0, `missing: ${needle}`); return i; };

describe('validation', () => {
  test('locations, scopes, paths, sections and widths are allow-listed', () => {
    const ok = validateSlots([{ location: 'below_header', scope: 'insights', width: 'full', sort_order: 3 }, { location: 'section_after', target: 'features' }, { location: 'above_footer', scope: 'path', scope_value: '/insights/*' }]);
    assert.ok(ok.ok, ok.errors.join()); assert.deepEqual(ok.slots[1], { location: 'section_after', target: 'features', scope: 'home', scope_value: '', width: 'contained', sort_order: 0 });
    const e = (x) => validateSlots([x]).errors.join(' | ');
    assert.match(e({ location: 'nowhere' }), /choose where/); assert.match(e({ location: 'below_header', scope: 'everything' }), /choose which pages/);
    assert.match(e({ location: 'below_header', scope: 'path', scope_value: 'insights' }), /must start with \//); assert.match(e({ location: 'below_header', scope: 'path', scope_value: '/a b' }), /must start with \//);
    assert.match(e({ location: 'below_header', scope: 'path', scope_value: '/<script>' }), /must start with \//); assert.match(e({ location: 'section_before', target: 'Bad Key!' }), /choose the homepage section/);
    assert.match(validateSlots(Array.from({ length: 41 }, () => ({ location: 'below_header' }))).errors.join(), /At most 40/);
    assert.equal(validateSlots([{ location: 'below_header', width: 'huge' }]).slots[0].width, 'contained');
    assert.equal(validateSlots([{ location: 'hero_background', scope: 'insights' }]).slots[0].scope, 'home');
  });
  test('path matching: exact, or prefix with a trailing *; template to page-type', () => {
    assert.ok(pathMatches('/pricing', '/pricing')); assert.ok(!pathMatches('/pricing', '/pricing/x')); assert.ok(pathMatches('/insights/*', '/insights/a')); assert.ok(!pathMatches('/insights/*', '/pricing')); assert.ok(!pathMatches('insights', '/insights'));
    assert.equal(scopeOf('insights'), 'insights'); assert.equal(scopeOf('home'), 'home'); assert.equal(scopeOf('404'), ''); assert.equal(scopeOf('all'), '');
  });
});

describe('background mode markup', () => {
  test('decorative: aria-hidden, no links, no text, no controls, no ad label, still rotates', () => {
    const out = renderAdSlider({ ad: { id: 4, name: 'B' }, slides: [{ key: 'a', image: '/brand-media/ads/a.jpg', url: '/x', title: 'T', cta_label: 'Go' }, { key: 'b', image: '/brand-media/ads/b.jpg' }], settings: { ad_label: true }, mode: 'background' });
    assert.match(out, /ad-sl--bg/); assert.match(out, /aria-hidden="true"/); assert.ok(!/<a |role="region"|data-ad-prev|data-ad-play|data-ad-dot|ad-sl__text|ad-sl__ad|ad-sl--contain/.test(out));
    assert.match(out, /data-auto="1"/); assert.match(out, /alt=""/);
  });
});

describe('public pages', () => {
  test('a page with no slots is unchanged: no banner assets', async () => {
    const { env } = await setup(); const html = await page(env, '/insights');
    assert.ok(!html.includes('ad-slider.css') && !html.includes('ad-slider.js') && !html.includes('banner-slot'));
  });
  test('above the header, below the header and above the footer land in the right place, once each, with assets once', async () => {
    const { env, db } = await setup();
    await slot(db, await banner(db, { name: 'Top' }), { location: 'above_header' }); await slot(db, await banner(db, { name: 'Under' }), { location: 'below_header', width: 'full' }); await slot(db, await banner(db, { name: 'Bottom' }), { location: 'above_footer' });
    const html = await page(env, '/insights');
    const top = at(html, 'Top headline 0'), skip = at(html, 'skip-link'), header = at(html, '<header'), under = at(html, 'Under headline 0'), main = at(html, '<main'), bottom = at(html, 'Bottom headline 0'), mainEnd = at(html, '</main>');
    assert.ok(skip < top && top < header, 'above the header (after the skip link, before everything else)'); assert.ok(header < under && under < main, 'below the header, before the content'); assert.ok(main < bottom && bottom < mainEnd, 'end of the content, before the footer');
    assert.match(html, /<div class="banner-slot banner-slot--full">/); assert.match(html, /<div class="container banner-slot">/);
    assert.equal((html.match(/ad-slider\.js/g) || []).length, 1); assert.equal((html.match(/ad-slider\.css/g) || []).length, 1);
  });
  test('scope: one page type, a path, a path prefix, everywhere', async () => {
    const { env, db } = await setup();
    await slot(db, await banner(db, { name: 'OnlyInsights' }), { scope: 'insights' }); await slot(db, await banner(db, { name: 'ExactPricing' }), { scope: 'path', scope_value: '/pricing' });
    await slot(db, await banner(db, { name: 'UnderInsights' }), { scope: 'path', scope_value: '/insights/*' }); await slot(db, await banner(db, { name: 'Everywhere' }), { scope: 'all', location: 'above_footer' });
    const ins = await page(env, '/insights'), home = await page(env, '/'), pricing = await page(env, '/pricing');
    assert.ok(ins.includes('OnlyInsights headline') && !ins.includes('ExactPricing') && !ins.includes('UnderInsights headline'), 'the list page, not the prefix below it');
    assert.ok(pricing.includes('ExactPricing headline') && !pricing.includes('OnlyInsights')); assert.ok(!home.includes('OnlyInsights') && !home.includes('ExactPricing'));
    assert.ok(ins.includes('Everywhere headline') && home.includes('Everywhere headline') && pricing.includes('Everywhere headline'));
  });
  test('only active banners inside their dates, with a usable picture', async () => {
    const { env, db } = await setup();
    for (const [name, o] of [['Draft', { status: 'draft' }], ['Paused', { status: 'paused' }], ['Future', { start: '2999-01-01' }], ['Expired', { end: '2000-01-01' }], ['NoSlides', { slides: 0 }], ['Fine', {}]]) await slot(db, await banner(db, { name, ...o }));
    const html = await page(env, '/insights');
    assert.ok(html.includes('Fine headline')); for (const n of ['Draft', 'Paused', 'Future', 'Expired', 'NoSlides']) assert.ok(!html.includes(n + ' headline'), n);
  });
  test('slot order decides the order when several banners share a place', async () => {
    const { env, db } = await setup();
    await slot(db, await banner(db, { name: 'Second' }), { sort_order: 5 }); await slot(db, await banner(db, { name: 'First' }), { sort_order: -5 });
    const html = await page(env, '/insights'); assert.ok(at(html, 'First headline') < at(html, 'Second headline'));
  });
  test('homepage sections: banner above, below and behind a section, in order, only on the homepage', async () => {
    const { env, db } = await setup(); await section(db, 'features-x', 'Features X', 1); await section(db, 'other-y', 'Other Y', 2);
    await slot(db, await banner(db, { name: 'Before' }), { location: 'section_before', target: 'features-x', scope: 'home' }); await slot(db, await banner(db, { name: 'After' }), { location: 'section_after', target: 'features-x', scope: 'home' });
    await slot(db, await banner(db, { name: 'Behind' }), { location: 'section_background', target: 'features-x', scope: 'home' });
    const html = await page(env, '/');
    const before = at(html, 'Before headline'), wrap = at(html, 'class="banner-bg-wrap bg-tone-light"'), bg = at(html, 'ad-sl--bg'), sec = at(html, 'id="features-x"'), after = at(html, 'After headline'), other = at(html, 'id="other-y"');
    assert.ok(before < wrap && wrap < bg && bg < sec && sec < after && after < other, 'before < wrapper < backdrop < section < after < next section');
    assert.ok(!html.slice(bg, sec).includes('ad-sl__h'), 'the backdrop never prints its text');
    assert.ok(!(await page(env, '/insights')).includes('banner-bg-wrap'));
  });
  test('behind the hero', async () => {
    const { env, db } = await setup(); await slot(db, await banner(db, { name: 'HeroBg' }), { location: 'hero_background' });
    const html = await page(env, '/'); assert.match(html, /<section class="hero[^"]*has-banner-bg bg-tone-light">\s*<div class="ad-bg ad-bg--light">/);
  });
  test('the classic homepage_banner still shows once and loads the assets once; a banner on both is shown in both places', async () => {
    const { env, db } = await setup(); const id = (await db.prepare("INSERT INTO lummet_advertisements (name, placement, image_url, link_url, alt_text, status) VALUES ('Classic', 'homepage_banner', 'https://img.example.test/c.jpg', '/x', 'c', 'active') RETURNING id").first()).id;
    let html = await page(env, '/'); assert.equal((html.match(/class="container banner-ad"/g) || []).length, 1); assert.equal((html.match(/ad-slider\.js/g) || []).length, 1);
    await slot(db, id, { location: 'below_header', scope: 'home' }); html = await page(env, '/');
    assert.equal((html.match(/ad-sl-\d+-s"/g) || []).length, 2); assert.equal((html.match(/ad-slider\.js/g) || []).length, 1);
  });
  test('fail-soft: without the slots table every page still renders (and says why in the log)', async () => {
    const { env, db } = await setup(); await db._exec('DROP TABLE lummet_banner_slots;');
    const o = console.error; const lines = []; console.error = (l) => lines.push(l); let html; try { html = await page(env, '/insights'); } finally { console.error = o; }
    assert.match(html, /<main id="main">/); assert.ok(lines.some((l) => String(l).includes('banner-slots')));
  });
  test('decorateSections leaves other sections alone', () => {
    const out = decorateSections([{ key: 'a' }, { key: 'b' }], { ...NO_BANNERS, sections: { a: { before: 'X', after: '', background: '' } } });
    assert.equal(out[0].banner_before, 'X'); assert.deepEqual(out[1], { key: 'b' });
  });
});

describe('staff: banner side', () => {
  test('edit page shows "Where it shows"; save replaces the places; bad input refused with reasons; unknown banner 404; visitor refused', async () => {
    const { env, db, call } = await setup(); const id = await banner(db, { name: 'Mine' });
    const edit = await (await call('GET', `/cms/advertisements/${id}/edit`)).text(); assert.match(edit, /id="adSlotsList"/); assert.match(edit, /id="adSlotsData"/);
    const ok = await call('POST', `/cms/advertisements/${id}/slots`, { json: { slots: [{ location: 'below_header', scope: 'insights', width: 'full' }, { location: 'section_after', target: 'faq' }] } });
    assert.equal(ok.status, 200); assert.equal((await ok.json()).places, 2);
    assert.equal((await db.prepare('SELECT COUNT(*) n FROM lummet_banner_slots WHERE ad_id = ?').bind(id).first()).n, 2);
    assert.match(await (await call('GET', `/cms/advertisements/${id}/edit`)).text(), /"scope":"insights"/);
    const bad = await call('POST', `/cms/advertisements/${id}/slots`, { json: { slots: [{ location: 'below_header', scope: 'path', scope_value: 'x' }] } }); assert.equal(bad.status, 422);
    assert.equal((await db.prepare('SELECT COUNT(*) n FROM lummet_banner_slots WHERE ad_id = ?').bind(id).first()).n, 2, 'a refused save changes nothing');
    assert.equal((await call('POST', '/cms/advertisements/99999/slots', { json: { slots: [] } })).status, 404);
    assert.ok([302, 401, 403].includes((await call('POST', `/cms/advertisements/${id}/slots`, { json: { slots: [] }, sid: null })).status));
    await call('POST', `/cms/advertisements/${id}/slots`, { json: { slots: [] } }); assert.equal((await db.prepare('SELECT COUNT(*) n FROM lummet_banner_slots').first()).n, 0);
  });
});

describe('staff: section side', () => {
  test('edit page of a section shows the pickers with existing banners; saving sets above / below / behind; clearing removes; other places of the banner survive', async () => {
    const { env, db, call } = await setup(); await section(db, 'plans-x', 'Plans X'); const sid = (await db.prepare("SELECT id FROM lummet_homepage_sections WHERE section_key = 'plans-x'").first()).id;
    const a = await banner(db, { name: 'A' }), b = await banner(db, { name: 'B' }); await slot(db, a, { location: 'above_footer' });
    const edit = await (await call('GET', `/cms/homepage_sections/${sid}/edit`)).text(); assert.match(edit, /id="sectionBannersData"/); assert.match(edit, /"name":"A"/); assert.match(edit, /"sectionKey":"plans-x"/);
    const saved = await call('POST', `/cms/homepage_sections/${sid}/banners`, { json: { section_before: a, section_after: b, section_background: null } }); assert.equal(saved.status, 200);
    let rows = (await db.prepare("SELECT location, ad_id, target, scope FROM lummet_banner_slots WHERE target = 'plans-x' ORDER BY location").all()).results; assert.deepEqual(rows.map((r) => [r.location, r.ad_id, r.scope]), [['section_after', b, 'home'], ['section_before', a, 'home']]);
    assert.match(await (await call('GET', `/cms/homepage_sections/${sid}/edit`)).text(), new RegExp(`"section_before":${a}`));
    await call('POST', `/cms/homepage_sections/${sid}/banners`, { json: { section_before: null, section_after: null, section_background: null } });
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM lummet_banner_slots WHERE target = 'plans-x'").first()).n, 0); assert.equal((await db.prepare('SELECT COUNT(*) n FROM lummet_banner_slots WHERE ad_id = ?').bind(a).first()).n, 1);
  });
  test('refuses a banner that does not exist, junk values, unknown sections, visitors', async () => {
    const { db, call } = await setup(); await section(db, 'k-1'); const sid = (await db.prepare("SELECT id FROM lummet_homepage_sections WHERE section_key = 'k-1'").first()).id;
    assert.equal((await call('POST', `/cms/homepage_sections/${sid}/banners`, { json: { section_before: 99999 } })).status, 422); assert.equal((await call('POST', `/cms/homepage_sections/${sid}/banners`, { json: { section_before: '1; DROP TABLE x' } })).status, 422);
    assert.equal((await call('POST', '/cms/homepage_sections/99999/banners', { json: {} })).status, 404); assert.ok([302, 401, 403].includes((await call('POST', `/cms/homepage_sections/${sid}/banners`, { json: {}, sid: null })).status));
  });
  test('unsaved section: asked to save first', async () => {
    const { call } = await setup(); assert.match(await (await call('GET', '/cms/homepage_sections/new')).text(), /Save first, then open the section to place banners/);
  });
  test('quick-create: a draft banner, name required, visitors refused', async () => {
    const { db, call } = await setup();
    const r = await call('POST', '/cms/advertisements/quick', { json: { name: '  Autumn sale  ' } }); const j = await r.json(); assert.equal(r.status, 200);
    assert.deepEqual({ ...await db.prepare('SELECT name, status, placement FROM lummet_advertisements WHERE id = ?').bind(j.id).first() }, { name: 'Autumn sale', status: 'draft', placement: 'slots' });
    assert.equal((await call('POST', '/cms/advertisements/quick', { json: { name: '   ' } })).status, 422); assert.ok([302, 401, 403].includes((await call('POST', '/cms/advertisements/quick', { json: { name: 'x' }, sid: null })).status));
  });
  test('deleting a banner removes its places; deleting a section removes the banners around it', async () => {
    const { db, call } = await setup(); await section(db, 'gone-x'); const sid = (await db.prepare("SELECT id FROM lummet_homepage_sections WHERE section_key = 'gone-x'").first()).id;
    const a = await banner(db, { name: 'Del' }); await slot(db, a, { location: 'section_after', target: 'gone-x', scope: 'home' }); await slot(db, a, { location: 'above_footer' });
    assert.equal((await call('POST', `/cms/homepage_sections/${sid}/delete`)).status, 200); assert.equal((await db.prepare("SELECT COUNT(*) n FROM lummet_banner_slots WHERE target = 'gone-x'").first()).n, 0);
    assert.equal((await call('POST', `/cms/advertisements/${a}/delete`)).status, 200); assert.equal((await db.prepare('SELECT COUNT(*) n FROM lummet_banner_slots').first()).n, 0);
  });
});

describe('behind a section: readable by construction', () => {
  test('tone is a banner setting: light by default, dark when chosen; it reaches the wrappers of sections and the hero', async () => {
    const { env, db } = await setup(); await section(db, 'tone-x', 'Tone X', 1);
    const mk = async (name, settings) => { const id = (await db.prepare("INSERT INTO lummet_advertisements (name, placement, status) VALUES (?, 'slots', 'active') RETURNING id").bind(name).first()).id; await repo.saveSlider(env, id, settings, [{ key: 's0', image: `/brand-media/ads/${name}.jpg` }]); return id; };
    await slot(db, await mk('Dark', { bg_tone: 'dark' }), { location: 'section_background', target: 'tone-x', scope: 'home' }); await slot(db, await mk('Light', {}), { location: 'hero_background', scope: 'home' });
    const html = await page(env, '/');
    assert.match(html, /<div class="banner-bg-wrap bg-tone-dark">\s*<div class="ad-bg ad-bg--dark">/); assert.match(html, /<section class="hero[^"]*has-banner-bg bg-tone-light">\s*<div class="ad-bg ad-bg--light">/);
  });
  test('the setting is validated and offered in the editor', async () => {
    const { normalizeSettings, validateSlider } = await import('../worker/ad-slider.js'); assert.equal(normalizeSettings({}).bg_tone, 'light'); assert.equal(normalizeSettings({ bg_tone: 'dark' }).bg_tone, 'dark'); assert.equal(normalizeSettings({ bg_tone: 'neon' }).bg_tone, 'light');
    assert.ok(validateSlider({ settings: { bg_tone: 'dark' }, slides: [] }).ok);
    const { AD_SLIDER_CLIENT } = await import('../worker/views/pages/ad-slider-client.js'); assert.match(AD_SLIDER_CLIENT, /When used behind a section or the hero/);
  });
  test('CSS: the wash sits above the slides, the section stays transparent, only headings on the backdrop turn white (never cards)', () => {
    const css = readFileSync(new URL('../public/static/css/ad-slider.css', import.meta.url), 'utf8');
    assert.match(css, /\.ad-bg::after \{[^}]*z-index: 5;/); assert.match(css, /\.banner-bg-wrap > section, \.hero\.has-banner-bg \{ background: transparent !important; \}/); assert.match(css, /\.ad-bg--light::after/); assert.match(css, /\.ad-bg--dark::after/);
    const white = css.split('\n').filter((l) => /\.bg-tone-dark/.test(l) || /color: #fff/.test(l)).join(' '); assert.ok(!/\.card/.test(white), 'no rule paints card text white');
    assert.ok(!/\.banner-bg-wrap[^{]*:is\(h1, h2, h3, p, li, \.eyebrow, \.lede\) \{ color: #fff/.test(css), 'the old blanket white-text rule is gone');
  });
});

describe('files', () => {
  test('editor scripts are CSP-safe and valid', () => {
    for (const s of [AD_SLOTS_CLIENT, SECTION_BANNERS_CLIENT]) { assert.ok(!s.includes('${') && !s.includes('`')); assert.ok(!/innerHTML|insertAdjacentHTML|eval\(|onclick\s*=/.test(s)); new Function(s); }
  });
  test('migration 0114 is idempotent and moves the never-drawn placements to "slots"', async () => {
    const db = createTestDb(); applyMigrations(db); const sql = readFileSync(new URL('../migrations/0114_banner_slots.sql', import.meta.url), 'utf8'); db._exec(sql); db._exec(sql);
    await db.prepare("INSERT INTO lummet_advertisements (name, placement) VALUES ('h', 'homepage_hero'), ('b', 'homepage_banner')").run(); db._exec(sql);
    assert.deepEqual((await db.prepare('SELECT placement FROM lummet_advertisements ORDER BY id').all()).results.map((r) => r.placement), ['slots', 'homepage_banner']);
  });
  test('CSS: backdrop sits behind content with a scrim; slot spacing', () => {
    const css = readFileSync(new URL('../public/static/css/ad-slider.css', import.meta.url), 'utf8');
    assert.match(css, /\.ad-bg \{[^}]*position: absolute;[^}]*pointer-events: none;/); assert.match(css, /\.ad-bg::after/); assert.match(css, /\.banner-bg-wrap/);
  });
});
