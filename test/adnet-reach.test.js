import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setup } from './support/ads-chain.js';
import { runAdsNotifications } from '../worker/adnet/notify.js';
import { xlsxFromRows, parseCsv } from '../worker/adnet/xlsx.js';

const set = (t, key, value) => t.staff('PUT', '/api/platform/ads/settings', { json: { key, value } });
const queued = async (t) => (await t.db.prepare(`SELECT to_email, subject FROM email_outbox WHERE template = 'adnet_notice'`).all()).results;
const notice = (t, id) => t.ads.prepare(`INSERT INTO adnet_notifications (id, partner_id, kind, title, body) VALUES (?, ?, 'campaign.active', 'Campaign approved', '<b>x</b>')`).bind(id, t.partner.id).run();

test('email notices: off by default without backlog, then once each, and partners can opt out', async () => {
  const t = await setup();
  await runAdsNotifications(t.env);
  assert.equal((await queued(t)).length, 0);
  assert.equal((await set(t, 'notify_email_enabled', 'on')).status, 200);
  await runAdsNotifications(t.env);
  assert.equal((await queued(t)).length, 0, 'no backlog');
  await notice(t, 'n1');
  await runAdsNotifications(t.env); await runAdsNotifications(t.env);
  assert.equal((await queued(t)).length, 1);
  await t.send('POST', '/partner-ads/preferences', { cookie: t.cookie, form: { email_notices: 'off' } });
  await notice(t, 'n2');
  await runAdsNotifications(t.env);
  assert.equal((await queued(t)).length, 1);
});

test('digest is created once per day; staff hear about the review queue once a day', async () => {
  const t = await setup();
  const code = (await t.link(await t.activeCampaign(), 'site_long')).code;
  await t.click(code, { ip_hash: 'a'.repeat(64) });
  await t.ads.prepare(`UPDATE adnet_visits SET status = 'in_review'`).run();
  const v = await t.ads.prepare(`SELECT id, partner_id, campaign_id, site_id FROM adnet_visits`).first();
  await t.ads.prepare(`INSERT INTO adnet_earnings (visit_id, partner_id, campaign_id, site_id, amount_micro, state, created_at) VALUES (?, ?, ?, ?, 10000, 'pending', datetime('now', '-1 day'))`).bind(v.id, v.partner_id, v.campaign_id, v.site_id).run();
  assert.notEqual((await set(t, 'notify_staff_emails', 'not-an-email')).status, 200);
  await set(t, 'notify_staff_emails', 'ops@example.com'); await set(t, 'notify_email_enabled', 'on');
  await runAdsNotifications(t.env); await runAdsNotifications(t.env);
  assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_notifications WHERE kind = 'earnings.digest'`).first()).n, 1);
  assert.equal((await queued(t)).filter((m) => m.to_email === 'ops@example.com').length, 1);
});

test('xlsx: a real zip, text stays text, numbers stay numbers', () => {
  const rows = parseCsv('a,b,c\r\n"x,""y""",007,1.50\r\n');
  assert.deepEqual(rows[1], ['x,"y"', '007', '1.50']);
  const bytes = xlsxFromRows([...rows, ['=1+1', '<x>', '-2']]);
  const text = Buffer.from(bytes).toString('utf8');
  assert.equal(bytes[0], 0x50);
  assert.match(text, /<t xml:space="preserve">007<\/t>/);
  assert.match(text, /<v>1\.50<\/v>/);
  assert.doesNotMatch(text, /<f>/);
  assert.match(text, /&lt;x&gt;/);
});

test('period report downloads as CSV and Excel, for permitted staff only', async () => {
  const t = await setup();
  await t.click((await t.link(await t.activeCampaign(), 'site_long')).code, { ip_hash: 'b'.repeat(64) });
  for (const period of ['day', 'week', 'month', 'year']) {
    const res = await t.staff('GET', `/platform/ads/reports/export?period=${period}&by=partner`);
    assert.equal(res.status, 200, period);
    assert.match(await res.text(), /^period,partner,clicks[\s\S]*Ada,1,/);
  }
  const x = await t.staff('GET', '/platform/ads/reports/export?period=month&by=page&format=xlsx');
  assert.match(x.headers.get('content-disposition'), /\.xlsx"/);
  assert.equal(new Uint8Array(await x.arrayBuffer())[0], 0x50);
  assert.equal((await t.staff('GET', '/platform/ads/reports/export?period=hour')).status, 422);
  assert.notEqual((await t.send('GET', '/platform/ads/reports/export?period=day')).status, 200);
  assert.match(await (await t.staff('GET', '/platform/ads/reports')).text(), /reports\/export/);
  const st = await t.send('GET', `/partner-ads/statements.csv?month=${new Date().toISOString().slice(0, 7)}&format=xlsx`, { cookie: t.cookie });
  assert.match(st.headers.get('content-type'), /spreadsheetml/);
});

test('restore drill self-test passes', () => {
  assert.match(execFileSync(process.execPath, ['scripts/ads-restore-drill.mjs'], { encoding: 'utf8', stdio: 'pipe' }), /\*\*PASS\*\*/);
});
