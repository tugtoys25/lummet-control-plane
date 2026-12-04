// test/banner-usage-preview.test.js — staff-only preview of a draft rail, banners picked from a page's own editor, and usage in the lists.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { handlePublicRoute } from '../worker/public-site/router.js';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import { seedFixtures, FIXTURE_PASSWORDS } from './support/fixtures.js';
import { authenticateAdmin } from '../worker/auth.js';
import { createAssets, get } from './support/public-env.js';
import { pagePathFor, hasPageBanners } from '../worker/banner-slots.js';
import { PAGE_ALIASES } from '../worker/public-site/links.js';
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
const section = (db, key, title, order) => db.prepare("INSERT INTO lummet_homepage_sections (section_key, kind, title, body, status, sort_order) VALUES (?, 'text', ?, ?, 'published', ?)").bind(key, title, `<p>${title}</p>`, order).run();
const rail = async (db, { key = 'more', title = 'More to read', status = 'draft', members = [] } = {}) => {
  const id = (await db.prepare('INSERT INTO lummet_homepage_rails (rail_key, title, status) VALUES (?, ?, ?) RETURNING id').bind(key, title, status).first()).id;
  for (const [i, k] of members.entries()) await db.prepare('INSERT INTO lummet_homepage_rail_items (rail_id, section_key, position) VALUES (?, ?, ?)').bind(id, k, i).run();
  return id;
};
const banner = async (env, name, status = 'active') => { const id = (await env.db.prepare("INSERT INTO lummet_advertisements (name, placement, status) VALUES (?, 'slots', ?) RETURNING id").bind(name, status).first()).id; await adSlider.saveSlider(env, id, {}, [{ key: 's0', image: `/brand-media/ads/${name}.jpg`, url: '/x', title: `${name} headline` }]); return id; };

describe('staff-only preview of a draft rail', () => {
  test('staff see the draft rail with a notice; the page is private, never cached or indexed; the public homepage still hides the draft', async () => {
    const { env, db, call } = await setup(); await section(db, 'aa', 'Alpha', 1); await section(db, 'bb', 'Beta', 2); const id = await rail(db, { members: ['aa', 'bb'] });
    const pub = await (await get(handlePublicRoute, env, '/')).text(); assert.ok(!pub.includes('data-rail'));
    const res = await call('GET', `/?preview_rail=${id}`); const html = await res.text();
    assert.equal(res.status, 200); assert.match(html, /Staff preview: the rail “More to read” is shown as if published/); assert.equal((html.match(/data-rail-panel/g) || []).length, 2);
    assert.equal(res.headers.get('cache-control'), 'private, no-store'); assert.match(res.headers.get('x-robots-tag'), /noindex/);
    assert.ok(!(await (await get(handlePublicRoute, env, '/')).text()).includes('data-rail'), 'previewing leaves nothing behind');
  });
  test('visitors, signed-out requests and nonsense ids are sent to the normal homepage; an unknown rail says so', async () => {
    const { db, call } = await setup(); await section(db, 'aa', 'Alpha', 1); const id = await rail(db, { members: ['aa'] });
    for (const [path, sid] of [[`/?preview_rail=${id}`, null], ['/?preview_rail=abc', undefined], ['/?preview_rail=-1', undefined], ['/?preview_rail=', undefined]]) { const r = await call('GET', path, sid === null ? { sid: null } : {}); assert.equal(r.status, 302, path); assert.equal(r.headers.get('location'), '/'); assert.equal(r.headers.get('cache-control'), 'no-store'); }
    assert.match(await (await call('GET', '/?preview_rail=99999')).text(), /that rail was not found/);
  });
  test('the rail editor links to the preview', async () => {
    const { db, call } = await setup(); const id = await rail(db, {}); assert.match(await (await call('GET', `/cms/homepage_rails/${id}/edit`)).text(), new RegExp(`href="/\\?preview_rail=${id}" target="_blank" rel="noopener"`));
  });
});

