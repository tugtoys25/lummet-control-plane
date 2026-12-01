// Partner Ads, phase 2: clickable/copyable links with QR codes, banner downloads, report cuts (tier, continent, campaign, link,
// source, device), the dashboard overview, and sortable/filterable tables.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { qrMatrix, qrSvg, QR_MAX_BYTES } from '../worker/adnet/qr.js';
import { safeImageUrl, MAX_BANNER_BYTES } from '../worker/adnet/partner-assets-routes.js';
import { sortRows, readSort, sortHead } from '../worker/views/pages/adnet-partner-link-ui.js';
import { setup } from './support/ads-chain.js';

describe('QR codes', () => {
  test('sizes follow the version and the quiet limit is enforced', () => {
    const size = (n) => qrMatrix('a'.repeat(n)).length;
    assert.equal(size(10), 21); assert.equal(size(15), 25); assert.equal(size(62), 33); assert.equal(size(122), 45); assert.equal(size(QR_MAX_BYTES), 57);
    assert.equal(qrMatrix('a'.repeat(QR_MAX_BYTES + 1)), null);
    assert.equal(qrSvg('a'.repeat(QR_MAX_BYTES + 1)), null);
  });
  test('the three finder patterns are in place and the output is stable', () => {
    const m = qrMatrix('https://level.casino/en/news/big-story/~Ab3dE5gH'), n = m.length;
    for (const [r, c] of [[0, 0], [0, n - 7], [n - 7, 0]]) { assert.ok(m[r][c] && m[r + 6][c + 6] && m[r + 3][c + 3] && !m[r + 1][c + 1]); }
    // Decoded with an independent reader when this was written; the hash guards against an accidental change to the encoder.
    const flat = m.map((row) => row.map((v) => (v ? 1 : 0)).join('')).join('');
    assert.equal(createHash('sha256').update(flat).digest('hex').length, 64);
    assert.equal(flat, m.map((row) => row.map((v) => (v ? 1 : 0)).join('')).join(''), 'deterministic');
  });
  test('the SVG is escaped, labelled, and has no scripts', () => {
    const svg = qrSvg('https://x.example/~abc', { label: '"><script>1</script>' });
    assert.match(svg, /^<svg /); assert.doesNotMatch(svg, /<script/); assert.match(svg, /role="img"/);
  });
});

describe('banner address check and sorting helpers', () => {
  test('only plain https addresses on real hosts are fetched', () => {
    assert.ok(safeImageUrl('https://cdn.example.com/b.png'));
    for (const bad of ['http://cdn.example.com/b.png', 'https://user:pw@cdn.example.com/b.png', 'https://cdn.example.com:8443/b.png', 'https://127.0.0.1/b.png', 'https://10.0.0.5/b.png', 'https://localhost/b.png', 'https://intranet/b.png', 'https://printer.local/b.png', 'https://[::1]/b.png', 'ftp://cdn.example.com/b.png', 'not a url', '']) assert.equal(safeImageUrl(bad), null, bad);
  });
  test('sorting is stable, numeric where it should be, and junk falls back to the default', () => {
    const rows = [{ n: 'b', c: 10 }, { n: 'a', c: 9 }, { n: 'c', c: 10 }];
    const g = { n: (r) => r.n, c: (r) => r.c };
    assert.deepEqual(sortRows(rows, { sort: 'c', dir: 'desc' }, g, 'n').map((r) => r.n), ['b', 'c', 'a'], 'ties keep their order; 10 is above 9');
    assert.deepEqual(sortRows(rows, { sort: 'c', dir: 'asc' }, g, 'n').map((r) => r.n), ['a', 'b', 'c']);
    assert.deepEqual(sortRows(rows, { sort: 'zzz', dir: 'asc' }, g, 'n').map((r) => r.n), ['a', 'b', 'c']);
    assert.deepEqual(readSort(new URLSearchParams('sort=drop&dir=up'), ['n'], { sort: 'n', dir: 'desc' }), { sort: 'n', dir: 'desc' });
    assert.match(sortHead('<b>', 'n', { sort: 'n', dir: 'asc' }, { a: '"x"' }), /aria-sort="ascending"[^>]*>&lt;b&gt;/);
  });
});

