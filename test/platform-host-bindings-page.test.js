// Host bindings staff page design: stat tiles, searchable site picker, empty state. The existing form fields and endpoints are unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import { renderPlatformHostBindingsPage } from '../worker/views/pages/platform-host-bindings.js';

const env = () => { const db = createTestDb(); applyMigrations(db); return { LUMMET_DB: db }; };
const site = (id, name, slug, organization_name = null) => ({ id, name, slug, organization_name });
const binding = (id, hostname, status, extra = {}) => ({ id, hostname, zone_name: 'lummet.app', site_id: 's1', site_name: 'Brand', site_primary_domain: 'x', status, made_primary: false, created_at: '2026-12-01', ...extra });
const render = (e, opts, admin = { id: 1, role: 'super_admin' }) => renderPlatformHostBindingsPage(e, admin, { canManage: true, bindings: [], ...opts });

test('page: the site picker lists every site, escaped, with search data and click actions; the site id field and datalist remain', async () => {
  const page = await render(env(), { sites: [site('s1', '<b>Evil</b>', 'brand', 'Org "A"'), site('s2', 'Shop', 'shop')] });
  assert.match(page, /type="search"[^>]*placeholder="Search 2 sites/);
  assert.equal((page.match(/class="hbx-site"/g) || []).length, 2);
  assert.match(page, /data-id="s1"/);
  assert.match(page, /data-q="[^"]*s2[^"]*"/);
  assert.match(page, /data-onclick="hbPickSite"/);
  assert.doesNotMatch(page, /<b>Evil<\/b>/);
  assert.match(page, /&lt;b&gt;Evil&lt;\/b&gt;/);
  assert.match(page, /<datalist id="hb-sites"><option value="s1">/);
  assert.match(page, /<input name="siteId" list="hb-sites"/);
  assert.match(page, /id="hb-bind-form"/);
  assert.match(page, /data-oninput="hbSiteTyped"/);
});

test('page: with no sites the picker explains itself and the site id field is open for typing', async () => {
  const page = await render(env(), { sites: [] });
  assert.match(page, /no active, provisioned sites/);
  assert.doesNotMatch(page, /class="hbx-site"/);
  assert.match(page, /<details class="hbx-adv" open>/);
});

test('page: stat tiles count live, needing attention, primary and shown bindings', async () => {
  const page = await render(env(), { bindings: [binding('b1', 'a.lummet.app', 'active', { made_primary: true }), binding('b2', 'b.lummet.app', 'pending'), binding('b3', 'c.lummet.app', 'failed'), binding('b4', 'd.lummet.app', 'removed', { made_primary: true })] });
  const tiles = [...page.matchAll(/<div class="stat ([^"]*)"><div class="num">(\d+)<\/div><div class="label">([^<]+)<\/div>/g)].map((m) => [m[3], Number(m[2]), m[1].trim()]);
  assert.deepEqual(tiles, [['Live', 1, 'ok'], ['Needs attention', 2, 'warn'], ['Serving as primary', 1, ''], ['Shown on this page', 4, '']]);
  assert.match(page, /<strong>a\.lummet\.app<\/strong>/);
});

test('page: the empty state keeps its message and points managers to the form; read-only staff get no picker or form', async () => {
  const manager = await render(env(), { sites: [site('s1', 'Brand', 'brand')] });
  assert.match(manager, /No host bindings yet/);
  assert.match(manager, /Bind your first host below/);
  const reader = await render(env(), { canManage: false, sites: [site('s1', 'Brand', 'brand')] }, { id: 2, role: 'admin' });
  assert.match(reader, /No host bindings yet/);
  assert.match(reader, /read-only access/);
  assert.doesNotMatch(reader, /class="hbx-site"/);
  assert.doesNotMatch(reader, /id="hb-bind-form"/);
  assert.doesNotMatch(reader, /id="hb-bulk"/);
});

test('page: bulk form gets a site dropdown that fills its site id; the old fields are still there', async () => {
  const page = await render(env(), { sites: [site('s1', 'Brand', 'brand')] });
  assert.match(page, /data-onchange="hbBulkSite"/);
  assert.match(page, /<option value="s1">Brand \(brand\)<\/option>/);
  assert.match(page, /name="hostnames"/);
  assert.match(page, /name="primaryHost"/);
});

test('page: new browser functions parse, use no escape sequences, and filter/select by data attributes only', async () => {
  const page = await render(env(), { sites: [site('s1', 'Brand', 'brand')] });
  const src = [...page.matchAll(/<script nonce="[^"]*">([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((x) => x.includes('var HB ='));
  assert.ok(src);
  assert.doesNotThrow(() => new Function(src));
  for (const fn of ['hbPickFilter', 'hbMarkSite', 'hbPickSite', 'hbSiteTyped', 'hbBulkSite', 'hbPreview', 'hbBind']) assert.match(src, new RegExp(`function ${fn}\\(`), fn);
  const added = src.slice(src.indexOf('function hbPickFilter('));
  assert.doesNotMatch(added.slice(0, added.indexOf('</script>') === -1 ? undefined : added.indexOf('</script>')), /innerHTML/);
});
