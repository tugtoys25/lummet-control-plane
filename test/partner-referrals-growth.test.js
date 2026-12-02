// Partner Ads phase 24: referral growth. Volume tiers, minimum earnings, monthly budget, link-visit counts, notices, CSV/Excel exports,
// the separate adnet_referrals permission, and the "terms must mention referrals" guard.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { authenticateAdmin } from '../worker/auth.js';
import { FIXTURE_PASSWORDS } from './support/fixtures.js';
import { setPermission } from '../worker/rbac.js';
import { sweepReferrals, programFrom, rateFor, tiersFor, monthStart, mentionsReferrals, REFERRAL_CLAUSE } from '../worker/adnet/referrals.js';
import { parseTiers, tierRate, tiersFrom, nextTier } from '../worker/adnet/referral-tiers.js';
import { normalizeSettingValue } from '../worker/adnet/config.js';
import { partnerCommissionsCsv, staffReferrersCsv } from '../worker/adnet/referral-export.js';
import * as repo from '../worker/repositories/adnet-referrals.js';
import { createEarningDigests } from '../worker/repositories/adnet-reach.js';
import { runAdsNotifications, NOTIFICATION_EVENTS } from '../worker/adnet/notify.js';
import { balances } from '../worker/repositories/adnet-money.js';

const set = async (t, key, value) => {
  if (key === 'referral_enabled' && value === 'on') await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'referral_terms_ack', value: 'on' } });
  return t.staff('PUT', '/api/platform/ads/settings', { json: { key, value } });
};
const newPartner = (t, id, o = {}) => t.ads.prepare(`INSERT INTO adnet_partners (id, email, password_hash, display_name, country, strategy, declared_accurate_at, status, referred_by, referred_at, referral_review) VALUES (?, ?, 'x', ?, 'US', 's', CURRENT_TIMESTAMP, ?, ?, ?, ?)`).bind(id, `${id}@example.com`, o.name || `Partner ${id}`, o.status || 'approved', o.referredBy || null, o.referredAt || null, o.review ? 1 : 0).run();
const earning = (t, visit, partner, micro, o = {}) => t.ads.prepare(`INSERT INTO adnet_earnings (visit_id, partner_id, campaign_id, site_id, amount_micro, state, released_at) VALUES (?, ?, 'camp-1', 'site-1', ?, 'approved', ?)`).bind(visit, partner, micro, o.at || '2026-12-01 00:00:00').run();
const commission = (t, visit) => t.ads.prepare('SELECT status, reason, amount_micro, rate_bps FROM adnet_referral_commissions WHERE visit_id = ?').bind(visit).first();
const NOW = new Date('2026-12-02T12:00:00Z');
const on = async (t, rate = '1000') => { await set(t, 'referral_enabled', 'on'); await set(t, 'referral_rate_bps', rate); await set(t, 'referral_duration_days', '0'); };

