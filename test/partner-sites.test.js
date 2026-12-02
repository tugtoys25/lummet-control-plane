// Partner Ads "My sites": a partner who NEEDS promotion adds a website Lummet does not host, proves they control it, lists pages and is told what staff decide.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { normalizeHost, cleanSitePath } from '../worker/adnet/partner-site-routes.js';

const set = (t, key, value) => t.staff('PUT', '/api/platform/ads/settings', { json: { key, value } });
const on = async (t) => { await set(t, 'partner_sites_enabled', 'on'); return t; };
const mine = (t, path, o = {}) => t.send(o.method || 'GET', path, { cookie: t.cookie, ...o });
const addSite = (t, host, name = '') => mine(t, '/partner-ads/sites', { method: 'POST', form: { host, name } });
const siteIdOf = (res) => res.headers.get('location').match(/sites\/([\w-]+)/)[1];
const flash = (res) => decodeURIComponent((/flash=([^&]*)/.exec(res.headers.get('location')) || [])[1] || '');
const row = (t, id) => t.ads.prepare('SELECT * FROM adnet_sites WHERE id = ?').bind(id).first();

test('host and path helpers only accept a public website address', () => {
  assert.equal(normalizeHost('https://WWW.Example.com/some/page?x=1'), 'www.example.com');
  assert.equal(normalizeHost('example.org'), 'example.org');
  for (const bad of ['', 'localhost', '10.0.0.1', 'example.com:8080', 'user@example.com', 'http://', 'a b.com', '-bad.example.com']) assert.equal(normalizeHost(bad), '', bad);
  assert.equal(cleanSitePath('/offers/spring?x=1'), '/offers/spring');
  assert.equal(cleanSitePath('offers'), '');
  assert.equal(cleanSitePath('/a b'), '');
});

test('the feature is off by default, and only an approved partner gets it', async () => {
  const t = await setup();
  const unknown = await mine(t, '/partner-ads/no-such-page');
  const off = await mine(t, '/partner-ads/sites');
  assert.equal(off.status, unknown.status); assert.equal(off.headers.get('location'), unknown.headers.get('location')); // off = exactly like a page that does not exist
  await on(t);
  assert.equal((await mine(t, '/partner-ads/sites')).status, 200);
  assert.equal((await t.send('GET', '/partner-ads/sites')).status, 302); // not signed in -> sign-in
  await t.ads.prepare(`UPDATE adnet_partners SET status = 'suspended'`).run();
  assert.notEqual((await mine(t, '/partner-ads/sites')).status, 200); // a suspended partner is signed out, never served the page
});

test('adding a site: a pasted URL becomes the host, staff are alerted, the owner is the partner', async () => {
  const t = await on(await setup());
  const res = await addSite(t, 'https://www.Brand-Example.com/landing?x=1', 'Brand');
  assert.equal(res.status, 302);
  const id = siteIdOf(res);
  const s = await row(t, id);
  assert.equal(s.host, 'www.brand-example.com'); assert.equal(s.owner_partner_id, t.partner.id); assert.equal(s.status, 'pending'); assert.equal(s.tenant_id, null);
  assert.ok(s.proof_token && /^pk_[0-9a-f]{20}$/.test(s.public_key));
  assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_staff_notices WHERE kind = 'feed.site_waiting'`).first()).n, 1);
  assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_audit WHERE action = 'site.create_by_partner'`).first()).n, 1);
  const page = await (await mine(t, '/partner-ads/sites')).text();
  assert.match(page, /Brand/); assert.match(page, /Not proven yet/);
});

test('refused: bad hosts, our own hosts, a taken host or its www twin, and the per-partner limit', async () => {
  const t = await on(await setup());
  assert.equal((await addSite(t, 'example.com:8080')).status, 400);
  assert.equal((await addSite(t, 'lummet.test')).status, 400);          // the control plane itself
  assert.equal((await addSite(t, 'level.casino')).status, 409);         // a staff site
  assert.equal((await addSite(t, 'www.level.casino')).status, 409);     // its www twin
  assert.equal((await addSite(t, 'supui.com')).status, 409);            // a reserved redirect domain
  await set(t, 'partner_site_limit', '1');
  assert.equal((await addSite(t, 'first-owned.com')).status, 302);
  assert.equal((await addSite(t, 'second-owned.com')).status, 409);
  assert.equal((await addSite(t, 'FIRST-OWNED.com')).status, 409);
});

test('a partner cannot see or change another partner\'s site', async () => {
  const t = await on(await setup());
  await t.ads.prepare(`INSERT INTO adnet_sites (id, name, host, owner_partner_id) VALUES ('other-site-001', 'Other', 'other-owner.com', 'someone-else')`).run();
  for (const [m, p] of [['GET', '/partner-ads/sites/other-site-001'], ['POST', '/partner-ads/sites/other-site-001/proof'], ['POST', '/partner-ads/sites/other-site-001/proof/rotate'], ['POST', '/partner-ads/sites/other-site-001/pages'], ['POST', '/partner-ads/sites/other-site-001/remove']]) {
    assert.equal((await mine(t, p, m === 'GET' ? {} : { method: m, form: { method: 'dns_txt', path: '/x', title: 'Xx' } })).status, 404, `${m} ${p}`);
  }
  assert.ok(await row(t, 'other-site-001'));
});

