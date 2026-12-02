// Partner Ads: referrals (two levels). Commission accrual, caps, duration, clawback, sign-up linking, the partner page and the staff page.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { newCode, normalizeCode, commissionFor, percentText, programFrom, sweepReferrals, attachReferral, rateFor, CODE_RE } from '../worker/adnet/referrals.js';
import { maskName } from '../worker/views/pages/adnet-partner-referrals.js';
import { balances } from '../worker/repositories/adnet-money.js';

const FORM = (email, extra = {}) => ({ email, password: 'a-long-passphrase', display_name: 'Bob Builder', country: 'US', phone: '201 555 0199', contact_channel: 'whatsapp', contact_value: '+1 201 555 0199', terms: 'on', strategy: 'A newsletter about casino news.', accurate: 'on', channel_kind_0: 'website', channel_url_0: 'https://bob.example.com', ...extra });
const setSetting = async (t, key, value) => {
  // Phase 24: the program cannot be switched on until the published terms mention referrals, or staff confirm they are agreed another way.
  if (key === 'referral_enabled' && value === 'on') await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'referral_terms_ack', value: 'on' } });
  return t.staff('PUT', '/api/platform/ads/settings', { json: { key, value } });
};
const newPartner = (t, id, o = {}) => t.ads.prepare(`INSERT INTO adnet_partners (id, email, password_hash, display_name, country, strategy, declared_accurate_at, status, referred_by, referred_at, referral_review) VALUES (?, ?, 'x', ?, 'US', 's', CURRENT_TIMESTAMP, ?, ?, ?, ?)`).bind(id, `${id}@example.com`, o.name || `Partner ${id}`, o.status || 'approved', o.referredBy ?? null, o.referredAt ?? null, o.review ? 1 : 0).run();
const earning = (t, visit, partner, micro, o = {}) => t.ads.prepare(`INSERT INTO adnet_earnings (visit_id, partner_id, campaign_id, site_id, amount_micro, state, released_at) VALUES (?, ?, 'camp-1', 'site-1', ?, ?, ?)`).bind(visit, partner, micro, o.state || 'approved', o.at || '2026-12-01 10:00:00').run();
const NOW = new Date('2026-12-02T12:00:00Z');
const bal = (t, id) => balances(t.ads, id);

describe('rules', () => {
  test('codes are 8 characters from an unambiguous alphabet, and junk is refused', () => {
    for (let i = 0; i < 50; i += 1) assert.match(newCode(), CODE_RE);
    assert.equal(normalizeCode(' abcd2345 '), 'ABCD2345'); assert.equal(normalizeCode('ABCDEFG0'), ''); assert.equal(normalizeCode('short'), ''); assert.equal(normalizeCode(null), '');
  });
  test('commission is rounded down in whole micro-dollars; a referrer rate beats the program rate', () => {
    assert.equal(commissionFor(1000001, 500), 50000); assert.equal(commissionFor(3, 500), 0); assert.equal(percentText(500), '5%'); assert.equal(percentText(125), '1.25%');
    const p = programFrom({ referral_enabled: 'on', referral_rate_bps: '500' });
    assert.equal(rateFor({ referral_rate_bps: null }, p), 500); assert.equal(rateFor({ referral_rate_bps: 0 }, p), 0); assert.equal(rateFor({ referral_rate_bps: 1200 }, p), 1200);
  });
  test('referred partners are shown by shortened name', () => { assert.equal(maskName('Dana Kowalski'), 'Dana K.'); assert.equal(maskName('Dana'), 'Dana'); assert.equal(maskName(''), 'Partner'); });
});