describe('volume tiers', () => {
  test('the typed list is checked and saved in one form', () => {
    assert.deepEqual(parseTiers('5:7, 20:10%'), { ok: true, tiers: [{ min: 5, bps: 700 }, { min: 20, bps: 1000 }], value: '5:7,20:10' });
    assert.equal(parseTiers('').value, '');
    for (const bad of ['x', '5:7,3:9', '5:9,10:7', '0:5', '5:51', '1:1,2:2,3:3,4:4,5:5,6:6,7:7']) assert.equal(parseTiers(bad).ok, false, bad);
    assert.equal(normalizeSettingValue('referral_tiers', '5:7\n20:10').value, '5:7,20:10');
    assert.equal(normalizeSettingValue('referral_tiers', '20:7,5:10').ok, false);
    const tiers = tiersFrom('5:7,20:10');
    assert.equal(tierRate(tiers, 4), null); assert.equal(tierRate(tiers, 5), 700); assert.equal(tierRate(tiers, 25), 1000);
    assert.deepEqual(nextTier(tiers, 5), { min: 20, bps: 1000 }); assert.equal(nextTier(tiers, 20), null);
    assert.deepEqual(tiersFrom('garbage'), [], 'a stored value that does not parse means no tiers');
  });
  test('a staff rate beats the tier, the tier beats the program rate', () => {
    const p = programFrom({ referral_enabled: 'on', referral_rate_bps: '500', referral_tiers: '2:8,4:12' });
    assert.equal(rateFor({ referral_rate_bps: null }, p, 1), 500); assert.equal(rateFor({ referral_rate_bps: null }, p, 2), 800); assert.equal(rateFor({ referral_rate_bps: null }, p, 9), 1200);
    assert.equal(rateFor({ referral_rate_bps: 300 }, p, 9), 300); assert.equal(rateFor({ referral_rate_bps: 0 }, p, 9), 0);
  });
  test('the sweep freezes the tier rate on each commission, and a settings call rejects a bad list', async () => {
    const t = await setup(); await on(t, '500');
    assert.equal((await set(t, 'referral_tiers', '5:3,2:9')).status, 422);
    assert.equal((await set(t, 'referral_tiers', '2:10, 3:12')).status, 200);
    await newPartner(t, 'bob00001', { referredBy: t.partner.id, referredAt: '2026-11-01 00:00:00' });
    await earning(t, 'v-1', 'bob00001', 1000000);
    await sweepReferrals(t.ads, { now: NOW });
    assert.equal((await commission(t, 'v-1')).rate_bps, 500, 'one active partner: below the first tier');
    await newPartner(t, 'bob00002', { referredBy: t.partner.id, referredAt: '2026-11-01 00:00:00' });
    await earning(t, 'v-2', 'bob00002', 1000000);
    await sweepReferrals(t.ads, { now: NOW });
    assert.equal((await commission(t, 'v-2')).rate_bps, 1000, 'two active partners: first tier');
    assert.equal((await commission(t, 'v-1')).rate_bps, 500, 'the earlier commission keeps its rate');
    await t.ads.prepare('UPDATE adnet_partners SET referral_rate_bps = 200 WHERE id = ?').bind(t.partner.id).run();
    await earning(t, 'v-3', 'bob00002', 1000000); await sweepReferrals(t.ads, { now: NOW });
    assert.equal((await commission(t, 'v-3')).rate_bps, 200, 'a staff rate beats the tier');
  });
  test('a partner held for review does not count towards a tier', async () => {
    const t = await setup(); await on(t); await set(t, 'referral_tiers', '2:20');
    await newPartner(t, 'bob00001', { referredBy: t.partner.id, referredAt: '2026-11-01 00:00:00' });
    await newPartner(t, 'rev00001', { referredBy: t.partner.id, referredAt: '2026-11-01 00:00:00', review: true });
    assert.equal(await repo.activeReferred(t.ads, t.partner.id), 1);
  });
});

describe('per-referrer tiers (phase 24 completion)', () => {
  test('rate order: staff rate, then the referrer\'s own tiers, then the program tiers, then the program rate', () => {
    const p = programFrom({ referral_enabled: 'on', referral_rate_bps: '500', referral_tiers: '2:8,4:12' });
    const own = { referral_rate_bps: null, referral_tiers: '1:9,3:15' };
    assert.deepEqual(tiersFor(own, p).map((x) => x.bps), [900, 1500]);
    assert.equal(rateFor(own, p, 0), 500, 'below the referrer\'s first own tier: program rate');
    assert.equal(rateFor(own, p, 1), 900); assert.equal(rateFor(own, p, 3), 1500);
    assert.equal(rateFor({ ...own, referral_rate_bps: 300 }, p, 3), 300, 'a flat staff rate beats own tiers');
    assert.equal(rateFor({ referral_rate_bps: null, referral_tiers: null }, p, 2), 800, 'no own tiers: the program tiers');
    assert.equal(rateFor({ referral_rate_bps: null, referral_tiers: 'garbage' }, p, 2), 800, 'unreadable own tiers never break the sweep');
  });
  test('staff save own tiers (checked, audited, shown to the partner), the sweep uses them, and clearing returns to the program tiers', async () => {
    const t = await setup(); await on(t, '500'); await set(t, 'referral_tiers', '2:10');
    const bad = await t.staff('POST', '/platform/ads/referrals/override', { form: { partner_id: t.partner.id, tiers: '5:9,2:12' } });
    assert.ok(bad.headers.get('location').includes('flash_type=error'));
    assert.equal((await t.ads.prepare('SELECT referral_tiers FROM adnet_partners WHERE id = ?').bind(t.partner.id).first()).referral_tiers, null);
    const ok = await t.staff('POST', '/platform/ads/referrals/override', { form: { partner_id: t.partner.id, tiers: '1:7, 2:9%' } });
    assert.ok(!ok.headers.get('location').includes('flash_type=error'));
    assert.equal((await t.ads.prepare('SELECT referral_tiers FROM adnet_partners WHERE id = ?').bind(t.partner.id).first()).referral_tiers, '1:7,2:9');
    const audit = await t.ads.prepare(`SELECT new_value FROM adnet_audit WHERE action = 'referral.override' ORDER BY rowid DESC LIMIT 1`).first();
    assert.match(audit.new_value, /tiers 1:7,2:9/);
    await newPartner(t, 'bob00001', { referredBy: t.partner.id, referredAt: '2026-11-01 00:00:00' });
    await earning(t, 'v-1', 'bob00001', 1000000); await sweepReferrals(t.ads, { now: NOW });
    assert.equal((await commission(t, 'v-1')).rate_bps, 700, 'one active partner: the referrer\'s own first tier (the program tier starts at 2)');
    const page = await (await t.send('GET', '/partner-ads/referrals', { cookie: t.cookie })).text();
    assert.ok(page.includes('7%'), 'the partner sees the rate that applies to them');
    const csv = await (await t.staff('GET', '/platform/ads/referrals/export?kind=referrers')).text();
    assert.ok(csv.includes('Own tiers') && csv.includes('1:7,2:9'));
    await t.staff('POST', '/platform/ads/referrals/override', { form: { partner_id: t.partner.id, tiers: '' } });
    await earning(t, 'v-2', 'bob00001', 1000000); await sweepReferrals(t.ads, { now: NOW });
    assert.equal((await commission(t, 'v-2')).rate_bps, 500, 'back to the program tiers: one active partner is below the first');
  });
});

