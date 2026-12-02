// Partner Ads phase 27: the optional monthly site fee (prepared, then taken from the owner's available balance one fee at a time, or waived) and merging two sites of one partner.
// Every test runs the real Worker chain on in-memory databases, like the owner-tools tests.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { ADNET_SETTINGS } from '../worker/adnet/config.js';
import { feeCsv, feeRows, feeTotals, feePercent, feePeriod } from '../worker/adnet/site-fees.js';
import { monthBounds, lastFullMonth, monthIsOver } from '../worker/repositories/adnet-site-fees.js';

const set = (t, key, value) => t.staff('PUT', '/api/platform/ads/settings', { json: { key, value } });
const count = async (t, sql, ...args) => (await t.ads.prepare(sql).bind(...args).first()).n;
const row = (t, id) => t.ads.prepare('SELECT * FROM adnet_sites WHERE id = ?').bind(id).first();
const ownerSite = async (t, host = 'owned.example.com') => {
  await set(t, 'partner_sites_enabled', 'on');
  const res = await t.send('POST', '/partner-ads/sites', { cookie: t.cookie, form: { host, name: 'Owned' } });
  assert.equal(res.status, 302); return res.headers.get('location').match(/sites\/([\w-]+)/)[1];
};
const secondPartner = async (t, { approve = true, email = 'bea@example.com' } = {}) => {
  await t.send('POST', '/partner-ads/register', { form: { email, password: 'a-long-passphrase', display_name: 'Bea', country: 'US', phone: '201 555 0124', contact_channel: 'whatsapp', contact_value: '+1 201 555 0124', terms: 'on', strategy: 'A food blog with a newsletter.', accurate: 'on', channel_kind_0: 'website', channel_url_0: 'https://bea.example.com' } });
  const p = await t.ads.prepare('SELECT * FROM adnet_partners WHERE email = ?').bind(email).first();
  assert.ok(p, 'second partner registered');
  if (approve) await t.staff('POST', `/api/platform/ads/partners/${p.id}/decision`, { json: { decision: 'approve' } });
  return p;
};

// A month that is completely over, and a day inside it (UTC), in the format the earnings table uses.
const PERIOD = lastFullMonth();
const DAY = `${PERIOD}-15 12:00:00`;
const earn = (t, { id, site, partner, micro, state = 'approved', at = DAY }) => t.ads.prepare(`INSERT INTO adnet_earnings (visit_id, partner_id, campaign_id, site_id, amount_micro, rate_rule, state, created_at) VALUES (?, ?, 'camp-x', ?, ?, 'flat', ?, ?)`).bind(id, partner, site, micro, state, at).run();
const fund = (t, partnerId, micro, ref) => t.ads.prepare(`INSERT INTO adnet_ledger (partner_id, bucket, amount_micro, kind, ref, reason, actor) VALUES (?, 'available', ?, 'adjustment', ?, 'test funding', 'system')`).bind(partnerId, micro, ref).run();
const available = async (t, partnerId) => (await t.ads.prepare(`SELECT COALESCE(SUM(amount_micro), 0) AS n FROM adnet_ledger WHERE partner_id = ? AND bucket = 'available'`).bind(partnerId).first()).n;
const fees = (t) => t.ads.prepare('SELECT * FROM adnet_site_fees ORDER BY id').all().then((r) => r.results);
const prepare = (t, period = PERIOD) => t.staff('POST', '/api/platform/ads/sites/owner-fees/prepare', { json: { period } });
// One owner site, one promoter (Bea) who earned on it: 4.00 released, 1.00 pending, 0.50 reversed (not counted); the owner's own 2.00 is not counted either. Basis 5.00.
const feeWorld = async (t) => {
  const id = await ownerSite(t); const bea = await secondPartner(t);
  await earn(t, { id: 'fee-v1', site: id, partner: bea.id, micro: 4000000 });
  await earn(t, { id: 'fee-v2', site: id, partner: bea.id, micro: 1000000, state: 'pending' });
  await earn(t, { id: 'fee-v3', site: id, partner: bea.id, micro: 500000, state: 'reversed' });
  await earn(t, { id: 'fee-v4', site: id, partner: t.partner.id, micro: 2000000 });
  return { id, bea };
};