describe('commission sweep', () => {
  test('pays once per earning, into a payable balance, and does nothing while the program is off', async () => {
    const t = await setup();
    await newPartner(t, 'bob00001', { referredBy: t.partner.id, referredAt: '2026-11-01 00:00:00' });
    await earning(t, 'v-1', 'bob00001', 2000000);
    assert.deepEqual(await sweepReferrals(t.ads, { now: NOW }), { credited: 0, skipped: 0, clawed: 0, review: 0 });
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_referral_commissions').first()).n, 0);
    await setSetting(t, 'referral_enabled', 'on'); await setSetting(t, 'referral_rate_bps', '1000'); await setSetting(t, 'referral_duration_days', '0');
    assert.equal((await sweepReferrals(t.ads, { now: NOW })).credited, 1);
    assert.equal((await sweepReferrals(t.ads, { now: NOW })).credited, 0, 'a second run changes nothing');
    const c = await t.ads.prepare('SELECT * FROM adnet_referral_commissions WHERE visit_id = ?').bind('v-1').first();
    assert.equal(c.amount_micro, 200000); assert.equal(c.rate_bps, 1000); assert.equal(c.status, 'credited');
    const e = await t.ads.prepare(`SELECT * FROM adnet_earnings WHERE visit_id = 'ref:v-1'`).first();
    assert.equal(e.partner_id, t.partner.id); assert.equal(e.state, 'approved'); assert.equal(e.amount_micro, 200000);
    assert.equal((await bal(t, t.partner.id)).available, 200000);
    assert.equal((await bal(t, 'bob00001')).available, 0, 'the referred partner loses nothing');
  });
  test('the referrer\'s own earnings and referral credits never earn a commission', async () => {
    const t = await setup(); await setSetting(t, 'referral_enabled', 'on');
    await newPartner(t, 'bob00001', { referredBy: t.partner.id, referredAt: '2026-11-01 00:00:00' });
    await t.ads.prepare(`INSERT INTO adnet_earnings (visit_id, partner_id, campaign_id, site_id, amount_micro, state) VALUES ('ref:x', 'bob00001', 'referral', 'referral', 5000000, 'approved')`).run();
    await earning(t, 'own-1', t.partner.id, 5000000);
    assert.equal((await sweepReferrals(t.ads, { now: NOW })).credited, 0);
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_referral_commissions').first()).n, 0);
  });
  test('duration, cap, blocked referrers and held-for-review partners', async () => {
    const t = await setup(); await setSetting(t, 'referral_enabled', 'on'); await setSetting(t, 'referral_rate_bps', '1000'); await setSetting(t, 'referral_duration_days', '30');
    await newPartner(t, 'old00001', { referredBy: t.partner.id, referredAt: '2026-06-01 00:00:00' });
    await earning(t, 'v-old', 'old00001', 1000000);
    await newPartner(t, 'new00001', { referredBy: t.partner.id, referredAt: '2026-11-25 00:00:00' });
    await newPartner(t, 'rev00001', { referredBy: t.partner.id, referredAt: '2026-11-25 00:00:00', review: true });
    await earning(t, 'v-rev', 'rev00001', 1000000);
    await setSetting(t, 'referral_cap_per_referred_micro', '0.15');
    await earning(t, 'v-n1', 'new00001', 1000000, { at: '2026-12-01 01:00:00' }); await earning(t, 'v-n2', 'new00001', 1000000, { at: '2026-12-01 02:00:00' }); await earning(t, 'v-n3', 'new00001', 1000000, { at: '2026-12-01 03:00:00' });
    const r = await sweepReferrals(t.ads, { now: NOW });
    assert.equal(r.credited, 2); assert.equal(r.skipped, 2);
    const q = async (v) => t.ads.prepare('SELECT status, reason, amount_micro FROM adnet_referral_commissions WHERE visit_id = ?').bind(v).first();
    assert.equal((await q('v-old')).reason, 'outside_duration');
    assert.equal((await q('v-n1')).amount_micro, 100000); assert.equal((await q('v-n2')).amount_micro, 50000, 'the cap leaves 0.05'); assert.equal((await q('v-n3')).reason, 'cap_reached');
    assert.equal(await q('v-rev'), null, 'a flagged sign-up earns nothing until staff decide, and is looked at again after');
    await t.ads.prepare(`UPDATE adnet_partners SET referral_blocked = 1 WHERE id = ?`).bind(t.partner.id).run();
    await t.ads.prepare(`UPDATE adnet_partners SET referral_review = 0 WHERE id = 'rev00001'`).run();
    await sweepReferrals(t.ads, { now: NOW });
    assert.equal((await q('v-rev')).reason, 'referrer_blocked');
  });
  test('a reversed earning takes its commission back; one already inside a payout waits for staff', async () => {
    const t = await setup(); await setSetting(t, 'referral_enabled', 'on'); await setSetting(t, 'referral_rate_bps', '1000');
    await newPartner(t, 'bob00001', { referredBy: t.partner.id, referredAt: '2026-11-01 00:00:00' });
    await earning(t, 'v-1', 'bob00001', 2000000); await earning(t, 'v-2', 'bob00001', 3000000);
    await sweepReferrals(t.ads, { now: NOW });
    assert.equal((await bal(t, t.partner.id)).available, 500000);
    await t.ads.prepare(`UPDATE adnet_earnings SET state = 'reversed' WHERE visit_id = 'v-1'`).run();
    await t.ads.prepare(`UPDATE adnet_earnings SET payout_id = 'p-1' WHERE visit_id = 'ref:v-2'`).run();
    await t.ads.prepare(`UPDATE adnet_earnings SET state = 'reversed' WHERE visit_id = 'v-2'`).run();
    const r = await sweepReferrals(t.ads, { now: NOW });
    assert.equal(r.clawed, 1); assert.equal(r.review, 1);
    assert.equal((await t.ads.prepare(`SELECT status FROM adnet_referral_commissions WHERE visit_id = 'v-1'`).first()).status, 'clawed_back');
    assert.equal((await t.ads.prepare(`SELECT status FROM adnet_referral_commissions WHERE visit_id = 'v-2'`).first()).status, 'clawback_review');
    assert.equal((await sweepReferrals(t.ads, { now: NOW })).clawed, 0, 'repeat is a no-op');
    assert.equal((await bal(t, t.partner.id)).available, 300000);
    const s = await t.staff('POST', '/platform/ads/referrals/settle', { form: { visit_id: 'v-2' } });
    assert.equal(s.status, 302);
    assert.equal((await t.ads.prepare(`SELECT status FROM adnet_referral_commissions WHERE visit_id = 'v-2'`).first()).status, 'clawed_back');
    assert.equal((await bal(t, t.partner.id)).available, 0, 'settled with a debit');
    assert.equal((await t.staff('POST', '/platform/ads/referrals/settle', { form: { visit_id: 'v-2' } })).headers.get('location').includes('flash_type=error'), true, 'cannot settle twice');
  });
});