test('proof by DNS: a pass records consent, tells staff and the partner; a miss changes nothing', async () => {
  const t = await on(await setup());
  const id = siteIdOf(await addSite(t, 'proof-me.com', 'Proof me'));
  const token = (await row(t, id)).proof_token;
  t.env.PROOF_TXT_RESOLVER = async () => [];
  t.env.PROOF_CNAME_RESOLVER = async () => [];
  const miss = await mine(t, `/partner-ads/sites/${id}/proof`, { method: 'POST', form: { method: 'dns_txt' } });
  assert.match(flash(miss), /No TXT record/);
  assert.equal((await row(t, id)).owner_consent_at, null);
  t.env.PROOF_TXT_RESOLVER = async (name) => (name === '_lummet-ads.proof-me.com' ? [`lummet-ads-verify=${token}`] : []);
  const hit = await mine(t, `/partner-ads/sites/${id}/proof`, { method: 'POST', form: { method: 'dns_txt' } });
  assert.match(flash(hit), /Found the TXT record/);
  const s = await row(t, id);
  assert.ok(s.proof_verified_at); assert.equal(s.proof_method, 'dns_txt'); assert.ok(s.owner_consent_at);
  assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_staff_notices WHERE kind = 'feed.proof_passed'`).first()).n, 1);
  assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_notifications WHERE kind = 'site.proof_passed' AND partner_id = ?`).bind(t.partner.id).first()).n, 1);
  await mine(t, `/partner-ads/sites/${id}/proof`, { method: 'POST', form: { method: 'dns_txt' } }); // a second pass is not announced again
  assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_staff_notices WHERE kind = 'feed.proof_passed'`).first()).n, 1);
  assert.match(await (await mine(t, `/partner-ads/sites/${id}`)).text(), /Ownership proven/);
});

test('proof by file and by meta tag use only the site\'s own address, and a wrong token fails', async () => {
  const t = await on(await setup());
  const id = siteIdOf(await addSite(t, 'file-site.com'));
  const token = (await row(t, id)).proof_token;
  const asked = [];
  t.env.PROOF_FETCH = async (host, path) => { asked.push(`${host}${path}`); return path === '/.well-known/lummet-ads.txt' ? { ok: true, status: 200, text: `${token}\n` } : { ok: true, status: 200, text: `<html><head><meta name="lummet-ads-verification" content="${token}"></head></html>` }; };
  assert.match(flash(await mine(t, `/partner-ads/sites/${id}/proof`, { method: 'POST', form: { method: 'html_file' } })), /holds the token/);
  assert.match(flash(await mine(t, `/partner-ads/sites/${id}/proof`, { method: 'POST', form: { method: 'meta_tag', page: '/' } })), /meta tag is on/);
  assert.ok(asked.every((a) => a.startsWith('file-site.com/')));
  t.env.PROOF_FETCH = async () => ({ ok: true, status: 200, text: 'wrong-token' });
  assert.match(flash(await mine(t, `/partner-ads/sites/${id}/proof`, { method: 'POST', form: { method: 'html_file' } })), /not the token/);
  assert.match(flash(await mine(t, `/partner-ads/sites/${id}/proof`, { method: 'POST', form: { method: 'nope' } })), /Choose one of the four/);
});

test('rotating the token clears the verified stamp so the old record stops counting', async () => {
  const t = await on(await setup());
  const id = siteIdOf(await addSite(t, 'rotate-me.com'));
  const old = (await row(t, id)).proof_token;
  t.env.PROOF_TXT_RESOLVER = async () => [`lummet-ads-verify=${old}`];
  await mine(t, `/partner-ads/sites/${id}/proof`, { method: 'POST', form: { method: 'dns_txt' } });
  assert.ok((await row(t, id)).proof_verified_at);
  await mine(t, `/partner-ads/sites/${id}/proof/rotate`, { method: 'POST' });
  const s = await row(t, id);
  assert.notEqual(s.proof_token, old); assert.equal(s.proof_verified_at, null);
  assert.match(flash(await mine(t, `/partner-ads/sites/${id}/proof`, { method: 'POST', form: { method: 'dns_txt' } })), /No TXT record/);
});

test('proof checks are throttled per partner', async () => {
  const t = await on(await setup());
  const id = siteIdOf(await addSite(t, 'throttle-me.com'));
  t.env.PROOF_TXT_RESOLVER = async () => []; t.env.PROOF_CNAME_RESOLVER = async () => [];
  let last = '';
  for (let i = 0; i < 12; i += 1) last = flash(await mine(t, `/partner-ads/sites/${id}/proof`, { method: 'POST', form: { method: 'dns_txt' } }));
  assert.match(last, /Too many checks/);
});

test('pages: add, refuse bad or duplicate paths, hide and show', async () => {
  const t = await on(await setup());
  const id = siteIdOf(await addSite(t, 'pages-site.com'));
  const add = (form) => mine(t, `/partner-ads/sites/${id}/pages`, { method: 'POST', form });
  assert.match(flash(await add({ path: '/offers/spring?utm=1', title: 'Spring offer', kind: 'page' })), /Page added/);
  const p = await t.ads.prepare('SELECT * FROM adnet_site_pages WHERE site_id = ?').bind(id).first();
  assert.equal(p.path, '/offers/spring'); assert.equal(p.status, 'active');
  assert.match(flash(await add({ path: '/offers/spring', title: 'Again', kind: 'page' })), /already in your list/);
  assert.match(flash(await add({ path: 'no-slash', title: 'Bad path' })), /starting with a slash/);
  assert.match(flash(await add({ path: '/ok', title: 'x' })), /Give the page a title/);
  await mine(t, `/partner-ads/sites/${id}/pages/${p.id}/status`, { method: 'POST', form: { status: 'hidden' } });
  assert.equal((await t.ads.prepare('SELECT status FROM adnet_site_pages WHERE id = ?').bind(p.id).first()).status, 'hidden');
  assert.match(flash(await mine(t, `/partner-ads/sites/${id}/pages/${p.id}/status`, { method: 'POST', form: { status: 'weird' } })), /not allowed/);
});

test('a waiting site can be removed; one with a campaign cannot', async () => {
  const t = await on(await setup());
  const id = siteIdOf(await addSite(t, 'remove-me.com'));
  await mine(t, `/partner-ads/sites/${id}/pages`, { method: 'POST', form: { path: '/a', title: 'Page A' } });
  assert.match(flash(await mine(t, `/partner-ads/sites/${id}/remove`, { method: 'POST' })), /was removed/);
  assert.equal(await row(t, id), null);
  assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_site_pages WHERE site_id = ?').bind(id).first()).n, 0);
  // the staff site of the chain has a campaign and is not owned by the partner: never removable through this route
  const kept = siteIdOf(await addSite(t, 'keep-me.com'));
  await t.ads.prepare(`INSERT INTO adnet_campaigns (id, partner_id, site_id, page_id, name) VALUES ('camp-keep-0001', ?, ?, 'p1', 'C')`).bind(t.partner.id, kept).run();
  assert.match(flash(await mine(t, `/partner-ads/sites/${kept}/remove`, { method: 'POST' })), /Only a site that is still waiting/);
  assert.ok(await row(t, kept));
});

test('staff approval tells the owner, and an approved proven site gets its hidden browser key', async () => {
  const t = await on(await setup());
  const id = siteIdOf(await addSite(t, 'approve-me.com'));
  const token = (await row(t, id)).proof_token;
  t.env.PROOF_TXT_RESOLVER = async () => [`lummet-ads-verify=${token}`];
  await mine(t, `/partner-ads/sites/${id}/proof`, { method: 'POST', form: { method: 'dns_txt' } });
  assert.equal((await t.staff('POST', `/api/platform/ads/sites/${id}/status`, { json: { to: 'approved' } })).status, 200);
  assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_notifications WHERE kind = 'site.decision' AND partner_id = ?`).bind(t.partner.id).first()).n, 1);
  assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_site_integrations WHERE site_id = ? AND status = 'active'`).bind(id).first()).n, 1);
  const page = await (await mine(t, `/partner-ads/sites/${id}`)).text();
  assert.match(page, /Approved/); assert.match(page, /What promoters sent you/);
});

test('a staff-added site that was never proven does not get a hidden key (manual keys stay as they are)', async () => {
  const t = await on(await setup());
  const staffSite = (await (await t.staff('POST', '/api/platform/ads/sites', { json: { name: 'Manual', host: 'manual-site.com' } })).json()).id;
  await t.staff('POST', `/api/platform/ads/sites/${staffSite}/consent`, { json: { note: 'Owner agreed by email' } });
  await t.staff('POST', `/api/platform/ads/sites/${staffSite}/status`, { json: { to: 'approved' } });
  assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_site_integrations WHERE site_id = ?`).bind(staffSite).first()).n, 0);
});

test('everything from data is escaped on the list and the site page', async () => {
  const t = await on(await setup());
  const res = await addSite(t, 'escape-test.com', '<img src=x onerror=alert(1)>');
  const id = siteIdOf(res);
  await mine(t, `/partner-ads/sites/${id}/pages`, { method: 'POST', form: { path: '/p', title: '<script>alert(2)</script>' } });
  for (const p of ['/partner-ads/sites', `/partner-ads/sites/${id}`]) {
    const html = await (await mine(t, p)).text();
    assert.ok(!html.includes('<img src=x'), p); assert.ok(!html.includes('<script>alert('), p);
  }
});

test('the overview shows the My sites tile only while the feature is on', async () => {
  const t = await setup();
  assert.ok(!(await (await mine(t, '/partner-ads')).text()).includes('/partner-ads/sites'));
  await on(t);
  assert.ok((await (await mine(t, '/partner-ads')).text()).includes('/partner-ads/sites'));
});
