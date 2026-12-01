// Partner Ads, restructuring phase 3: Account sub-tabs and guidance on the remaining pages.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { accountTabs, accountTab, ACCOUNT_TABS } from '../worker/views/pages/adnet-partner-account.js';

describe('account tabs', () => {
  test('the bar marks only the current tab and junk falls back to Profile', () => {
    const html = accountTabs('channels');
    assert.equal((html.match(/aria-current="page"/g) || []).length, 1);
    assert.match(html, /aria-current="page">Channels</);
    for (const [, label] of ACCOUNT_TABS) assert.ok(html.includes(label.replace('&', '&amp;')), label);
    assert.equal(accountTab('bogus'), 'profile'); assert.equal(accountTab(undefined), 'profile');
  });
  test('each tab has its own content, and saving channels keeps the profile', async () => {
    const t = await setup();
    const get = async (p) => (await t.send('GET', p, { cookie: t.cookie })).text();
    const profile = await get('/partner-ads/account');
    assert.ok(profile.includes('Account sections') && profile.includes('name="display_name"') && !profile.includes('Change password</h2>'));
    const channels = await get('/partner-ads/account?tab=channels');
    assert.ok(channels.includes('Where you promote') && channels.includes('name="channel_url_0"') && channels.includes('name="display_name" value="Ada"'));
    const security = await get('/partner-ads/account?tab=security');
    assert.ok(security.includes('Change password') && security.includes('Manage two-factor') && !security.includes('name="display_name" '));
    const app = await get('/partner-ads/account?tab=application');
    assert.ok(app.includes('ada@example.com') && app.includes('partner terms'));
    assert.ok((await get('/partner-ads/account?tab=bogus')).includes('name="display_name"'), 'junk shows Profile');
    const res = await t.send('POST', '/partner-ads/account', { cookie: t.cookie, form: { tab: 'channels', display_name: 'Ada', business_name: '', phone: '201 555 0188', contact_channel: 'email', contact_value: 'ada@example.com', traffic_sources: '', channel_kind_0: 'website', channel_url_0: 'https://ada.example.com', channel_size_0: '900' } });
    assert.equal(res.status, 302); assert.match(res.headers.get('location'), /tab=channels.*Channels%20saved/);
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_channels WHERE partner_id = ?').bind(t.partner.id).first()).n, 1);
    const bad = await t.send('POST', '/partner-ads/account', { cookie: t.cookie, form: { tab: 'channels', display_name: 'Ada', phone: '201 555 0188', contact_channel: 'email', contact_value: 'ada@example.com', channel_kind_0: 'website', channel_url_0: 'http://nope.example.com' } });
    assert.equal(bad.status, 422); const html = await bad.text();
    assert.ok(html.includes('Where you promote') && /https address/.test(html), 'the error shows on the Channels tab');
  });
  test('Earnings and Terms now explain themselves', async () => {
    const t = await setup();
    const get = async (p) => (await t.send('GET', p, { cookie: t.cookie })).text();
    assert.ok((await get('/partner-ads/earnings')).includes('request a payout'));
    assert.ok((await get('/partner-ads/terms')).includes('The rules for earning'));
  });
});
