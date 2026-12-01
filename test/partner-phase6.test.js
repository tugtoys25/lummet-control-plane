// Partner Ads, restructuring phase 2: Payments split into sub-tabs that share one tab bar.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { payTabs, PAY_TABS } from '../worker/views/pages/adnet-partner-payouts.js';

describe('payments tabs', () => {
  test('the tab bar marks only the current section', () => {
    const html = payTabs('methods');
    assert.equal((html.match(/aria-current="page"/g) || []).length, 1);
    assert.match(html, /aria-current="page">Payment methods</);
    for (const [, label] of PAY_TABS) assert.ok(html.includes(label), label);
  });
  test('each tab shows its own content, and every payments page carries the bar', async () => {
    const t = await setup();
    const get = async (p) => (await t.send('GET', p, { cookie: t.cookie })).text();
    const summary = await get('/partner-ads/payments');
    for (const s of ['Payments sections', 'Before you can request a payout', 'How payouts work', 'Latest payouts', 'Two-factor protection']) assert.ok(summary.includes(s), s);
    assert.ok(!summary.includes('No payment details yet'), 'details live on their own tab');
    const request = await get('/partner-ads/payments?tab=request');
    assert.ok(request.includes('Request a payout') && request.includes('Payments sections'));
    const history = await get('/partner-ads/payments?tab=history');
    assert.ok(history.includes('Your payouts') && history.includes('No payouts yet'));
    const methods = await get('/partner-ads/payments?tab=methods');
    assert.ok(methods.includes('Payment details') && methods.includes('No payment details yet'));
    const junk = await get('/partner-ads/payments?tab=bogus'); assert.ok(junk.includes('How payouts work') && !junk.includes('No payment details yet'), 'junk falls back to the summary');
    for (const p of ['/partner-ads/security', '/partner-ads/statements']) assert.ok((await get(p)).includes('Payments sections'), p);
  });
});
