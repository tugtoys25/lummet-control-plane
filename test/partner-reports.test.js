// Partner Ads reports, phase 1: date ranges, KPI cards and charts, and the partner's own CSV/Excel export.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { resolveRange, presetWindow, fillDays, sumRows, delta, PRESETS } from '../worker/adnet/date-range.js';
import { niceScale, trendChart, outcomeChart, kpiCards } from '../worker/views/pages/adnet-partner-charts.js';
import { setup } from './support/ads-chain.js';

const NOW = Date.parse('2026-11-30T12:00:00Z');
const p = (o) => new URLSearchParams(o);
const span = (r) => [r.from, r.to];

describe('date ranges', () => {
  test('every preset resolves to the right UTC days', () => {
    assert.deepEqual(span(presetWindow('today', NOW)), ['2026-11-30', '2026-11-30']);
    assert.deepEqual(span(presetWindow('yesterday', NOW)), ['2026-11-29', '2026-11-29']);
    assert.deepEqual(span(presetWindow('7d', NOW)), ['2026-11-24', '2026-11-30']);
    assert.deepEqual(span(presetWindow('30d', NOW)), ['2026-11-01', '2026-11-30']);
    assert.deepEqual(span(presetWindow('90d', NOW)), ['2026-09-02', '2026-11-30']);
    assert.deepEqual(span(presetWindow('this_month', NOW)), ['2026-11-01', '2026-11-30']);
    assert.deepEqual(span(presetWindow('last_month', NOW)), ['2026-10-01', '2026-10-31']);
    assert.deepEqual(span(presetWindow('this_year', NOW)), ['2026-01-01', '2026-11-30']);
    assert.equal(presetWindow('nope', NOW), null);
    assert.equal(PRESETS.length, 8);
  });
  test('month edges: leap February and the turn of the year', () => {
    assert.deepEqual(span(presetWindow('last_month', Date.parse('2024-03-10T08:00:00Z'))), ['2024-02-01', '2024-02-29']);
    assert.deepEqual(span(presetWindow('last_month', Date.parse('2027-01-15T08:00:00Z'))), ['2026-12-01', '2026-12-31']);
    assert.deepEqual(span(presetWindow('yesterday', Date.parse('2027-01-01T00:00:01Z'))), ['2026-12-31', '2026-12-31']);
  });
  test('the query window is half-open: since is the first second, until is the start of the next day', () => {
    const r = resolveRange(p({ range: 'yesterday' }), NOW);
    assert.equal(r.since, '2026-11-29 00:00:00'); assert.equal(r.until, '2026-11-30 00:00:00'); assert.equal(r.days, 1);
  });
  test('the previous period is the same length directly before', () => {
    const r = resolveRange(p({ range: '7d' }), NOW);
    assert.deepEqual([r.prev.from, r.prev.to, r.prev.days], ['2026-11-17', '2026-11-23', 7]);
    assert.equal(r.prev.until, r.since, 'the two windows touch without overlapping');
  });
  test('custom ranges: valid, clamped to today, and rejected with a message', () => {
    assert.deepEqual(span(resolveRange(p({ range: 'custom', from: '2026-10-05', to: '2026-10-09' }), NOW)), ['2026-10-05', '2026-10-09']);
    assert.equal(resolveRange(p({ range: 'custom', from: '2026-11-20', to: '2027-02-01' }), NOW).to, '2026-11-30');
    for (const bad of [{ from: '2026-10-09', to: '2026-10-05' }, { from: '2026-13-01', to: '2026-12-01' }, { from: '2026-02-30', to: '2026-03-02' }, { from: 'x', to: 'y' }, { from: '2026-12-05', to: '2026-12-09' }, { from: '2025-01-01', to: '2026-11-30' }, { from: '', to: '' }]) {
      const r = resolveRange(p({ range: 'custom', ...bad }), NOW);
      assert.ok(r.error, JSON.stringify(bad)); assert.equal(r.id, '30d', 'a bad range falls back to the default');
    }
  });
  test('old ?days= links still work and junk never throws', () => {
    assert.equal(resolveRange(p({ days: '7' }), NOW).id, '7d');
    assert.equal(resolveRange(p({ days: '1' }), NOW).id, 'today');
    for (const junk of [{ range: '<script>' }, { range: 'custom' }, { days: '-5' }, { range: '7d; DROP' }]) assert.doesNotThrow(() => resolveRange(p(junk), NOW));
    assert.equal(resolveRange(p({}), NOW).error, null);
  });
  test('quiet days are filled with zeros, oldest first, and totals and changes add up', () => {
    const rows = fillDays([{ k: '2026-11-02', clicks: 3, landed: 2, qualified: 2, in_review: 0, rejected: 1, abandoned: 0 }], '2026-11-01', '2026-11-03');
    assert.deepEqual(rows.map((r) => [r.k, r.clicks]), [['2026-11-01', 0], ['2026-11-02', 3], ['2026-11-03', 0]]);
    assert.deepEqual(sumRows(rows), { clicks: 3, landed: 2, qualified: 2, in_review: 0, rejected: 1, abandoned: 0 });
    assert.deepEqual(delta(15, 10), { pct: 50, diff: 5 }); assert.equal(delta(5, 0), null);
  });
});

