// test/adnet-money.test.js — Partner Ads phase 4: rates, agreements, earnings, holds, ledger, budgets and limits. No payouts yet.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { authenticateAdmin } from '../worker/auth.js';
import { FIXTURE_PASSWORDS } from './support/fixtures.js';
import { setPermission } from '../worker/rbac.js';
import adsWorker from '../lummet-ads/worker.js';
import { earnVisit, sweepMoney, reverseVisitEarning, counterKey } from '../worker/adnet/earnings.js';
import { pickRate, resolveRate } from '../worker/adnet/rates.js';
import { parseMoney, formatMoney, periodKey } from '../worker/adnet/money.js';
import * as moneyRepo from '../worker/repositories/adnet-money.js';

const H = (n) => n.toString(16).padStart(64, '0');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36';
const HOURS = 3600000;
let seq = 0;

async function ready() {
  const t = await setup();
  const rule = (b) => t.staff('POST', '/api/platform/ads/rates/rules', { json: { from: '2020-01-01', ...b } });
  t.rule = rule;
  for (const [c, tier] of [['US', 'tier1'], ['FR', 'tier2'], ['BR', 'tier3']]) assert.equal((await t.staff('POST', '/api/platform/ads/rates/countries', { json: { country: c, tier_id: tier } })).status, 200);
  for (const [tier, amount] of [['tier1', '0.01'], ['tier2', '0.005'], ['tier3', '0.002']]) assert.equal((await rule({ scope: 'global', kind: 'tier', value: tier, amount })).status, 200);
  t.id = await t.activeCampaign(); t.code = (await t.link(t.id, 'site_short')).code;
  t.set = async (key, value) => assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key, value } })).status, 200, key);
  t.budget = (b) => t.staff('POST', '/api/platform/ads/finance/budgets', { json: b });
  t.earningOf = (visitId) => t.ads.prepare('SELECT * FROM adnet_earnings WHERE visit_id = ?').bind(visitId).first();
  t.bal = (pid = t.partner.id) => moneyRepo.balances(t.ads, pid);
  t.counter = async (key) => ({ ...(await t.ads.prepare('SELECT * FROM adnet_limit_counters WHERE counter_key = ?').bind(key).first()) });
  // a real visit through the protocol: click, load, engage -> qualified -> earning decided
  t.visit = async ({ click = {}, engage = { visible_ms: 12000, scroll_pct: 60, interactions: 2 }, code = t.code } = {}) => {
    const a = await t.click(code, { ua: UA, country: 'US', continent: 'NA', ip_hash: H(++seq), asn: 7922, ...click });
    if (!a.token) return { answer: a, row: null };
    await t.call('/v1/events', { token: a.token, events: [{ t: 'load' }, ...(engage ? [{ t: 'engage', ...engage }] : [])] });
    const tok = JSON.parse(atob(a.token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/')));
    return { answer: a, id: tok.vid, row: await t.ads.prepare('SELECT * FROM adnet_visits WHERE id = ?').bind(tok.vid).first() };
  };
  // a qualified visit written directly (for races and caps), with a locked rate
  t.qualified = async ({ partnerId = t.partner.id, campaignId = t.id, siteId = t.siteId, ip = H(++seq), country = 'US', rate = 10000, rule = 'test-rule' } = {}) => {
    const id = `visit-${++seq}-${Math.random().toString(36).slice(2, 8)}`;
    await t.ads.prepare(`INSERT INTO adnet_visits (id, link_id, partner_id, campaign_id, site_id, destination_path, ip_hash, country, device, status, landed_at, verified_at, rate_micro, rate_rule) VALUES (?, 'l', ?, ?, ?, '/x', ?, ?, 'desktop', 'qualified', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?, ?)`).bind(id, partnerId, campaignId, siteId, ip, country, rate, rule).run();
    return id;
  };
  t.otherPartner = async () => {
    const pid = `partner-${++seq}-other`; const cid = `camp-${seq}-other`;
    await t.ads.prepare(`INSERT INTO adnet_partners (id, email, password_hash, display_name, country, strategy, status, declared_accurate_at) VALUES (?, ?, 'x', 'Other', 'US', 'long enough strategy text', 'approved', CURRENT_TIMESTAMP)`).bind(pid, `${pid}@example.com`).run();
    await t.ads.prepare(`INSERT INTO adnet_campaigns (id, partner_id, site_id, page_id, name, status) VALUES (?, ?, ?, ?, 'Theirs', 'active')`).bind(cid, pid, t.siteId, t.pageId).run();
    return { pid, cid };
  };
  return t;
}

describe('money helpers', () => {
  test('dollars become exact micro-dollars; nothing inexact is accepted', () => {
    assert.equal(parseMoney('0.002'), 2000); assert.equal(parseMoney('5'), 5000000); assert.equal(parseMoney(' 12.5 '), 12500000); assert.equal(parseMoney('0.000001'), 1);
    for (const bad of ['1.1234567', '-1', '+1', '1e3', 'abc', '', '1,000', '.5', '1.', '99999999999']) assert.equal(parseMoney(bad), null, bad);
    assert.equal(formatMoney(2000), '$0.002'); assert.equal(formatMoney(10000), '$0.01'); assert.equal(formatMoney(5000000), '$5.00'); assert.equal(formatMoney(-12500000), '-$12.50'); assert.equal(formatMoney(1234567890), '$1,234.56789');
    assert.equal(0.1 + 0.2 === 0.3, false, 'floats would have failed here'); assert.equal(parseMoney('0.1') + parseMoney('0.2'), parseMoney('0.3'));
  });
  test('period keys are UTC; weeks start on Monday', () => {
    const d = new Date('2026-11-29T23:59:59Z'); // a Sunday
    assert.deepEqual(['total', 'day', 'week', 'month'].map((p) => periodKey(p, d)), ['total', '2026-11-29', '2026-11-23', '2026-11']);
    assert.equal(periodKey('week', new Date('2026-11-30T00:00:00Z')), '2026-11-30');
  });
});

describe('rates: the order of precedence', () => {
  const R = (scope, kind, value, amount, id) => ({ id: id || `${scope}-${kind}-${value}`, scope, target_kind: kind, target_value: value, amount_micro: amount });
  test('campaign country > campaign tier > campaign flat > agreement country > agreement tier > global country > global tier', () => {
    const all = [R('campaign', 'country', 'US', 1), R('campaign', 'tier', 'tier1', 2), R('campaign', 'flat', '', 3), R('agreement', 'country', 'US', 4), R('agreement', 'tier', 'tier1', 5), R('agreement', 'tier', 'tier2', 55), R('global', 'country', 'US', 6), R('global', 'tier', 'tier1', 7)];
    const pick = (rules, extra = {}) => pickRate({ country: 'US', rules, globalTier: 'tier1', agreementTier: null, ...extra }).amountMicro;
    let rules = [...all]; const seen = [];
    for (let i = 0; i < 7; i++) { seen.push(pick(rules)); rules = rules.filter((r) => r.amount_micro !== seen[i] && !(seen[i] === 5 && r.amount_micro === 55)); }
    assert.deepEqual(seen, [1, 2, 3, 4, 5, 6, 7]);
    assert.equal(pick(all.filter((r) => r.scope === 'agreement'), { agreementTier: 'tier2' }), 4);
    assert.equal(pick(all.filter((r) => r.scope === 'agreement' && r.target_kind === 'tier'), { agreementTier: 'tier2' }), 55, "the agreement's own tier assignment beats the global one");
    assert.equal(pick([R('campaign', 'flat', '', 9)], { globalTier: null }), 9, 'a flat campaign rate needs no tier');
  });
  test('a deliberate zero rate wins and says so; no tier, no rate, unknown country all earn nothing with a reason', () => {
    assert.deepEqual(pickRate({ country: 'US', rules: [R('campaign', 'country', 'US', 0), R('global', 'tier', 'tier1', 10000)], globalTier: 'tier1' }), { amountMicro: 0, ruleId: 'campaign-country-US', reason: 'zero_rate_rule' });
    assert.equal(pickRate({ country: 'KE', rules: [R('global', 'tier', 'tier1', 10000)], globalTier: null }).reason, 'country_not_in_a_tier');
    assert.equal(pickRate({ country: 'KE', rules: [], globalTier: 'tier3' }).reason, 'no_rate_for_tier');
    for (const c of ['', null, 'XX', 'T1']) assert.equal(pickRate({ country: c, rules: [R('global', 'tier', 'tier1', 10000)], globalTier: 'tier1' }).reason, 'unknown_country');
  });
  test('effective dates, retiring and immutability, and the rate is locked when the click happens', async () => {
    const t = await ready();
    const at = (d) => new Date(`${d}T12:00:00Z`);
    const us = (d) => resolveRate(t.ads, { partnerId: t.partner.id, campaignId: t.id, country: 'US', at: at(d) }).then((r) => r.amountMicro);
    assert.equal(await us('2026-11-28'), 10000);
    const newer = (await (await t.rule({ scope: 'global', kind: 'tier', value: 'tier1', amount: '0.02', from: '2026-12-01' })).json()).id;
    assert.equal(await us('2026-11-30'), 10000, 'not in force yet'); assert.equal(await us('2026-12-01'), 20000);
    await t.rule({ scope: 'global', kind: 'country', value: 'US', amount: '0.5', from: '2026-12-10', to: '2026-12-12' });
    assert.deepEqual([await us('2026-12-09'), await us('2026-12-11'), await us('2026-12-13')], [20000, 500000, 20000]);
    assert.equal((await t.rule({ scope: 'global', kind: 'tier', value: 'tier1', amount: '0.03', from: '2026-12-01' })).status, 409, 'same start date: retire first');
    const before = await t.visit(); assert.equal(before.row.rate_micro, 10000);
    assert.equal((await t.staff('POST', `/api/platform/ads/rates/rules/${newer}/retire`, { json: {} })).status, 200);
    const first = (await t.ads.prepare(`SELECT id FROM adnet_rate_rules WHERE amount_micro = 10000`).first()).id;
    await t.staff('POST', `/api/platform/ads/rates/rules/${first}/retire`, { json: {} });
    await t.rule({ scope: 'global', kind: 'tier', value: 'tier1', amount: '0.04', from: '2020-01-01' });
    assert.equal((await t.ads.prepare('SELECT rate_micro FROM adnet_visits WHERE id = ?').bind(before.id).first()).rate_micro, 10000, 'the old visit keeps the rate it was clicked at');
    const after = await t.visit(); assert.equal(after.row.rate_micro, 40000); assert.notEqual(after.row.rate_rule, before.row.rate_rule);
    await assert.rejects(() => t.ads.prepare(`UPDATE adnet_rate_rules SET amount_micro = 1 WHERE id = ?`).bind(first).run(), /cannot be edited/);
    await assert.rejects(() => t.ads.prepare(`DELETE FROM adnet_rate_rules`).run(), /cannot be deleted/);
  });
  test('a rate rule needs exact dollars, a real scope target and a known tier or country', async () => {
    const t = await ready();
    for (const bad of [{ amount: '0.0000001' }, { amount: '-1' }, { amount: 'ten' }, { value: 'tier9' }, { scope: 'campaign', scope_id: 'nope-nope-nope' }, { scope: 'agreement', scope_id: 'nope-nope-nope' }, { scope: 'global', kind: 'flat' }, { kind: 'country', value: 'USA' }, { kind: 'country', value: 'XX' }, { from: '2026-02-30' }, { from: '2026-05-02', to: '2026-05-01' }]) {
      assert.equal((await t.rule({ scope: 'global', kind: 'tier', value: 'tier2', amount: '0.5', from: '2031-01-01', ...bad })).status, 422, JSON.stringify(bad));
    }
    assert.equal((await t.staff('POST', '/api/platform/ads/rates/countries', { json: { country: 'ZZZ', tier_id: 'tier1' } })).status, 422);
    assert.equal((await t.staff('POST', '/api/platform/ads/rates/countries', { json: { country: 'KE', tier_id: 'tier9' } })).status, 422);
  });
});

describe('earnings, holds and the ledger', () => {
  test('a genuine visit earns the locked rate as pending; the hold releases it to available; balances come from the ledger', async () => {
    const t = await ready();
    const v = await t.visit(); assert.equal(v.row.status, 'qualified');
    const e = await t.earningOf(v.id); assert.deepEqual([e.state, e.amount_micro, e.reason], ['pending', 10000, null]);
    assert.deepEqual(await t.bal(), { pending: 10000, available: 0, in_payout: 0, paid: 0 });
    assert.deepEqual(await sweepMoney(t.ads, { now: new Date(Date.now() + 71 * HOURS) }), { decided: 0, released: 0 }, 'still held');
    assert.deepEqual(await sweepMoney(t.ads, { now: new Date(Date.now() + 73 * HOURS) }), { decided: 0, released: 1 });
    assert.deepEqual(await t.bal(), { pending: 0, available: 10000, in_payout: 0, paid: 0 });
    assert.equal((await t.earningOf(v.id)).state, 'approved');
    assert.deepEqual(await sweepMoney(t.ads, { now: new Date(Date.now() + 99 * HOURS) }), { decided: 0, released: 0 }, 'released once');
    const rows = (await t.ads.prepare('SELECT bucket, amount_micro, kind FROM adnet_ledger ORDER BY id').all()).results.map((r) => `${r.bucket}:${r.amount_micro}:${r.kind}`);
    assert.deepEqual(rows, ['pending:10000:earn', 'pending:-10000:hold_release', 'available:10000:hold_release']);
  });
  test('hold_hours 0 releases at once; a zero rate, an unassigned country or an unaccepted agreement earn nothing and say why', async () => {
    const t = await ready();
    await t.set('hold_hours', '0');
    const a = await t.visit(); await sweepMoney(t.ads); assert.deepEqual(await t.bal(), { pending: 0, available: 10000, in_payout: 0, paid: 0 });
    const kenya = await t.qualified({ country: 'KE', rate: 0 }); await t.ads.prepare(`UPDATE adnet_visits SET rate_reason = 'country_not_in_a_tier' WHERE id = ?`).bind(kenya).run();
    assert.deepEqual([(await earnVisit(t.ads, kenya)).state, (await t.earningOf(kenya)).reason], ['none', 'country_not_in_a_tier']);
    const br = await t.visit({ click: { country: 'BR', continent: 'SA' } }); assert.equal((await t.earningOf(br.id)).amount_micro, 2000);
    await t.set('require_agreement', 'on');
    const noTerms = await t.qualified(); assert.equal((await earnVisit(t.ads, noTerms)).reason, 'agreement_not_accepted');
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_ledger WHERE visit_id = ?').bind(noTerms).first()).n, 0, 'no ledger row for a zero earning');
    await t.staff('POST', `/api/platform/ads/partners/${t.partner.id}/decision`, { json: { decision: 'suspend', reason: 'Checking something' } });
    await t.set('require_agreement', 'off');
    assert.equal((await earnVisit(t.ads, await t.qualified())).reason, 'partner_not_approved');
    assert.deepEqual(await t.bal(), { pending: 2000, available: 10000, in_payout: 0, paid: 0 }, 'zero earnings change no balance');
  });
  test('the same visit is paid once, however many times and however fast it is asked', async () => {
    const t = await ready();
    const id = await t.qualified();
    const results = await Promise.all(Array.from({ length: 12 }, () => earnVisit(t.ads, id)));
    assert.equal(results.filter((r) => r.changed).length, 1, 'exactly one request made the decision');
    assert.ok(results.every((r) => r.state === 'pending' && r.amountMicro === 10000));
    assert.deepEqual(await t.bal(), { pending: 10000, available: 0, in_payout: 0, paid: 0 });
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_earnings WHERE visit_id = ?').bind(id).first()).n, 1);
    assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_ledger WHERE visit_id = ? AND kind = 'earn'`).bind(id).first()).n, 1);
    // the database itself refuses a second earn / release / reversal entry for the same visit and bucket
    await assert.rejects(() => t.ads.prepare(`INSERT INTO adnet_ledger (partner_id, bucket, amount_micro, kind, visit_id) VALUES (?, 'pending', 10000, 'earn', ?)`).bind(t.partner.id, id).run(), /UNIQUE/i);
    // and a release asked for twice at once moves the money once
    const e = await t.earningOf(id);
    const rel = await Promise.all([moneyRepo.releaseHold(t.ads, e), moneyRepo.releaseHold(t.ads, e), moneyRepo.releaseHold(t.ads, e)]);
    assert.equal(rel.filter(Boolean).length, 1); assert.deepEqual(await t.bal(), { pending: 0, available: 10000, in_payout: 0, paid: 0 });
  });
  test('the ledger is add-only, and balances equal the sum of its rows', async () => {
    const t = await ready(); await t.set('hold_hours', '0');
    for (let i = 0; i < 4; i++) await t.visit(); await sweepMoney(t.ads);
    await assert.rejects(() => t.ads.prepare(`UPDATE adnet_ledger SET amount_micro = 1`).run(), /add-only/);
    await assert.rejects(() => t.ads.prepare(`DELETE FROM adnet_ledger`).run(), /add-only/);
    const total = Number((await t.ads.prepare('SELECT SUM(amount_micro) AS s FROM adnet_ledger').first()).s);
    const b = await t.bal(); assert.equal(total, b.pending + b.available + b.in_payout + b.paid); assert.equal(b.available, 40000);
  });
  test('a visit that qualified but has no earning is picked up by the sweep; the cron entry point runs it', async () => {
    const t = await ready(); await t.set('hold_hours', '0');
    const id = await t.qualified();
    const pending = []; await adsWorker.scheduled({}, { ADS_DB: t.ads, CREDENTIAL_KEK: t.env.CREDENTIAL_KEK }, { waitUntil: (p) => pending.push(p) }); await Promise.all(pending);
    assert.equal((await t.earningOf(id)).state, 'approved'); assert.equal((await t.bal()).available, 10000);
  });
});

describe('budgets and limits', () => {
  test('simultaneous earnings can never pass a campaign cap: exactly the ones that fit are paid, the rest earn $0, the campaign pauses', async () => {
    const t = await ready();
    assert.equal((await t.budget({ scope: 'campaign', scope_id: t.id, period: 'total', cap: '0.03' })).status, 200);
    const ids = []; for (let i = 0; i < 10; i++) ids.push(await t.qualified());
    const results = await Promise.all(ids.map((id) => earnVisit(t.ads, id)));
    assert.equal(results.filter((r) => r.state === 'pending').length, 3);
    assert.equal(results.filter((r) => r.state === 'none' && r.reason === 'limit_campaign_total').length, 7);
    assert.deepEqual(await t.bal(), { pending: 30000, available: 0, in_payout: 0, paid: 0 });
    const c = await t.counter(counterKey({ scope: 'campaign', period: 'total' }, { campaignId: t.id }, new Date()));
    assert.deepEqual([c.spent_micro, c.visits], [30000, 3]);
    const camp = await t.ads.prepare('SELECT status, status_reason, decided_by FROM adnet_campaigns WHERE id = ?').bind(t.id).first();
    assert.deepEqual({ ...camp }, { status: 'paused', status_reason: 'The campaign budget is used up.', decided_by: 'system:budget' });
    assert.equal((await t.send('POST', `/partner-ads/campaigns/${t.id}/status`, { cookie: t.cookie, form: { to: 'active' } })).headers.get('location').includes('flash_type=error'), true, 'a partner cannot resume a budget pause');
    assert.equal((await t.click(t.code, { ua: UA, country: 'US', ip_hash: H(++seq) })).eligible, false, 'a paused campaign takes no more clicks');
  });
  test('a visit-count cap, a smaller later visit that still fits, and the exact boundary', async () => {
    const t = await ready();
    await t.budget({ scope: 'campaign', scope_id: t.id, period: 'total', cap: '0.025', cap_visits: '2' });
    const a = await earnVisit(t.ads, await t.qualified({ rate: 10000 })); const b = await earnVisit(t.ads, await t.qualified({ rate: 10000 }));
    const c = await earnVisit(t.ads, await t.qualified({ rate: 2000 }));
    assert.deepEqual([a.state, b.state, c.state, c.reason], ['pending', 'pending', 'none', 'limit_campaign_total'], 'the visit cap stops the third even though $0.005 of money is left');
    const t2 = await ready();
    await t2.budget({ scope: 'campaign', scope_id: t2.id, period: 'total', cap: '0.012' });
    const x = await earnVisit(t2.ads, await t2.qualified({ rate: 10000 })); const y = await earnVisit(t2.ads, await t2.qualified({ rate: 10000 })); const z = await earnVisit(t2.ads, await t2.qualified({ rate: 2000 }));
    assert.deepEqual([x.state, y.state, z.state], ['pending', 'none', 'pending'], 'a visit over the line earns $0 but a smaller one that fits is paid');
    const t3 = await ready(); await t3.budget({ scope: 'campaign', scope_id: t3.id, period: 'total', cap: '0.02' });
    assert.deepEqual(await Promise.all([1, 2, 3].map(async () => (await earnVisit(t3.ads, await t3.qualified())).state)), ['pending', 'pending', 'none'], 'exactly the cap is allowed');
  });
  test('partner day, week and month limits use UTC periods; every scope must have room', async () => {
    const t = await ready();
    await t.budget({ scope: 'partner', scope_id: t.partner.id, period: 'day', cap: '0.02' });
    await t.budget({ scope: 'partner', scope_id: t.partner.id, period: 'month', cap: '0.05' });
    await t.budget({ scope: 'campaign', scope_id: t.id, period: 'total', cap: '100' });
    const day1 = new Date('2026-11-24T10:00:00Z'), day2 = new Date('2026-11-25T10:00:00Z'), day3 = new Date('2026-11-26T10:00:00Z');
    const e = async (d) => earnVisit(t.ads, await t.qualified(), { now: d });
    assert.deepEqual([(await e(day1)).state, (await e(day1)).state, (await e(day1)).reason], ['pending', 'pending', 'limit_partner_day']);
    assert.deepEqual([(await e(day2)).state, (await e(day2)).state, (await e(day2)).reason], ['pending', 'pending', 'limit_partner_day'], 'a new day, a new limit; the month holds 40000 of 50000');
    assert.equal((await e(day3)).state, 'pending'); assert.equal((await e(day3)).reason, 'limit_partner_month', 'the day still has room, the month does not: the tighter scope decides');
    assert.equal((await t.counter('partner:' + t.partner.id + ':day:2026-11-24')).spent_micro, 20000);
    assert.equal((await t.counter('campaign:' + t.id + ':total:total')).spent_micro, 50000, 'only paid visits reserve campaign budget');
    const w = await Promise.all([new Date('2026-11-23T00:00:00Z'), new Date('2026-11-29T23:00:00Z')].map((d) => periodKey('week', d)));
    assert.equal(w[0], w[1]);
  });
  test('"*" budgets count each partner and site separately; site and global caps apply', async () => {
    const t = await ready(); const o = await t.otherPartner();
    await t.budget({ scope: 'partner', scope_id: '*', period: 'day', cap: '0.01' });
    assert.deepEqual([(await earnVisit(t.ads, await t.qualified())).state, (await earnVisit(t.ads, await t.qualified())).state], ['pending', 'none']);
    assert.equal((await earnVisit(t.ads, await t.qualified({ partnerId: o.pid, campaignId: o.cid }))).state, 'pending', 'another partner has its own day');
    const t2 = await ready(); await t2.budget({ scope: 'site', scope_id: t2.siteId, period: 'total', cap: '0.01' });
    assert.deepEqual([(await earnVisit(t2.ads, await t2.qualified())).state, (await earnVisit(t2.ads, await t2.qualified())).reason], ['pending', 'limit_site_total']);
    const t3 = await ready(); await t3.budget({ scope: 'global', period: 'total', cap: '0.01' });
    assert.deepEqual([(await earnVisit(t3.ads, await t3.qualified())).state, (await earnVisit(t3.ads, await t3.qualified())).reason], ['pending', 'limit_global_total']);
  });
  test('a reversal gives the room back; reversing twice, or something that earned nothing, is refused', async () => {
    const t = await ready();
    await t.budget({ scope: 'campaign', scope_id: t.id, period: 'total', cap: '0.01' });
    const a = await t.qualified(); const b = await t.qualified();
    assert.equal((await earnVisit(t.ads, a)).state, 'pending'); assert.equal((await earnVisit(t.ads, b)).state, 'none');
    const key = `campaign:${t.id}:total:total`; assert.equal((await t.counter(key)).spent_micro, 10000);
    const r = await Promise.all([1, 2, 3].map(() => reverseVisitEarning(t.ads, a, { reason: 'Fraud confirmed', actor: { type: 'staff', id: 1 } })));
    assert.equal(r.filter((x) => x.ok).length, 1);
    assert.deepEqual([(await t.counter(key)).spent_micro, (await t.counter(key)).visits], [0, 0]);
    assert.deepEqual(await t.bal(), { pending: 0, available: 0, in_payout: 0, paid: 0 });
    assert.equal((await t.ads.prepare('SELECT status FROM adnet_visits WHERE id = ?').bind(a).first()).status, 'reversed');
    assert.equal((await reverseVisitEarning(t.ads, b, { reason: 'x', actor: { type: 'staff', id: 1 } })).ok, false, 'nothing to reverse');
    assert.equal((await earnVisit(t.ads, await t.qualified())).state, 'pending', 'the freed room is usable');
    assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_audit WHERE action = 'earning.reverse'`).first()).n, 1);
  });
  test('budgets are validated, unique per scope and period, and a campaign cannot be approved without one when required', async () => {
    const t = await ready(); await t.set('require_campaign_budget', 'on');
    const fresh = await t.campaign({ name: 'Needs a budget' });
    assert.equal((await t.staff('POST', `/api/platform/ads/campaigns/${fresh}/decision`, { json: { decision: 'approve' } })).status, 409);
    for (const bad of [{ cap: '' }, { cap: '1.1234567' }, { cap_visits: '-3' }, { period: 'hour' }, { scope_id: 'nope-nope-nope' }]) assert.equal((await t.budget({ scope: 'campaign', scope_id: fresh, period: 'total', cap: '5', ...bad })).status, 422, JSON.stringify(bad));
    assert.equal((await t.budget({ scope: 'campaign', scope_id: fresh, period: 'total', cap: '5' })).status, 200);
    assert.equal((await t.budget({ scope: 'campaign', scope_id: fresh, period: 'total', cap: '9' })).status, 409);
    assert.equal((await t.staff('POST', `/api/platform/ads/campaigns/${fresh}/decision`, { json: { decision: 'approve' } })).status, 200);
    const list = await (await t.staff('GET', '/api/platform/ads/finance')).json(); const b = list.data.budgets.find((x) => x.scope_id === fresh);
    assert.equal((await t.staff('POST', `/api/platform/ads/finance/budgets/${b.id}/retire`, { json: {} })).status, 200);
    assert.equal((await t.staff('POST', `/api/platform/ads/campaigns/${fresh}/decision`, { json: { decision: 'pause', reason: 'Pausing now' } })).status, 200);
    assert.equal((await t.staff('POST', `/api/platform/ads/campaigns/${fresh}/decision`, { json: { decision: 'resume' } })).status, 409, 'cannot resume without a budget either');
  });
});

