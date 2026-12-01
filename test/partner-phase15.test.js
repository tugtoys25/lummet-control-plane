// Partner Ads, restructuring phase 15: every remaining partner page ends with a clear next step, and the checklist sends partners to the right tab.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { sectionAction } from '../worker/adnet/partner-guidance.js';
import { renderTerms } from '../worker/views/pages/adnet-partner-money.js';
import { renderPayout, renderStatement } from '../worker/views/pages/adnet-partner-payouts.js';

const get = (t, path) => t.send('GET', path, { cookie: t.cookie });
const strips = (html) => (html.match(/class="nba[ "]/g) || []).length;

describe('section next steps', () => {
  test('notifications: new notices first, otherwise up to date', () => {
    assert.match(sectionAction('notifications', { unread: 3, filter: 'all' }).title, /3 notices you have not seen/);
    assert.equal(sectionAction('notifications', { unread: 3, filter: 'all' }).href, '/partner-ads/notifications?filter=unread');
    assert.equal(sectionAction('notifications', { unread: 1, filter: 'unread' }).href, undefined);
    assert.equal(sectionAction('notifications', { unread: 0 }).tone, 'ok');
  });
  test('terms: accept first, then payments', () => {
    assert.equal(sectionAction('terms', { total: 0 }).tone, 'info');
    assert.equal(sectionAction('terms', { total: 2, pending: 1 }).href, '#accept-terms');
    assert.equal(sectionAction('terms', { total: 2, pending: 0 }).href, '/partner-ads/payments');
  });
  test('payments: the first thing in the way comes first, and a ready partner is told so', () => {
    const p = (c) => sectionAction('payments', { tab: 'methods', available: 12000000, minMicro: 10000000, ...c });
    assert.equal(p({ blockers: ['two_factor_required', 'no_payment_details'] }).href, '/partner-ads/security');
    assert.equal(p({ blockers: ['terms_not_accepted'] }).href, '/partner-ads/terms');
    assert.equal(p({ blockers: ['no_payment_details'] }).href, '#add-details');
    assert.equal(p({ blockers: ['no_payment_details'], tab: 'history' }).href, '/partner-ads/payments?tab=methods#add-details');
    assert.match(p({ blockers: ['below_minimum'], available: 4000000 }).title, /\$4\.00 available, \$10\.00 needed/);
    assert.match(p({ blockers: [], tab: 'history' }).title, /\$12\.00 is ready to request/);
    assert.equal(p({ blockers: [], tab: 'request' }).href, '');
    assert.equal(p({ blockers: [], available: 0 }).href, '/partner-ads/earnings');
    assert.equal(p({ blockers: [], live: true }).title, 'A payout is in progress');
  });
  test('statements, security and account', () => {
    assert.equal(sectionAction('statements', { payouts: 2, earned: 5 }).tone, 'ok');
    assert.match(sectionAction('statements', { payouts: 0, earned: 5000000 }).title, /\$5\.00/);
    assert.equal(sectionAction('security', { enabled: true }).tone, 'ok');
    assert.equal(sectionAction('security', { pending: true }).tone, 'info');
    assert.equal(sectionAction('security', { required: true }).tone, 'warn');
    assert.equal(sectionAction('account', { tab: 'profile', channels: 0 }).href, '/partner-ads/account?tab=channels');
    assert.equal(sectionAction('account', { tab: 'channels', channels: 2 }).tone, 'ok');
  });
  test('Terms marks the first open version so the strip can jump to it', () => {
    const html = renderTerms({ versions: [{ id: 'a1b2c3d4', title: 'Terms v2', body: 'x', accepted: false }, { id: 'e5f6a7b8', title: 'Terms v1', body: 'y', accepted: true }] });
    assert.equal((html.match(/id="accept-terms"/g) || []).length, 1);
    assert.ok(html.includes('Accept the current terms'));
  });
});

describe('payout detail and statements (rendered directly)', () => {
  const payout = (status, extra = {}) => ({ id: 'p1', status, amount_micro: 12000000, requested_at: '2026-11-02 10:00:00', method_name: 'Bank', payee_hint: '••12', item_count: 3, ...extra });
  test('payout detail: one strip and one heading for every status, and the cancel button is untouched', () => {
    for (const st of ['requested', 'approved', 'processing', 'paid', 'rejected', 'failed', 'cancelled']) {
      const html = renderPayout(payout(st, { paid_date: '2026-11-05', txn_ref: 'T1' }), { flashMessage: null });
      assert.equal(strips(html), 1, st);
      assert.equal((html.match(/<h1[ >]/g) || []).length, 1, st);
      assert.equal(html.includes('/payments/p1/cancel'), st === 'requested', st);
    }
  });
  test('payout detail wording follows the status', () => {
    assert.equal(sectionAction('payout', { status: 'requested' }).title, 'Waiting for review');
    assert.match(sectionAction('payout', { status: 'paid', amount: 12000000 }).title, /\$12\.00 has been paid/);
    assert.equal(sectionAction('payout', { status: 'cancelled' }).href, '/partner-ads/payments?tab=request');
  });
  test('statements: cancelled and rejected requests are not counted as payouts, and money paid comes first', () => {
    const st = (payouts, paid = 0, earned = 0) => ({ opening: 0, earned, reversals: 0, adjustments: 0, paid, closing: 0, payouts });
    const opts = { month: '2026-11', prev: '2026-10', next: '2026-12', flashMessage: null };
    const onlyCancelled = renderStatement(st([payout('cancelled'), payout('rejected')], 0, 5000000), opts);
    assert.ok(onlyCancelled.includes('You earned $5.00 this month'));
    assert.ok(!onlyCancelled.includes('payouts this month'));
    const paid = renderStatement(st([payout('paid'), payout('cancelled')], 12000000), opts);
    assert.ok(paid.includes('You were paid $12.00 this month'));
    assert.equal(strips(paid), 1);
    assert.equal(sectionAction('statements', { payouts: 1, paid: 0 }).title, '1 payout this month');
  });
  test('Terms: a flash message comes before the strip, as on the other pages', () => {
    const html = renderTerms({ versions: [{ id: 'a1b2c3d4', title: 'Terms v1', body: 'x', accepted: true }], flashMessage: { type: 'success', message: 'Terms accepted' } });
    assert.ok(html.indexOf('Terms accepted') < html.indexOf('class="nba'));
  });
});

