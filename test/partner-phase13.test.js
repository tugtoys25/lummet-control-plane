// Partner Ads, restructuring phase 13: the Help center answers from the program's live settings and the partner's own payout state.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { helpFacts, blockerList } from '../worker/adnet/partner-help-facts.js';
import { renderHelp } from '../worker/views/pages/adnet-partner-help.js';

const get = (t, path) => t.send('GET', path, { cookie: t.cookie });
const set = async (t, k, v) => assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: k, value: v } })).status, 200, k);

describe('help facts', () => {
  test('turn settings into short phrases, with safe fallbacks', () => {
    const f = helpFacts({ hold_hours: '72', payout_min_micro: '10000000', payout_details_delay_hours: '24', payouts_enabled: 'on', payout_require_mfa: 'on', require_agreement: 'on' }, { appealDays: 30 });
    assert.deepEqual([f.hold, f.minimum, f.detailsWait, f.payoutsOpen, f.twoFactor, f.terms, f.appealDays], ['3 days', '$10.00', '24 hours', true, true, true, 30]);
    const none = helpFacts({});
    assert.deepEqual([none.hold, none.minimum, none.detailsWait, none.payoutsOpen, none.terms], ['no hold', null, 'no waiting period', false, false]);
    assert.equal(helpFacts({ payout_require_mfa: 'off' }).twoFactor, false);
  });
  test('never shares detection settings', () => {
    const f = helpFacts({ verify_min_seconds: '9', verify_reject_vpn_proxy: 'on', risk_spike_per_hour: '3', hold_hours: '5' });
    assert.ok(!JSON.stringify(f).match(/verify|risk|vpn|seconds/i));
  });
  test('blockers become a to-do list with a place to fix each', () => {
    const l = blockerList(['two_factor_required', 'below_minimum', 'unknown_code']);
    assert.equal(l.length, 2); assert.equal(l[0].href, '/partner-ads/security'); assert.match(l[1].text, /below the minimum/);
  });
});

describe('help pages', () => {
  const f = helpFacts({ hold_hours: '48', payout_min_micro: '5000000', payouts_enabled: 'on', payout_require_mfa: 'on' }, { appealDays: 30 });
  test('without facts every topic keeps its general wording', () => {
    const html = renderHelp({ topic: 'earnings' });
    assert.ok(html.includes('From visit to payment') && !html.includes('Your numbers right now'));
  });
  test('with facts the earnings, quality and FAQ topics show live answers', () => {
    const p = { blockers: [{ text: 'Add payment details first.', href: '/partner-ads/payments?tab=methods#add-details', cta: 'Add payment details' }], available: 0, minimum: 5000000 };
    const e = renderHelp({ topic: 'earnings', facts: f, payout: p });
    assert.ok(e.includes('Your numbers right now') && e.includes('2 days') && e.includes('$5.00') && e.includes('Before your next payout') && e.includes('Add payment details first.'));
    assert.ok(renderHelp({ topic: 'earnings', facts: f, payout: { blockers: [] } }).includes('Nothing is in your way'));
    assert.ok(renderHelp({ topic: 'quality', facts: f }).includes('within <strong>30 days</strong>'));
    const q = renderHelp({ topic: 'faq', facts: f, payout: p });
    assert.ok(q.includes('held for 2 days') && q.includes('Right now: Add payment details first') && q.includes('How do I appeal') === false && q.includes('How long do I have to appeal a claim?'));
  });
  test('a partner who is not approved gets the general list', () => {
    assert.ok(renderHelp({ topic: 'earnings', facts: f, payout: null }).includes('Payments summary'));
  });
});

describe('through the real Worker', () => {
  test('Help quotes the current hold time and minimum, and updates when staff change them', async () => {
    const t = await setup();
    await set(t, 'hold_hours', '24'); await set(t, 'payout_min_micro', '12.5');
    const html = await (await get(t, '/partner-ads/help?topic=earnings')).text();
    assert.ok(html.includes('Your numbers right now') && html.includes('24 hours') && html.includes('$12.50'));
    assert.ok(html.includes('Payouts are not open yet.'), 'payouts are off by default, and Help says so');
    await set(t, 'hold_hours', '0');
    assert.ok((await (await get(t, '/partner-ads/help?topic=earnings')).text()).includes('no hold'));
  });
  test('the FAQ lists what is left for this partner; every topic keeps one heading', async () => {
    const t = await setup();
    const faq = await (await get(t, '/partner-ads/help?topic=faq')).text();
    assert.ok(faq.includes('Right now:') && faq.includes('How long do I have to appeal a claim?'));
    for (const topic of ['', '?topic=campaigns', '?topic=earnings', '?topic=quality', '?topic=faq', '?topic=zzz']) {
      const html = await (await get(t, `/partner-ads/help${topic}`)).text();
      assert.equal((html.match(/<h1[ >]/g) || []).length, 1, topic);
    }
  });
  test('no detection setting appears on any Help page', async () => {
    const t = await setup(); await set(t, 'verify_min_seconds', '9');
    for (const topic of ['start', 'campaigns', 'earnings', 'quality', 'faq']) assert.ok(!/verify_|minimum seconds|datacenter|VPN/i.test(await (await get(t, `/partner-ads/help?topic=${topic}`)).text()), topic);
  });
});