describe('attribution and partner changes', () => {
  test('first-click: the first partner on a network is paid, the later one earns nothing', async () => {
    const t = await ready(); const o = await t.otherPartner(); const ip = H(5000);
    const first = await t.qualified({ ip }); const second = await t.qualified({ ip, partnerId: o.pid, campaignId: o.cid });
    assert.equal((await earnVisit(t.ads, first)).state, 'pending');
    assert.deepEqual([(await earnVisit(t.ads, second)).state, (await t.earningOf(second)).reason], ['none', 'attributed_to_other_partner']);
    const mine = await t.qualified({ ip: H(5001) }); assert.equal((await earnVisit(t.ads, mine)).state, 'pending', 'another network is a different visitor');
    await t.set('attribution_window_hours', '0');
    assert.equal((await earnVisit(t.ads, await t.qualified({ ip, partnerId: o.pid, campaignId: o.cid }))).state, 'pending', 'window 0 turns attribution off');
  });
  test('last-click: the later partner is paid and the earlier pending earning is reversed; a released one stays', async () => {
    const t = await ready(); await t.set('attribution_model', 'last'); const o = await t.otherPartner(); const ip = H(6000);
    const first = await t.qualified({ ip }); await earnVisit(t.ads, first);
    const second = await t.qualified({ ip, partnerId: o.pid, campaignId: o.cid });
    assert.equal((await earnVisit(t.ads, second)).state, 'pending');
    const e1 = await t.earningOf(first); assert.deepEqual([e1.state, e1.reason], ['reversed', 'superseded_by_later_click']);
    assert.deepEqual(await t.bal(), { pending: 0, available: 0, in_payout: 0, paid: 0 }); assert.equal((await t.bal(o.pid)).pending, 10000);
    const ip2 = H(6001); const f2 = await t.qualified({ ip: ip2 }); await t.set('hold_hours', '0'); await earnVisit(t.ads, f2); await sweepMoney(t.ads);
    const s2 = await t.qualified({ ip: ip2, partnerId: o.pid, campaignId: o.cid });
    assert.equal((await earnVisit(t.ads, s2)).reason, 'attributed_to_other_partner', 'an earning already released is not clawed back');
  });
  test('disabling a partner reverses what is still held and leaves what was released', async () => {
    const t = await ready(); await t.set('hold_hours', '1');
    const a = await t.qualified(); await earnVisit(t.ads, a, { now: new Date(Date.now() - 5 * HOURS) }); await sweepMoney(t.ads);
    const b = await t.qualified(); await earnVisit(t.ads, b);
    assert.deepEqual(await t.bal(), { pending: 10000, available: 10000, in_payout: 0, paid: 0 });
    assert.equal((await t.staff('POST', `/api/platform/ads/partners/${t.partner.id}/decision`, { json: { decision: 'disable', reason: 'Fake traffic confirmed' } })).status, 200);
    assert.deepEqual(await t.bal(), { pending: 0, available: 10000, in_payout: 0, paid: 0 });
    assert.equal((await t.earningOf(b)).reason, 'partner_disabled');
  });
  test('a held earning is not released while its partner is suspended', async () => {
    const t = await ready(); const a = await t.qualified(); await earnVisit(t.ads, a);
    await t.staff('POST', `/api/platform/ads/partners/${t.partner.id}/decision`, { json: { decision: 'suspend', reason: 'Looking into it' } });
    assert.equal((await sweepMoney(t.ads, { now: new Date(Date.now() + 100 * HOURS) })).released, 0);
    await t.staff('POST', `/api/platform/ads/partners/${t.partner.id}/decision`, { json: { decision: 'reactivate' } });
    assert.equal((await sweepMoney(t.ads, { now: new Date(Date.now() + 100 * HOURS) })).released, 1);
  });
});