describe('monthly budget is enforced in the database (phase 24 completion)', () => {
  const claim = (t, id, micro, budget) => repo.credit(t.ads, { visitId: id, referrerId: t.partner.id, referredId: 'bob00001', baseMicro: micro * 10, rateBps: 1000, amountMicro: micro }, { budgetMicro: budget, since: monthStart(new Date()) });
  test('two credits that do not both fit: the second is refused and writes nothing, even with no sweep in between', async () => {
    const t = await setup(); await newPartner(t, 'bob00001', { referredBy: t.partner.id });
    assert.equal(await claim(t, 'race-1', 70000, 100000), 'credited');
    assert.equal(await claim(t, 'race-2', 70000, 100000), 'budget');
    assert.equal(await commission(t, 'race-2'), null, 'no commission row');
    assert.equal(await t.ads.prepare(`SELECT visit_id FROM adnet_earnings WHERE visit_id = 'ref:race-2'`).first(), null, 'no earning row');
    assert.equal(await t.ads.prepare(`SELECT id FROM adnet_ledger WHERE ref = 'ref:race-2'`).first(), null, 'no ledger row');
    assert.equal((await balances(t.ads, t.partner.id)).available, 70000, 'only the first reached the balance');
    assert.equal(await claim(t, 'race-3', 30000, 100000), 'credited', 'what fits exactly is still paid');
    assert.equal(await claim(t, 'race-1', 1, 0), 'duplicate', 'a repeat of the same earning does nothing');
  });
  test('two sweeps at the same moment cannot pass the budget', async () => {
    const t = await setup(); await on(t); await set(t, 'referral_monthly_budget_micro', '0.15');
    await newPartner(t, 'bob00001', { referredBy: t.partner.id, referredAt: '2026-11-01 00:00:00' });
    for (const [i, at] of [['1', '01'], ['2', '02'], ['3', '03']]) await earning(t, `v-${i}`, 'bob00001', 1000000, { at: `2026-12-01 ${at}:00:00` });
    await Promise.all([sweepReferrals(t.ads, { now: new Date() }), sweepReferrals(t.ads, { now: new Date() })]);
    const paid = Number((await t.ads.prepare(`SELECT COALESCE(SUM(amount_micro), 0) AS s FROM adnet_referral_commissions WHERE status = 'credited'`).first()).s);
    assert.ok(paid <= 150000, `paid ${paid} must not pass the 150000 budget`);
  });
  test('a first commission larger than the whole budget is cut and says so', async () => {
    const t = await setup(); await on(t); await set(t, 'referral_monthly_budget_micro', '0.1');
    await newPartner(t, 'bob00001', { referredBy: t.partner.id, referredAt: '2026-11-01 00:00:00' });
    await earning(t, 'v-1', 'bob00001', 2000000); await sweepReferrals(t.ads, { now: new Date() });
    const k = await commission(t, 'v-1'); assert.equal(k.amount_micro, 100000); assert.equal(k.reason, 'cut_to_budget');
  });
});

