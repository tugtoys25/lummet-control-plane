// Partner Ads, restructuring phase 5: next-step strips, real empty states and pickers on Reports.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { nextAction, campaignStats, claimStats } from '../worker/adnet/partner-guidance.js';
import { nbaStrip } from '../worker/views/pages/adnet-partner-nba.js';
import { renderPartnerReports } from '../worker/views/pages/adnet-partner-reports.js';
import { resolveRange, fillDays, sumRows, delta } from '../worker/adnet/date-range.js';

describe('next best action', () => {
  test('counts campaigns and appealable claims', () => {
    assert.deepEqual(campaignStats([{ id: 'a1', status: 'active' }, { id: 'b2', status: 'active' }, { status: 'pending_approval' }, { status: 'paused' }, { status: 'rejected' }]), { total: 5, active: 2, pending: 1, paused: 1, firstActiveId: 'a1' });
    const now = Date.parse('2026-11-10T00:00:00Z');
    const list = [{ status: 'open' }, { status: 'declined', decided_at: '2026-11-01 10:00:00' }, { status: 'declined', decided_at: '2026-11-01 10:00:00', appeal_of: 'x' }, { status: 'declined', decided_at: '2026-08-01 10:00:00' }];
    assert.deepEqual(claimStats(list, 30, now), { open: 1, appealable: 1 });
  });
  test('each page says one clear thing', () => {
    assert.equal(nextAction('reports', { status: 'pending' }).title, 'Your application is being reviewed');
    assert.equal(nextAction('reports', { status: 'pending' }).href, '/partner-ads/help');
    assert.equal(nextAction('campaigns', { status: 'suspended' }).tone, 'warn');
    assert.equal(nextAction('campaigns', { status: 'approved', total: 0 }).href, '/partner-ads/campaigns/new');
    assert.equal(nextAction('campaigns', { status: 'approved', total: 1, pending: 1 }).title, '1 campaign waiting for approval');
    assert.equal(nextAction('campaigns', { status: 'approved', total: 1, active: 1, clicks: 0 }).cta, 'Open links & banners');
    assert.equal(nextAction('campaigns', { status: 'approved', total: 1, active: 1, clicks: 4, qualified: 2 }).tone, 'ok');
    assert.equal(nextAction('links', { status: 'approved', total: 1, active: 1, firstActiveId: 'abc-12345', links: 0 }).href, '/partner-ads/campaigns/abc-12345');
    assert.match(nextAction('reports', { status: 'approved', total: 1, active: 1, clicks: 10, notCounted: 5, from: '2026-11-01', to: '2026-11-07' }).href, /^\/partner-ads\/claims\?from=2026-11-01&to=2026-11-07$/);
    assert.equal(nextAction('reports', { status: 'approved', total: 1, active: 1, clicks: 10, qualified: 6, notCounted: 1 }).href, '/partner-ads/earnings');
    assert.match(nextAction('claims', { status: 'approved', appealable: 1 }).title, /appeal/);
    assert.equal(nextAction('claims', { status: 'approved' }).title, 'Nothing to claim right now');
  });
  test('the strip escapes text and links only inside the portal', () => {
    const html = nbaStrip({ tone: 'ok', title: '<b>x</b>', note: 'n', href: 'https://evil.example', cta: 'Go' });
    assert.ok(html.includes('&lt;b&gt;x&lt;/b&gt;') && !html.includes('<a ') && html.includes('is-ok'));
    assert.ok(nbaStrip({ title: 't', href: '/partner-ads/links', cta: 'Go' }).includes('href="/partner-ads/links"'));
    assert.ok(!nbaStrip({ title: 't', href: '//evil.example', cta: 'Go' }).includes('<a '));
    assert.equal(nbaStrip(null), '');
  });
});