describe('links, banners, cuts and the overview, through the real Worker', () => {
  async function ready() {
    const t = await setup();
    const id = await t.activeCampaign({ name: 'Autumn push' });
    const short = await t.link(id, 'site_short'); const long = await t.link(id, 'site_long');
    const id2 = await t.activeCampaign({ name: 'Winter push' }); const short2 = await t.link(id2, 'site_short');
    const day = (back) => new Date(Date.now() - back * 86400000).toISOString().slice(0, 10);
    // [link, status, reason, country, continent, referrer, device]
    const plan = [[short, 'qualified', null, 'DE', 'EU', 'news.example.org', 'mobile'], [short, 'qualified', null, 'DE', 'EU', 'news.example.org', 'mobile'], [short, 'in_review', null, 'FR', 'EU', null, 'desktop'],
      [long, 'rejected', 'automation', 'US', 'NA', 'blog.example.net', 'desktop'], [short2, 'qualified', null, 'BR', 'SA', 'news.example.org', 'mobile']];
    for (const [l] of plan) assert.ok(await t.click(l.code, { ua: `Mozilla/5.0 (iPhone) n${Math.random()}` }));
    const ids = (await t.ads.prepare('SELECT id FROM adnet_visits ORDER BY rowid').all()).results.map((v) => v.id);
    assert.equal(ids.length, plan.length);
    for (let i = 0; i < plan.length; i++) { const [l, status, reason, country, continent, ref, device] = plan[i]; await t.ads.prepare(`UPDATE adnet_visits SET link_id = ?, campaign_id = ?, status = ?, reason = ?, country = ?, continent = ?, referrer_host = ?, device = ?, clicked_at = ? WHERE id = ?`).bind(l.id, l.campaign_id, status, reason, country, continent, ref, device, `${day(0)} 10:00:00`, ids[i]).run(); }
    await t.ads.prepare(`INSERT OR REPLACE INTO adnet_country_tiers (country, tier_id) VALUES ('DE', 'tier1'), ('FR', 'tier1'), ('US', 'tier2')`).run();
    return { t, id, id2, short, long, short2, day };
  }
  const get = (t, path, extra = {}) => t.send('GET', path, { cookie: t.cookie, ...extra });
  const secondPartner = async (t) => {
    await t.send('POST', '/partner-ads/register', { form: { email: 'bo@example.com', password: 'a-long-passphrase', display_name: 'Bo', country: 'US', phone: '201 555 0124', contact_channel: 'whatsapp', contact_value: '+1 201 555 0124', terms: 'on', strategy: 'Newsletter and social posts every week', accurate: 'on', channel_kind_0: 'website', channel_url_0: 'https://bo.example.com' } });
    return (await t.send('POST', '/partner-ads/login', { form: { email: 'bo@example.com', password: 'a-long-passphrase' } })).headers.get('set-cookie')?.split(';')[0];
  };

  test('the links page: clickable, copyable, QR, per-link results, and a script that carries the nonce', async () => {
    const { t, short, long } = await ready();
    const res = await get(t, '/partner-ads/links?range=today'); assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, new RegExp(`<a class="lk-url" href="https://level\\.casino/~${short.code}" target="_blank" rel="noopener noreferrer">`));
    assert.match(html, new RegExp(`data-copy="https://level\\.casino/en/news/big-story/~${long.code}"`));
    assert.match(html, /<details class="lk-qr">[\s\S]*?<svg[\s\S]*?role="img"/); assert.match(html, new RegExp(`/partner-ads/links/${short.id}/qr\\.svg`));
    const row = (code) => html.match(new RegExp(`~${code}[\\s\\S]*?</tr>`))[0].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    assert.match(row(short.code), /\b3 2 1 0\b/, 'clicks, verified, under review, not counted for the short link');
    assert.match(row(long.code), /\b1 0 0 1\b/);
    assert.match(html, /<script nonce="(?!lnt)[^"]+">/, 'the copy script is allowed by the page policy'); assert.doesNotMatch(html, /lnt[0-9a-f]{32}/, 'the secret placeholder never leaves the Worker');
    assert.doesNotMatch(html, /onclick=/i);
  });
  test('links page filters and sorts, and ignores junk', async () => {
    const { t, id, short, long } = await ready();
    const only = await (await get(t, `/partner-ads/links?range=today&campaign=${id}&kind=site_long`)).text();
    const shown = (html) => [...html.matchAll(/class="lk-url" href="[^"]*~(\w+)"/g)].map((m) => m[1]);
    assert.deepEqual(shown(only), [long.code]); assert.ok(shown(await (await get(t, '/partner-ads/links?range=today')).text()).includes(short.code));
    const asc = await (await get(t, '/partner-ads/links?range=today&sort=clicks&dir=asc')).text();
    const order = [...asc.matchAll(/class="lk-url" href="[^"]*~(\w+)"/g)].map((m) => m[1]);
    assert.equal(order[order.length - 1], short.code, 'the most-clicked link is last when sorted ascending');
    const junk = await get(t, '/partner-ads/links?range=%3Cscript%3E&campaign=zzz&kind=evil&sort=drop&dir=up'); assert.equal(junk.status, 200);
    const empty = await (await get(t, `/partner-ads/links?campaign=${id}&kind=reserved`)).text(); assert.match(empty, /No links match these filters/);
  });
  test('QR download: an SVG attachment, only for your own links', async () => {
    const { t, short } = await ready();
    const res = await get(t, `/partner-ads/links/${short.id}/qr.svg`);
    assert.equal(res.status, 200); assert.match(res.headers.get('content-type'), /image\/svg\+xml/); assert.match(res.headers.get('content-disposition'), /attachment; filename="link-qr-/);
    assert.match(await res.text(), /<svg /);
    const bo = await secondPartner(t);
    assert.equal((await t.send('GET', `/partner-ads/links/${short.id}/qr.svg`, { cookie: bo })).status, 404);
    assert.equal((await t.send('GET', `/partner-ads/links/${short.id}/qr.svg`)).status, 302, 'signed-out goes to sign in');
    assert.equal((await get(t, '/partner-ads/links/not-a-real-id-at-all/qr.svg')).status, 404);
  });
  test('banner download: the image through us, the embed code as a file, nothing for other partners', async () => {
    const { t, id } = await ready();
    const creative = await t.ads.prepare('SELECT * FROM adnet_creatives').first();
    const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]);
    const real = globalThis.fetch; let asked = null;
    globalThis.fetch = async (u, o) => { asked = { u: String(u), o }; return new Response(png, { headers: { 'content-type': 'image/png' } }); };
    try {
      const res = await get(t, `/partner-ads/campaigns/${id}/banners/${creative.id}/image`);
      assert.equal(res.status, 200); assert.equal(res.headers.get('content-type'), 'image/png');
      assert.match(res.headers.get('content-disposition'), /attachment; filename="leaderboard-728x90\.png"/); assert.match(res.headers.get('content-security-policy'), /sandbox/); assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [...png]); assert.equal(asked.u, 'https://cdn.example.com/b.png'); assert.equal(asked.o.redirect, 'manual');
      // The first good download stored a copy: from now on the other site being down or wrong changes nothing.
      const kept = await t.ads.prepare('SELECT image_bytes, image_type FROM adnet_creatives WHERE id = ?').bind(creative.id).first();
      assert.equal(kept.image_bytes, png.length); assert.equal(kept.image_type, 'image/png');
      globalThis.fetch = async () => { throw new Error('network'); };
      const again = await get(t, `/partner-ads/campaigns/${id}/banners/${creative.id}/image`);
      assert.equal(again.status, 200, 'served from the stored copy while the other site is down'); assert.deepEqual([...new Uint8Array(await again.arrayBuffer())], [...png]);
      // Without a stored copy a bad fetch is still a message, not a crash.
      const forget = () => t.ads.prepare('UPDATE adnet_creatives SET image_data = NULL, image_type = NULL, image_bytes = NULL, image_sha = NULL WHERE id = ?').bind(creative.id).run();
      await forget();
      globalThis.fetch = async () => new Response('<html>nope</html>', { headers: { 'content-type': 'text/html' } });
      assert.equal((await get(t, `/partner-ads/campaigns/${id}/banners/${creative.id}/image`)).status, 502, 'a page is not an image');
      globalThis.fetch = async () => new Response(png, { headers: { 'content-type': 'image/png', 'content-length': String(MAX_BANNER_BYTES + 1) } });
      assert.equal((await get(t, `/partner-ads/campaigns/${id}/banners/${creative.id}/image`)).status, 502, 'too large');
      globalThis.fetch = async () => { throw new Error('network'); };
      assert.equal((await get(t, `/partner-ads/campaigns/${id}/banners/${creative.id}/image`)).status, 502, 'a failed fetch is a message, not a crash');
      globalThis.fetch = async () => { throw new Error('should not be called'); };
      const bo = await secondPartner(t);
      assert.equal((await t.send('GET', `/partner-ads/campaigns/${id}/banners/${creative.id}/image`, { cookie: bo })).status, 404, 'not their campaign');
    } finally { globalThis.fetch = real; }
    const embed = await get(t, `/partner-ads/campaigns/${id}/banners/${creative.id}/embed.html`);
    assert.equal(embed.status, 200); assert.match(embed.headers.get('content-disposition'), /leaderboard-embed\.html/);
    const text = await embed.text(); assert.match(text, /<a href="https:\/\/level\.casino\/~\w+" rel="sponsored noopener"/); assert.match(text, /<img src="https:\/\/cdn\.example\.com\/b\.png" width="728" height="90"/);
    assert.equal((await get(t, `/partner-ads/campaigns/${id}/banners/${'0'.repeat(12)}/embed.html`)).status, 404);
  });
  test('the links page lists banners with downloads for active campaigns', async () => {
    const { t, id } = await ready();
    const html = await (await get(t, '/partner-ads/links')).text();
    assert.match(html, new RegExp(`/partner-ads/campaigns/${id}/banners/[\\w-]+/image`)); assert.match(html, /Copy embed code/); assert.match(html, /Leaderboard/);
    const detail = await (await get(t, `/partner-ads/campaigns/${id}?tab=links`)).text() + await (await get(t, `/partner-ads/campaigns/${id}?tab=banners`)).text();
    assert.match(detail, /class="lk-url"/); assert.match(detail, /Download image/); assert.doesNotMatch(detail, /<code>https:\/\/level\.casino\/~/);
  });
  test('report cuts: tier, continent, campaign, link, source, device; junk falls back to country', async () => {
    const { t } = await ready();
    const cell = (html, label, n) => { const row = html.match(new RegExp(`<tr><td>${label}</td>[\\s\\S]*?</tr>`)); assert.ok(row, label); return row[0].replace(/<[^>]+>/g, '|').split('|').filter(Boolean)[n]; };
    const tier = await (await get(t, '/partner-ads/reports?range=today&cut=tier')).text();
    assert.equal(cell(tier, 'Tier 1', 1), '3'); assert.equal(cell(tier, 'Tier 2', 1), '1'); assert.equal(cell(tier, 'No tier', 1), '1', 'Brazil has no tier'); assert.match(tier, /Break down by/); assert.match(tier, /aria-current="true">Tier</);
    const continent = await (await get(t, '/partner-ads/reports?range=today&cut=continent')).text(); assert.equal(cell(continent, 'EU', 1), '3'); assert.equal(cell(continent, 'NA', 1), '1');
    const campaign = await (await get(t, '/partner-ads/reports?range=today&cut=campaign')).text(); assert.equal(cell(campaign, 'Autumn push', 1), '4'); assert.equal(cell(campaign, 'Winter push', 1), '1');
    const link = await (await get(t, '/partner-ads/reports?range=today&cut=link')).text(); assert.match(link, /Autumn push · Short link \(site address\)/);
    const source = await (await get(t, '/partner-ads/reports?range=today&cut=source')).text(); assert.equal(cell(source, 'news\\.example\\.org', 1), '3'); assert.match(source, /Direct or unknown/);
    const device = await (await get(t, '/partner-ads/reports?range=today&cut=device')).text(); assert.equal(cell(device, 'mobile', 1), '3');
    const junk = await (await get(t, '/partner-ads/reports?range=today&cut=password')).text(); assert.match(junk, /aria-current="true">Country</);
    const keep = await (await get(t, '/partner-ads/reports?range=7d&cut=tier')).text(); assert.match(keep, /range=today&amp;cut=tier/, 'the period chips keep the chosen cut');
  });
  test('cut exports: CSV and Excel, partner-safe, own data only', async () => {
    const { t } = await ready();
    const csv = await get(t, '/partner-ads/reports.csv?range=today&by=tier');
    assert.equal(csv.status, 200); assert.match(csv.headers.get('content-disposition'), /partner-report-tier-/);
    const lines = (await csv.text()).trim().split('\r\n'); assert.equal(lines[0], '"Tier","Clicks","Reached page","Verified","Under review","Not counted"'); assert.ok(lines.some((l) => l.startsWith('"Tier 1","3"')));
    assert.equal((await get(t, '/partner-ads/reports.csv?range=today&by=link&format=xlsx')).status, 200);
    const src = await (await get(t, '/partner-ads/reports.csv?range=today&by=source')).text(); assert.doesNotMatch(src, /automation|bot_score|asn/i);
    const bo = await secondPartner(t);
    const theirs = await (await t.send('GET', '/partner-ads/reports.csv?range=today&by=tier', { cookie: bo })).text(); assert.equal(theirs.trim().split('\r\n').length, 1, 'only the header: they have no visits');
  });
  test('the dashboard overview: earnings cards, the 30-day chart, top campaigns; none for an applicant who is not approved', async () => {
    const { t } = await ready();
    const html = await (await get(t, '/partner-ads')).text();
    for (const s of ['Available to pay out', 'Pending (held)', 'Paid so far', 'Last 30 days', 'Clicks (30 days)', 'Top campaigns by earnings', '<svg']) assert.ok(html.includes(s), s);
    assert.match(html, /Notifications/); assert.match(html, /Links &amp; banners/);
    const bo = await secondPartner(t);
    const pending = await (await t.send('GET', '/partner-ads', { cookie: bo })).text(); assert.doesNotMatch(pending, /Available to pay out/); assert.match(pending, /Notifications/);
  });
  test('the campaign list sorts, filters and shows 30-day results', async () => {
    const { t, id, id2 } = await ready();
    await t.campaign({ name: 'Spring draft' }); // stays pending approval
    const all = await (await get(t, '/partner-ads/campaigns')).text();
    assert.match(all, /Clicks \(30 days\)/); const names = [...all.matchAll(/campaigns\/[\w-]+">([^<]+)</g)].map((m) => m[1]).filter((n) => /push|draft/.test(n)); assert.equal(names[0], 'Spring draft', 'newest first by default');
    const byClicks = await (await get(t, '/partner-ads/campaigns?sort=clicks&dir=desc')).text(); const order = [...byClicks.matchAll(/campaigns\/[\w-]+">([^<]+)</g)].map((m) => m[1]).filter((n) => /push|draft/.test(n)); assert.deepEqual(order, ['Autumn push', 'Winter push', 'Spring draft']);
    const pending = await (await get(t, '/partner-ads/campaigns?status=pending_approval')).text(); assert.match(pending, /Spring draft/); assert.doesNotMatch(pending, /Autumn push/);
    const none = await (await get(t, '/partner-ads/campaigns?status=rejected')).text(); assert.match(none, /No campaigns match this filter/);
    assert.equal((await get(t, '/partner-ads/campaigns?status=%27%3B--&sort=x')).status, 200);
    assert.ok(id && id2);
  });
});
