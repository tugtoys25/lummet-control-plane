// Partner Ads, restructuring phase 12: Earnings gets a campaign picker, a next-step strip and the live hold time and minimum payout.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { nextAction, holdText } from '../worker/adnet/partner-guidance.js';

const get = (t, path) => t.send('GET', path, { cookie: t.cookie });
const base = { status: 'approved', total: 1, active: 1 };

describe('earnings guidance', () => {
  test('hold time reads naturally', () => {
    assert.equal(holdText(0), 'no hold'); assert.equal(holdText(1), '1 hour'); assert.equal(holdText(6), '6 hours'); assert.equal(holdText(72), '3 days'); assert.equal(holdText('x'), 'no hold');
  });
  test('says one clear thing for each state of the money', () => {
    const e = (c) => nextAction('earnings', { ...base, minMicro: 10000000, holdHours: 72, ...c });
    assert.equal(e({ available: 12000000 }).href, '/partner-ads/payments?tab=request');
    assert.equal(e({ available: 12000000 }).tone, 'ok');
    assert.match(e({ available: 4000000 }).title, /\$4\.00 available, \$10\.00 needed/);
    assert.match(e({ pending: 3000000 }).note, /held for 3 days/);
    assert.equal(e({ scoped: true, id: 'abc-12345', earned: 0 }).href, '/partner-ads/reports?campaign=abc-12345');
    assert.equal(e({ scoped: true, id: '../x', earned: 0 }).href, '/partner-ads/reports');
    assert.equal(e({}).href, '/partner-ads/links');
    assert.equal(nextAction('earnings', { status: 'approved', total: 0 }).href, '/partner-ads/campaigns/new');
    assert.equal(nextAction('earnings', { status: 'pending' }).title, 'Your application is being reviewed');
  });
  test('with no minimum set, any available money can be requested', () => {
    assert.equal(nextAction('earnings', { ...base, available: 1, minMicro: 0 }).cta, 'Request a payout');
  });
});

describe('earnings page', () => {
  test('shows the strip, the live facts and a campaign picker', async () => {
    const t = await setup(); const id = await t.activeCampaign();
    const html = await (await get(t, '/partner-ads/earnings')).text();
    assert.ok(html.includes('class="nba') && html.includes('How earnings work for you') && html.includes('id="e-campaign"'));
    assert.ok(html.includes(`<option value="${id}">`) && html.includes('Paid out in period'));
    assert.ok(html.includes('request a payout'), 'the older guidance stays');
    assert.equal((html.match(/<h1[ >]/g) || []).length, 1);
  });
  test('picking one of your campaigns scopes the page, the links and the downloads; anything else means all', async () => {
    const t = await setup(); const id = await t.activeCampaign();
    const html = await (await get(t, `/partner-ads/earnings?range=30d&campaign=${id}`)).text();
    assert.ok(html.includes(`<option value="${id}" selected>`) && html.includes('Show all campaigns') && html.includes('Earning visits'));
    assert.ok(!html.includes('Paid out in period'));
    assert.ok(html.includes(`earnings.csv?range=30d&amp;kind=earnings&amp;campaign=${id}`), 'exports keep the campaign');
    assert.ok(html.includes(`range=7d&amp;campaign=${id}`), 'period chips keep the campaign');
    for (const junk of ['nope', '../../x', '0'.repeat(12)]) {
      const other = await (await get(t, `/partner-ads/earnings?campaign=${junk}`)).text();
      assert.ok(!other.includes('Show all campaigns'), junk);
    }
    for (const kind of ['earnings', 'ledger']) {
      const csv = await get(t, `/partner-ads/earnings.csv?range=30d&kind=${kind}&campaign=${id}`);
      assert.equal(csv.status, 200); assert.match(await csv.text(), /Amount \(USD\)/);
    }
  });
  test("another partner's campaign id is not accepted", async () => {
    const t = await setup(); await t.activeCampaign();
    const html = await (await get(t, `/partner-ads/earnings?campaign=${'a'.repeat(36)}`)).text();
    assert.ok(!html.includes('Show all campaigns'));
  });
  test('text from the partner is escaped in the picker', async () => {
    const t = await setup(); await t.activeCampaign({ name: '<img src=x onerror=alert(1)>' });
    assert.ok(!(await (await get(t, '/partner-ads/earnings')).text()).includes('<img src=x'));
  });
});