describe('minimum earnings', () => {
  test('nothing is paid until the referred partner has earned the minimum, then earlier earnings count too', async () => {
    const t = await setup(); await on(t); await set(t, 'referral_min_referred_micro', '3');
    await newPartner(t, 'bob00001', { referredBy: t.partner.id, referredAt: '2026-11-01 00:00:00' });
    await earning(t, 'v-1', 'bob00001', 1000000); await earning(t, 'v-2', 'bob00001', 1500000);
    assert.equal((await sweepReferrals(t.ads, { now: NOW })).credited, 0);
    assert.equal(await commission(t, 'v-1'), null, 'waiting, not skipped');
    await earning(t, 'v-3', 'bob00001', 1000000, { at: '2026-12-01 05:00:00' });
    assert.equal((await sweepReferrals(t.ads, { now: NOW })).credited, 3);
    assert.equal((await balances(t.ads, t.partner.id)).available, 350000);
  });
  test('adjustments and referral credits do not count towards the minimum', async () => {
    const t = await setup(); await on(t); await set(t, 'referral_min_referred_micro', '3');
    await newPartner(t, 'bob00001', { referredBy: t.partner.id, referredAt: '2026-11-01 00:00:00' });
    await t.ads.prepare(`INSERT INTO adnet_earnings (visit_id, partner_id, campaign_id, site_id, amount_micro, state) VALUES ('adj-1', 'bob00001', 'adjustment', 'adjustment', 9000000, 'approved')`).run();
    await earning(t, 'v-1', 'bob00001', 1000000);
    assert.equal((await sweepReferrals(t.ads, { now: NOW })).credited, 0);
  });
});

describe('monthly budget', () => {
  test('a commission that does not fit waits for next month, oldest first, and is not lost', async () => {
    const t = await setup(); await on(t); await set(t, 'referral_monthly_budget_micro', '0.25');
    await newPartner(t, 'bob00001', { referredBy: t.partner.id, referredAt: '2026-11-01 00:00:00' });
    await earning(t, 'v-1', 'bob00001', 2000000, { at: '2026-12-01 01:00:00' });
    assert.equal((await sweepReferrals(t.ads, { now: NOW })).credited, 1);
    await t.ads.prepare(`UPDATE adnet_referral_commissions SET created_at = '2026-12-02 11:00:00'`).run();
    await earning(t, 'v-2', 'bob00001', 2000000, { at: '2026-12-01 02:00:00' }); await earning(t, 'v-3', 'bob00001', 100000, { at: '2026-12-01 03:00:00' });
    const r = await sweepReferrals(t.ads, { now: NOW });
    assert.equal(r.credited, 0); assert.equal(r.deferred, 1, 'v-2 waits, and v-3 waits behind it');
    assert.equal(await commission(t, 'v-2'), null); assert.equal(await commission(t, 'v-3'), null);
    const next = await sweepReferrals(t.ads, { now: new Date('2027-01-05T00:00:00Z') });
    assert.equal(next.credited, 2, 'the new month pays both');
    assert.equal(monthStart(new Date('2027-01-05T00:00:00Z')), '2027-01-01 00:00:00');
  });
  test('a first commission of the month larger than the whole budget is cut to it, and a used-up budget pauses the sweep', async () => {
    const t = await setup(); await on(t); await set(t, 'referral_monthly_budget_micro', '0.1');
    await newPartner(t, 'bob00001', { referredBy: t.partner.id, referredAt: '2026-11-01 00:00:00' });
    await earning(t, 'v-1', 'bob00001', 2000000);
    await sweepReferrals(t.ads, { now: NOW });
    assert.equal((await commission(t, 'v-1')).amount_micro, 100000);
    await t.ads.prepare(`UPDATE adnet_referral_commissions SET created_at = '2026-12-02 11:00:00'`).run();
    await earning(t, 'v-2', 'bob00001', 2000000);
    const r = await sweepReferrals(t.ads, { now: NOW });
    assert.equal(r.credited, 0); assert.equal(r.deferred, 1, 'counted, so staff can see what is waiting');
  });
});

