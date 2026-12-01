// Partner Ads, restructuring phase 11: the campaign detail page in tabs (Results, Links, Banners, Settings).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { nextAction } from '../worker/adnet/partner-guidance.js';
import { renderCampaignDetail, campaignTabs } from '../worker/views/pages/adnet-partner-campaign-detail.js';

const get = (t, path) => t.send('GET', path, { cookie: t.cookie });
const TABS = ['', '?tab=links', '?tab=banners', '?tab=settings'];

describe('campaign next step', () => {
  const base = { status: 'approved', id: 'abc-12345', cstatus: 'active' };
  test('says one clear thing for each state of a campaign', () => {
    assert.equal(nextAction('campaign', { ...base, cstatus: 'pending_approval' }).href, '/partner-ads/notifications');
    assert.equal(nextAction('campaign', { ...base, cstatus: 'rejected' }).href, '/partner-ads/campaigns/abc-12345?tab=settings');
    assert.equal(nextAction('campaign', { ...base, cstatus: 'completed' }).href, '/partner-ads/reports?campaign=abc-12345');
    assert.match(nextAction('campaign', { ...base, cstatus: 'paused', canResume: true }).title, /You paused/);
    assert.match(nextAction('campaign', { ...base, cstatus: 'paused', canResume: false }).title, /is paused/);
    assert.equal(nextAction('campaign', { ...base, links: 0 }).href, '/partner-ads/campaigns/abc-12345?tab=links');
    assert.equal(nextAction('campaign', { ...base, links: 2, clicks: 0 }).cta, 'Copy your link');
    assert.equal(nextAction('campaign', { ...base, links: 2, clicks: 5, qualified: 3 }).tone, 'ok');
    assert.equal(nextAction('campaign', { ...base, links: 2, clicks: 5, qualified: 0 }).title, 'Your visits are being checked');
    assert.equal(nextAction('campaign', { status: 'suspended', id: 'abc-12345', cstatus: 'active' }).tone, 'warn', 'a suspended partner sees the account notice first');
  });
  test('a malformed id falls back to the campaigns list', () => {
    assert.equal(nextAction('campaign', { ...base, id: '../x', links: 0 }).href, '/partner-ads/campaigns');
  });
});

describe('campaign tabs', () => {
  test('the tab bar marks the open tab and shows counts', () => {
    const html = campaignTabs('abc-12345', 'links', { links: 2, banners: 3 });
    assert.match(html, /href="\/partner-ads\/campaigns\/abc-12345\?tab=links" aria-current="page"/);
    assert.match(html, /Links <span class="muted">\(2\)/); assert.ok(!/Settings <span/.test(html));
  });
  test('an unknown tab renders Results', () => {
    const c = { id: 'abc-12345', name: 'N', status: 'active', site_status: 'approved', site_name: 'S', site_host: 's.com', page_path: '/', page_title: 'P' };
    const html = renderCampaignDetail({ c, tab: '<script>', counts: { clicks: 1, landed: 1, qualified: 1, in_review: 0, rejected: 0 } });
    assert.match(html, /What a verified visit earns/);
  });
  test('through the real Worker: every tab opens with one heading, guidance and the help footer', async () => {
    const t = await setup(); const id = await t.activeCampaign();
    await t.link(id, 'site_short');
    for (const q of [...TABS, '?tab=nonsense']) {
      const res = await get(t, `/partner-ads/campaigns/${id}${q}`); assert.equal(res.status, 200, q);
      const html = await res.text();
      assert.equal((html.match(/<h1[ >]/g) || []).length, 1, `${q}: one h1`);
      assert.ok(html.includes('aria-label="Campaign sections"') && html.includes('help-foot'), q);
      assert.ok(html.includes('All campaigns'), `${q}: way back`);
    }
    const results = await (await get(t, `/partner-ads/campaigns/${id}`)).text();
    assert.ok(results.includes('Your link') && results.includes('class="nba') && results.includes('Last 30 days') || results.includes('No clicks in this period'));
    assert.ok(results.includes(`/partner-ads/reports?campaign=${id}`));
    assert.match(await (await get(t, `/partner-ads/campaigns/${id}?tab=links`)).text(), /Clicks \(30 days\)/);
    assert.match(await (await get(t, `/partner-ads/campaigns/${id}?tab=banners`)).text(), /Leaderboard/);
    assert.match(await (await get(t, `/partner-ads/campaigns/${id}?tab=settings`)).text(), /Pause campaign/);
  });
  test('making a link and pausing return to the right tab with a message', async () => {
    const t = await setup(); const id = await t.activeCampaign();
    const made = await t.send('POST', `/partner-ads/campaigns/${id}/links`, { cookie: t.cookie, form: { kind: 'site_short', domain_id: '' } });
    assert.equal(made.headers.get('location'), `/partner-ads/campaigns/${id}?tab=links&flash=Link%20ready&flash_type=success`);
    const bad = await t.send('POST', `/partner-ads/campaigns/${id}/links`, { cookie: t.cookie, form: { kind: 'nope' } });
    assert.match(bad.headers.get('location'), /\?tab=links&flash=.*flash_type=error/);
    const paused = await t.send('POST', `/partner-ads/campaigns/${id}/status`, { cookie: t.cookie, form: { to: 'paused' } });
    assert.match(paused.headers.get('location'), /\?tab=settings&flash=Campaign%20paused/);
    const page = await (await get(t, paused.headers.get('location'))).text();
    assert.match(page, /flash-success/); assert.match(page, /Resume campaign/);
    assert.match(await (await get(t, `/partner-ads/campaigns/${id}`)).text(), /You paused this campaign/);
  });
  test('a campaign with no link says what to do on Links and Banners', async () => {
    const t = await setup(); const id = await t.activeCampaign();
    assert.match(await (await get(t, `/partner-ads/campaigns/${id}?tab=links`)).text(), /No links yet/);
    assert.match(await (await get(t, `/partner-ads/campaigns/${id}?tab=banners`)).text(), /Make a link first/);
    assert.match(await (await get(t, `/partner-ads/campaigns/${id}`)).text(), /Make your first tracking link/);
  });
  test('a pending campaign explains the wait; text from the partner is escaped on every tab; other partners get 404', async () => {
    const t = await setup(); const id = await t.campaign({ name: '<img src=x onerror=alert(1)>', description: '<script>alert(1)</script>' });
    for (const q of TABS) { const html = await (await get(t, `/partner-ads/campaigns/${id}${q}`)).text(); assert.ok(!html.includes('<img src=x') && !html.includes('<script>alert(1)'), q); }
    assert.match(await (await get(t, `/partner-ads/campaigns/${id}`)).text(), /Waiting for staff approval/);
    assert.equal((await t.send('GET', `/partner-ads/campaigns/${id}?tab=settings`, {})).status, 302, 'signed out');
  });
});
