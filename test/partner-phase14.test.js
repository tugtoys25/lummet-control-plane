// Partner Ads, restructuring phase 14: Overview polish (a next step once the checklist is done, campaigns at a glance, the live hold time).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { nextAction } from '../worker/adnet/partner-guidance.js';
import { renderPartnerOverview } from '../worker/views/pages/adnet-partner-overview.js';

const get = (t, path) => t.send('GET', path, { cookie: t.cookie });
const set = async (t, k, v) => assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: k, value: v } })).status, 200, k);
const approved = { status: 'approved', total: 1, active: 1 };

describe('overview next step', () => {
  const o = (c) => nextAction('overview', { ...approved, minMicro: 10000000, holdHours: 48, clicks: 5, qualified: 3, ...c });
  test('puts the most useful thing first', () => {
    assert.equal(o({ available: 12000000 }).href, '/partner-ads/payments?tab=request');
    assert.equal(nextAction('overview', { status: 'approved', total: 0 }).href, '/partner-ads/campaigns/new');
    assert.equal(o({ active: 0, pending: 1 }).href, '/partner-ads/notifications');
    assert.equal(o({ clicks: 0 }).href, '/partner-ads/links');
    assert.match(o({ pending: 2000000 }).note, /held for 2 days/);
    assert.match(o({ available: 4000000 }).title, /needed for a payout/);
    assert.equal(o({}).title, 'Everything is running');
    assert.equal(o({ qualified: 0 }).title, 'Your visits are being checked');
    assert.equal(nextAction('overview', { status: 'suspended' }).tone, 'warn');
  });
});

describe('overview page', () => {
  const partner = { status: 'approved', display_name: 'Ada', email: 'a@b.c', country: 'US', created_at: '2026-11-01' };
  const report = { totals: { clicks: 3, qualified: 2, rejected: 0, abandoned: 0 }, prevTotals: { clicks: 0, qualified: 0, rejected: 0, abandoned: 0 }, delta: () => false, daysFilled: [] };
  const balances = { pending: 0, available: 0, in_payout: 0, paid: 0 };
  const done = { mfaEnabled: true, profileCount: 1, termsAccepted: true, balances, report, byCampaign: [], campaigns: [{ id: 'abc-12345', name: 'A', status: 'active' }, { id: 'def-12345', name: 'B', status: 'paused' }, { id: 'ghi-12345', name: 'C', status: 'active' }] };
  test('with the checklist finished, a next-step strip takes its place', () => {
    const html = renderPartnerOverview({ partner, data: done, nextStep: nextAction('overview', { ...approved, clicks: 3, qualified: 2 }), hold: '3 days' });
    assert.ok(html.includes('class="nba') && html.includes('Everything is running'));
    assert.ok(html.includes('held for 3 days'));
  });
  test('campaigns at a glance link to the filtered list', () => {
    const html = renderPartnerOverview({ partner, data: done });
    assert.ok(html.includes('Your campaigns') && html.includes('campaigns?status=active') && html.includes('Active: 2') && html.includes('Paused: 1'));
    assert.ok(!html.includes('Not approved: '), 'only states that exist');
    assert.ok(!renderPartnerOverview({ partner, data: { ...done, campaigns: [] } }).includes('Your campaigns'));
  });
  test('an open checklist step keeps the hero button and shows no strip', () => {
    const html = renderPartnerOverview({ partner, data: { ...done, mfaEnabled: false }, nextStep: nextAction('overview', approved) });
    assert.ok(!html.includes('class="nba'));
    assert.ok(html.includes('Turn on two-factor'));
  });
  test('a partner waiting for approval sees the application details already open', () => {
    const html = renderPartnerOverview({ partner: { ...partner, status: 'pending' }, data: { campaigns: [], report: { totals: { clicks: 0 } } } });
    assert.ok(html.includes('<details class="pcard" open>'));
    assert.ok(!renderPartnerOverview({ partner, data: done }).includes('<details class="pcard" open>'));
  });
});

describe('through the real Worker', () => {
  test('Overview quotes the live hold time and the campaign counts', async () => {
    const t = await setup(); await t.activeCampaign(); await set(t, 'hold_hours', '24');
    const res = await get(t, '/partner-ads'); assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('held for 24 hours') && html.includes('Your campaigns') && html.includes('Active: 1'));
    assert.equal((html.match(/<h1[ >]/g) || []).length, 1);
  });
  test('every older Overview section is still there', async () => {
    const t = await setup(); await t.activeCampaign();
    const html = await (await get(t, '/partner-ads')).text();
    for (const s of ['Getting started', 'Available to pay out', 'Top campaigns by earnings', 'Last 30 days', 'Your application']) assert.ok(html.includes(s), s);
  });
});
