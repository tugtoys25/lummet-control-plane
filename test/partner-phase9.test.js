// Partner Ads, restructuring phase 4: every signed-in partner page guides the partner, carries the help footer and has one heading.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';

const PAGES = ['/partner-ads', '/partner-ads/notifications', '/partner-ads/campaigns', '/partner-ads/campaigns/new', '/partner-ads/links', '/partner-ads/reports', '/partner-ads/claims', '/partner-ads/earnings', '/partner-ads/terms',
  '/partner-ads/payments', '/partner-ads/payments?tab=request', '/partner-ads/payments?tab=methods', '/partner-ads/payments?tab=history', '/partner-ads/security', '/partner-ads/statements',
  '/partner-ads/account', '/partner-ads/account?tab=channels', '/partner-ads/account?tab=security', '/partner-ads/account?tab=application', '/partner-ads/help'];
const GUIDANCE = /class="guide"|<\/h1>\s*<p class="muted"|class="hero"/;

describe('partner pages are consistent', () => {
  test('each page has one heading, a line of guidance, the help footer and the shared accessibility styles', async () => {
    const t = await setup();
    for (const p of PAGES) {
      const res = await t.send('GET', p, { cookie: t.cookie });
      assert.equal(res.status, 200, p); const html = await res.text();
      assert.equal((html.match(/<h1[ >]/g) || []).length, 1, `${p}: one h1`);
      assert.ok(GUIDANCE.test(html), `${p}: says what the page is for`);
      assert.ok(html.includes('help-foot'), `${p}: help footer`);
      assert.ok(html.includes(':focus-visible'), `${p}: visible keyboard focus`);
    }
  });
  test('Security and Statements explain themselves, and an empty month points to the next step', async () => {
    const t = await setup();
    const sec = await (await t.send('GET', '/partner-ads/security', { cookie: t.cookie })).text();
    assert.ok(sec.includes('Two-factor protects the money side'));
    const st = await (await t.send('GET', '/partner-ads/statements', { cookie: t.cookie })).text();
    assert.ok(st.includes('A monthly summary') && st.includes('request a payout'));
  });
  test('signed-out visitors never see partner pages', async () => {
    const t = await setup();
    for (const p of PAGES) assert.equal((await t.send('GET', p)).status, 302, p);
  });
});