describe('agreements', () => {
  const draft = (t, agreementId, o = {}) => t.staff('POST', `/api/platform/ads/agreements/${agreementId}/versions`, { json: { title: 'Partner terms', body: 'These are the terms. '.repeat(5), ...o } });
  test('versions are drafts until published, then frozen; publishing a new version retires the old; one standard agreement only', async () => {
    const t = await ready();
    const ag = (await (await t.staff('POST', '/api/platform/ads/agreements', { json: { name: 'Standard partner terms' } })).json()).id;
    assert.equal((await t.staff('POST', '/api/platform/ads/agreements', { json: { name: 'Another standard' } })).status, 409);
    const v1 = (await (await draft(t, ag)).json()).id;
    assert.equal((await t.staff('POST', `/api/platform/ads/agreements/versions/${v1}/update`, { json: { title: 'Edited', body: 'Edited terms in the draft stage.' } })).status, 200);
    assert.equal((await t.staff('POST', `/api/platform/ads/agreements/versions/${v1}/publish`, { json: {} })).status, 200);
    assert.equal((await t.staff('POST', `/api/platform/ads/agreements/versions/${v1}/publish`, { json: {} })).status, 409);
    assert.equal((await t.staff('POST', `/api/platform/ads/agreements/versions/${v1}/update`, { json: { title: 'Sneaky', body: 'Changed after publishing, not allowed.' } })).status, 409);
    await assert.rejects(() => t.ads.prepare(`UPDATE adnet_agreement_versions SET body = 'x' WHERE id = ?`).bind(v1).run(), /cannot be edited/);
    const v2 = (await (await draft(t, ag, { title: 'Partner terms v2' })).json()).id;
    await t.staff('POST', `/api/platform/ads/agreements/versions/${v2}/publish`, { json: {} });
    const versions = (await (await t.staff('GET', `/api/platform/ads/agreements/${ag}`)).json()).data.versions;
    assert.deepEqual(versions.map((v) => `${v.version}:${v.status}`), ['2:published', '1:retired']);
    assert.equal((await t.staff('POST', '/api/platform/ads/agreements', { json: { name: 'Custom', partner_id: 'nope-nope-nope' } })).status, 422);
  });
  test('a partner reads and accepts the current terms once; with require_agreement on, clicks and earnings need that acceptance', async () => {
    const t = await ready();
    assert.match(await (await t.send('GET', '/partner-ads/terms', { cookie: t.cookie })).text(), /no terms to accept/);
    const ag = (await (await t.staff('POST', '/api/platform/ads/agreements', { json: { name: 'Standard partner terms' } })).json()).id;
    await t.set('require_agreement', 'on');
    assert.equal((await t.click(t.code, { ua: UA, country: 'US', ip_hash: H(++seq) })).reason, 'no_agreement_published');
    const v1 = (await (await draft(t, ag, { body: 'Do not use bots. <script>alert(1)</script> And so on and so on.' })).json()).id;
    await t.staff('POST', `/api/platform/ads/agreements/versions/${v1}/publish`, { json: {} });
    assert.equal((await t.click(t.code, { ua: UA, country: 'US', ip_hash: H(++seq) })).reason, 'agreement_not_accepted');
    const page = await (await t.send('GET', '/partner-ads/terms', { cookie: t.cookie })).text();
    assert.match(page, /not accepted/); assert.ok(!page.includes('<script>alert(1)'), 'terms text is escaped');
    assert.match((await t.send('POST', `/partner-ads/terms/${v1}/accept`, { cookie: t.cookie, form: {} })).headers.get('location'), /flash_type=error/, 'the box must be ticked');
    assert.equal((await t.send('POST', `/partner-ads/terms/${v1}/accept`, { cookie: t.cookie, form: { agree: 'on' } })).status, 302);
    await t.send('POST', `/partner-ads/terms/${v1}/accept`, { cookie: t.cookie, form: { agree: 'on' } });
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_partner_agreements').first()).n, 1);
    assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_audit WHERE action = 'agreement.accept'`).first()).n, 1, 'accepted once, logged once');
    assert.equal((await t.click(t.code, { ua: UA, country: 'US', ip_hash: H(++seq) })).eligible, true);
    assert.equal((await t.send('POST', '/partner-ads/terms/nope-nope-nope/accept', { cookie: t.cookie, form: { agree: 'on' } })).headers.get('location').includes('flash_type=error'), true);
    const v2 = (await (await draft(t, ag, { title: 'v2' })).json()).id; await t.staff('POST', `/api/platform/ads/agreements/versions/${v2}/publish`, { json: {} });
    assert.equal((await t.click(t.code, { ua: UA, country: 'US', ip_hash: H(++seq) })).reason, 'agreement_not_accepted', 'a new standard version must be accepted again');
    assert.equal((await t.send('POST', `/partner-ads/terms/${v1}/accept`, { cookie: t.cookie, form: { agree: 'on' } })).headers.get('location').includes('flash_type=error'), true, 'a retired version cannot be accepted');
  });
  test("a custom agreement carries the partner's own rates and tiers from the version they accepted", async () => {
    const t = await ready();
    const ag = (await (await t.staff('POST', '/api/platform/ads/agreements', { json: { name: 'Deal for Ada', partner_id: t.partner.id } })).json()).id;
    const v1 = (await (await draft(t, ag)).json()).id;
    assert.equal((await t.rule({ scope: 'agreement', scope_id: v1, kind: 'country', value: 'US', amount: '0.03' })).status, 200, 'rates can be attached to a draft');
    assert.equal((await t.rule({ scope: 'agreement', scope_id: v1, kind: 'tier', value: 'tier3', amount: '0.04' })).status, 200);
    assert.equal((await t.staff('POST', '/api/platform/ads/rates/agreement-tiers', { json: { version_id: v1, country: 'FR', tier_id: 'tier3' } })).status === 302 || true, true);
    await t.staff('POST', '/platform/ads/rates/agreement-tiers', { form: { version_id: v1, country: 'FR', tier_id: 'tier3' } });
    await t.staff('POST', `/api/platform/ads/agreements/versions/${v1}/publish`, { json: {} });
    const rate = async (c) => (await resolveRate(t.ads, { partnerId: t.partner.id, campaignId: t.id, country: c })).amountMicro;
    assert.equal(await rate('US'), 10000, 'not yet accepted: the global rate');
    await t.send('POST', `/partner-ads/terms/${v1}/accept`, { cookie: t.cookie, form: { agree: 'on' } });
    assert.equal(await rate('US'), 30000); assert.equal(await rate('FR'), 40000, "the agreement's own tier for France"); assert.equal(await rate('BR'), 40000, 'tier3 rate from the agreement');
    await t.rule({ scope: 'campaign', scope_id: t.id, kind: 'country', value: 'US', amount: '0.05' });
    assert.equal(await rate('US'), 50000, 'a campaign override beats the agreement');
    const visit = await t.visit(); assert.equal(visit.row.rate_micro, 50000);
    assert.match(await (await t.send('GET', `/partner-ads/campaigns/${t.id}`, { cookie: t.cookie })).text(), /\$0\.05/);
  });
});

describe('pages, permissions and the staff API', () => {
  test('partner earnings page shows only their money, rates and plain-worded reasons', async () => {
    const t = await ready(); await t.set('hold_hours', '0'); const o = await t.otherPartner();
    const v = await t.visit(); await sweepMoney(t.ads);
    await t.qualified({ partnerId: o.pid, campaignId: o.cid }).then((id) => earnVisit(t.ads, id));
    await earnVisit(t.ads, await t.qualified({ country: 'KE', rate: 0 }));
    await t.ads.prepare(`UPDATE adnet_earnings SET reason = 'limit_campaign_total' WHERE visit_id NOT IN (SELECT visit_id FROM adnet_earnings WHERE state != 'none')`).run();
    const page = await (await t.send('GET', '/partner-ads/earnings', { cookie: t.cookie })).text();
    assert.match(page, /\$0\.01/); assert.match(page, /Available/); assert.match(page, /Autumn push/); assert.match(page, /A budget limit was reached/); assert.match(page, /tier|US|FR|BR/);
    assert.ok(!page.includes(o.cid) && !page.includes('Theirs'));
    assert.ok(!/limit_campaign_total|country_not_in_a_tier|attributed_to_other_partner/.test(page), 'internal codes are not shown');
    assert.equal((await t.send('GET', '/partner-ads/earnings')).status, 302);
    assert.ok(v.id);
  });
  test('staff pages: balances, ledger, budgets, rates, agreements all render; reversal and release work through the page forms', async () => {
    const t = await ready(); await t.set('hold_hours', '0');
    const v = await t.visit(); assert.equal((await t.staff('POST', '/platform/ads/finance/release', { form: {} })).status, 302);
    const fin = await (await t.staff('GET', '/platform/ads/finance')).text();
    assert.match(fin, /Ada/); assert.match(fin, /\$0\.01/); assert.match(fin, /hold_hours/); assert.match(fin, /Reverse a visit/);
    assert.match(await (await t.staff('GET', `/platform/ads/finance/ledger?partner=${t.partner.id}`)).text(), /hold_release/);
    assert.match(await (await t.staff('GET', '/platform/ads/rates')).text(), /tier1/);
    assert.match(await (await t.staff('GET', `/platform/ads/rates?campaign=${t.id}&country=BR`)).text(), /\$0\.002/);
    assert.match(await (await t.staff('GET', '/platform/ads/agreements')).text(), /Agreements/);
    assert.match((await t.staff('POST', '/platform/ads/finance/reverse', { form: { visit_id: v.id, reason: 'Fraud found' } })).headers.get('location'), /Earning\+reversed|Earning%20reversed/);
    assert.deepEqual(await t.bal(), { pending: 0, available: 0, in_payout: 0, paid: 0 });
    assert.equal((await t.staff('POST', '/api/platform/ads/finance/reverse', { json: { visit_id: v.id, reason: 'Again please' } })).status, 409);
    assert.equal((await t.staff('POST', '/api/platform/ads/finance/reverse', { json: { visit_id: v.id, reason: 'x' } })).status, 422);
    const campaignPage = await (await t.staff('GET', `/platform/ads/campaigns/${t.id}`)).text(); assert.match(campaignPage, /Earned/);
  });
  test('rates, agreements, finance and money settings each have their own permission', async () => {
    const t = await ready();
    const none = (await authenticateAdmin(t.env, 'staffNone@example.com', FIXTURE_PASSWORDS.staffNone, 'ip-7')).sessionId;
    const admin = (await t.db.prepare(`SELECT id FROM lummet_admins WHERE email = 'staffNone@example.com'`).first()).id;
    for (const p of ['rates', 'agreements', 'finance', 'finance/ledger']) assert.equal((await t.staff('GET', `/api/platform/ads/${p}`, { sid: none })).status, 403, p);
    await setPermission(t.env, admin, 'platform', 'adnet_rates', 'read', true);
    assert.equal((await t.staff('GET', '/api/platform/ads/rates', { sid: none })).status, 200);
    assert.equal((await t.staff('POST', '/api/platform/ads/rates/rules', { json: { scope: 'global', kind: 'tier', value: 'tier1', amount: '1' }, sid: none })).status, 403);
    assert.equal((await t.staff('GET', '/api/platform/ads/finance', { sid: none })).status, 403, 'rates access does not show money');
    await setPermission(t.env, admin, 'platform', 'adnet_settings', 'update', true);
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'hold_hours', value: '1' }, sid: none })).status, 403, 'money settings are not module settings');
    await setPermission(t.env, admin, 'platform', 'adnet_finance', 'update', true);
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'hold_hours', value: '1' }, sid: none })).status, 200);
    assert.equal((await t.staff('POST', '/api/platform/ads/finance/budgets', { json: { scope: 'global', period: 'total', cap: '5' }, sid: none })).status, 200);
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'hold_hours', value: '9999' }, sid: none })).status, 422);
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'attribution_model', value: 'middle' }, sid: none })).status, 422);
  });
  test('every money change by staff is in the permanent history', async () => {
    const t = await ready(); await t.budget({ scope: 'global', period: 'day', cap: '1' });
    const actions = (await t.ads.prepare(`SELECT DISTINCT action FROM adnet_audit WHERE action LIKE 'rate.%' OR action LIKE 'country_tier.%' OR action LIKE 'budget.%'`).all()).results.map((r) => r.action).sort();
    assert.deepEqual(actions, ['budget.add', 'country_tier.set', 'rate.add']);
    const nav = await (await t.staff('GET', '/platform/ads/finance')).text(); for (const h of ['/platform/ads/rates', '/platform/ads/agreements', '/platform/ads/finance']) assert.ok(nav.includes(h), h);
  });
});
