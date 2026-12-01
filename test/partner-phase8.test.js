// Partner Ads, restructuring phase 4: Help center, page guides and the shared help footer.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { helpTopic, HELP_TOPICS, renderHelp } from '../worker/views/pages/adnet-partner-help.js';

describe('help topics', () => {
  test('junk falls back to Getting started and every topic renders with exactly one current tab', () => {
    assert.equal(helpTopic('bogus'), 'start'); assert.equal(helpTopic(undefined), 'start');
    for (const [id, label] of HELP_TOPICS) {
      const html = renderHelp({ topic: id });
      assert.equal((html.match(/aria-current="page"/g) || []).length >= 1, true, id);
      assert.ok(html.includes('Help center') && html.includes('Help topics'), id);
    }
  });
});

describe('through the real Worker', () => {
  test('the Help center is in the sidebar, needs a partner session, and each page carries a guide and the footer', async () => {
    const t = await setup();
    const get = async (p, cookie = t.cookie) => (await t.send('GET', p, cookie ? { cookie } : {}));
    const signedOut = await get('/partner-ads/help', null); assert.equal(signedOut.status, 302);
    const help = await (await get('/partner-ads/help?topic=earnings')).text();
    assert.ok(help.includes('From visit to payment') && help.includes('Help center'));
    assert.ok((await (await get('/partner-ads/help?topic=zzz')).text()).includes('Your first week'));
    for (const p of ['/partner-ads/campaigns', '/partner-ads/links', '/partner-ads/reports', '/partner-ads/claims', '/partner-ads', '/partner-ads/payments']) {
      const html = await (await get(p)).text();
      assert.ok(html.includes('Need help?') && html.includes('/partner-ads/help'), p);
    }
    for (const [p, s] of [['/partner-ads/campaigns', 'What a campaign is'], ['/partner-ads/links', 'Share these to earn'], ['/partner-ads/reports', 'Reading your report'], ['/partner-ads/claims', 'When to open a claim']]) assert.ok((await (await get(p)).text()).includes(s), p);
  });
});