describe('through the real Worker', () => {
  test('Notifications, Terms, Account tabs, Payments tabs, Statements and Security each show one next-step strip and keep one heading', async () => {
    const t = await setup(); await t.activeCampaign();
    for (const p of ['/partner-ads/notifications', '/partner-ads/terms', '/partner-ads/account', '/partner-ads/account?tab=channels', '/partner-ads/account?tab=security', '/partner-ads/account?tab=application',
      '/partner-ads/payments?tab=request', '/partner-ads/payments?tab=methods', '/partner-ads/payments?tab=history', '/partner-ads/statements', '/partner-ads/security']) {
      const res = await get(t, p); assert.equal(res.status, 200, p);
      const html = await res.text();
      assert.equal(strips(html), 1, `${p}: one next-step strip`);
      assert.equal((html.match(/<h1[ >]/g) || []).length, 1, `${p}: one h1`);
    }
  });
  test('the Payments summary keeps its own readiness card and does not double up', async () => {
    const t = await setup(); await t.activeCampaign();
    const html = await (await get(t, '/partner-ads/payments')).text();
    assert.equal(strips(html), 0);
    assert.ok(html.includes('Before you can request a payout') || html.includes('You can request a payout'));
  });
  test('the checklist sends partners to the Payment methods tab', async () => {
    const t = await setup(); await t.activeCampaign();
    const html = await (await get(t, '/partner-ads')).text();
    assert.ok(!html.includes('href="/partner-ads/payments#add-details"'));
    if (html.includes('Add payment details')) assert.ok(html.includes('/partner-ads/payments?tab=methods#add-details'));
  });
});

describe('link audit through the real Worker', () => {
  test('every in-portal link on the partner pages leads somewhere that exists, and nothing links to the bare Payments page for details', async () => {
    const t = await setup(); await t.activeCampaign();
    for (const [k, v] of [['payouts_go_live_ack', 'on'], ['payouts_enabled', 'on'], ['payout_require_mfa', 'off']]) assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: k, value: v } })).status, 200, k);
    assert.equal((await t.staff('POST', '/platform/ads/payouts/methods/from-template', { form: { template: 'bank_sepa' } })).status, 302);
    const pages = ['/partner-ads', '/partner-ads/notifications', '/partner-ads/terms', '/partner-ads/account', '/partner-ads/account?tab=channels', '/partner-ads/account?tab=security', '/partner-ads/account?tab=application',
      '/partner-ads/payments', '/partner-ads/payments?tab=request', '/partner-ads/payments?tab=methods', '/partner-ads/payments?tab=history', '/partner-ads/statements', '/partner-ads/security',
      '/partner-ads/campaigns', '/partner-ads/links', '/partner-ads/reports', '/partner-ads/earnings', '/partner-ads/claims', '/partner-ads/help'];
    const seen = new Set(), bad = []; let sawMethod = false;
    const hrefs = (html) => [...html.matchAll(/href="(\/partner-ads[^"#]*)(#[^"]*)?"/g)].map((m) => m[1].replace(/&amp;/g, '&'));
    const queue = [];
    for (const p of pages) { const res = await get(t, p); assert.equal(res.status, 200, p); const html = await res.text(); assert.ok(!html.includes('href="/partner-ads/payments#add-details"'), `${p}: details link must name the methods tab`); queue.push(...hrefs(html)); }
    // The payment-method cards open the details form; follow them too.
    const methods = await (await get(t, '/partner-ads/payments?tab=methods')).text();
    queue.push(...[...methods.matchAll(/href="(\/partner-ads\/payments\?method=[^"#]+)#add-details"/g)].map((m) => m[1]));
    for (const l of queue) {
      if (seen.has(l) || /logout|\.csv|\/cancel|\/read$/.test(l)) continue;
      seen.add(l);
      const res = await get(t, l);
      if (res.status >= 400) bad.push(`${l} -> ${res.status}`);
      else if (l.includes('method=')) { const html = await res.text(); if (html.includes('href="/partner-ads/payments#add-details"')) bad.push(`${l}: Choose a different method goes to Summary`); sawMethod = true; }
    }
    assert.deepEqual(bad, []);
    assert.ok(sawMethod, 'at least one payment-method form was opened');
  });
});