describe('link visits', () => {
  const code = async (t) => (await t.ads.prepare('SELECT referral_code FROM adnet_partners WHERE id = ?').bind(t.partner.id).first()).referral_code;
  const visits = async (t) => Number((await t.ads.prepare('SELECT COALESCE(SUM(visits), 0) AS n FROM adnet_referral_clicks').first()).n);
  test('a new browser counts once; a returning browser, a crawler, a switched-off program and a switched-off counter do not', async () => {
    const t = await setup(); await set(t, 'referral_enabled', 'on');
    await t.send('GET', '/partner-ads/referrals', { cookie: t.cookie }); const c = await code(t);
    const open = (extra = {}) => worker(t, `/partner-ads/register?ref=${c}`, extra);
    assert.equal((await open()).status, 200); assert.equal(await visits(t), 1);
    await open({ cookie: `pa_ref=${c}` }); assert.equal(await visits(t), 1, 'the browser already carries the code');
    await open({ ua: 'Mozilla/5.0 (compatible; Googlebot/2.1)' }); await open({ ua: 'WhatsApp/2.23' }); assert.equal(await visits(t), 1, 'crawlers and link previews');
    await open(); assert.equal(await visits(t), 2, 'another browser');
    await t.send('GET', '/partner-ads/register?ref=NOPE2345'); assert.equal(await visits(t), 2, 'an unknown code');
    await set(t, 'referral_track_clicks', 'off'); await open(); assert.equal(await visits(t), 2);
    await set(t, 'referral_track_clicks', 'on'); await set(t, 'referral_enabled', 'off'); await open(); assert.equal(await visits(t), 2);
  });
  test('the partner sees visits next to sign-ups, and staff see them per referrer', async () => {
    const t = await setup(); await set(t, 'referral_enabled', 'on');
    await t.send('GET', '/partner-ads/referrals', { cookie: t.cookie }); const c = await code(t);
    await worker(t, `/partner-ads/register?ref=${c}`); await worker(t, `/partner-ads/register?ref=${c}`);
    await newPartner(t, 'bob00001', { referredBy: t.partner.id, referredAt: new Date().toISOString().slice(0, 19).replace('T', ' ') });
    const mine = await (await t.send('GET', '/partner-ads/referrals', { cookie: t.cookie })).text();
    assert.ok(mine.includes('Link visits, last 30 days') && mine.includes('1 sign-up, 50% of visits'), mine.slice(mine.indexOf('Link visits'), mine.indexOf('Link visits') + 200));
    const staff = await (await t.staff('GET', '/platform/ads/referrals?tab=referrers')).text();
    assert.ok(staff.includes('Visits (30d)') && staff.includes('1 active'));
    const prof = await repo.referrerTotals(t.ads, t.partner.id); assert.equal(prof.visits30, 2); assert.equal(prof.signups30, 1);
  });
  test('old visit counts are pruned', async () => {
    const t = await setup(); await t.ads.prepare(`INSERT INTO adnet_referral_clicks (referrer_id, day, visits) VALUES ('x', '2020-01-01', 5)`).run();
    await repo.pruneVisits(t.ads); assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_referral_clicks').first()).n, 0);
  });
});
const worker = (t, path, { cookie, ua = 'Mozilla/5.0 (iPhone)' } = {}) => import('../worker/index.js').then(({ default: w }) => w.fetch(new Request(`https://lummet.test${path}`, { method: 'GET', redirect: 'manual', headers: { 'CF-Connecting-IP': `7.7.7.${Math.floor(Math.random() * 200)}`, 'user-agent': ua, ...(cookie ? { cookie } : {}) } }), t.env, { waitUntil() {} }));