describe('Reports pickers', () => {
  const z = { landed: 0, qualified: 0, in_review: 0, rejected: 0, abandoned: 0 };
  const rows = [{ k: 'US', clicks: 5, ...z }, { k: 'DE', clicks: 2, ...z }];
  const base = () => {
    const range = resolveRange({ range: '7d' }, Date.parse('2026-11-20T12:00:00Z'));
    return { range, daysFilled: fillDays([], range.from, range.to), byCountry: rows, reasons: [], totals: sumRows([]), prevTotals: sumRows([]), delta, cut: 'country', cutRows: rows, params: new URLSearchParams('range=7d') };
  };
  const camps = [{ id: 'camp-0001', name: 'Autumn push', status: 'active' }, { id: 'camp-0002', name: 'Winter push', status: 'paused' }];
  test('the value to look at is picked from a list, not typed', () => {
    const html = renderPartnerReports({ ...base(), pick: 'DE', campaigns: camps });
    assert.ok(html.includes('<select id="f-pick" name="pick">') && html.includes('<option value="DE" selected>'));
    assert.ok(!html.includes('name="q"'), 'no free-text box');
    assert.ok(html.includes('<td>DE</td>') && !html.includes('<td>US</td>'), 'only the picked row is shown');
    const all = renderPartnerReports({ ...base(), campaigns: camps });
    assert.ok(all.includes('<td>DE</td>') && all.includes('<td>US</td>'));
  });
  test('the old typed address still works, and junk picks show everything', () => {
    assert.ok(!renderPartnerReports({ ...base(), filter: 'de', campaigns: camps }).includes('<td>US</td>'));
    assert.ok(renderPartnerReports({ ...base(), pick: 'nope', campaigns: camps }).includes('<td>US</td>'));
  });
  test('the campaign picker lists the partner campaigns and the choice follows every link', () => {
    const html = renderPartnerReports({ ...base(), campaigns: camps, campaignId: 'camp-0001' });
    assert.ok(html.includes('<select id="f-campaign" name="campaign">') && html.includes('<option value="camp-0001" selected>Autumn push</option>') && html.includes('Winter push (paused)'));
    assert.ok(html.includes('Showing only <strong>Autumn push</strong>'));
    assert.ok(html.includes('campaign=camp-0001'), 'period, tabs and exports keep the campaign');
    assert.ok((html.match(/reports\.csv\?[^"]*campaign=camp-0001/g) || []).length >= 3);
  });
});

describe('pages through the real Worker', () => {
  const get = async (t, p) => (await t.send('GET', p, { cookie: t.cookie })).text();
  test('Campaigns, Links, Claims and Reports start with a clear next step and real empty states', async () => {
    const t = await setup();
    const campaigns = await get(t, '/partner-ads/campaigns');
    assert.ok(campaigns.includes('Next step') && campaigns.includes('No campaigns yet') && campaigns.includes('Start your first campaign') && campaigns.includes('What a campaign is'), 'the new strip sits beside the existing page guide');
    const links = await get(t, '/partner-ads/links');
    assert.ok(links.includes('Next step') && links.includes('No links yet') && links.includes('Share these to earn'));
    const claims = await get(t, '/partner-ads/claims');
    assert.ok(claims.includes('Nothing to claim right now') && claims.includes('No claims yet') && claims.includes('id="your-claims"') && claims.includes('Traffic claims'));
    const reports = await get(t, '/partner-ads/reports');
    assert.ok(reports.includes('Next step') && reports.includes('Start your first campaign') && reports.includes('Reading your report'));
    assert.equal((reports.match(/<h1[ >]/g) || []).length, 1, 'still one heading');
  });
  test('the Reports campaign picker lists my campaigns, and a made-up campaign id is ignored', async () => {
    const t = await setup();
    const id = await t.campaign();
    const page = await get(t, '/partner-ads/reports');
    assert.ok(page.includes('name="campaign"') && page.includes('Autumn push'));
    assert.ok((await get(t, `/partner-ads/reports?campaign=${id}`)).includes('Showing only <strong>Autumn push</strong>'));
    assert.ok(!(await get(t, '/partner-ads/reports?campaign=00000000-not-mine')).includes('Showing only'));
    const csv = await t.send('GET', `/partner-ads/reports.csv?by=day&campaign=${id}`, { cookie: t.cookie });
    assert.equal(csv.status, 200);
  });
});
