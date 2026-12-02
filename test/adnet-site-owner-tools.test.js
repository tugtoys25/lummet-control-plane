// Partner Ads, the owner tools that follow phase 26: staff move a partner-added site to another partner, the Monday summary for site owners,
// and the read-only promotion cost statement. Every test runs the real Worker chain on in-memory databases.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { runAdsNotifications, NOTIFICATION_EVENTS } from '../worker/adnet/notify.js';
import { weeklyBody, weekKey, WEEKLY_DAY } from '../worker/adnet/site-weekly.js';
import { costCsv, costDays, costRows } from '../worker/adnet/site-owner-costs.js';
import { ADNET_SETTINGS } from '../worker/adnet/config.js';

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
// The next Monday at noon UTC after `from` (the summary only goes out on Mondays).
const nextMonday = (from = Date.now()) => { const d = new Date(from); d.setUTCHours(12, 0, 0, 0); do d.setUTCDate(d.getUTCDate() + 1); while (d.getUTCDay() !== WEEKLY_DAY); return d.getTime(); };

describe('staff move a site to another partner', () => {
  test('a written reason, an approved new owner and room under the site limit are required; both partners are told; the history keeps who moved what', async () => {
    const t = await setup(); const id = await ownerSite(t); const bea = await secondPartner(t);
    const post = (body, site = id) => t.staff('POST', `/api/platform/ads/sites/${site}/transfer`, { json: body });
    assert.equal((await post({ to_partner: bea.id, reason: 'short' })).status, 422, 'reason too short');
    assert.equal((await post({ to_partner: 'nobody@example.com', reason: 'The real owner works at another agency' })).status, 404);
    assert.equal((await post({ to_partner: t.partner.id, reason: 'The real owner works at another agency' })).status, 409, 'already theirs');
    assert.equal((await post({ to_partner: bea.email.toUpperCase(), reason: 'The real owner works at another agency' })).status, 200, 'an e-mail address works, in any case');
    const s = await row(t, id); assert.equal(s.owner_partner_id, bea.id); assert.equal(s.host, 'owned.example.com'); assert.equal(s.status, 'pending');
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_audit WHERE action = 'site.transferred' AND entity_id = ? AND old_value = ? AND new_value = ?`, id, t.partner.id, bea.id), 1);
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_notifications WHERE partner_id = ? AND title LIKE 'Staff moved%'`, t.partner.id), 1);
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_notifications WHERE partner_id = ? AND title LIKE '%was added to your My sites'`, bea.id), 1);
    assert.equal((await t.send('GET', `/partner-ads/sites/${id}`, { cookie: t.cookie })).status, 404, 'it left the first partner\'s list');
    assert.equal((await post({ to_partner: t.partner.id, reason: 'Moving it back again to the first partner' })).status, 200, 'and it can go back');
  });

  test('a partner who is not approved, a staff-made site and a Lummet-hosted site cannot be moved; a new owner at the site limit is refused and nothing changes', async () => {
    const t = await setup(); const id = await ownerSite(t); const pending = await secondPartner(t, { approve: false });
    const post = (body, site = id) => t.staff('POST', `/api/platform/ads/sites/${site}/transfer`, { json: body });
    const reason = 'The real owner works at another agency';
    assert.equal((await post({ to_partner: pending.id, reason })).status, 409, 'not approved');
    assert.equal((await post({ to_partner: t.partner.id, reason }, t.siteId)).status, 409, 'a staff-made site has no partner owner');
    await t.staff('POST', `/api/platform/ads/partners/${pending.id}/decision`, { json: { decision: 'approve' } });
    await set(t, 'partner_site_limit', '1');
    await t.ads.prepare(`INSERT INTO adnet_sites (id, name, host, owner_partner_id) VALUES ('bea-site-0001', 'Bea site', 'bea-site.example.com', ?)`).bind(pending.id).run();
    assert.equal((await post({ to_partner: pending.id, reason })).status, 409, 'already at the limit');
    assert.equal((await row(t, id)).owner_partner_id, t.partner.id);
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_audit WHERE action = 'site.transferred'`), 0, 'no history row without a change');
    await t.ads.prepare(`UPDATE adnet_sites SET tenant_id = 'some-tenant' WHERE id = ?`).bind(id).run();
    await set(t, 'partner_site_limit', '5');
    assert.equal((await post({ to_partner: pending.id, reason })).status, 409, 'a Lummet-hosted site is never moved');
  });

  test('the staff site page offers the move only for a partner-added site; the form posts to the transfer route', async () => {
    const t = await setup(); const id = await ownerSite(t);
    const page = await (await t.staff('GET', `/platform/ads/sites/${id}`)).text();
    assert.match(page, new RegExp(`/platform/ads/sites/${id}/transfer`)); assert.match(page, /Move to partner/);
    assert.doesNotMatch(await (await t.staff('GET', `/platform/ads/sites/${t.siteId}`)).text(), /Move to partner/);
  });
});