describe('charts', () => {
  test('axis scales are round numbers', () => {
    assert.equal(niceScale(0).top, 1); assert.equal(niceScale(7).top, 10); assert.equal(niceScale(130).top, 200); assert.deepEqual(niceScale(40).ticks, [0, 12.5, 25, 37.5, 50]);
  });
  test('an empty period shows a friendly empty state, not a blank chart', () => {
    assert.match(trendChart([]), /class="empty"/); assert.equal(outcomeChart([]), '');
  });
  test('the charts are accessible SVG with a title on every day and no scripts', () => {
    const days = fillDays([{ k: '2026-11-02', clicks: 9, landed: 8, qualified: 6, in_review: 1, rejected: 2, abandoned: 0 }], '2026-11-01', '2026-11-04');
    for (const svg of [trendChart(days), outcomeChart(days)]) {
      assert.match(svg, /<svg[^>]*role="img"[^>]*aria-label="/); assert.doesNotMatch(svg, /<script|onclick|javascript:/i);
      assert.match(svg, /<title>2026-11-02: 9 clicks, 6 verified<\/title>|<title>2026-11-02: 6 verified, 1 under review, 2 not counted<\/title>/);
    }
  });
  test('cards colour a rise in rejected visits as bad and a rise in clicks as good', () => {
    const html = kpiCards([{ label: 'Clicks', value: 20, delta: delta(20, 10) }, { label: 'Not counted', value: 5, delta: delta(5, 1), goodWhenUp: false }, { label: 'Rate', text: '50%', delta: false }]);
    assert.match(html, /k-good">▲ \+10 \(\+100%\)/); assert.match(html, /k-bad">▲ \+4 \(\+400%\)/); assert.equal((html.match(/k-delta/g) || []).length, 2);
  });
  test('data is escaped', () => assert.doesNotMatch(kpiCards([{ label: '<img src=x onerror=1>', value: 1, delta: null }]), /<img/));
});

describe('partner reports page and export', () => {
  async function ready() {
    const t = await setup();
    const id = await t.activeCampaign(); await t.link(id, 'site_short');
    const day = (back) => new Date(Date.now() - back * 86400000).toISOString().slice(0, 10);
    const rows = []; // [daysAgo, status, reason, country]
    for (const r of [[0, 'qualified', null, 'DE'], [0, 'qualified', null, 'DE'], [0, 'in_review', null, 'DE'], [1, 'rejected', 'automation', 'FR'], [1, 'qualified', null, 'FR'], [40, 'qualified', null, 'US']]) rows.push(r);
    for (const [back, status, reason, country] of rows) {
      const click = await t.click((await t.ads.prepare('SELECT code FROM adnet_links WHERE campaign_id = ?').bind(id).first()).code, { country, ua: `Mozilla/5.0 (iPhone) n${Math.random()}` });
      assert.ok(click, JSON.stringify(click));
    }
    const ids = (await t.ads.prepare('SELECT id FROM adnet_visits ORDER BY rowid').all()).results.map((v) => v.id);
    assert.equal(ids.length, rows.length, 'every test click became a visit');
    for (let i = 0; i < rows.length; i++) { const [back, status, reason, country] = rows[i]; await t.ads.prepare(`UPDATE adnet_visits SET status = ?, reason = ?, country = ?, clicked_at = ? WHERE id = ?`).bind(status, reason, country, `${day(back)} 10:00:00`, ids[i]).run(); }
    return { t, id, day, ids };
  }
  const get = (t, path, extra = {}) => t.send('GET', path, { cookie: t.cookie, ...extra });

  test('today, yesterday and a custom range each count only their own days', async () => {
    const { t, day } = await ready();
    const num = (html, label) => Number(new RegExp(`${label}</div><div class="k-value">(\\d+)`).exec(html)?.[1]);
    const today = await (await get(t, '/partner-ads/reports?range=today')).text();
    assert.deepEqual([num(today, 'Clicks'), num(today, 'Verified visits'), num(today, 'Under review'), num(today, 'Not counted')], [3, 2, 1, 0]);
    const yday = await (await get(t, '/partner-ads/reports?range=yesterday')).text();
    assert.deepEqual([num(yday, 'Clicks'), num(yday, 'Verified visits'), num(yday, 'Not counted')], [2, 1, 1]);
    assert.match(yday, /Not a genuine visit/);
    const custom = await (await get(t, `/partner-ads/reports?range=custom&from=${day(45)}&to=${day(35)}`)).text();
    assert.deepEqual([num(custom, 'Clicks'), num(custom, 'Verified visits')], [1, 1]);
    assert.match(custom, /<svg/); assert.match(today, /aria-current="true">Today/);
    const week = await (await get(t, '/partner-ads/reports?days=7')).text();
    assert.equal(num(week, 'Clicks'), 5, 'the 40-day-old visit is outside the week');
    const year = await (await get(t, '/partner-ads/reports?range=this_year')).text(); assert.ok(num(year, 'Clicks') >= 5);
  });
  test('the comparison counts the previous period of the same length', async () => {
    const { t } = await ready();
    const html = await (await get(t, '/partner-ads/reports?range=today')).text();
    assert.match(html, /vs previous period/); // yesterday had 2 clicks, today 3
    assert.match(html, /k-good">▲ \+1 \(\+50%\)/);
  });
  test('a bad range shows a message and the default period, not an error page', async () => {
    const { t } = await ready();
    const res = await get(t, '/partner-ads/reports?range=custom&from=2026-02-30&to=nope');
    assert.equal(res.status, 200); const html = await res.text(); assert.match(html, /Enter both dates|cannot be before|not available/); assert.match(html, /aria-current="true">Last 30 days/);
  });
  test('CSV export: by day fills quiet days, uses safe wording, is a download', async () => {
    const { t, day } = await ready();
    const res = await get(t, '/partner-ads/reports.csv?range=7d&by=day');
    assert.equal(res.status, 200); assert.match(res.headers.get('content-type'), /text\/csv/); assert.match(res.headers.get('content-disposition'), /attachment; filename="partner-report-day-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.csv"/);
    const lines = (await res.text()).trim().split('\r\n');
    assert.equal(lines[0], '"Date (UTC)","Clicks","Reached page","Verified","Under review","Not counted"'); assert.equal(lines.length, 1 + 7, 'one row per day, quiet days included');
    assert.ok(lines.includes(`"${day(0)}","3","0","2","1","0"`), lines.join('\n'));
    assert.ok(lines.includes(`"${day(2)}","0","0","0","0","0"`), 'a quiet day is a row of zeros');
    const reasons = await (await get(t, '/partner-ads/reports.csv?range=7d&by=reason')).text();
    assert.match(reasons, /"Not a genuine visit","1"/); for (const secret of ['automation', 'blocked_network', 'bot_score']) assert.ok(!reasons.includes(secret), secret);
    const countries = await (await get(t, '/partner-ads/reports.csv?range=this_year&by=country')).text(); assert.match(countries, /"DE","3"/);
  });
  test('Excel export has the same rows, and an unknown grouping is not an error', async () => {
    const { t } = await ready();
    const x = await get(t, '/partner-ads/reports.csv?range=7d&by=country&format=xlsx');
    assert.match(x.headers.get('content-type'), /spreadsheetml/); assert.match(x.headers.get('content-disposition'), /\.xlsx"/); assert.equal(new Uint8Array(await x.arrayBuffer())[0], 0x50, 'a zip (xlsx) file');
    const odd = await get(t, '/partner-ads/reports.csv?range=7d&by=password'); assert.equal(odd.status, 200); assert.match(await odd.text(), /Date \(UTC\)/);
  });
  test('exports and pages need a signed-in partner, and show only that partner\'s visits', async () => {
    const { t, ids } = await ready();
    assert.equal((await t.send('GET', '/partner-ads/reports.csv?by=day')).status, 302, 'signed-out partners are sent to sign in');
    await t.send('POST', '/partner-ads/register', { form: { email: 'bo@example.com', password: 'a-long-passphrase', display_name: 'Bo', country: 'US', phone: '201 555 0124', contact_channel: 'whatsapp', contact_value: '+1 201 555 0124', terms: 'on', strategy: 'Newsletter and social posts every week', accurate: 'on', channel_kind_0: 'website', channel_url_0: 'https://bo.example.com' } });
    const bo = await t.ads.prepare(`SELECT id FROM adnet_partners WHERE email = 'bo@example.com'`).first();
    assert.ok(bo, 'second partner registered');
    await t.ads.prepare(`UPDATE adnet_visits SET partner_id = ? WHERE id = ?`).bind(bo.id, ids[0]).run();
    const today = new Date().toISOString().slice(0, 10);
    const mine = await (await get(t, '/partner-ads/reports.csv?range=today&by=day')).text();
    assert.equal(mine.trim().split('\r\n')[1], `"${today}","2","0","1","1","0"`, 'the moved visit is gone from the first partner\'s export');
    const other = (await t.send('POST', '/partner-ads/login', { form: { email: 'bo@example.com', password: 'a-long-passphrase' } })).headers.get('set-cookie')?.split(';')[0];
    assert.ok(other, 'the second partner can sign in');
    const theirs = await (await t.send('GET', '/partner-ads/reports.csv?range=today&by=day', { cookie: other })).text();
    assert.equal(theirs.trim().split('\r\n')[1], `"${today}","1","0","1","0","0"`);
  });
});