describe('sign-up link', () => {
  const code = async (t) => (await t.ads.prepare('SELECT referral_code FROM adnet_partners WHERE id = ?').bind(t.partner.id).first()).referral_code;
  test('the link is remembered, the code is carried hidden, and the new partner is linked', async () => {
    const t = await setup(); await setSetting(t, 'referral_enabled', 'on');
    const page = await t.send('GET', '/partner-ads/referrals', { cookie: t.cookie }); assert.equal(page.status, 200);
    const c = await code(t); assert.match(c, CODE_RE);
    const reg = await t.send('GET', `/partner-ads/register?ref=${c}`);
    assert.match(reg.headers.get('set-cookie'), /pa_ref=.*HttpOnly.*SameSite=Lax/);
    assert.match(await reg.text(), new RegExp(`type="hidden" name="referral_code" value="${c}"`));
    const post = await t.send('POST', '/partner-ads/register', { form: FORM('bob@example.com'), cookie: `pa_ref=${c}`, ip: '9.9.9.9' });
    assert.equal(post.status, 200);
    const bob = await t.ads.prepare(`SELECT * FROM adnet_partners WHERE email = 'bob@example.com'`).first();
    assert.equal(bob.referred_by, t.partner.id); assert.equal(bob.referral_review, 0); assert.ok(bob.signup_ip_hash);
  });
  test('the same network is held for review, junk codes and a switched-off program link nobody', async () => {
    const t = await setup(); await setSetting(t, 'referral_enabled', 'on');
    await t.ads.prepare(`UPDATE adnet_partners SET signup_ip_hash = 'same-net' WHERE id = ?`).bind(t.partner.id).run();
    await t.send('GET', '/partner-ads/referrals', { cookie: t.cookie }); const c = await code(t);
    await newPartner(t, 'zed00001');
    assert.deepEqual(await attachReferral(t.ads, { partnerId: 'zed00001', code: c, ipHash: 'same-net' }), { referrerId: t.partner.id, review: true });
    await newPartner(t, 'zed00002');
    assert.deepEqual(await attachReferral(t.ads, { partnerId: 'zed00002', code: 'NOPE2345', ipHash: 'x' }), { referrerId: null, review: false });
    await setSetting(t, 'referral_enabled', 'off'); await newPartner(t, 'zed00003');
    assert.equal((await attachReferral(t.ads, { partnerId: 'zed00003', code: c, ipHash: 'x' })).referrerId, null);
    const reg = await t.send('GET', `/partner-ads/register?ref=${c}`);
    assert.ok(!(reg.headers.get('set-cookie') || '').includes('pa_ref'));
  });
});