describe('banners from a page\'s own editor', () => {
  test('paths: pages (with the fixed aliases), insights, updates, brands, authors; unsafe or empty slugs have none', () => {
    assert.equal(pagePathFor('pages', 'about'), '/about'); assert.equal(pagePathFor('pages', 'my-page'), '/p/my-page'); assert.equal(pagePathFor('publications', 'a-b'), '/insights/a-b'); assert.equal(pagePathFor('updates', 'u'), '/updates/u'); assert.equal(pagePathFor('brands', 'b'), '/brands/b'); assert.equal(pagePathFor('authors', 'a'), '/authors/a');
    for (const bad of ['', '../x', 'a b', 'a/b', '<x>']) assert.equal(pagePathFor('pages', bad), '', bad); assert.equal(pagePathFor('partners', 'x'), ''); assert.ok(hasPageBanners('publications') && !hasPageBanners('partners'));
    for (const a of PAGE_ALIASES) assert.equal(pagePathFor('pages', a), `/${a}`);
  });
  test('an insight\'s editor offers the picker; saving shows the banner on that insight only, and clearing removes it', async () => {
    const { env, db, call } = await setup();
    const pubs = (await db.prepare("SELECT id, slug FROM lummet_publications WHERE status = 'published' ORDER BY id LIMIT 2").all()).results; assert.equal(pubs.length, 2);
    const ad = await banner(env, 'PageAd'); const edit = await (await call('GET', `/cms/publications/${pubs[0].id}/edit`)).text(); assert.match(edit, /id="sectionBannersData"/); assert.match(edit, new RegExp(`"postBase":"/cms/publications"`)); assert.match(edit, /Banners on this page/);
    const saved = await call('POST', `/cms/publications/${pubs[0].id}/banners`, { json: { below_header: ad, above_header: null, above_footer: null } }); assert.equal(saved.status, 200);
    const mine = await (await get(handlePublicRoute, env, `/insights/${pubs[0].slug}`)).text(), other = await (await get(handlePublicRoute, env, `/insights/${pubs[1].slug}`)).text();
    assert.ok(mine.includes('PageAd headline') && !other.includes('PageAd headline') && !(await (await get(handlePublicRoute, env, '/insights')).text()).includes('PageAd headline'));
    assert.match(await (await call('GET', `/cms/publications/${pubs[0].id}/edit`)).text(), new RegExp(`"below_header":${ad}`));
    await call('POST', `/cms/publications/${pubs[0].id}/banners`, { json: { below_header: null, above_header: null, above_footer: null } }); assert.ok(!(await (await get(handlePublicRoute, env, `/insights/${pubs[0].slug}`)).text()).includes('PageAd headline'));
  });
  test('refuses junk, unknown banners and pages, resources without public pages, and visitors', async () => {
    const { env, db, call } = await setup(); const p = (await db.prepare("SELECT id FROM lummet_publications LIMIT 1").first()).id; const ad = await banner(env, 'A');
    assert.equal((await call('POST', `/cms/publications/${p}/banners`, { json: { below_header: 99999 } })).status, 422); assert.equal((await call('POST', `/cms/publications/${p}/banners`, { json: { below_header: '1; DROP TABLE x' } })).status, 422);
    assert.equal((await call('POST', '/cms/publications/99999/banners', { json: {} })).status, 404); assert.ok([302, 401, 403].includes((await call('POST', `/cms/publications/${p}/banners`, { json: {}, sid: null })).status));
    const partner = (await db.prepare('SELECT id FROM lummet_partners LIMIT 1').first())?.id; if (partner) assert.notEqual((await call('POST', `/cms/partners/${partner}/banners`, { json: { below_header: ad } })).status, 200);
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM lummet_banner_slots WHERE scope = 'path'").first()).n, 0);
  });
  test('a page whose slug changes keeps its banners; a deleted page loses them', async () => {
    const { env, db, call } = await setup(); const id = (await db.prepare("INSERT INTO lummet_pages (slug, title, status, content) VALUES ('old-slug', 'Old', 'published', '<p>x</p>') RETURNING id").first()).id; const ad = await banner(env, 'PgAd');
    await call('POST', `/cms/pages/${id}/banners`, { json: { above_footer: ad } }); assert.equal((await db.prepare("SELECT scope_value FROM lummet_banner_slots").first()).scope_value, '/p/old-slug');
    const res = await call('POST', `/cms/pages/${id}/edit`, { form: { slug: 'new-slug', title: 'Old', excerpt: '', content: '<p>x</p>', author_id: '', header_background: 'default', status: 'published', seo_title: '', seo_description: '', og_image: '' } }); assert.equal(res.status, 302, [...(await res.text()).matchAll(/class="flash[^"]*"[^>]*>([\s\S]{0,200}?)<\/div>/g)].map((m) => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).join(' | '));
    assert.equal((await db.prepare("SELECT scope_value FROM lummet_banner_slots").first()).scope_value, '/p/new-slug'); assert.ok((await (await get(handlePublicRoute, env, '/p/new-slug')).text()).includes('PgAd headline'));
    assert.equal((await call('POST', `/cms/pages/${id}/delete`)).status, 200); assert.equal((await db.prepare('SELECT COUNT(*) n FROM lummet_banner_slots').first()).n, 0);
  });
});

describe('usage in the lists', () => {
  test('banners say where they are placed; sections say rail and banners; rails say how many sections; pages say how many banners', async () => {
    const { env, db, call } = await setup(); await section(db, 'aa', 'Alpha', 1); await section(db, 'bb', 'Beta', 2);
    const placed = await banner(env, 'Placed'); await banner(env, 'Loose'); const id = await rail(db, { key: 'r1', title: 'Reading rail', status: 'published', members: ['aa'] }); await rail(db, { key: 'r2', title: 'Empty rail' });
    await db.prepare("INSERT INTO lummet_banner_slots (ad_id, location, target, scope) VALUES (?, 'section_after', 'bb', 'home'), (?, 'above_footer', '', 'all')").bind(placed, placed).run();
    const ads = await (await call('GET', '/cms/advertisements')).text(); assert.match(ads, /2 places/); assert.match(ads, /Not placed yet/);
    const secs = await (await call('GET', '/cms/homepage_sections')).text(); assert.match(secs, /In rail: Reading rail/); assert.match(secs, /1 banner/);
    const rails = await (await call('GET', '/cms/homepage_rails')).text(); assert.match(rails, /1 section/); assert.match(rails, /No sections yet/);
    const p = (await db.prepare("SELECT id, slug FROM lummet_publications LIMIT 1").first()); await call('POST', `/cms/publications/${p.id}/banners`, { json: { below_header: placed } });
    assert.match(await (await call('GET', '/cms/publications')).text(), /1 banner/); assert.ok(id);
  });
  test('fail-soft: if the usage tables cannot be read the lists are the plain lists', async () => {
    const { db, call } = await setup(); await banner({ db, LUMMET_DB: db }, 'X'); db._exec('DROP TABLE lummet_banner_slots;'); const o = console.error; console.error = () => {}; let res; try { res = await call('GET', '/cms/advertisements'); } finally { console.error = o; }
    assert.equal(res.status, 200); assert.match(await res.text(), /<table/);
  });
});