describe('Monday summary for the owner of a partner-added site', () => {
  const landing = (t, id, hits = 4, path = '/home', daysAgo = 1) => t.ads.prepare(`INSERT INTO adnet_site_landings (site_id, day, path, hits) VALUES (?, date('now', ?), ?, ?)`).bind(id, `-${daysAgo} days`, path, hits).run();
  const approved = (t, id) => t.ads.prepare(`UPDATE adnet_sites SET status = 'approved' WHERE id = ?`).bind(id).run();
  const n = (t) => count(t, `SELECT COUNT(*) AS n FROM adnet_notifications WHERE kind = 'site.landings_weekly'`);

  test('one notice per site and Monday, only with something to report, only on Mondays, only for approved partner-added sites, switchable', async () => {
    const t = await setup(); const id = await ownerSite(t); await approved(t, id);
    const monday = nextMonday(), tuesday = monday + 86400000;
    await runAdsNotifications(t.env, { now: monday }); assert.equal(await n(t), 0, 'nothing happened on the site');
    await landing(t, id, 4, '/home'); await landing(t, id, 3, '/pricing', 2);
    await runAdsNotifications(t.env, { now: tuesday }); assert.equal(await n(t), 0, 'not a Monday');
    await runAdsNotifications(t.env, { now: monday + 2 * 3600000 }); assert.equal(await n(t), 1);
    const note = await t.ads.prepare(`SELECT * FROM adnet_notifications WHERE kind = 'site.landings_weekly'`).first();
    assert.equal(note.partner_id, t.partner.id); assert.equal(note.id, `site-weekly:${weekKey(monday)}:${id}`);
    assert.match(note.body, /7 landings on 2 pages/); assert.match(note.body, /owned\.example\.com/);
    await runAdsNotifications(t.env, { now: monday + 4 * 3600000 }); assert.equal(await n(t), 1, 'a repeat run in a later hour writes nothing');
    const next = monday + 7 * 86400000;
    await set(t, 'site_landings_weekly', 'off'); await runAdsNotifications(t.env, { now: next }); assert.equal(await n(t), 1, 'switched off');
    await set(t, 'site_landings_weekly', 'on'); await runAdsNotifications(t.env, { now: next + 3600000 * 3 }); assert.equal(await n(t), 2, 'a new Monday, a new notice');
  });

  test('a pending site, a Lummet-hosted site and a staff-made site get nothing; promoter clicks alone are enough to report', async () => {
    const t = await setup(); const id = await ownerSite(t); await landing(t, id);
    const monday = nextMonday();
    await runAdsNotifications(t.env, { now: monday }); assert.equal(await n(t), 0, 'still pending');
    await approved(t, id); await t.ads.prepare(`UPDATE adnet_sites SET tenant_id = 'some-tenant' WHERE id = ?`).bind(id).run();
    await runAdsNotifications(t.env, { now: monday + 3600000 * 2 }); assert.equal(await n(t), 0, 'hosted by Lummet');
    await landing(t, t.siteId); await runAdsNotifications(t.env, { now: monday + 3600000 * 4 }); assert.equal(await n(t), 0, 'staff-made sites have no owner');
    await t.ads.prepare(`UPDATE adnet_sites SET tenant_id = NULL WHERE id = ?`).bind(id).run(); await t.ads.prepare(`DELETE FROM adnet_site_landings WHERE site_id = ?`).bind(id).run();
    await t.ads.prepare(`INSERT INTO adnet_visits (id, link_id, partner_id, campaign_id, site_id, destination_path, status, clicked_at) VALUES ('visit-weekly-1', 'link-1', ?, 'camp-1', ?, '/home', 'qualified', datetime('now', '-1 days'))`).bind(t.partner.id, id).run();
    await runAdsNotifications(t.env, { now: monday + 3600000 * 6 });
    assert.equal(await n(t), 1, 'promoter clicks alone are enough');
    assert.match((await t.ads.prepare(`SELECT body FROM adnet_notifications WHERE kind = 'site.landings_weekly'`).first()).body, /1 click sent by promoters, 1 counted so far/);
  });

  test('the wording: singular and plural, landings and clicks, never a promoter', () => {
    assert.match(weeklyBody({ host: 'a.example.com', landings: 1, paths: 1, clicks: 0, qualified: 0 }), /1 landing on 1 page reported by your snippet\./);
    assert.match(weeklyBody({ host: 'a.example.com', landings: 0, paths: 0, clicks: 1, qualified: 1 }), /1 click sent by promoters, 1 counted so far/);
    assert.match(weeklyBody({ host: 'a.example.com', landings: 1200, paths: 3, clicks: 2, qualified: 0 }), /1,200 landings on 3 pages.*2 clicks/);
  });

  test('the event is in the catalogue and documented, and the setting exists with a flag default of on', () => {
    assert.ok(NOTIFICATION_EVENTS.some((e) => e.id === 'site.landings_weekly' && e.audience === 'partner'));
    assert.equal(ADNET_SETTINGS.site_landings_weekly.default, 'on'); assert.equal(ADNET_SETTINGS.site_landings_weekly.type, 'flag');
  });
});

