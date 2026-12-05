// test/geo-override-editor.test.js: the Geo overrides editor as staff really use it (v2.15.1 fix): a hero override can be created from the
// new form in one go (its fields are on the form), a refused save keeps what was typed, the link editor is made of cards instead of a
// seven-column table (phones), and each kind of override, created the way staff create it, is what the right visitors see.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import { seedFixtures, FIXTURE_PASSWORDS } from './support/fixtures.js';
import { authenticateAdmin } from '../worker/auth.js';
import { createAssets, createPublicEnv } from './support/public-env.js';
import { createCmsRecord } from '../worker/cms.js';
import { saveLinks } from '../worker/geo-overrides.js';
import { handlePublicRoute } from '../worker/public-site/router.js';
import { _resetGeoSnapshot } from '../worker/geo-snapshot.js';

async function setup() {
  const db = createTestDb(); applyMigrations(db); await seedFixtures(db);
  const env = { LUMMET_DB: db, db, ASSETS: createAssets(), CONTACT_EMAIL: 'hello@example.test', CREDENTIAL_KEK: btoa('k'.repeat(32)) };
  const root = await authenticateAdmin(env, 'superAdmin@example.com', FIXTURE_PASSWORDS.superAdmin, 'ip-editor');
  const call = (method, path, form) => worker.fetch(new Request(`https://lummet.test${path}`, {
    method, redirect: 'manual',
    headers: { Cookie: `lummet_session=${root.sessionId}`, ...(form ? { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://lummet.test' } : {}) },
    body: form ? new URLSearchParams(form).toString() : undefined
  }), env, { waitUntil() {} });
  return { env, db, call };
}
const rows = async (db, sql, ...b) => (await db.prepare(sql).bind(...b).all()).results;
// What the browser sends from the new form: every group's fields are present, the ones of other targets blank.
const newForm = (o = {}) => ({
  name: 'DE hero', target: 'hero', geo_allow: 'DE, AT', geo_deny: '', status: 'published', sort_order: '0',
  hero_eyebrow: '', hero_title: '', hero_subtitle: '', hero_cta_primary_label: '', hero_cta_primary_href: '', hero_cta_secondary_label: '', hero_cta_secondary_href: '', hero_background: '',
  announce_text: '', announce_link_text: '', announce_url: '', footer_text: '', footer_copyright: '', footer_note: '', ...o
});

describe('new override form', () => {
  test('shows the replacement fields of every target, grouped, so a hero override can be filled in at creation', async () => {
    const { call } = await setup(); const page = await (await call('GET', '/cms/geo_overrides/new')).text();
    for (const f of ['hero_title', 'hero_subtitle', 'hero_cta_primary_label', 'hero_background', 'announce_text', 'announce_url', 'footer_text', 'footer_copyright', 'footer_note']) assert.match(page, new RegExp(`name="${f}"`), f);
    assert.match(page, /data-for-targets="hero"/); assert.match(page, /data-for-targets="announce"/); assert.match(page, /data-for-targets="footer"/);
    assert.match(page, /<script nonce="[^"]+">\(function\(\)\{var sel=document\.querySelector\('select\[name="target"\]'\)/);
    assert.doesNotMatch(page, /Save first/); assert.match(page, /after saving/);
  });
  test('creating a hero override from the form saves it (the case that used to be refused)', async () => {
    const { call, db } = await setup();
    const res = await call('POST', '/cms/geo_overrides/new', newForm({ hero_title: 'Hallo Welt', hero_subtitle: 'Fuer Deutschland' }));
    assert.equal(res.status, 302, 'redirects to the list when saved');
    const [row] = await rows(db, "SELECT * FROM lummet_geo_overrides WHERE target = 'hero'");
    assert.equal(row.hero_title, 'Hallo Welt'); assert.equal(row.geo_allow, 'DE,AT'); assert.equal(row.announce_text, null); assert.equal(row.footer_text, null);
  });
  test('a bar and a footer override created from the same form keep only their own fields', async () => {
    const { call, db } = await setup();
    assert.equal((await call('POST', '/cms/geo_overrides/new', newForm({ name: 'DE bar', target: 'announce', announce_text: 'Nur DE', hero_title: 'stray' }))).status, 302);
    assert.equal((await call('POST', '/cms/geo_overrides/new', newForm({ name: 'DE footer', target: 'footer', footer_text: 'Fuss', announce_text: 'stray' }))).status, 302);
    const bar = (await rows(db, "SELECT * FROM lummet_geo_overrides WHERE target = 'announce'"))[0]; const foot = (await rows(db, "SELECT * FROM lummet_geo_overrides WHERE target = 'footer'"))[0];
    assert.equal(bar.announce_text, 'Nur DE'); assert.equal(bar.hero_title, null); assert.equal(foot.footer_text, 'Fuss'); assert.equal(foot.announce_text, null);
  });
  test('a refused save shows the form again with what was typed, the chosen target and the error', async () => {
    const { call } = await setup();
    const res = await call('POST', '/cms/geo_overrides/new', newForm({ name: 'Mein Name', geo_allow: 'CH', hero_subtitle: '' }));
    assert.equal(res.status, 200); const page = await res.text();
    assert.match(page, /Fill at least one hero field/); assert.match(page, /value="Mein Name"/); assert.match(page, /value="hero" selected/); assert.match(page, />CH<\/textarea>/);
  });
  test('a refused edit keeps the typed text and the stored target', async () => {
    const { call, db } = await setup();
    await call('POST', '/cms/geo_overrides/new', newForm({ hero_title: 'Alt' })); const { id } = (await rows(db, 'SELECT id FROM lummet_geo_overrides'))[0];
    const res = await call('POST', `/cms/geo_overrides/${id}/edit`, newForm({ name: 'Neu getippt', geo_allow: '', hero_title: 'Neu' }));
    assert.equal(res.status, 200); const page = await res.text();
    assert.match(page, /at least one country/); assert.match(page, /value="Neu getippt"/); assert.match(page, /value="Neu"/); assert.match(page, /<input type="hidden" name="target" value="hero"/);
  });
});

describe('links editor is made of cards', () => {
  test('no table; labelled fields with the same names as before; blank rows folded in a details block', async () => {
    const { env, call } = await setup();
    const { id } = await createCmsRecord(env, 'geo_overrides', { name: 'DE header', target: 'header', geo_allow: 'DE', geo_deny: '', status: 'draft', sort_order: '0' });
    await saveLinks(env, id, { count: '1', l0_placement: 'header', l0_label: 'Preise', l0_href: '/pricing' });
    const page = await (await call('GET', `/cms/geo_overrides/${id}/edit`)).text();
    const panel = page.slice(page.indexOf('Links shown instead of the default'));
    assert.ok(!/<table/.test(panel), 'no table in the links editor');
    assert.match(panel, /class="gl-row"/); assert.match(panel, /class="gl-row gl-new"/); assert.match(panel, /<details class="gl-add"/);
    for (const k of ['placement', 'label', 'href', 'show', 'status', 'sort', 'allow', 'deny']) assert.match(panel, new RegExp(`name="l0_${k}"`), k);
    for (const k of ['label', 'href', 'show', 'status', 'sort', 'allow', 'deny']) assert.match(panel, new RegExp(`<label for="l0_${k}">`), k);
    assert.match(panel, /value="Preise"/); assert.match(panel, /Link 1/); assert.match(panel, /New link/);
    const total = Number(/name="count" value="(\d+)"/.exec(panel)[1]); assert.ok(panel.includes(`name="l${total - 1}_placement"`)); assert.ok(!panel.includes(`name="l${total}_placement"`));
  });
  test('the cards save through the same handler as before', async () => {
    const { env, db, call } = await setup();
    const { id } = await createCmsRecord(env, 'geo_overrides', { name: 'DE header', target: 'header', geo_allow: 'DE', geo_deny: '', status: 'published', sort_order: '0' });
    const res = await call('POST', `/cms/geo_overrides/${id}/links`, { count: '1', l0_placement: 'header', l0_label: 'Karten', l0_href: '/brands', l0_show: 'always', l0_status: 'published', l0_sort: '', l0_allow: '', l0_deny: '' });
    assert.equal(res.status, 302);
    assert.equal((await rows(db, 'SELECT label FROM lummet_geo_override_links WHERE override_id = ?', id))[0].label, 'Karten');
  });
});

describe('what visitors get from overrides created through the staff layer', () => {
  const visit = async (env, country) => { _resetGeoSnapshot(env); const res = await handlePublicRoute({ request: new Request('https://lummet.test/', { headers: country ? { 'cf-ipcountry': country } : {} }), env, ctx: { waitUntil() {} } }); return res.text(); };
  const setting = (db, key, value) => db.prepare('INSERT INTO lummet_site_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, value).run();
  const make = (env, o) => createCmsRecord(env, 'geo_overrides', newForm(o));

  test('bar above the header: DE sees the override, everyone else the default; draft, order and Except in are respected', async () => {
    const env = createPublicEnv(); await setting(env.db, 'announce_text', 'Geo Probe Bar Default');
    await make(env, { name: 'DE bar', target: 'announce', geo_allow: 'DE', announce_text: 'Geo Probe Bar DE', announce_link_text: 'Mehr', announce_url: '/pricing' });
    assert.ok((await visit(env, 'DE')).includes('Geo Probe Bar DE')); assert.ok(!(await visit(env, 'DE')).includes('Geo Probe Bar Default'));
    const us = await visit(env, 'US'); assert.ok(us.includes('Geo Probe Bar Default')); assert.ok(!us.includes('Geo Probe Bar DE'));
    await make(env, { name: 'DE bar first', target: 'announce', geo_allow: 'DE, AT', sort_order: '-5', announce_text: 'Geo Probe Bar First' });
    assert.ok((await visit(env, 'DE')).includes('Geo Probe Bar First'), 'lowest order wins');
    await make(env, { name: 'AT only', target: 'announce', geo_allow: '@DACH', geo_deny: 'CH', announce_text: 'Geo Probe Bar DACH' });
    assert.ok(!(await visit(env, 'CH')).includes('Geo Probe Bar DACH'), 'Except in always wins');
    await make(env, { name: 'Draft bar', target: 'announce', status: 'draft', geo_allow: 'FR', announce_text: 'Geo Probe Bar Draft' });
    assert.ok(!(await visit(env, 'FR')).includes('Geo Probe Bar Draft'), 'a draft is never shown');
  });
  test('hero: DE sees the override title, others the default hero', async () => {
    const env = createPublicEnv();
    await make(env, { name: 'DE hero', target: 'hero', geo_allow: 'DE', hero_title: 'Geo Probe Hero DE', hero_cta_primary_label: 'Los', hero_cta_primary_href: '/pricing' });
    assert.ok((await visit(env, 'DE')).includes('Geo Probe Hero DE')); const us = await visit(env, 'US'); assert.ok(!us.includes('Geo Probe Hero DE')); assert.ok(us.includes('Build and run affiliate websites'));
  });
  test('footer: DE sees the override text', async () => {
    const env = createPublicEnv();
    await make(env, { name: 'DE footer', target: 'footer', geo_allow: 'DE', footer_text: 'Geo Probe Footer DE' });
    assert.ok((await visit(env, 'DE')).includes('Geo Probe Footer DE')); assert.ok(!(await visit(env, 'US')).includes('Geo Probe Footer DE'));
  });
  test('header links: DE sees the override menu', async () => {
    const env = createPublicEnv();
    const { id } = await createCmsRecord(env, 'geo_overrides', { name: 'DE header', target: 'header', geo_allow: 'DE', geo_deny: '', status: 'published', sort_order: '0' });
    await saveLinks(env, id, { count: '1', l0_placement: 'header', l0_label: 'Geo Probe Menu DE', l0_href: '/pricing' });
    assert.ok((await visit(env, 'DE')).includes('Geo Probe Menu DE')); assert.ok(!(await visit(env, 'US')).includes('Geo Probe Menu DE'));
  });
});