describe('pages', () => {
  test('the partner page: closed while off; link, terms and tabs while on; the rate can be hidden', async () => {
    const t = await setup(); const get = async (p) => (await t.send('GET', p, { cookie: t.cookie })).text();
    assert.ok((await get('/partner-ads/referrals')).includes('not open right now'));
    await setSetting(t, 'referral_enabled', 'on'); await setSetting(t, 'referral_rate_bps', '750');
    const html = await get('/partner-ads/referrals');
    for (const s of ['Your referral link', '/partner-ads/register?ref=', '7.5%', 'Referral sections', 'Referrals<', 'Need help?']) assert.ok(html.includes(s), s);
    for (const tab of ['partners', 'commissions', 'terms', 'bogus']) assert.equal((await t.send('GET', `/partner-ads/referrals?tab=${tab}`, { cookie: t.cookie })).status, 200, tab);
    await setSetting(t, 'referral_show_rate', 'off'); await setSetting(t, 'referral_show_note', 'off');
    const hidden = await get('/partner-ads/referrals');
    assert.ok(!hidden.includes('7.5%') && !hidden.includes('never taken from them. Commission applies') && hidden.includes('Our team sets the commission'));
  });
  test('a referred partner sees commissions by shortened name', async () => {
    const t = await setup(); await setSetting(t, 'referral_enabled', 'on'); await setSetting(t, 'referral_rate_bps', '1000');
    await newPartner(t, 'bob00001', { name: 'Bob Builder', referredBy: t.partner.id, referredAt: '2026-11-01 00:00:00' }); await earning(t, 'v-1', 'bob00001', 2000000);
    await sweepReferrals(t.ads, { now: NOW });
    const list = await (await t.send('GET', '/partner-ads/referrals?tab=partners', { cookie: t.cookie })).text();
    assert.ok(list.includes('Bob B.') && !list.includes('Bob Builder') && list.includes('$0.20'));
    const com = await (await t.send('GET', '/partner-ads/referrals?tab=commissions', { cookie: t.cookie })).text();
    assert.ok(com.includes('Bob B.') && com.includes('Paid to you'));
  });
  test('staff: the page, settings, a rate override, review, reassign without loops, and permissions', async () => {
    const t = await setup();
    const page = await (await t.staff('GET', '/platform/ads/referrals')).text();
    for (const s of ['Program settings', 'referral_enabled', 'referral_rate_bps', 'Needs a decision']) assert.ok(page.includes(s), s);
    for (const tab of ['referrers', 'partners', 'commissions']) assert.equal((await t.staff('GET', `/platform/ads/referrals?tab=${tab}`)).status, 200, tab);
    assert.equal((await t.send('GET', '/platform/ads/referrals')).status, 302, 'signed out');
    await t.send('GET', '/partner-ads/referrals', { cookie: t.cookie });
    const ov = await t.staff('POST', '/platform/ads/referrals/override', { form: { partner_id: t.partner.id, rate_percent: '12.5', blocked: 'on' } });
    assert.equal(ov.status, 302);
    let p = await t.ads.prepare('SELECT referral_rate_bps, referral_blocked FROM adnet_partners WHERE id = ?').bind(t.partner.id).first(); assert.deepEqual({ ...p }, { referral_rate_bps: 1250, referral_blocked: 1 });
    assert.ok((await t.staff('POST', '/platform/ads/referrals/override', { form: { partner_id: t.partner.id, rate_percent: '99' } })).headers.get('location').includes('flash_type=error'));
    await t.staff('POST', '/platform/ads/referrals/override', { form: { partner_id: t.partner.id, rate_percent: '' } });
    p = await t.ads.prepare('SELECT referral_rate_bps, referral_blocked FROM adnet_partners WHERE id = ?').bind(t.partner.id).first(); assert.deepEqual({ ...p }, { referral_rate_bps: null, referral_blocked: 0 });
    await newPartner(t, 'bob00001', { referredBy: t.partner.id, referredAt: '2026-11-01 00:00:00', review: true });
    await t.staff('POST', '/platform/ads/referrals/review', { form: { partner_id: 'bob00001', decision: 'approve' } });
    assert.equal((await t.ads.prepare(`SELECT referral_review FROM adnet_partners WHERE id = 'bob00001'`).first()).referral_review, 0);
    const loop = await t.staff('POST', '/platform/ads/referrals/reassign', { form: { partner_id: t.partner.id, referrer_id: 'bob00001', reason: 'testing a loop' } });
    assert.ok(loop.headers.get('location').includes('would_loop'));
    const detach = await t.staff('POST', '/platform/ads/referrals/reassign', { form: { partner_id: 'bob00001', referrer_id: '', reason: 'Referral was a mistake' } });
    assert.ok(!detach.headers.get('location').includes('flash_type=error'));
    assert.equal((await t.ads.prepare(`SELECT referred_by FROM adnet_partners WHERE id = 'bob00001'`).first()).referred_by, null);
    assert.ok((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_audit WHERE action LIKE 'referral.%'`).first()).n >= 4, 'every staff change is audited');
    const before = (await t.ads.prepare('SELECT referral_code FROM adnet_partners WHERE id = ?').bind(t.partner.id).first()).referral_code;
    await t.staff('POST', '/platform/ads/referrals/code-reset', { form: { partner_id: t.partner.id } });
    assert.notEqual((await t.ads.prepare('SELECT referral_code FROM adnet_partners WHERE id = ?').bind(t.partner.id).first()).referral_code, before);
  });
});