describe('month helpers', () => {
  test('a month is YYYY-MM, runs from the first of the month to the first of the next (December rolls the year), and only a finished month can be prepared', () => {
    assert.deepEqual(monthBounds('2026-02'), { start: '2026-02-01 00:00:00', end: '2026-03-01 00:00:00' });
    assert.deepEqual(monthBounds('2026-12'), { start: '2026-12-01 00:00:00', end: '2027-01-01 00:00:00' });
    for (const bad of ['', '2026-13', '2026-00', '26-01', '2026-1', null, '2026-01-01']) assert.equal(monthBounds(bad), null, String(bad));
    const now = Date.parse('2026-12-02T10:00:00Z');
    assert.equal(lastFullMonth(now), '2026-11'); assert.equal(lastFullMonth(Date.parse('2027-01-01T00:00:00Z')), '2026-12');
    assert.equal(monthIsOver('2026-11', now), true); assert.equal(monthIsOver('2026-12', now), false); assert.equal(monthIsOver('2027-01', now), false);
    assert.equal(feePeriod('2026-12', now), '2026-11', 'an unfinished month falls back to the last finished one'); assert.equal(feePeriod('nonsense', now), '2026-11'); assert.equal(feePeriod('2026-10', now), '2026-10');
  });
  test('the percentage setting is off by default and only 1 to 100 counts', () => {
    assert.equal(ADNET_SETTINGS.site_fee_percent.default, '0');
    assert.equal(feePercent({ site_fee_percent: '0' }), 0); assert.equal(feePercent({}), 0); assert.equal(feePercent({ site_fee_percent: '15' }), 15); assert.equal(feePercent({ site_fee_percent: '101' }), 0); assert.equal(feePercent({ site_fee_percent: '-3' }), 0);
  });
  test('the CSV neutralises spreadsheet formulas and shows the frozen amounts', () => {
    const csv = feeCsv([{ id: 'sf-1', period: '2026-11', site_id: 's', host: '=evil.example.com', owner_name: '+Ada', owner_email: 'a@example.com', basis_micro: 5000000, percent: 10, fee_micro: 500000, status: 'open' }]);
    assert.match(csv, /"'=evil\.example\.com"/); assert.match(csv, /"'\+Ada"/); assert.match(csv, /"10%"/); assert.match(csv, /\r\n$/);
    assert.deepEqual(feeTotals(feeRows([{ fee_micro: 3, status: 'open' }, { fee_micro: 4, status: 'charged' }, { fee_micro: 5, status: 'waived' }])), { all_micro: 12, open_micro: 3, charged_micro: 4, waived_micro: 5 });
  });
});