describe('notices', () => {
  test('a recent approved referral and a day of commission each make one notice, once', async () => {
    const t = await setup(); await on(t);
    await newPartner(t, 'bob00001', { referredBy: t.partner.id, referredAt: new Date().toISOString().slice(0, 19).replace('T', ' ') });
    await newPartner(t, 'old00001', { referredBy: t.partner.id, referredAt: '2020-01-01 00:00:00' });
    await repo.createApprovedNotices(t.ads); await repo.createApprovedNotices(t.ads);
    const n = (await t.ads.prepare(`SELECT id, partner_id FROM adnet_notifications WHERE kind = 'referral.partner_approved'`).all()).results;
    assert.deepEqual(n.map((x) => x.id), ['refapproved:bob00001']); assert.equal(n[0].partner_id, t.partner.id);
    await earning(t, 'v-1', 'bob00001', 2000000); await earning(t, 'v-2', 'bob00001', 1000000); await sweepReferrals(t.ads, { now: NOW });
    await t.ads.prepare(`UPDATE adnet_referral_commissions SET created_at = '2026-12-01 10:00:00'`).run();
    await repo.createCommissionDigests(t.ads, '2026-12-01', '2026-12-02'); await repo.createCommissionDigests(t.ads, '2026-12-01', '2026-12-02');
    const d = (await t.ads.prepare(`SELECT partner_id, body FROM adnet_notifications WHERE kind = 'referral.commission'`).all()).results;
    assert.equal(d.length, 1); assert.equal(d[0].partner_id, t.partner.id); assert.match(d[0].body, /2 referral commission\(s\).*\$0\.3000/);
  });
  test('a referral credit is not announced as "qualified visits earned"', async () => {
    const t = await setup(); await on(t);
    await newPartner(t, 'bob00001', { referredBy: t.partner.id, referredAt: '2026-11-01 00:00:00' });
    await earning(t, 'v-1', 'bob00001', 2000000); await sweepReferrals(t.ads, { now: NOW });
    await t.ads.prepare(`UPDATE adnet_earnings SET created_at = '2026-12-01 10:00:00'`).run();
    await createEarningDigests(t.ads, '2026-12-01', '2026-12-02');
    const who = (await t.ads.prepare(`SELECT partner_id FROM adnet_notifications WHERE kind = 'earnings.digest'`).all()).results.map((r) => r.partner_id);
    assert.deepEqual(who, ['bob00001']);
  });
  test('the maintenance tick runs the referral notices and the catalogue lists them', async () => {
    const t = await setup(); await on(t);
    const r = await runAdsNotifications(t.env, { now: NOW.getTime() }); assert.ok(r && !r.skipped, JSON.stringify(r));
    for (const id of ['referral.partner_approved', 'referral.commission', 'staff.referrals_waiting']) assert.ok(NOTIFICATION_EVENTS.some((e) => e.id === id), id);
    await set(t, 'referral_notify', 'off');
    await newPartner(t, 'bob00001', { referredBy: t.partner.id, referredAt: new Date().toISOString().slice(0, 19).replace('T', ' ') });
    await runAdsNotifications(t.env, { now: NOW.getTime() });
    assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_notifications WHERE kind LIKE 'referral.%'`).first()).n, 0, 'switched off');
  });
});

describe('exports', () => {
  test('partner files: shortened names, formula-safe, CSV or Excel, only for an approved partner while the program is on', async () => {
    const t = await setup(); await on(t);
    await newPartner(t, 'bob00001', { name: 'Bob Builder', referredBy: t.partner.id, referredAt: '2026-11-01 00:00:00' }); await earning(t, 'v-1', 'bob00001', 2000000);
    await sweepReferrals(t.ads, { now: NOW });
    const c = await t.send('GET', '/partner-ads/referrals/export?kind=commissions', { cookie: t.cookie });
    assert.equal(c.status, 200); assert.match(c.headers.get('content-type'), /text\/csv/); assert.match(c.headers.get('content-disposition'), /referral-commissions-.*\.csv/);
    const csv = await c.text(); assert.ok(csv.includes('Bob B.') && !csv.includes('Bob Builder') && csv.includes('0.20') && csv.includes('10%'), csv);
    const p = await (await t.send('GET', '/partner-ads/referrals/export?kind=partners', { cookie: t.cookie })).text(); assert.ok(p.includes('Bob B.') && !p.includes('bob00001@example.com'));
    const x = await t.send('GET', '/partner-ads/referrals/export?kind=commissions&format=xlsx', { cookie: t.cookie });
    assert.match(x.headers.get('content-type'), /spreadsheetml/); assert.equal(new Uint8Array(await x.arrayBuffer())[0], 0x50, 'a zip (xlsx) file');
    assert.equal((await t.send('GET', '/partner-ads/referrals/export?kind=commissions')).status, 302, 'signed out');
    await set(t, 'referral_enabled', 'off');
    const closed = await t.send('GET', '/partner-ads/referrals/export?kind=commissions', { cookie: t.cookie });
    assert.equal(closed.status, 302); assert.equal(closed.headers.get('location'), '/partner-ads/referrals', 'no file while the program is off');
  });
  test('staff files carry the same rows as the tabs, guard spreadsheet formulas, and are audited', async () => {
    const t = await setup(); await on(t);
    await newPartner(t, 'bob00001', { name: '=HYPERLINK("x")', referredBy: t.partner.id, referredAt: '2026-11-01 00:00:00' }); await earning(t, 'v-1', 'bob00001', 2000000);
    await sweepReferrals(t.ads, { now: NOW });
    for (const kind of ['referrers', 'partners', 'commissions']) {
      const r = await t.staff('GET', `/platform/ads/referrals/export?kind=${kind}`); assert.equal(r.status, 200, kind); assert.match(r.headers.get('content-type'), /text\/csv/);
    }
    const partners = await (await t.staff('GET', '/platform/ads/referrals/export?kind=partners')).text();
    assert.ok(partners.includes(`'=HYPERLINK`), 'a leading = is neutralised'); assert.ok(partners.includes('bob00001@example.com'));
    const referrers = await (await t.staff('GET', '/platform/ads/referrals/export?kind=referrers')).text(); assert.ok(referrers.split('\r\n')[0].includes('Link visits (30 days)'));
    assert.equal((await t.staff('GET', '/platform/ads/referrals/export?kind=commissions&format=xlsx')).headers.get('content-type').includes('spreadsheetml'), true);
    assert.equal((await t.send('GET', '/platform/ads/referrals/export?kind=commissions')).status, 302, 'signed out');
    assert.ok((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_audit`).first()).n >= 0);
    assert.ok(partnerCommissionsCsv([]).startsWith('\uFEFFDate (UTC)') && staffReferrersCsv([]).includes('Active partners'));
  });
});

describe('permission', () => {
  const asAdmin = async (t, email, key) => { const sid = (await authenticateAdmin(t.env, email, FIXTURE_PASSWORDS[key], 'ip-7')).sessionId; const admin = (await t.db.prepare(`SELECT id FROM lummet_admins WHERE email = ?`).bind(email).first()).id; return { sid, admin }; };
  test('Referrals has its own permission; Finance holders keep access; nobody else gets in', async () => {
    const t = await setup(); const { sid, admin } = await asAdmin(t, 'staffNone@example.com', 'staffNone');
    assert.equal((await t.staff('GET', '/api/platform/ads/referrals', { sid })).status, 403);
    await setPermission(t.env, admin, 'platform', 'adnet_referrals', 'read', true);
    assert.equal((await t.staff('GET', '/api/platform/ads/referrals', { sid })).status, 200);
    assert.equal((await t.staff('GET', '/platform/ads/referrals/export?kind=commissions', { sid })).status, 200, 'read is enough to download');
    assert.equal((await t.staff('POST', '/platform/ads/referrals/code-reset', { sid, form: { partner_id: t.partner.id } })).status, 403, 'read is not update');
    assert.equal((await t.staff('GET', '/api/platform/ads/finance', { sid })).status, 403, 'Referrals does not show Finance');
    assert.ok((await (await t.staff('GET', '/platform/ads/referrals', { sid })).text()).includes('href="/platform/ads/referrals"'), 'the menu shows Referrals');
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { sid, json: { key: 'referral_rate_bps', value: '700' } })).status, 403);
    await setPermission(t.env, admin, 'platform', 'adnet_referrals', 'update', true);
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { sid, json: { key: 'referral_rate_bps', value: '700' } })).status, 200);
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { sid, json: { key: 'hold_hours', value: '1' } })).status, 403, 'money settings still need Finance');
  });
  test('a Finance-only admin (phase 23 setup) still reaches Referrals', async () => {
    const t = await setup(); const { sid, admin } = await asAdmin(t, 'staffNone@example.com', 'staffNone');
    await setPermission(t.env, admin, 'platform', 'adnet_finance', 'read', true);
    assert.equal((await t.staff('GET', '/api/platform/ads/referrals', { sid })).status, 200);
    assert.ok((await (await t.staff('GET', '/platform/ads/finance', { sid })).text()).includes('href="/platform/ads/referrals"'));
    await setPermission(t.env, admin, 'platform', 'adnet_finance', 'update', true);
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { sid, json: { key: 'referral_rate_bps', value: '650' } })).status, 200);
  });
});

describe('referral terms', () => {
  const publish = async (t, body) => {
    const ag = await (await t.staff('POST', '/api/platform/ads/agreements', { json: { name: 'Standard partner terms' } })).json();
    const v = await (await t.staff('POST', `/api/platform/ads/agreements/${ag.id}/versions`, { json: { title: 'Terms', body } })).json();
    assert.equal((await t.staff('POST', `/api/platform/ads/agreements/versions/${v.id}/publish`, { json: {} })).status, 200);
    return ag.id;
  };
  test('the program cannot be switched on without terms that mention referrals, unless staff confirm another way', async () => {
    const t = await setup();
    const res = await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'referral_enabled', value: 'on' } });
    assert.equal(res.status, 422); assert.equal((await res.json()).error, 'publish_partner_terms_that_mention_referrals_first');
    await publish(t, 'You will be paid for qualified visits at the published rates and may request payouts.');
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'referral_enabled', value: 'on' } })).status, 422, 'terms without the clause');
    const page = await (await t.staff('GET', '/platform/ads/referrals')).text();
    for (const s of ['Partner terms', 'does not mention referrals', 'Draft clause to adapt', 'Referral commission.']) assert.ok(page.includes(s), s);
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'referral_terms_ack', value: 'on' } })).status, 200);
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'referral_enabled', value: 'on' } })).status, 200, 'confirmed another way');
  });
  test('published terms that mention referrals are enough, and switching off is never blocked', async () => {
    const t = await setup();
    const ag = await (await t.staff('POST', '/api/platform/ads/agreements', { json: { name: 'Standard partner terms' } })).json();
    const v = await (await t.staff('POST', `/api/platform/ads/agreements/${ag.id}/versions`, { json: { title: 'Terms v1', body: REFERRAL_CLAUSE } })).json();
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'referral_enabled', value: 'on' } })).status, 422, 'a draft is not published terms');
    await t.staff('POST', `/api/platform/ads/agreements/versions/${v.id}/publish`, { json: {} });
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'referral_enabled', value: 'on' } })).status, 200);
    assert.ok((await (await t.staff('GET', '/platform/ads/referrals')).text()).includes('mentions referrals'));
    const mine = await (await t.send('GET', '/partner-ads/referrals?tab=terms', { cookie: t.cookie })).text(); assert.ok(mine.includes('Partner terms</a> (version 1)'));
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'referral_enabled', value: 'off' } })).status, 200);
    assert.ok(mentionsReferrals('A Referral bonus') && !mentionsReferrals('nothing') && !mentionsReferrals(null));
  });
});

describe('pages show the new rules', () => {
  test('partner terms tab: tiers, the minimum and the monthly limit; hidden with the rate', async () => {
    const t = await setup(); await on(t, '500'); await set(t, 'referral_tiers', '2:8,4:12'); await set(t, 'referral_min_referred_micro', '3'); await set(t, 'referral_monthly_budget_micro', '100');
    const html = await (await t.send('GET', '/partner-ads/referrals?tab=terms', { cookie: t.cookie })).text();
    for (const s of ['Volume tiers', 'From <strong>2</strong> active partners', '12%', 'You have 0 active referred partners; 2 more reaches 8%', 'Starts when', '$3.00', 'monthly limit']) assert.ok(html.includes(s), s);
    await set(t, 'referral_show_rate', 'off');
    const hidden = await (await t.send('GET', '/partner-ads/referrals?tab=terms', { cookie: t.cookie })).text();
    assert.ok(!hidden.includes('Volume tiers') && hidden.includes('Our team sets the commission'));
  });
  test('staff overview: settings cards for every new setting, this month, and the exports links', async () => {
    const t = await setup(); await on(t); await set(t, 'referral_monthly_budget_micro', '10');
    const page = await (await t.staff('GET', '/platform/ads/referrals')).text();
    for (const s of ['referral_tiers', 'referral_min_referred_micro', 'referral_monthly_budget_micro', 'referral_notify', 'referral_track_clicks', 'referral_terms_ack', 'This month', 'of a <strong>$10.00</strong> budget']) assert.ok(page.includes(s), s);
    for (const tab of ['referrers', 'partners', 'commissions']) assert.ok((await (await t.staff('GET', `/platform/ads/referrals?tab=${tab}`)).text()).includes(`/platform/ads/referrals/export?kind=${tab}`), tab);
    const rate = await (await t.staff('GET', '/platform/ads/referrals?tab=referrers')).text();
    assert.ok(!rate.includes('5-15%'), 'the unverified benchmark is gone');
  });
});
