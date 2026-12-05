// test/geo-cms.test.js: the staff side of the geo-aware site: the countries field, Homepage settings rules, Geo overrides (validation,
// locked target, links editor, "Copy current links", "Check a country"), deletion, and the screens. Not run by the author.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import { seedFixtures, FIXTURE_PASSWORDS } from './support/fixtures.js';
import { authenticateAdmin } from '../worker/auth.js';
import { createAssets } from './support/public-env.js';
import { CMS_RESOURCES } from '../worker/cms-resources.js';
import { createCmsRecord, updateCmsRecord, setSiteSettings } from '../worker/cms.js';
import { parseLinkForm, prepareOverrideValues, copyCurrentLinks, saveLinks, checkCountryCard, PLACEMENT_LABELS, TARGET_COLUMNS, MAX_LINKS } from '../worker/geo-overrides.js';

async function setup() {
  const db = createTestDb(); applyMigrations(db); await seedFixtures(db);
  const env = { LUMMET_DB: db, db, ASSETS: createAssets(), CONTACT_EMAIL: 'hello@example.test', CREDENTIAL_KEK: btoa('k'.repeat(32)) };
  const login = (who) => authenticateAdmin(env, `${who}@example.com`, FIXTURE_PASSWORDS[who], `ip-${who}`);
  const root = await login('superAdmin');
  const call = (method, path, { form, sid = root.sessionId } = {}) => worker.fetch(new Request(`https://lummet.test${path}`, {
    method, redirect: 'manual',
    headers: { ...(sid ? { Cookie: `lummet_session=${sid}` } : {}), ...(form ? { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://lummet.test' } : {}) },
    body: form ? new URLSearchParams(form).toString() : undefined
  }), env, { waitUntil() {} });
  return { env, db, call, login };
}
const flashOf = (res) => decodeURIComponent((res.headers.get('location') || '').replace(/\+/g, ' '));
const rows = async (db, sql, ...b) => (await db.prepare(sql).bind(...b).all()).results;
const navForm = (o = {}) => ({ placement: 'header', label: 'Probe', href: '/pricing', visible_when: 'always', status: 'published', sort_order: '5', ...o });
const overrideForm = (o = {}) => ({ name: 'DE header', target: 'header', geo_allow: 'DE', geo_deny: '', status: 'draft', sort_order: '0', ...o });
const linkRow = (i, o = {}) => ({ [`l${i}_placement`]: o.placement || 'header', [`l${i}_label`]: o.label ?? '', [`l${i}_href`]: o.href ?? '', ...(o.show ? { [`l${i}_show`]: o.show } : {}), ...(o.status ? { [`l${i}_status`]: o.status } : {}), ...(o.sort !== undefined ? { [`l${i}_sort`]: String(o.sort) } : {}), ...(o.allow ? { [`l${i}_allow`]: o.allow } : {}), ...(o.deny ? { [`l${i}_deny`]: o.deny } : {}) });
const linkForm = (list) => Object.assign({ count: String(list.length) }, ...list.map((o, i) => linkRow(i, o)));

describe('resources', () => {
  test('pages, banners, sections and navigation links carry the two country fields', () => {
    for (const key of ['pages', 'advertisements', 'homepage_sections', 'nav_links']) {
      const names = CMS_RESOURCES[key].fields.filter((f) => f.type === 'countries').map((f) => f.name);
      assert.deepEqual(names, ['geo_allow', 'geo_deny'], key);
    }
  });
  test('the Geo overrides resource: target locked after creation, text fields grouped by target', () => {
    const r = CMS_RESOURCES.geo_overrides; assert.equal(r.table, 'lummet_geo_overrides'); assert.equal(r.beforeSave, 'geo_override');
    const target = r.fields.find((f) => f.name === 'target'); assert.equal(target.lockAfterCreate, true); assert.deepEqual(target.options, ['header', 'announce', 'hero', 'footer']);
    for (const [t, cols] of Object.entries(TARGET_COLUMNS)) for (const c of cols) assert.ok(r.fields.find((f) => f.name === c)?.forTargets?.includes(t), `${c} belongs to ${t}`);
  });
});

describe('the countries field', () => {
  test('bulk entries, groups and new lines are stored expanded; a blank rule stores nothing', async () => {
    const { env, db } = await setup();
    const res = await createCmsRecord(env, 'nav_links', navForm({ geo_allow: '@dach, fr\nuk', geo_deny: '' })); assert.ok(res.ok, JSON.stringify(res));
    const row = await db.prepare('SELECT geo_allow, geo_deny FROM lummet_nav_links WHERE id = ?').bind(res.id).first();
    assert.equal(row.geo_allow, 'DE,AT,CH,FR,GB'); assert.equal(row.geo_deny, null);
  });
  test('a wrong code is refused with a message naming it, and nothing is saved', async () => {
    const { env, db } = await setup(); const before = (await db.prepare('SELECT COUNT(*) AS n FROM lummet_nav_links').first()).n;
    const res = await createCmsRecord(env, 'nav_links', navForm({ geo_allow: 'DE, Germany, @NOPE' }));
    assert.equal(res.ok, false); assert.equal(res.status, 422); assert.match(res.message, /Only show in these countries/); assert.match(res.message, /"Germany"/); assert.match(res.message, /"@NOPE"/);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM lummet_nav_links').first()).n, before);
  });
  test('editing a page: set, change and clear its rule', async () => {
    const { env, db } = await setup(); const page = await db.prepare("SELECT * FROM lummet_pages WHERE slug = 'about'").first();
    const form = (o) => ({ slug: page.slug, title: page.title, excerpt: page.excerpt || '', content: page.content || '', author_id: page.author_id ?? '', header_background: 'blue', status: 'published', seo_title: '', seo_description: '', og_image: '', ...o });
    assert.ok((await updateCmsRecord(env, 'pages', page.id, form({ geo_allow: '@EU', geo_deny: 'IE' }))).ok);
    let row = await db.prepare('SELECT geo_allow, geo_deny FROM lummet_pages WHERE id = ?').bind(page.id).first(); assert.equal(row.geo_allow.split(',').length, 27); assert.equal(row.geo_deny, 'IE');
    assert.ok((await updateCmsRecord(env, 'pages', page.id, form({ geo_allow: '', geo_deny: '' }))).ok);
    row = await db.prepare('SELECT geo_allow, geo_deny FROM lummet_pages WHERE id = ?').bind(page.id).first(); assert.equal(row.geo_allow, null); assert.equal(row.geo_deny, null);
  });
  test('the form shows the saved codes as a readable list', async () => {
    const { env, call } = await setup(); const { id } = await createCmsRecord(env, 'nav_links', navForm({ geo_allow: 'DE,AT' }));
    const page = await (await call('GET', `/cms/nav_links/${id}/edit`)).text();
    assert.match(page, /<textarea name="geo_allow"[^>]*>DE, AT<\/textarea>/); assert.match(page, /Never show in these countries/);
  });
});

describe('hero and bar rules (Homepage settings)', () => {
  test('saved expanded; a wrong code saves nothing at all', async () => {
    const { env, db } = await setup();
    assert.ok((await setSiteSettings(env, { hero_geo_allow: '@DACH', hero_geo_deny: 'ch', announce_geo_deny: 'us uk' })).ok !== false);
    const get = async (k) => (await db.prepare('SELECT value FROM lummet_site_settings WHERE key = ?').bind(k).first())?.value;
    assert.equal(await get('hero_geo_allow'), 'DE,AT,CH'); assert.equal(await get('hero_geo_deny'), 'CH'); assert.equal(await get('announce_geo_deny'), 'US,GB');
    const bad = await setSiteSettings(env, { hero_title: 'Changed title', hero_geo_allow: 'DE, ZZ' });
    assert.equal(bad.ok, false); assert.equal(bad.status, 422); assert.match(bad.message, /Hero: only show in/);
    assert.notEqual(await get('hero_title'), 'Changed title'); assert.equal(await get('hero_geo_allow'), 'DE,AT,CH');
  });
  test('clearing a rule works (blank = everyone)', async () => {
    const { env, db } = await setup(); await setSiteSettings(env, { announce_geo_allow: 'US' }); await setSiteSettings(env, { announce_geo_allow: '' });
    assert.equal((await db.prepare("SELECT value FROM lummet_site_settings WHERE key = 'announce_geo_allow'").first())?.value || '', '');
  });
  test('the settings screen: a wrong code flashes an error, a good one saves', async () => {
    const { call, db } = await setup();
    const bad = await call('POST', '/cms/settings', { form: { hero_geo_allow: 'QQ' } });
    assert.equal(bad.status, 302); assert.match(bad.headers.get('location'), /flash_type=error/); assert.match(flashOf(bad), /valid country code/);
    const ok = await call('POST', '/cms/settings', { form: { hero_geo_allow: 'DE, AT' } });
    assert.equal(ok.status, 302); assert.match(ok.headers.get('location'), /flash_type=success/);
    assert.equal((await db.prepare("SELECT value FROM lummet_site_settings WHERE key = 'hero_geo_allow'").first()).value, 'DE,AT');
  });
  test('the settings screen shows the four rule boxes', async () => {
    const { call } = await setup(); const page = await (await call('GET', '/cms/settings')).text();
    for (const k of ['hero_geo_allow', 'hero_geo_deny', 'announce_geo_allow', 'announce_geo_deny']) assert.ok(page.includes(`name="${k}"`), k);
  });
});

describe('geo override validation', () => {
  test('needs a known target and at least one country; groups count', async () => {
    const { env } = await setup();
    const none = await createCmsRecord(env, 'geo_overrides', overrideForm({ geo_allow: '' })); assert.equal(none.ok, false); assert.match(none.message, /at least one country/i);
    const onlyDeny = await createCmsRecord(env, 'geo_overrides', overrideForm({ geo_allow: '', geo_deny: 'US' })); assert.equal(onlyDeny.ok, false);
    const badTarget = await createCmsRecord(env, 'geo_overrides', overrideForm({ target: 'sidebar' })); assert.equal(badTarget.ok, false);
    const group = await createCmsRecord(env, 'geo_overrides', overrideForm({ geo_allow: '@DACH' })); assert.ok(group.ok, JSON.stringify(group));
  });
  test('a hero override needs at least one filled field', async () => {
    const { env } = await setup();
    const empty = await createCmsRecord(env, 'geo_overrides', overrideForm({ target: 'hero', hero_title: '  ' })); assert.equal(empty.ok, false); assert.match(empty.message, /at least one hero field/i);
    const ok = await createCmsRecord(env, 'geo_overrides', overrideForm({ target: 'hero', hero_title: 'Hallo' })); assert.ok(ok.ok, JSON.stringify(ok));
  });
  test('fields of other targets are cleared on save', async () => {
    const { env, db } = await setup();
    const { id } = await createCmsRecord(env, 'geo_overrides', overrideForm({ target: 'announce', announce_text: 'Hi', hero_title: 'Should not stay', footer_text: 'Nor this' }));
    const row = await db.prepare('SELECT * FROM lummet_geo_overrides WHERE id = ?').bind(id).first();
    assert.equal(row.announce_text, 'Hi'); assert.equal(row.hero_title, null); assert.equal(row.footer_text, null);
  });
  test('the target cannot be changed after creation: the stored one wins', async () => {
    const { env, db } = await setup(); const { id } = await createCmsRecord(env, 'geo_overrides', overrideForm({ target: 'header' }));
    const res = await updateCmsRecord(env, 'geo_overrides', id, overrideForm({ target: 'hero', hero_title: 'Sneaky' })); assert.ok(res.ok, JSON.stringify(res));
    const row = await db.prepare('SELECT target, hero_title FROM lummet_geo_overrides WHERE id = ?').bind(id).first(); assert.equal(row.target, 'header'); assert.equal(row.hero_title, null);
  });
  test('prepareOverrideValues on an unknown id answers not found', async () => {
    const { env } = await setup(); const r = await prepareOverrideValues(env, { target: 'header', geo_allow: 'DE' }, 9999); assert.equal(r.ok, false); assert.equal(r.status, 404);
  });
});

describe('links form', () => {
  test('rows in the Navigation links format, blank rows ignored, order defaults by position', () => {
    const r = parseLinkForm(linkForm([{ label: 'Preise', href: '/pricing' }, { placement: 'header', label: '', href: '' }, { placement: 'header_cta', label: 'Demo', href: '/demo', show: 'form:demo', status: 'draft', sort: 3, allow: '@DACH', deny: 'ch' }]), 'header');
    assert.ok(r.ok, r.errors.join()); assert.equal(r.links.length, 2);
    assert.deepEqual(r.links[0], { placement: 'header', label: 'Preise', href: '/pricing', visible_when: 'always', status: 'published', sort_order: 10, geo_allow: '', geo_deny: '' });
    assert.deepEqual([r.links[1].placement, r.links[1].visible_when, r.links[1].status, r.links[1].sort_order, r.links[1].geo_allow, r.links[1].geo_deny], ['header_cta', 'form:demo', 'draft', 3, 'DE,AT,CH', 'CH']);
  });
  test('footer overrides accept the three footer placements and refuse header ones', () => {
    assert.ok(parseLinkForm(linkForm([{ placement: 'footer_legal', label: 'Impressum', href: '/impressum' }, { placement: 'footer_platform', label: 'P', href: '/#platform' }, { placement: 'footer_company', label: 'C', href: 'mailto:a@b.test' }]), 'footer').ok);
    const bad = parseLinkForm(linkForm([{ placement: 'header', label: 'X', href: '/x' }]), 'footer'); assert.equal(bad.ok, false); assert.match(bad.errors.join(), /choose where it goes/);
  });
  test('each row is checked: label, link, show-when, order and countries', () => {
    const e = (o) => parseLinkForm(linkForm([o]), 'header').errors.join(' | ');
    assert.match(e({ label: 'x', href: '' }), /link must be/); assert.match(e({ label: '', href: '/x' }), /label is required/);
    assert.match(e({ label: 'x', href: 'javascript:alert(1)' }), /link must be/); assert.match(e({ label: 'x', href: '//evil.test' }), /link must be/); assert.match(e({ label: 'x', href: 'http://plain.test' }), /link must be/);
    assert.match(e({ label: 'x', href: '/x', show: 'whenever' }), /Show when/); assert.match(e({ label: 'x', href: '/x', sort: 'abc' }), /order must be a number/);
    assert.match(e({ label: 'x', href: '/x', allow: 'Narnia' }), /Only show in/); assert.match(e({ label: 'x', href: '/x', deny: 'ZZ' }), /Never show in/);
    assert.match(e({ label: 'a'.repeat(81), href: '/x' }), /label is required/);
    assert.equal(parseLinkForm(linkForm([{ label: 'x', href: '/x', show: 'page:about' }]), 'header').ok, true);
  });
  test('targets without links refuse the form; too many rows are refused', () => {
    assert.equal(parseLinkForm(linkForm([{ label: 'x', href: '/x' }]), 'hero').ok, false);
    const many = parseLinkForm(linkForm(Array.from({ length: MAX_LINKS + 1 }, (_, i) => ({ label: `L${i}`, href: '/x' }))), 'header'); assert.equal(many.ok, false); assert.match(many.errors.join(), new RegExp(`At most ${MAX_LINKS}`));
  });
});

describe('links editor and copy current links', () => {
  const makeOverride = async (env, o = {}) => (await createCmsRecord(env, 'geo_overrides', overrideForm(o))).id;

  test('save replaces the links of the override; a bad row saves nothing', async () => {
    const { env, db, call } = await setup(); const id = await makeOverride(env);
    const ok = await call('POST', `/cms/geo_overrides/${id}/links`, { form: linkForm([{ label: 'Preise', href: '/pricing' }, { label: 'Kontakt', href: '/contact', allow: 'DE' }]) });
    assert.equal(ok.status, 302); assert.match(flashOf(ok), /Saved 2 links/);
    assert.deepEqual((await rows(db, 'SELECT label, geo_allow FROM lummet_geo_override_links WHERE override_id = ? ORDER BY sort_order', id)).map((r) => [r.label, r.geo_allow]), [['Preise', null], ['Kontakt', 'DE']]);
    const again = await call('POST', `/cms/geo_overrides/${id}/links`, { form: linkForm([{ label: 'Nur eins', href: '/pricing' }]) }); assert.match(flashOf(again), /Saved 1 link\./);
    assert.equal((await rows(db, 'SELECT * FROM lummet_geo_override_links WHERE override_id = ?', id)).length, 1);
    const bad = await call('POST', `/cms/geo_overrides/${id}/links`, { form: linkForm([{ label: 'Boese', href: 'javascript:1' }]) });
    assert.match(bad.headers.get('location'), /flash_type=error/); assert.equal((await rows(db, 'SELECT label FROM lummet_geo_override_links WHERE override_id = ?', id))[0].label, 'Nur eins');
  });
  test('an announce or hero override has no links to save', async () => {
    const { env } = await setup(); const id = (await createCmsRecord(env, 'geo_overrides', overrideForm({ target: 'announce', announce_text: 'Hi' }))).id;
    const r = await saveLinks(env, id, linkForm([{ label: 'x', href: '/x' }])); assert.equal(r.ok, false);
  });
  test('copy current links fills every placement without links, using the published defaults and their country rules', async () => {
    const { env, db } = await setup(); const id = await makeOverride(env);
    await db.prepare("UPDATE lummet_nav_links SET geo_deny = 'US' WHERE placement = 'header' AND label = 'Brands'").run();
    await db.prepare("UPDATE lummet_nav_links SET status = 'draft' WHERE placement = 'header_cta' AND label = 'Sign in'").run();
    const expected = (await rows(db, "SELECT * FROM lummet_nav_links WHERE status = 'published' AND placement IN ('header', 'header_cta')")).length;
    const res = await copyCurrentLinks(env, id); assert.equal(res.ok, true); assert.equal(res.copied, expected);
    const copied = await rows(db, 'SELECT * FROM lummet_geo_override_links WHERE override_id = ?', id);
    assert.equal(copied.length, expected); assert.ok(copied.every((l) => l.status === 'published')); assert.ok(!copied.some((l) => l.label === 'Sign in'));
    assert.equal(copied.find((l) => l.label === 'Brands').geo_deny, 'US');
    assert.ok(copied.some((l) => l.placement === 'header_cta') && copied.some((l) => l.placement === 'header'));
  });
  test('copying twice adds nothing, and links you already wrote are kept', async () => {
    const { env, db } = await setup(); const id = await makeOverride(env);
    await saveLinks(env, id, linkForm([{ placement: 'header', label: 'Meine Preise', href: '/pricing' }]));
    const res = await copyCurrentLinks(env, id); const defaultsCta = (await rows(db, "SELECT * FROM lummet_nav_links WHERE status = 'published' AND placement = 'header_cta'")).length; assert.equal(res.copied, defaultsCta);
    const header = await rows(db, "SELECT label FROM lummet_geo_override_links WHERE override_id = ? AND placement = 'header'", id); assert.deepEqual(header.map((r) => r.label), ['Meine Preise']); // header already had links: untouched
    const total = (await rows(db, 'SELECT * FROM lummet_geo_override_links WHERE override_id = ?', id)).length;
    assert.equal((await copyCurrentLinks(env, id)).copied, 0); assert.equal((await rows(db, 'SELECT * FROM lummet_geo_override_links WHERE override_id = ?', id)).length, total);
  });
  test('footer overrides copy the three footer columns', async () => {
    const { env, db } = await setup(); const id = (await createCmsRecord(env, 'geo_overrides', overrideForm({ target: 'footer' }))).id;
    await copyCurrentLinks(env, id); const got = new Set((await rows(db, 'SELECT placement FROM lummet_geo_override_links WHERE override_id = ?', id)).map((r) => r.placement));
    assert.deepEqual([...got].sort(), ['footer_company', 'footer_legal', 'footer_platform']);
  });
  test('the copy button works through the screen, and says what it did', async () => {
    const { env, call } = await setup(); const id = await makeOverride(env);
    const res = await call('POST', `/cms/geo_overrides/${id}/links/copy`, {}); assert.equal(res.status, 302); assert.match(flashOf(res), /Copied \d+ current links/);
    const none = await call('POST', `/cms/geo_overrides/${id}/links/copy`, {}); assert.match(flashOf(none), /Nothing to copy/);
    const hero = (await createCmsRecord(env, 'geo_overrides', overrideForm({ target: 'hero', hero_title: 'x' }))).id;
    assert.match((await call('POST', `/cms/geo_overrides/${hero}/links/copy`, {})).headers.get('location'), /flash_type=error/);
  });
});

describe('check a country', () => {
  test('the card needs exactly one valid code', async () => {
    const { env } = await setup();
    for (const bad of ['', 'DE,AT', 'ZZ', '@EU']) { const r = await checkCountryCard(env, bad); assert.equal(r.ok, false, bad); assert.match(r.error, /one country code/); }
  });
  test('lists every ruled element and what the country sees', async () => {
    const { env, db } = await setup();
    await db.prepare("UPDATE lummet_pages SET geo_deny = 'DE' WHERE slug = 'about'").run();
    await db.prepare("UPDATE lummet_nav_links SET geo_allow = 'US' WHERE placement = 'header' AND label = 'Brands'").run();
    await setSiteSettings(env, { hero_geo_allow: 'US' });
    await createCmsRecord(env, 'geo_overrides', overrideForm({ name: 'DE footer', target: 'footer', status: 'published', footer_text: 'Hallo' }));
    const de = await checkCountryCard(env, 'de'); assert.ok(de.ok); assert.equal(de.country, 'DE');
    const by = (g) => de.rows.filter((r) => r.group.startsWith(g));
    assert.equal(by('Page')[0].state, 'hidden'); assert.equal(by('Link')[0].state, 'hidden'); assert.equal(by('Hero')[0].state, 'hidden'); assert.equal(by('Override')[0].state, 'override');
    const us = await checkCountryCard(env, 'US'); assert.equal(us.rows.find((r) => r.group === 'Page').state, 'shown'); assert.equal(us.rows.find((r) => r.group === 'Hero').state, 'shown');
  });
  test('with no rules at all it says so', async () => {
    const { call } = await setup(); const page = await (await call('GET', '/cms/geo-check?country=DE')).text();
    assert.match(page, /Nothing has a country rule yet/);
  });
  test('the screen: heading, form, table rows and an error for a bad code', async () => {
    const { db, call } = await setup(); await db.prepare("UPDATE lummet_pages SET geo_deny = 'DE' WHERE slug = 'about'").run();
    const ok = await (await call('GET', '/cms/geo-check?country=DE')).text(); assert.match(ok, /Check a country/); assert.match(ok, /Hidden/); assert.match(ok, /Affiliate|About/);
    const bad = await (await call('GET', '/cms/geo-check?country=ZZ')).text(); assert.match(bad, /Enter one country code/);
    const empty = await (await call('GET', '/cms/geo-check')).text(); assert.match(empty, /Enter a two-letter country code/);
  });
  test('a person without the permission does not get the card', async () => {
    const { call, login } = await setup(); const staff = await login('staffNone');
    const res = await call('GET', '/cms/geo-check?country=DE', { sid: staff.sessionId }); assert.notEqual(res.status, 200);
  });
  test('signed out: redirected away, nothing shown', async () => {
    const { call } = await setup(); const res = await call('GET', '/cms/geo-check?country=DE', { sid: null }); assert.notEqual(res.status, 200);
  });
});

describe('screens and deletion', () => {
  test('the list carries the check form; the edit page has the links editor only for header and footer overrides', async () => {
    const { env, call } = await setup();
    const header = (await createCmsRecord(env, 'geo_overrides', overrideForm({ target: 'header' }))).id; const bar = (await createCmsRecord(env, 'geo_overrides', overrideForm({ target: 'announce', announce_text: 'Hi' }))).id;
    const list = await (await call('GET', '/cms/geo_overrides')).text(); assert.match(list, /Check a country/); assert.match(list, /DE header/);
    const h = await (await call('GET', `/cms/geo_overrides/${header}/edit`)).text(); assert.match(h, /Copy current links/); assert.match(h, new RegExp(PLACEMENT_LABELS.header)); assert.match(h, /name="count"/);
    const b = await (await call('GET', `/cms/geo_overrides/${bar}/edit`)).text(); assert.ok(!/Copy current links/.test(b)); assert.match(b, /name="announce_text"/); assert.ok(!/name="hero_title"/.test(b));
    const fresh = await (await call('GET', '/cms/geo_overrides/new')).text(); assert.match(fresh, /after saving/); assert.match(fresh, /name="hero_title"/); assert.match(fresh, /data-for-targets="hero"/);
  });
  test('the navigation lists Geo overrides', async () => {
    const { call } = await setup(); assert.match(await (await call('GET', '/cms/geo_overrides')).text(), /href="\/cms\/geo_overrides"/);
  });
  test('deleting an override deletes its links', async () => {
    const { env, db, call } = await setup(); const id = (await createCmsRecord(env, 'geo_overrides', overrideForm())).id;
    await saveLinks(env, id, linkForm([{ label: 'Preise', href: '/pricing' }]));
    const other = (await createCmsRecord(env, 'geo_overrides', overrideForm({ name: 'Other' }))).id; await saveLinks(env, other, linkForm([{ label: 'Bleibt', href: '/pricing' }]));
    const res = await call('POST', `/cms/geo_overrides/${id}/delete`, { form: { x: '1' } }); assert.equal(res.status, 200);
    assert.equal((await rows(db, 'SELECT * FROM lummet_geo_overrides WHERE id = ?', id)).length, 0);
    assert.equal((await rows(db, 'SELECT * FROM lummet_geo_override_links WHERE override_id = ?', id)).length, 0);
    assert.equal((await rows(db, 'SELECT * FROM lummet_geo_override_links WHERE override_id = ?', other)).length, 1);
  });
  test('the slider editor offers per-slide country boxes', async () => {
    const { db, call } = await setup();
    const { id } = await db.prepare("INSERT INTO lummet_advertisements (name, placement, status, sort_order) VALUES ('Probe', 'homepage_banner', 'active', 0) RETURNING id").first();
    const page = await (await call('GET', `/cms/advertisements/${id}/edit`)).text();
    assert.match(page, /geo_allow/); assert.match(page, /Only show in/);
  });
  test('saving a slider with a per-slide rule keeps it expanded; a bad code is a 422 with the slide number', async () => {
    const { db, call, env } = await setup();
    const { id } = await db.prepare("INSERT INTO lummet_advertisements (name, placement, status, sort_order) VALUES ('Probe', 'homepage_banner', 'active', 0) RETURNING id").first();
    const send = (slides) => worker.fetch(new Request(`https://lummet.test/cms/advertisements/${id}/slider`, { method: 'POST', redirect: 'manual', headers: { Cookie: `lummet_session=${env._sid}`, 'content-type': 'application/json' }, body: JSON.stringify({ settings: {}, slides }) }), env, { waitUntil() {} });
    const root = await authenticateAdmin(env, 'superAdmin@example.com', FIXTURE_PASSWORDS.superAdmin, 'ip-2'); env._sid = root.sessionId;
    const slide = (o) => ({ key: 'a', image: '/brand-media/ads/a.jpg', url: '/p/a', ...o });
    const ok = await send([slide({ geo_allow: '@BENELUX', geo_deny: 'nl' })]); assert.equal(ok.status, 200);
    const stored = JSON.parse((await db.prepare('SELECT data_json FROM lummet_ad_slides WHERE ad_id = ?').bind(id).first()).data_json); assert.equal(stored.geo_allow, 'BE,NL,LU'); assert.equal(stored.geo_deny, 'NL');
    const bad = await send([slide({ geo_allow: 'Mars' })]); assert.equal(bad.status, 422); assert.match((await bad.json()).errors.join(' '), /Slide 1/);
  });
});