describe('the site fee', () => {
  test('nothing can be prepared while site_fee_percent is 0; nothing is created and the page says fees are off', async () => {
    const t = await setup(); await feeWorld(t);
    assert.equal((await prepare(t)).status, 409);
    assert.equal((await fees(t)).length, 0);
    const page = await (await t.staff('GET', '/platform/ads/sites/owner-fees')).text();
    assert.match(page, /Fees are off/);
  });

  test('preparing freezes one fee per site: a percentage of what OTHER partners earned (released and pending, not reversed); a repeat adds nothing; a later change of the percentage changes nothing', async () => {
    const t = await setup(); const { id } = await feeWorld(t); await set(t, 'site_fee_percent', '10');
    const preview = await (await t.staff('GET', `/api/platform/ads/sites/owner-fees?period=${PERIOD}`)).json();
    assert.equal(preview.data.not_prepared.length, 1); assert.equal(preview.data.not_prepared[0].fee_micro, 500000); assert.equal(preview.data.fees.length, 0);
    const res = await prepare(t); assert.equal(res.status, 200); assert.equal((await res.json()).prepared, 1);
    const [fee] = await fees(t);
    assert.equal(fee.site_id, id); assert.equal(fee.owner_partner_id, t.partner.id); assert.equal(fee.basis_micro, 5000000); assert.equal(fee.percent, 10); assert.equal(fee.fee_micro, 500000); assert.equal(fee.status, 'open'); assert.equal(fee.period, PERIOD);
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_ledger WHERE ref LIKE 'sitefee:%'`), 0, 'preparing charges nobody');
    assert.equal((await (await prepare(t)).json()).prepared, 0, 'a repeat adds nothing');
    await set(t, 'site_fee_percent', '50'); await earn(t, { id: 'fee-late', site: id, partner: t.partner.id, micro: 1, at: DAY });
    assert.equal((await (await prepare(t)).json()).prepared, 0); assert.equal((await fees(t))[0].fee_micro, 500000, 'a prepared fee never changes');
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_audit WHERE action = 'site_fee.prepared'`), 1);
  });

  test('only a finished month can be prepared; a staff-made site and a Lummet-hosted site never get a fee', async () => {
    const t = await setup(); const { id } = await feeWorld(t); await set(t, 'site_fee_percent', '10');
    const thisMonth = new Date().toISOString().slice(0, 7);
    assert.equal((await prepare(t, thisMonth)).status, 422, 'the month is not over'); assert.equal((await prepare(t, 'nope')).status, 422);
    await earn(t, { id: 'fee-staffsite', site: t.siteId, partner: t.partner.id, micro: 9000000 });
    await t.ads.prepare(`UPDATE adnet_sites SET tenant_id = 'some-tenant' WHERE id = ?`).bind(id).run();
    assert.equal((await (await prepare(t)).json()).prepared, 0, 'a staff-made site and a Lummet-hosted site have no fee');
    assert.equal((await fees(t)).length, 0);
  });

  test('taking a fee is one entry in the owner\'s statement, once: the balance drops by the fee, the owner is told, the history keeps it, and a second try changes nothing', async () => {
    const t = await setup(); const { id } = await feeWorld(t); await set(t, 'site_fee_percent', '10'); await prepare(t); await fund(t, t.partner.id, 5000000, 'seed-1');
    const [fee] = await fees(t);
    const res = await t.staff('POST', `/api/platform/ads/sites/owner-fees/${fee.id}/charge`, { json: {} }); assert.equal(res.status, 200);
    assert.equal(await available(t, t.partner.id), 4500000);
    const row = await t.ads.prepare(`SELECT * FROM adnet_ledger WHERE ref = ?`).bind(`sitefee:${fee.id}`).first();
    assert.equal(row.amount_micro, -500000); assert.equal(row.kind, 'adjustment'); assert.equal(row.bucket, 'available'); assert.equal(row.partner_id, t.partner.id); assert.match(row.reason, /owned\.example\.com/);
    const after = (await fees(t))[0]; assert.equal(after.status, 'charged'); assert.ok(after.settled_at);
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_notifications WHERE partner_id = ? AND id = ?`, t.partner.id, `site-fee:${fee.id}`), 1);
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_audit WHERE action = 'site_fee.charged' AND entity_id = ?`, fee.id), 1);
    assert.equal((await t.staff('POST', `/api/platform/ads/sites/owner-fees/${fee.id}/charge`, { json: {} })).status, 409, 'already charged');
    assert.equal((await t.staff('POST', `/api/platform/ads/sites/owner-fees/${fee.id}/waive`, { json: { reason: 'Too late to waive this one' } })).status, 409, 'a charged fee cannot be waived');
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_ledger WHERE ref LIKE 'sitefee:%'`), 1); assert.equal(await available(t, t.partner.id), 4500000);
    assert.equal(id.length > 0, true);
  });

  test('a fee is never taken when the available balance does not cover it: it stays open, nothing is written, and it can be taken once the balance is there', async () => {
    const t = await setup(); await feeWorld(t); await set(t, 'site_fee_percent', '10'); await prepare(t);
    const [fee] = await fees(t); await fund(t, t.partner.id, 499999, 'seed-short');
    const short = await t.staff('POST', `/api/platform/ads/sites/owner-fees/${fee.id}/charge`, { json: {} });
    assert.equal(short.status, 409); assert.match((await short.json()).error, /balance/);
    assert.equal((await fees(t))[0].status, 'open'); assert.equal(await available(t, t.partner.id), 499999);
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_ledger WHERE ref LIKE 'sitefee:%'`), 0); assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_notifications WHERE id LIKE 'site-fee:%'`), 0);
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_audit WHERE action = 'site_fee.charged'`), 0, 'no history row without a charge');
    await fund(t, t.partner.id, 1, 'seed-top-up');
    assert.equal((await t.staff('POST', `/api/platform/ads/sites/owner-fees/${fee.id}/charge`, { json: {} })).status, 200); assert.equal(await available(t, t.partner.id), 0, 'exactly zero, never below');
  });

  test('money already in a payout is not available: the fee cannot take it', async () => {
    const t = await setup(); await feeWorld(t); await set(t, 'site_fee_percent', '10'); await prepare(t); const [fee] = await fees(t);
    await t.ads.prepare(`INSERT INTO adnet_ledger (partner_id, bucket, amount_micro, kind, ref, actor) VALUES (?, 'in_payout', 5000000, 'payout_reserve', 'po-1', 'system')`).bind(t.partner.id).run();
    assert.equal((await t.staff('POST', `/api/platform/ads/sites/owner-fees/${fee.id}/charge`, { json: {} })).status, 409);
  });

  test('waiving needs a written reason, keeps it, works once, and a waived fee can no longer be taken', async () => {
    const t = await setup(); await feeWorld(t); await set(t, 'site_fee_percent', '10'); await prepare(t); await fund(t, t.partner.id, 5000000, 'seed-1'); const [fee] = await fees(t);
    const waive = (reason) => t.staff('POST', `/api/platform/ads/sites/owner-fees/${fee.id}/waive`, { json: { reason } });
    assert.equal((await waive('short')).status, 422); assert.equal((await fees(t))[0].status, 'open');
    assert.equal((await waive('First month is free for this partner')).status, 200);
    const w = (await fees(t))[0]; assert.equal(w.status, 'waived'); assert.equal(w.note, 'First month is free for this partner');
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_audit WHERE action = 'site_fee.waived' AND entity_id = ? AND reason = ?`, fee.id, 'First month is free for this partner'), 1);
    assert.equal((await waive('Waiving it a second time here')).status, 409);
    assert.equal((await t.staff('POST', `/api/platform/ads/sites/owner-fees/${fee.id}/charge`, { json: {} })).status, 409); assert.equal(await available(t, t.partner.id), 5000000);
  });

  test('the page lists the fee with its actions, the CSV downloads, an unknown fee is a 404, and nobody without a session gets in', async () => {
    const t = await setup(); await feeWorld(t); await set(t, 'site_fee_percent', '10'); await prepare(t); const [fee] = await fees(t);
    const page = await (await t.staff('GET', `/platform/ads/sites/owner-fees?period=${PERIOD}`)).text();
    assert.match(page, new RegExp(`/platform/ads/sites/owner-fees/${fee.id}/waive`)); assert.match(page, /owned\.example\.com/); assert.match(page, /Balance does not cover it yet/);
    const csv = await t.staff('GET', `/platform/ads/sites/owner-fees/csv?period=${PERIOD}`);
    assert.equal(csv.status, 200); assert.match(csv.headers.get('content-type'), /text\/csv/); assert.match(await csv.text(), /owned\.example\.com/);
    assert.equal((await t.staff('POST', '/api/platform/ads/sites/owner-fees/sf-00000000000000000000/charge', { json: {} })).status, 404);
    const anon = await t.send('GET', '/api/platform/ads/sites/owner-fees'); assert.notEqual(anon.status, 200);
  });
});

describe('merging two sites of one partner', () => {
  const page = (t, id, path, title = 'A page') => t.staff('POST', `/api/platform/ads/sites/${id}/pages`, { json: { path, title, kind: 'page' } });
  const landing = (t, id, path, hits, day = '2026-11-10') => t.ads.prepare(`INSERT INTO adnet_site_landings (site_id, day, path, hits) VALUES (?, ?, ?, ?)`).bind(id, day, path, hits).run();
  const merge = (t, from, body) => t.staff('POST', `/api/platform/ads/sites/${from}/merge`, { json: body });
  const REASON = 'The same site, added twice by mistake';
  const world = async (t) => { const a = await ownerSite(t, 'www.dup.example.com'); const b = await ownerSite(t, 'dup.example.com'); return { a, b }; };

  test('pages, banners and landing counts move to the target (counts are added); the source is switched off and marked; the history and the owner\'s notice are written; nothing else changes', async () => {
    const t = await setup(); const { a, b } = await world(t);
    await page(t, a, '/only-on-source', 'Only here'); await page(t, a, '/both', 'On the source'); await page(t, b, '/both', 'On the target');
    await t.ads.prepare(`INSERT INTO adnet_creatives (id, site_id, name, width, height, image_url) VALUES ('creative-dup-1', ?, 'Banner', 300, 250, 'https://cdn.example.com/x.png')`).bind(a).run();
    await landing(t, a, '/home', 5); await landing(t, b, '/home', 7); await landing(t, a, '/only', 2);
    await earn(t, { id: 'dup-v1', site: a, partner: t.partner.id, micro: 1000 });
    const res = await merge(t, a, { into: b, reason: REASON }); assert.equal(res.status, 200);
    const src = await row(t, a); assert.equal(src.status, 'disabled'); assert.equal(src.merged_into, b); assert.ok(src.merged_at); assert.equal(src.owner_partner_id, t.partner.id, 'history still names the owner');
    const paths = async (id) => (await t.ads.prepare('SELECT path, title FROM adnet_site_pages WHERE site_id = ? ORDER BY path').bind(id).all()).results;
    assert.deepEqual((await paths(b)).map((p) => p.path), ['/both', '/only-on-source']); assert.equal((await paths(b)).find((p) => p.path === '/both').title, 'On the target', 'the target\'s own page wins');
    assert.deepEqual((await paths(a)).map((p) => p.path), ['/both'], 'the colliding page stays behind');
    assert.equal((await t.ads.prepare(`SELECT site_id FROM adnet_creatives WHERE id = 'creative-dup-1'`).first()).site_id, b);
    const hits = async (id) => Object.fromEntries((await t.ads.prepare('SELECT path, hits FROM adnet_site_landings WHERE site_id = ?').bind(id).all()).results.map((r) => [r.path, r.hits]));
    assert.deepEqual(await hits(b), { '/home': 12, '/only': 2 }); assert.deepEqual(await hits(a), {});
    assert.equal((await t.ads.prepare(`SELECT site_id FROM adnet_earnings WHERE visit_id = 'dup-v1'`).first()).site_id, a, 'earnings are never rewritten');
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_audit WHERE action = 'site.merged' AND entity_id = ? AND new_value = ? AND reason = ?`, a, b, REASON), 1);
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_notifications WHERE partner_id = ? AND title LIKE 'Staff merged%'`, t.partner.id), 1);
    assert.equal((await merge(t, a, { into: b, reason: REASON })).status, 409, 'a merged site cannot be merged again');
  });

  test('refusals change nothing: short reason, unknown target, itself, another partner\'s site, a Lummet-hosted site, a switched-off target, a staff-made site, a live campaign', async () => {
    const t = await setup(); const { a, b } = await world(t); const bea = await secondPartner(t);
    await t.ads.prepare(`INSERT INTO adnet_sites (id, name, host, owner_partner_id) VALUES ('bea-site-0001', 'Bea', 'bea.example.com', ?)`).bind(bea.id).run();
    assert.equal((await merge(t, a, { into: b, reason: 'short' })).status, 422);
    assert.equal((await merge(t, a, { into: 'nothere.example.com', reason: REASON })).status, 404);
    assert.equal((await merge(t, a, { into: a, reason: REASON })).status, 409);
    assert.equal((await merge(t, a, { into: 'bea-site-0001', reason: REASON })).status, 409, 'different owners');
    assert.equal((await merge(t, t.siteId, { into: b, reason: REASON })).status, 409, 'a staff-made site has no partner owner');
    assert.equal((await merge(t, a, { into: t.siteId, reason: REASON })).status, 409);
    await t.ads.prepare(`UPDATE adnet_sites SET status = 'disabled' WHERE id = ?`).bind(b).run();
    assert.equal((await merge(t, a, { into: b, reason: REASON })).status, 409, 'target switched off'); await t.ads.prepare(`UPDATE adnet_sites SET status = 'pending' WHERE id = ?`).bind(b).run();
    await t.ads.prepare(`INSERT INTO adnet_campaigns (id, partner_id, site_id, page_id, name, status) VALUES ('camp-live-1', ?, ?, 'p-1', 'Live', 'active')`).bind(bea.id, a).run();
    assert.equal((await merge(t, a, { into: b, reason: REASON })).status, 409, 'a live campaign on the source');
    await t.ads.prepare(`UPDATE adnet_sites SET tenant_id = 'some-tenant' WHERE id = ?`).bind(b).run();
    assert.equal((await merge(t, a, { into: b, reason: REASON })).status, 409, 'hosted by Lummet');
    const s = await row(t, a); assert.equal(s.merged_into, null); assert.equal(s.status, 'pending');
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_audit WHERE action = 'site.merged'`), 0);
  });

  test('a page that a campaign or a link uses stays on the source (history keeps pointing at it); a finished campaign does not block the merge', async () => {
    const t = await setup(); const { a, b } = await world(t);
    const used = (await (await page(t, a, '/used')).json()).id; await page(t, a, '/free');
    await t.ads.prepare(`INSERT INTO adnet_campaigns (id, partner_id, site_id, page_id, name, status) VALUES ('camp-done-1', ?, ?, ?, 'Done', 'completed')`).bind(t.partner.id, a, used).run();
    assert.equal((await merge(t, a, { into: b, reason: REASON })).status, 200);
    assert.deepEqual((await t.ads.prepare('SELECT path FROM adnet_site_pages WHERE site_id = ? ORDER BY path').bind(b).all()).results.map((r) => r.path), ['/free']);
    assert.deepEqual((await t.ads.prepare('SELECT path FROM adnet_site_pages WHERE site_id = ?').bind(a).all()).results.map((r) => r.path), ['/used']);
  });

  test('a merged site stays switched off (staff cannot approve it again), frees one place under the site limit, and the partner sees it as merged', async () => {
    const t = await setup(); const { a, b } = await world(t); await set(t, 'partner_site_limit', '2');
    const full = await t.send('POST', '/partner-ads/sites', { cookie: t.cookie, form: { host: 'third.example.com', name: 'Third' } });
    assert.equal(full.status, 302); assert.doesNotMatch(full.headers.get('location'), /sites\/[\w-]{8,}/, 'at the limit: not added');
    await merge(t, a, { into: b, reason: REASON });
    await t.ads.prepare(`UPDATE adnet_sites SET owner_consent_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(a).run();
    assert.equal((await t.staff('POST', `/api/platform/ads/sites/${a}/status`, { json: { to: 'approved' } })).status, 409);
    const ok = await t.send('POST', '/partner-ads/sites', { cookie: t.cookie, form: { host: 'third.example.com', name: 'Third' } });
    assert.match(ok.headers.get('location'), /sites\/[\w-]{8,}/, 'the merged site no longer counts');
    assert.match(await (await t.send('GET', '/partner-ads/sites', { cookie: t.cookie })).text(), /Merged into another of your sites/);
  });

  test('the staff page shows the merge form for a partner-added site, the merged banner on both sites, and never for a staff-made site', async () => {
    const t = await setup(); const { a, b } = await world(t);
    const before = await (await t.staff('GET', `/platform/ads/sites/${a}`)).text(); assert.match(before, new RegExp(`/platform/ads/sites/${a}/merge`)); assert.match(before, /Merge into site/);
    assert.doesNotMatch(await (await t.staff('GET', `/platform/ads/sites/${t.siteId}`)).text(), /Merge into site/);
    await merge(t, a, { into: b, reason: REASON });
    const src = await (await t.staff('GET', `/platform/ads/sites/${a}`)).text(); assert.match(src, /Merged:/); assert.doesNotMatch(src, /Merge into site/);
    assert.match(await (await t.staff('GET', `/platform/ads/sites/${b}`)).text(), /Merged into this site:/);
  });

  test('a merged site can no longer be moved to another partner', async () => {
    const t = await setup(); const { a, b } = await world(t); const bea = await secondPartner(t);
    await merge(t, a, { into: b, reason: REASON });
    assert.equal((await t.staff('POST', `/api/platform/ads/sites/${a}/transfer`, { json: { to_partner: bea.id, reason: 'Moving the merged site away now' } })).status, 409);
  });
});