describe('promotion cost statement (read only)', () => {
  const earn = (t, id, visit, micro, state = 'approved', daysAgo = 1) => t.ads.prepare(`INSERT INTO adnet_earnings (visit_id, partner_id, campaign_id, site_id, amount_micro, state, created_at) VALUES (?, ?, 'camp', ?, ?, ?, datetime('now', ?))`).bind(visit, t.partner.id, id, micro, state, `-${daysAgo} days`).run();

  test('sums pending and released earnings per partner-added site, skips reversed, zero, old and staff-made sites, and charges nobody', async () => {
    const t = await setup(); const id = await ownerSite(t); const bea = await secondPartner(t);
    await t.ads.prepare(`INSERT INTO adnet_sites (id, name, host, owner_partner_id) VALUES ('bea-site-0001', 'Bea', 'bea-site.example.com', ?)`).bind(bea.id).run();
    await earn(t, id, 'v1', 20000); await earn(t, id, 'v2', 30000, 'pending'); await earn(t, id, 'v3', 50000, 'reversed'); await earn(t, id, 'v4', 0, 'none');
    await earn(t, id, 'v5', 70000, 'approved', 45); await earn(t, t.siteId, 'v6', 90000); await earn(t, 'bea-site-0001', 'v7', 10000);
    const ledgerBefore = await count(t, 'SELECT COUNT(*) AS n FROM adnet_ledger');
    const res = await t.staff('GET', '/api/platform/ads/sites/owner-costs?days=30'); assert.equal(res.status, 200);
    const body = await res.json(); assert.equal(body.data.days, 30);
    const mine = body.data.sites.find((s) => s.site_id === id); assert.equal(mine.visits, 2); assert.equal(mine.amount_micro, 50000); assert.equal(mine.owner_email, 'ada@example.com');
    assert.equal(body.data.sites.length, 2, 'the staff-made site is not listed'); assert.equal(body.data.sites[0].site_id, id, 'biggest first');
    assert.deepEqual(body.data.totals, { visits: 3, amount_micro: 60000 });
    const wide = await (await t.staff('GET', '/api/platform/ads/sites/owner-costs?days=90')).json();
    assert.equal(wide.data.sites.find((s) => s.site_id === id).amount_micro, 120000, 'the 90 day view includes the older earning');
    assert.equal((await (await t.staff('GET', '/api/platform/ads/sites/owner-costs?days=5')).json()).data.days, 30, 'an unknown period falls back to 30');
    assert.equal(await count(t, 'SELECT COUNT(*) AS n FROM adnet_ledger'), ledgerBefore, 'reading the statement writes no money');
  });

  test('the page and the CSV are staff only, escape their values and start formulas safely', async () => {
    const t = await setup(); const id = await ownerSite(t); await earn(t, id, 'v1', 20000);
    await t.ads.prepare(`UPDATE adnet_partners SET display_name = '=HYPERLINK("x")' WHERE id = ?`).bind(t.partner.id).run();
    const page = await t.staff('GET', '/platform/ads/sites/owner-costs'); assert.equal(page.status, 200);
    const html = await page.text(); assert.match(html, /Promotion cost of partner-added sites/); assert.match(html, /owned\.example\.com/); assert.doesNotMatch(html, /=HYPERLINK\("x"\)/, 'escaped in HTML');
    const csv = await t.staff('GET', '/platform/ads/sites/owner-costs/csv?days=30'); assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type'), /text\/csv/); assert.match(csv.headers.get('content-disposition'), /attachment/);
    const text = await csv.text(); assert.match(text, /"'=HYPERLINK/); assert.match(text, /\$0\.02/);
    assert.equal((await t.send('GET', '/platform/ads/sites/owner-costs')).status === 200, false, 'no session, no statement');
    assert.match(await (await t.staff('GET', '/platform/ads/sites')).text(), /\/platform\/ads\/sites\/owner-costs/, 'linked from the sites page');
  });

  test('helpers: the period choice, the CSV header and an empty statement', () => {
    assert.equal(costDays('7'), 7); assert.equal(costDays('90'), 90); assert.equal(costDays('1'), 30); assert.equal(costDays(undefined), 30);
    assert.equal(costCsv([], 30), '"last_30_days","host","owner","owner_email","paid_visits","promoter_earnings"\r\n');
    assert.deepEqual(costRows([{ site_id: 's', host: 'h', visits: 2, amount_micro: 1500000 }]), [{ site_id: 's', host: 'h', owner_name: '', owner_email: '', visits: 2, amount_micro: 1500000, amount: '$1.50' }]);
  });
});
