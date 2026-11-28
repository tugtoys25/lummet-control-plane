// Sites as the hub: site cards, the single-site page (/app/sites/:id), and Contents & passwords (renamed; its logic is unchanged).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import worker from '../worker/index.js';
import * as sites from '../worker/sites.js';
import * as plans from '../worker/plans.js';

function env() { const db = createTestDb(); applyMigrations(db); return { LUMMET_DB: db, CREDENTIAL_KEK: btoa('k'.repeat(32)) }; }
const ctx = { waitUntil(p) { Promise.resolve(p).catch(() => {}); } };
async function call(e, method, path, body, cookie) {
  const h = new Headers({ 'CF-Connecting-IP': '198.51.100.' + (Math.floor(Math.random() * 200) + 1) });
  if (cookie) h.set('Cookie', cookie); if (body) h.set('Content-Type', 'application/json');
  const res = await worker.fetch(new Request('https://cp.test' + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' }), e, ctx);
  return { status: res.status, text: await res.text() };
}
async function org(e, email) {
  const res = await worker.fetch(new Request('https://cp.test/api/customer/signup', { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.7' }, body: JSON.stringify({ email, password: 'Correct-Horse-Battery-9', organizationName: 'Acme' }) }), e, ctx);
  const j = await res.json(); const cookie = (res.headers.get('Set-Cookie') || '').split(';')[0];
  await plans.startTrialSubscription(e, j.organizationId, 'plan_casino_news_starter');
  return { id: j.organizationId, userId: j.userId, cookie };
}
let seq = 0;
async function site(e, o, { live = true, name = 'Main ' + (++seq), status } = {}) {
  const s = await sites.createSite(e, { organizationId: o.id, name, productId: 'prod_casino_news', actorUserId: o.userId });
  if (live) {
    const t = `t-${s.siteId}`;
    await e.LUMMET_DB.prepare(`INSERT INTO tenants (id, name, host, api_base_url) VALUES (?, 'T', ?, ?)`).bind(t, t + '.x.test', 'https://' + t + '.x.test').run();
    await e.LUMMET_DB.prepare(`UPDATE sites SET tenant_id = ?, primary_domain = 'main.example.com', status = 'active' WHERE id = ?`).bind(t, s.siteId).run();
  }
  if (status) await e.LUMMET_DB.prepare(`UPDATE sites SET status = ?, suspension_reason = ? WHERE id = ?`).bind(status, status === 'suspended' ? 'billing: free trial ended' : null, s.siteId).run();
  return s.siteId;
}

test('Sites page: a card per site with Open dashboard / View site / Manage; the table and create form are still there', async () => {
  const e = env(); const o = await org(e, 'cards@example.com'); const id = await site(e, o, { name: 'Alpha <b>' });
  const r = await call(e, 'GET', '/app/sites', null, o.cookie);
  assert.equal(r.status, 200);
  assert.match(r.text, /class="site-cards"/);
  assert.match(r.text, new RegExp(`href="/app/sites/${id}"`));
  assert.match(r.text, /Open dashboard/); assert.match(r.text, /https:\/\/main\.example\.com\/en\/dashboard/);
  assert.match(r.text, /Alpha &lt;b&gt;/); assert.doesNotMatch(r.text, /Alpha <b>/);
  assert.match(r.text, /id="sites-live"/);
  // the create form is its own page; the list only has the button
  assert.match(r.text, /id="create-site-link" href="\/app\/sites\/new"/); assert.doesNotMatch(r.text, /id="create-site-form"/);
});

test('single-site page: details, dashboard access, domains, releases, grow links; only this organization\'s sites', async () => {
  const e = env(); const o = await org(e, 'hub@example.com'); const id = await site(e, o);
  const r = await call(e, 'GET', `/app/sites/${id}`, null, o.cookie);
  assert.equal(r.status, 200);
  assert.match(r.text, /Contents &amp; passwords/); assert.match(r.text, /class="dash-pw"/);
  assert.match(r.text, /Pause site/); assert.match(r.text, /id="site-domains"/); assert.match(r.text, /id="site-releases"/);
  assert.match(r.text, /href="\/app\/analytics"/); assert.match(r.text, /&larr; All sites/);
  // another organization cannot open it
  const other = await org(e, 'other@example.com');
  assert.equal((await call(e, 'GET', `/app/sites/${id}`, null, other.cookie)).status, 404);
  assert.equal((await call(e, 'GET', '/app/sites/does-not-exist', null, o.cookie)).status, 404);
  assert.equal((await call(e, 'GET', `/app/sites/${id}`)).status === 200, false, 'needs a login');
});

test('single-site page: an editor sees no password form or pause button; a trial-paused site explains why and links to Billing', async () => {
  const e = env(); const o = await org(e, 'ed@example.com'); const id = await site(e, o, { status: 'suspended' });
  await e.LUMMET_DB.prepare(`UPDATE organization_users SET role = 'editor' WHERE organization_id = ?`).bind(o.id).run();
  const r = await call(e, 'GET', `/app/sites/${id}`, null, o.cookie);
  assert.equal(r.status, 200);
  assert.doesNotMatch(r.text, /dash-pw/); assert.doesNotMatch(r.text, /Pause site|Resume site/);
  assert.match(r.text, /Paused because your free trial ended/); assert.match(r.text, /href="\/app\/billing"/);
});

test('Contents & passwords: renamed, logic unchanged (password form for live sites, site name links to its page)', async () => {
  const e = env(); const o = await org(e, 'cp@example.com'); const id = await site(e, o);
  const r = await call(e, 'GET', '/app/content', null, o.cookie);
  assert.match(r.text, /<h1>Contents &amp; passwords<\/h1>/);
  assert.equal((r.text.match(/class="dash-pw"/g) || []).length, 1);
  assert.match(r.text, new RegExp(`href="/app/sites/${id}"`));
  assert.match(r.text, /Contents &amp; passwords<\/a>|Contents &amp; passwords/); // sidebar label
});

import vm from 'node:vm';
test('single-site page: every inline script parses (no broken quoting)', async () => {
  const e = env(); const o = await org(e, 'syn@example.com'); const id = await site(e, o);
  const r = await call(e, 'GET', `/app/sites/${id}`, null, o.cookie);
  const scripts = [...r.text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].filter((m) => !/src=/.test(m[0])).map((m) => m[1]);
  assert.ok(scripts.length >= 1);
  for (const s of scripts) assert.doesNotThrow(() => new vm.Script(s));
});

// ---- Create-site wizard (progressive enhancement over the original form) ----
test('create form: three steps, original ids kept, usage line shown; at the plan limit the form is hidden and Billing is offered', async () => {
  const e = env(); const o = await org(e, 'wiz@example.com');
  // with no sites yet the form is right on the Sites page; the dedicated create page has it too
  const first = await call(e, 'GET', '/app/sites', null, o.cookie);
  assert.match(first.text, /id="create-site-form"/); assert.doesNotMatch(first.text, /id="create-site-link"/);
  const r = await call(e, 'GET', '/app/sites/new', null, o.cookie);
  for (const id of ['create-site-form', 'site-name', 'site-product', 'site-subdomain', 'site-preset', 'wiz-next', 'wiz-back', 'wiz-submit', 'wiz-review']) assert.match(r.text, new RegExp(`id="${id}"`), id);
  assert.equal((r.text.match(/class="wiz-step"/g) || []).length, 3);
  assert.match(r.text, /Review and create/);
  const scripts = [...r.text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].filter((m) => !/src=/.test(m[0])).map((m) => m[1]);
  for (const s of scripts) assert.doesNotThrow(() => new vm.Script(s));
  // the starter plan allows one site (migration 0007): after creating one, the form is replaced by an upgrade prompt
  await site(e, o);
  const full = await call(e, 'GET', '/app/sites/new', null, o.cookie);
  assert.match(full.text, /<strong>1 of 1<\/strong> site used/);
  assert.match(full.text, /used all the sites your plan includes/);
  assert.match(full.text, /<form id="create-site-form" hidden>/);
});

import { renderSiteHubPage } from '../worker/views/customer-pages/site-hub.js';
test('single-site page lists the same three kinds of domains as the Domains page, escaped', () => {
  const html = renderSiteHubPage({
    site: { id: 's1', name: 'N', status: 'active', primary_domain: 'level.casino', tenant_id: 't', template_line: 'casino' },
    canManage: true, organizationId: 'o1',
    domains: [{ hostname: 'www.example.com', status: 'active', is_primary: 0 }],
    zones: [{ zone: { zone_name: 'zone-<b>.com' }, progress: { phase: 'live' } }],
    subdomains: [{ domain: { hostname: 'shop.example.com' }, progress: { phase: 'awaiting_dns' } }]
  });
  for (const h of ['level.casino', 'www.example.com', 'shop.example.com', 'zone-&lt;b&gt;.com']) assert.ok(html.includes(h), h);
  assert.ok(!html.includes('zone-<b>.com'));
  assert.ok(!html.includes('No custom domains yet.'));
});

// ---- Create site on its own page; compact, searchable list for big organizations ----
import { renderSitesPage, SITES_CARD_LIMIT, SITES_PAGE_SIZE } from '../worker/views/customer-pages/sites.js';
const mkSites = (n, status = 'active') => Array.from({ length: n }, (_, i) => ({ id: `s${i}`, name: `Site ${i}`, product_name: 'News', status, primary_domain: `s${i}.example.com`, app_version: '1.0.0' }));
const prod = [{ id: 'p1', name: 'Casino News' }];
const scriptsOf = (h) => [...h.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].filter((m) => !/src=/.test(m[0])).map((m) => m[1]);

test('/app/sites/new: the create page has the wizard and no sites table; it is not mistaken for a site id; non-managers go back to the list', async () => {
  const e = env(); const o = await org(e, 'newpage@example.com'); await site(e, o);
  const r = await call(e, 'GET', '/app/sites/new', null, o.cookie);
  assert.equal(r.status, 200);
  assert.match(r.text, /<h1>Create a site<\/h1>/); assert.match(r.text, /id="create-site-form"/); assert.match(r.text, /&larr; All sites/);
  assert.doesNotMatch(r.text, /id="sites-live"/); assert.doesNotMatch(r.text, /Site not found/);
  assert.equal((await call(e, 'GET', '/app/sites/new')).status === 200, false, 'needs a login');
  // after creating, the page sends the person back to the list (the list reloads in place)
  assert.match(r.text, /location\.href = '\/app\/sites'/);
});

test('Sites list: up to the card limit shows cards and no toolbar; beyond it a compact table with search, status filter and Show more', () => {
  const few = renderSitesPage({ sites: mkSites(SITES_CARD_LIMIT), products: prod, canManage: true });
  assert.match(few, /class="site-cards"/); assert.doesNotMatch(few, /id="sites-toolbar"/);
  const many = renderSitesPage({ sites: mkSites(SITES_CARD_LIMIT + 1).map((s, i) => ({ ...s, status: i === 0 ? 'failed' : i === 1 ? 'suspended' : i === 2 ? 'provisioning' : 'active' })), products: prod, canManage: true });
  assert.doesNotMatch(many, /class="site-cards"/);
  for (const id of ['sites-toolbar', 'sites-q', 'sites-status', 'sites-count', 'sites-more', 'create-site-link']) assert.match(many, new RegExp(`id="${id}"`), id);
  for (const g of ['failed', 'paused', 'setup', 'active']) assert.match(many, new RegExp(`data-group="${g}"`), g);
  assert.match(many, new RegExp(`PAGE = ${SITES_PAGE_SIZE}`));
  assert.doesNotMatch(many, /id="create-site-form"/);
  for (const s of scriptsOf(many)) assert.doesNotThrow(() => new vm.Script(s));
});

test('create page script parses and the filter script is absent where there is no table', () => {
  const html = renderSitesPage({ sites: mkSites(2), products: prod, canManage: true, mode: 'new' });
  for (const s of scriptsOf(html)) assert.doesNotThrow(() => new vm.Script(s));
  assert.doesNotMatch(html, /id="sites-toolbar"/);
  const none = renderSitesPage({ sites: [], products: prod, canManage: true });
  assert.match(none, /id="create-site-form"/); assert.doesNotMatch(none, /id="create-site-link"/);
});

// ---- Connect domain from the single-site page ----
const hubSite = { id: 'sd1', name: 'N', status: 'active', primary_domain: 'level.casino', tenant_id: 't', template_line: 'casino' };
const hubHtml = (o = {}) => renderSiteHubPage({ site: hubSite, canManage: true, organizationId: 'o1', ...o });

test('single-site page: Connect domain for an admin of an active site (pre-selects this site); nothing for others; custom-hosted sites go to Cloud hosting', () => {
  const admin = hubHtml();
  assert.match(admin, /id="connect-domain-link" href="\/app\/domains\?site=sd1#connect-domain">Connect domain</);
  assert.match(admin, /<a href="\/app\/domains">Manage domains<\/a>/);
  const editor = hubHtml({ canManage: false });
  assert.doesNotMatch(editor, /connect-domain-link/); assert.match(editor, /Manage domains/);
  const notReady = hubHtml({ site: { ...hubSite, status: 'provisioning' } });
  assert.doesNotMatch(notReady, /connect-domain-link/); assert.match(notReady, /once this site is active/);
  const custom = hubHtml({ customHosted: true });
  assert.match(custom, /id="connect-domain-link" href="\/app\/cloud-hosting">Manage domain and DNS</);
  assert.doesNotMatch(custom, /\/app\/domains\?site=/); assert.match(custom, /your own Cloudflare account/);
  assert.doesNotMatch(hubHtml({ customHosted: true, canManage: false }), /connect-domain-link/);
});

test('Domains page: ?site= pre-selects that site and the form can be linked to; another organization\'s id or junk selects nothing and is never shown', async () => {
  const e = env(); const o = await org(e, 'dom1@example.com'); const id = await site(e, o, { name: 'Mine' });
  const other = await org(e, 'dom2@example.com'); const foreign = await site(e, other, { name: 'Theirs' });
  const ok = await call(e, 'GET', `/app/domains?site=${id}`, null, o.cookie);
  assert.equal(ok.status, 200);
  assert.match(ok.text, /id="connect-domain"/); assert.match(ok.text, new RegExp(`<option value="${id}" selected>Mine</option>`));
  const plain = await call(e, 'GET', '/app/domains', null, o.cookie);
  assert.doesNotMatch(plain.text.match(/<select id="zone-site"[^>]*>([\s\S]*?)<\/select>/)[1], /selected/);
  for (const q of [foreign, '"><script>alert(1)</script>']) {
    const r = await call(e, 'GET', `/app/domains?site=${encodeURIComponent(q)}`, null, o.cookie);
    assert.equal(r.status, 200);
    const picker = r.text.match(/<select id="zone-site"[^>]*>([\s\S]*?)<\/select>/)[1];
    assert.doesNotMatch(picker, /selected/); assert.match(picker, /Mine/); assert.ok(!r.text.includes(foreign)); assert.ok(!r.text.includes('<script>alert(1)'));
  }
  // the real site page carries the link
  const page = await call(e, 'GET', `/app/sites/${id}`, null, o.cookie);
  assert.match(page.text, new RegExp(`href="/app/domains\\?site=${id}#connect-domain"`));
});
