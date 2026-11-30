// test/home-rails.test.js — homepage rails: sections side by side in a horizontal strip, opt-in, staff-managed.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../worker/index.js';
import { handlePublicRoute } from '../worker/public-site/router.js';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import { seedFixtures, FIXTURE_PASSWORDS } from './support/fixtures.js';
import { authenticateAdmin } from '../worker/auth.js';
import { createAssets, get } from './support/public-env.js';
import { normalizeRailKey, validateRailItems, applyRails, prepareRailValues } from '../worker/home-rails.js';
import { RAIL_ITEMS_CLIENT, SECTION_RAIL_CLIENT } from '../worker/views/pages/rail-client.js';
import * as adSlider from '../worker/repositories/ad-slider.js';

async function setup() {
  const db = createTestDb(); applyMigrations(db); await seedFixtures(db);
  const env = { LUMMET_DB: db, db, ASSETS: createAssets(), CONTACT_EMAIL: 'hello@example.test', CREDENTIAL_KEK: btoa('k'.repeat(32)) };
  const r = await authenticateAdmin(env, 'superAdmin@example.com', FIXTURE_PASSWORDS.superAdmin, 'ip-1');
  const call = (method, path, { json, form, sid = r.sessionId } = {}) => worker.fetch(new Request(`https://lummet.test${path}`, {
    method, redirect: 'manual',
    headers: { ...(sid ? { Cookie: `lummet_session=${sid}` } : {}), ...(json ? { 'content-type': 'application/json' } : {}), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
    body: json ? JSON.stringify(json) : form ? new URLSearchParams(form).toString() : undefined
  }), env, { waitUntil() {} });
  return { env, db, call };
}
const home = async (env) => (await get(handlePublicRoute, env, '/')).text();
const section = (db, key, title, order, extra = {}) => db.prepare("INSERT INTO lummet_homepage_sections (section_key, kind, title, body, status, sort_order) VALUES (?, 'text', ?, ?, ?, ?)").bind(key, title, `<p>${title} body</p>`, extra.status || 'published', order).run();
const rail = async (db, { key = 'more', title = 'More to read', status = 'published', width = 'wide', position = 'first_member', sort = 0, members = [] } = {}) => {
  const id = (await db.prepare('INSERT INTO lummet_homepage_rails (rail_key, title, status, panel_width, position, sort_order) VALUES (?, ?, ?, ?, ?, ?) RETURNING id').bind(key, title, status, width, position, sort).first()).id;
  for (const [i, k] of members.entries()) await db.prepare('INSERT INTO lummet_homepage_rail_items (rail_id, section_key, position) VALUES (?, ?, ?)').bind(id, k, i).run();
  return id;
};
const order = (html, keys) => keys.map((k) => ({ k, i: html.indexOf(`id="${k}"`) })).sort((a, b) => a.i - b.i).map((x) => x.k);
const sec = (key, extra = {}) => ({ key, kind: 'text', is_text: true, title: key, ...extra });

describe('logic', () => {
  test('rail keys are normalised anchors; items are validated', () => {
    assert.equal(normalizeRailKey(' More To Read! '), 'more-to-read'); assert.equal(normalizeRailKey('###'), '');
    assert.deepEqual(validateRailItems(['a', 'b', 'a']).keys, ['a', 'b']); assert.ok(!validateRailItems(['Bad Key']).ok); assert.ok(!validateRailItems(Array.from({ length: 25 }, (_, i) => 's' + i)).ok);
  });
  test('no rails: the very same list comes back', () => {
    const list = [sec('a'), sec('b')]; assert.equal(applyRails(list, [], new Map()), list); assert.equal(applyRails(list, undefined), list);
  });
  test('a rail sits where its first section was; members leave the vertical list, in rail order', () => {
    const out = applyRails([sec('a'), sec('b'), sec('c'), sec('d')], [{ rail_key: 'r', title: 'R', keys: ['d', 'b'], panel_width: 'half', show_arrows: 'yes', show_chips: 'yes', position: 'first_member', sort_order: 0 }]);
    assert.deepEqual(out.map((x) => x.key), ['a', 'r', 'c']); assert.deepEqual(out[1].panels.map((p) => p.key), ['d', 'b']); assert.equal(out[1].panel_class, 'rail-w-half'); assert.equal(out[1].chips.length, 2);
  });
  test('placed by sort order; dead or unknown members skipped; an empty rail and a section already in an earlier rail are ignored', () => {
    const sortOf = new Map([['a', 1], ['b', 2], ['c', 3], ['d', 4]]);
    const out = applyRails([sec('a'), sec('b'), sec('c'), sec('d')], [{ rail_key: 'r', title: 'R', keys: ['d', 'ghost'], position: 'by_order', sort_order: 2.5 }, { rail_key: 'e', title: 'E', keys: ['ghost'] }, { rail_key: 'r2', title: 'R2', keys: ['d', 'a'] }], sortOf);
    assert.deepEqual(out.map((x) => x.key), ['r2', 'b', 'r', 'c'], 'the second rail only gets what the first did not take; the empty rail is absent');
    assert.deepEqual(out[0].panels.map((p) => p.key), ['a']);
  });
  test('a rail key that equals a section key does not clash; one panel has no jump buttons; flags', () => {
    const out = applyRails([sec('r'), sec('x')], [{ rail_key: 'r', title: 'R', keys: ['x'], show_arrows: 'no', show_chips: 'yes' }]);
    assert.equal(out[1].key, 'rail-r'); assert.equal(out[1].show_arrows, false); assert.equal(out[1].show_chips, false);
  });
  test('the rail key is made from the title, made unique, never typed; options fall back to safe values', async () => {
    const taken = new Set(['stats', 'more-to-read']); const t = async (k) => taken.has(k);
    const v = { title: ' More To Read! ', panel_width: 'huge', position: 'x', show_arrows: 'maybe', show_chips: 'no', status: 'whatever' };
    assert.ok((await prepareRailValues(v, { taken: t })).ok); assert.deepEqual([v.rail_key, v.panel_width, v.position, v.show_arrows, v.show_chips, v.status], ['more-to-read-2', 'wide', 'first_member', 'yes', 'no', 'draft']);
    const w = { title: 'Stats' }; await prepareRailValues(w, { taken: t }); assert.equal(w.rail_key, 'stats-2', 'never the key of a homepage section');
    const r = { title: 'Hero' }; await prepareRailValues(r, { taken: async () => false }); assert.equal(r.rail_key, 'hero-2', 'never a reserved id');
    const n = { title: '★★★' }; await prepareRailValues(n, { taken: async () => false }); assert.equal(n.rail_key, 'rail', 'a title without letters still gets a key');
    const e = { title: 'A brand new title', rail_key: 'typed-by-someone' }; await prepareRailValues(e, { existingKey: 'original-key', taken: t }); assert.equal(e.rail_key, 'original-key', 'editing never changes the key');
    assert.equal((await prepareRailValues({ title: '   ' }, { taken: t })).ok, false);
  });
});

describe('public homepage', () => {
  test('nothing changes until staff act: a draft rail, and a rail without sections, leave the page byte-identical, with no rail assets', async () => {
    const { env, db } = await setup(); await section(db, 'aa', 'Alpha', 1); await section(db, 'bb', 'Beta', 2);
    const plain = await home(env);
    await rail(db, { key: 'drafty', status: 'draft', members: ['aa', 'bb'] }); await rail(db, { key: 'empty', status: 'published', members: [] });
    assert.equal(await home(env), plain); assert.ok(!plain.includes('rail.css') && !plain.includes('rail.js') && !plain.includes('data-rail'));
  });
  test('a published rail takes its sections out of the vertical list, in staff order; the rest keep their order; assets load once', async () => {
    const { env, db } = await setup(); for (const [k, t, o] of [['aa', 'Alpha', 1], ['bb', 'Beta', 2], ['cc', 'Gamma', 3], ['dd', 'Delta', 4]]) await section(db, k, t, o);
    await rail(db, { members: ['dd', 'bb'], width: 'third' });
    const html = await home(env);
    assert.deepEqual(order(html, ['aa', 'more', 'bb', 'cc', 'dd']), ['aa', 'more', 'dd', 'bb', 'cc'], 'aa, then the strip (dd first, then bb), then cc');
    assert.match(html, /<section class="rail rail-w-third" id="more"/); assert.equal((html.match(/data-rail-panel/g) || []).length, 2);
    assert.match(html, /data-rail-go="0">Delta<\/button>/); assert.match(html, /data-rail-prev/); assert.match(html, /aria-label="Previous"/); assert.match(html, /aria-label="Next"/); assert.match(html, /aria-label="Scroll [^"]+"/);
    assert.equal((html.match(/rail\.css/g) || []).length, 1); assert.equal((html.match(/rail\.js/g) || []).length, 1);
    assert.ok(html.indexOf('data-rail-track') < html.indexOf('id="dd"') && html.indexOf('id="bb"') < html.indexOf('id="cc"'), 'members are inside the strip');
  });
  test('unpublishing the rail puts every section back; a section that is not published is just not in the strip', async () => {
    const { env, db } = await setup(); await section(db, 'aa', 'Alpha', 1); await section(db, 'bb', 'Beta', 2); await section(db, 'cc', 'Gamma', 3, { status: 'draft' });
    const id = await rail(db, { members: ['aa', 'bb', 'cc'] }); const html = await home(env);
    assert.equal((html.match(/data-rail-panel/g) || []).length, 2); assert.ok(!html.includes('id="cc"'));
    await db.prepare("UPDATE lummet_homepage_rails SET status = 'draft' WHERE id = ?").bind(id).run(); const back = await home(env);
    assert.ok(!back.includes('data-rail')); assert.deepEqual(order(back, ['aa', 'bb']), ['aa', 'bb']);
  });
  test('placed by sort order between sections', async () => {
    const { env, db } = await setup(); for (const [k, o] of [['aa', 10001], ['bb', 10002], ['cc', 10003], ['dd', 10004]]) await section(db, k, k.toUpperCase(), o);
    await rail(db, { members: ['aa', 'dd'], position: 'by_order', sort: 10002.5 });
    assert.deepEqual(order(await home(env), ['bb', 'more', 'cc']), ['bb', 'more', 'cc'], 'between the sections numbered 10002 and 10003');
  });
  test('banners keep working: around a section inside the strip, and around the whole strip', async () => {
    const { env, db } = await setup(); await section(db, 'aa', 'Alpha', 1); await section(db, 'bb', 'Beta', 2); await rail(db, { members: ['aa', 'bb'] });
    const mk = async (name) => { const id = (await db.prepare("INSERT INTO lummet_advertisements (name, placement, status) VALUES (?, 'slots', 'active') RETURNING id").bind(name).first()).id; await adSlider.saveSlider(env, id, {}, [{ key: 's0', image: `/brand-media/ads/${name}.jpg`, url: '/x', title: `${name} headline` }]); return id; };
    const slot = (ad, loc, target) => db.prepare("INSERT INTO lummet_banner_slots (ad_id, location, target, scope) VALUES (?, ?, ?, 'home')").bind(ad, loc, target).run();
    await slot(await mk('InPanel'), 'section_after', 'aa'); await slot(await mk('BehindPanel'), 'section_background', 'bb'); await slot(await mk('AboveRail'), 'section_before', 'more'); await slot(await mk('BelowRail'), 'section_after', 'more');
    const html = await home(env);
    const above = html.indexOf('AboveRail headline'), strip = html.indexOf('data-rail-track'), inPanel = html.indexOf('InPanel headline'), a = html.indexOf('id="aa"'), below = html.indexOf('BelowRail headline'), lastPanelEnd = html.indexOf('</section>', html.indexOf('id="bb"'));
    assert.ok(above > 0 && above < html.indexOf('<section class="rail'), 'above the strip'); assert.ok(a < inPanel && inPanel < html.indexOf('id="bb"'), 'after Alpha, inside its panel'); assert.ok(below > lastPanelEnd, 'below the strip');
    assert.match(html.slice(html.indexOf('data-rail-track')), /banner-bg-wrap bg-tone-light">\s*<div class="ad-bg ad-bg--light">[\s\S]*id="bb"/);
  });
  test('FAQ structured data still lists questions when the FAQ section is inside a rail', async () => {
    const { env, db } = await setup(); const faq = (await db.prepare("SELECT section_key FROM lummet_homepage_sections WHERE kind = 'faq' AND status = 'published'").first())?.section_key; assert.ok(faq, 'the fixtures seed a published FAQ section');
    const flat = await home(env); await rail(db, { members: [faq] }); const railed = await home(env);
    assert.ok(flat.includes('FAQPage') && railed.includes('FAQPage')); assert.equal((railed.match(/"@type":"Question"/g) || []).length, (flat.match(/"@type":"Question"/g) || []).length);
    assert.ok(railed.indexOf('data-rail-track') < railed.indexOf(`id="${faq}"`));
  });
  test('fail-soft: without the rail tables the homepage is the normal vertical page', async () => {
    const { env, db } = await setup(); await section(db, 'aa', 'Alpha', 1); const plain = await home(env);
    db._exec('DROP TABLE lummet_homepage_rails; DROP TABLE lummet_homepage_rail_items;'); const o = console.error; console.error = () => {}; let after; try { after = await home(env); } finally { console.error = o; }
    assert.equal(after, plain);
  });
});

describe('staff: rails', () => {
  test('menu entry; create with just a title: key made automatically, new rail opens on its own page; no key field in the form', async () => {
    const { db, call } = await setup();
    assert.match(await (await call('GET', '/cms/homepage_sections')).text(), /Homepage rails/);
    const blank = await (await call('GET', '/cms/homepage_rails/new')).text(); assert.ok(!/name="rail_key"/.test(blank), 'nothing to type or look up'); assert.match(blank, /name="title"/);
    const ok = await call('POST', '/cms/homepage_rails/new', { form: { title: 'More To Read', status: 'draft', panel_width: 'half', show_arrows: 'yes', show_chips: 'yes', position: 'first_member', sort_order: '' } }); assert.equal(ok.status, 302);
    const row = { ...await db.prepare('SELECT id, rail_key, status, panel_width FROM lummet_homepage_rails').first() }; assert.deepEqual([row.rail_key, row.status, row.panel_width], ['more-to-read', 'draft', 'half']);
    assert.match(ok.headers.get('location'), new RegExp(`/cms/homepage_rails/${row.id}/edit\\?flash=`)); assert.match(await (await call('GET', ok.headers.get('location'))).text(), /choose its sections below/);
    const again = await call('POST', '/cms/homepage_rails/new', { form: { title: 'More to read', status: 'draft' } }); assert.equal(again.status, 302);
    const stats = await call('POST', '/cms/homepage_rails/new', { form: { title: 'Stats', status: 'draft' } }); assert.equal(stats.status, 302);
    assert.deepEqual((await db.prepare('SELECT rail_key FROM lummet_homepage_rails ORDER BY id').all()).results.map((r) => r.rail_key), ['more-to-read', 'more-to-read-2', 'stats-2']);
    assert.equal((await call('POST', '/cms/homepage_rails/new', { form: { title: '  ', status: 'draft' } })).status, 200);
  });
  test('editing a rail never changes its key, so anchors and banners around it keep working', async () => {
    const { db, call } = await setup(); const id = await rail(db, { key: 'stable', title: 'Old title', status: 'draft' });
    await db.prepare("INSERT INTO lummet_banner_slots (ad_id, location, target, scope) VALUES (1, 'section_before', 'stable', 'home')").run();
    const res = await call('POST', `/cms/homepage_rails/${id}/edit`, { form: { title: 'A completely new title', status: 'published', panel_width: 'third', show_arrows: 'no', show_chips: 'yes', position: 'by_order', sort_order: '5' } }); assert.equal(res.status, 302);
    assert.deepEqual({ ...await db.prepare('SELECT rail_key, title, status, panel_width FROM lummet_homepage_rails WHERE id = ?').bind(id).first() }, { rail_key: 'stable', title: 'A completely new title', status: 'published', panel_width: 'third' });
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM lummet_banner_slots WHERE target = 'stable'").first()).n, 1);
  });
  test('rail page: the sections card and banner card; save order, move a section from another rail, refuse junk', async () => {
    const { db, call } = await setup(); for (const [k, o] of [['aa', 1], ['bb', 2], ['cc', 3]]) await section(db, k, k.toUpperCase(), o);
    const r1 = await rail(db, { key: 'one', status: 'draft', members: ['aa'] }), r2 = await rail(db, { key: 'two', status: 'draft', members: [] });
    const edit = await (await call('GET', `/cms/homepage_rails/${r2}/edit`)).text(); assert.match(edit, /id="railItemsData"/); assert.match(edit, /"rail_title":"More to read"/); assert.match(edit, /id="sectionBannersData"/); assert.match(edit, /"postBase":"\/cms\/homepage_rails"/);
    const ok = await call('POST', `/cms/homepage_rails/${r2}/items`, { json: { items: ['cc', 'aa', 'bb'] } }); assert.equal(ok.status, 200);
    assert.deepEqual((await db.prepare('SELECT section_key FROM lummet_homepage_rail_items WHERE rail_id = ? ORDER BY position').bind(r2).all()).results.map((r) => r.section_key), ['cc', 'aa', 'bb']);
    assert.equal((await db.prepare('SELECT COUNT(*) n FROM lummet_homepage_rail_items WHERE rail_id = ?').bind(r1).first()).n, 0, 'aa moved: a section lives in one rail');
    assert.equal((await call('POST', `/cms/homepage_rails/${r2}/items`, { json: { items: ['ghost-section'] } })).status, 422); assert.equal((await call('POST', `/cms/homepage_rails/${r2}/items`, { json: { items: ['Bad Key'] } })).status, 422);
    assert.equal((await call('POST', '/cms/homepage_rails/99999/items', { json: { items: [] } })).status, 404); assert.ok([302, 401, 403].includes((await call('POST', `/cms/homepage_rails/${r2}/items`, { json: { items: [] }, sid: null })).status));
    assert.equal((await db.prepare('SELECT COUNT(*) n FROM lummet_homepage_rail_items WHERE rail_id = ?').bind(r2).first()).n, 3, 'refused saves change nothing');
  });
  test('section page: pick a rail (goes last), take it out, refuse a rail that does not exist', async () => {
    const { db, call } = await setup(); await section(db, 'aa', 'A', 1); await section(db, 'bb', 'B', 2); const r = await rail(db, { status: 'draft', members: ['aa'] });
    const sid = (await db.prepare("SELECT id FROM lummet_homepage_sections WHERE section_key = 'bb'").first()).id;
    assert.match(await (await call('GET', `/cms/homepage_sections/${sid}/edit`)).text(), /id="sectionRailData"/);
    assert.equal((await call('POST', `/cms/homepage_sections/${sid}/rail`, { json: { rail_id: r } })).status, 200);
    assert.deepEqual((await db.prepare('SELECT section_key FROM lummet_homepage_rail_items WHERE rail_id = ? ORDER BY position').bind(r).all()).results.map((x) => x.section_key), ['aa', 'bb']);
    assert.equal((await call('POST', `/cms/homepage_sections/${sid}/rail`, { json: { rail_id: null } })).status, 200); assert.equal((await db.prepare("SELECT COUNT(*) n FROM lummet_homepage_rail_items WHERE section_key = 'bb'").first()).n, 0);
    assert.equal((await call('POST', `/cms/homepage_sections/${sid}/rail`, { json: { rail_id: 99999 } })).status, 422); assert.equal((await call('POST', `/cms/homepage_sections/${sid}/rail`, { json: { rail_id: '1' } })).status, 422);
    assert.equal((await call('POST', '/cms/homepage_sections/99999/rail', { json: { rail_id: null } })).status, 404); assert.ok([302, 401, 403].includes((await call('POST', `/cms/homepage_sections/${sid}/rail`, { json: { rail_id: null }, sid: null })).status));
  });
  test('banners for a whole rail from its page; they show around the strip', async () => {
    const { env, db, call } = await setup(); await section(db, 'aa', 'A', 1); const r = await rail(db, { members: ['aa'] });
    const ad = (await db.prepare("INSERT INTO lummet_advertisements (name, placement, status) VALUES ('RailAd', 'slots', 'active') RETURNING id").first()).id; await adSlider.saveSlider(env, ad, {}, [{ key: 's0', image: '/brand-media/ads/r.jpg', title: 'RailAd headline' }]);
    const saved = await call('POST', `/cms/homepage_rails/${r}/banners`, { json: { section_before: ad, section_after: null, section_background: null } }); assert.equal(saved.status, 200);
    assert.deepEqual({ ...await db.prepare('SELECT location, target FROM lummet_banner_slots').first() }, { location: 'section_before', target: 'more' });
    const html = await home(env); assert.ok(html.indexOf('RailAd headline') < html.indexOf('<section class="rail')); assert.equal((await call('POST', '/cms/homepage_rails/99999/banners', { json: {} })).status, 404);
  });
  test('renaming a section key keeps its place in a rail and its banners', async () => {
    const { db, call } = await setup(); await section(db, 'old-key', 'Old', 1); const r = await rail(db, { status: 'draft', members: ['old-key'] });
    await db.prepare("INSERT INTO lummet_banner_slots (ad_id, location, target, scope) VALUES (1, 'section_after', 'old-key', 'home')").run();
    const sid = (await db.prepare("SELECT id FROM lummet_homepage_sections WHERE section_key = 'old-key'").first()).id;
    const res = await call('POST', `/cms/homepage_sections/${sid}/edit`, { form: { section_key: 'new-key', kind: 'text', title: 'Old', status: 'published', sort_order: '1', background: 'default', feature_group: '', subtitle: '', body: '', image_url: '', layout: 'text_only', heading_font: 'default', body_font: 'default', text_align: 'default', content_width: 'default', spacing: 'default', grid_columns: 'default', cta_label: '', cta_href: '' } }); assert.equal(res.status, 302, (await res.text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 400));
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM lummet_homepage_rail_items WHERE section_key = 'new-key' AND rail_id = ?").bind(r).first()).n, 1); assert.equal((await db.prepare("SELECT COUNT(*) n FROM lummet_banner_slots WHERE target = 'new-key'").first()).n, 1);
  });
  test('deleting a rail returns its sections to the vertical list and removes its banners; deleting a section removes it from its rail', async () => {
    const { env, db, call } = await setup(); await section(db, 'aa', 'A', 1); await section(db, 'bb', 'B', 2); const r = await rail(db, { members: ['aa', 'bb'] });
    await db.prepare("INSERT INTO lummet_banner_slots (ad_id, location, target, scope) VALUES (1, 'section_before', 'more', 'home')").run();
    const bid = (await db.prepare("SELECT id FROM lummet_homepage_sections WHERE section_key = 'bb'").first()).id; assert.equal((await call('POST', `/cms/homepage_sections/${bid}/delete`)).status, 200);
    assert.deepEqual((await db.prepare('SELECT section_key FROM lummet_homepage_rail_items').all()).results.map((x) => x.section_key), ['aa']);
    assert.equal((await call('POST', `/cms/homepage_rails/${r}/delete`)).status, 200); assert.equal((await db.prepare('SELECT COUNT(*) n FROM lummet_homepage_rail_items').first()).n, 0); assert.equal((await db.prepare('SELECT COUNT(*) n FROM lummet_banner_slots').first()).n, 0);
    const html = await home(env); assert.ok(!html.includes('data-rail') && html.includes('id="aa"'));
  });
});

describe('files', () => {
  test('editor scripts and the public script are CSP-safe', () => {
    for (const s of [RAIL_ITEMS_CLIENT, SECTION_RAIL_CLIENT]) { assert.ok(!s.includes('${') && !s.includes('`')); assert.ok(!/innerHTML|insertAdjacentHTML|eval\(|onclick\s*=/.test(s)); new Function(s); }
    const pub = readFileSync(new URL('../public/static/js/rail.js', import.meta.url), 'utf8'); assert.ok(!/innerHTML|insertAdjacentHTML|eval\(|onclick\s*=/.test(pub)); assert.match(pub, /prefers-reduced-motion: reduce/); assert.match(pub, /hashchange/);
  });
  test('CSS: snap scrolling, widths, reduced motion', () => {
    const css = readFileSync(new URL('../public/static/css/rail.css', import.meta.url), 'utf8');
    assert.match(css, /scroll-snap-type: x mandatory/); assert.match(css, /\.rail-w-third/); assert.match(css, /prefers-reduced-motion: reduce/); assert.match(css, /\.rail:not\(\.is-ready\) \.rail-ctrl/);
  });
  test('migration 0115 is idempotent and only adds tables', () => {
    const db = createTestDb(); applyMigrations(db); const sql = readFileSync(new URL('../migrations/0115_homepage_rails.sql', import.meta.url), 'utf8'); db._exec(sql); db._exec(sql);
    assert.ok(!/\b(ALTER TABLE|DROP|DELETE|UPDATE)\b/i.test(sql.replace(/--.*$/gm, '')));
  });
});
