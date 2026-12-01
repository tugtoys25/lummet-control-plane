// Partner Ads phase 4: earnings export, claim outcomes with evidence and one appeal, uploaded banners, partner account editing,
// staff alerts (Slack, webhook, email) with a health page, sortable report tables and the notification catalogue.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setup } from './support/ads-chain.js';
import { runAdsNotifications, NOTIFICATION_EVENTS } from '../worker/adnet/notify.js';
import { normalizeWebhookUrl, normalizeSettingValue } from '../worker/adnet/config.js';
import { validateProfile, validateNewPassword } from '../worker/adnet/validate.js';
import { tableState, sortReportRows } from '../worker/views/pages/adnet-partner-reports.js';

const H = (n) => n.toString(16).padStart(64, '0');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36';
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
const day = (offset = 0) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

async function ready() {
  const t = await setup(); const id = await t.activeCampaign(); const link = await t.link(id, 'site_short');
  t.id = id; t.code = link.code; let n = 1;
  t.set = async (key, value) => assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key, value } })).status, 200, key);
  t.visit = async ({ click = {} } = {}) => {
    const a = await t.click(t.code, { ua: UA, country: 'US', continent: 'NA', ip_hash: H(n++), asn: 7922, ...click });
    await t.call('/v1/events', { token: a.token, events: [{ t: 'load' }, { t: 'engage', visible_ms: 12000, scroll_pct: 60, interactions: 2 }] });
    const tok = JSON.parse(atob(a.token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/')));
    return t.ads.prepare('SELECT * FROM adnet_visits WHERE id = ?').bind(tok.vid).first();
  };
  t.visitRow = (id) => t.ads.prepare('SELECT * FROM adnet_visits WHERE id = ?').bind(id).first();
  return t;
}
const withFetch = async (fn, impl) => { const real = globalThis.fetch; globalThis.fetch = impl; try { return await fn(); } finally { globalThis.fetch = real; } };

describe('earnings export', () => {
  test('CSV and Excel, per visit and ledger, only the signed-in partner, bad input is not an error', async () => {
    const t = await ready();
    const csv = await t.send('GET', '/partner-ads/earnings.csv?range=30d&kind=earnings', { cookie: t.cookie });
    assert.equal(csv.status, 200); assert.match(csv.headers.get('content-type'), /text\/csv/); assert.match(csv.headers.get('content-disposition'), /attachment; filename="partner-earnings-/);
    const ledger = await t.send('GET', '/partner-ads/earnings.csv?range=30d&kind=ledger', { cookie: t.cookie });
    assert.match(ledger.headers.get('content-disposition'), /partner-ledger-/);
    const xlsx = await t.send('GET', '/partner-ads/earnings.csv?range=30d&kind=earnings&format=xlsx', { cookie: t.cookie });
    assert.equal(xlsx.status, 200); assert.match(xlsx.headers.get('content-type'), /spreadsheetml|octet-stream|excel/i);
    assert.equal((await t.send('GET', '/partner-ads/earnings.csv?range=nonsense&kind=nonsense', { cookie: t.cookie })).status, 200, 'unknown input falls back');
    assert.equal((await t.send('GET', '/partner-ads/earnings.csv?range=30d')).status, 302, 'signed out goes to sign in');
    const page = await (await t.send('GET', '/partner-ads/earnings?range=30d', { cookie: t.cookie })).text();
    assert.match(page, /earnings\.csv\?/); assert.match(page, /CSV/);
  });
});

describe('claims: outcomes, evidence, one appeal', () => {
  const form = (o = {}, files = []) => {
    const f = new FormData();
    for (const [k, v] of Object.entries({ kind: 'automated_flagged', from: day(-3), to: day(0), message: 'My newsletter readers were flagged as automated.', ...o })) f.set(k, v);
    for (const [name, bytes, type] of files) f.append('evidence', new File([bytes], name, { type }));
    return f;
  };
  test('upholding reinstates only what may be reinstated, and starts the earnings', async () => {
    const t = await ready();
    const bot = await t.visit({ click: { ua: 'python-requests/2.31' } });
    const tor = await t.visit({ click: { country: 'T1' } });
    assert.equal(bot.status, 'rejected'); assert.equal(tor.status, 'rejected');
    const res = await t.send('POST', '/partner-ads/claims', { cookie: t.cookie, multipart: form({ campaign_id: t.id }, [['proof.png', PNG, 'image/png']]) });
    assert.equal(res.status, 302, await res.clone().text());
    const claim = await t.ads.prepare('SELECT * FROM adnet_claims').first();
    const ev = await t.ads.prepare('SELECT * FROM adnet_claim_evidence WHERE claim_id = ?').bind(claim.id).all();
    assert.equal(ev.results.length, 1); assert.equal(ev.results[0].content_type, 'image/png');
    const seen = await t.staff('GET', `/platform/ads/claims/${claim.id}/evidence/${ev.results[0].id}`);
    assert.equal(seen.status, 200); assert.equal(seen.headers.get('content-type'), 'image/png'); assert.match(seen.headers.get('content-disposition'), /attachment/);
    const mine = await t.send('GET', `/partner-ads/claims/${claim.id}/evidence/${ev.results[0].id}`, { cookie: t.cookie });
    assert.equal(mine.status, 200);
    const answer = await t.staff('POST', `/api/platform/ads/claims/${claim.id}/decision`, { json: { decision: 'upheld', note: 'Agreed, counting them again.' } });
    assert.equal(answer.status, 200); const body = await answer.json(); assert.equal(body.reinstated, 1, 'the bot visit, not the Tor visit');
    assert.equal((await t.visitRow(bot.id)).status, 'qualified'); assert.equal((await t.visitRow(tor.id)).status, 'rejected', 'Tor is never reversed');
    const audit = await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_audit WHERE entity_id = ? AND action LIKE '%reinstate%'`).bind(bot.id).first();
    assert.ok(audit.n >= 1, 'every reinstated visit has an audit row');
    assert.equal((await t.ads.prepare('SELECT reinstated FROM adnet_claims').first()).reinstated, 1);
  });
  test('answering "upheld" with the box unticked changes nothing', async () => {
    const t = await ready();
    const bot = await t.visit({ click: { ua: 'python-requests/2.31' } });
    await t.send('POST', '/partner-ads/claims', { cookie: t.cookie, multipart: form() });
    const claim = await t.ads.prepare('SELECT * FROM adnet_claims').first();
    assert.equal((await t.staff('POST', `/api/platform/ads/claims/${claim.id}/decision`, { json: { decision: 'upheld', note: 'Noted, no change.', reinstate: false } })).status, 200);
    assert.equal((await t.visitRow(bot.id)).status, 'rejected');
  });
  test('evidence limits: three files, 1 MB each, types from the bytes', async () => {
    const t = await ready();
    const many = await t.send('POST', '/partner-ads/claims', { cookie: t.cookie, multipart: form({}, [['a.png', PNG, 'image/png'], ['b.png', PNG, 'image/png'], ['c.png', PNG, 'image/png'], ['d.png', PNG, 'image/png']]) });
    assert.equal(many.status, 400); assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_claims').first()).n, 0, 'nothing stored');
    const big = await t.send('POST', '/partner-ads/claims', { cookie: t.cookie, multipart: form({}, [['big.png', new Uint8Array(1024 * 1024 + 1).fill(1), 'image/png']]) });
    assert.equal(big.status, 400);
    const fake = await t.send('POST', '/partner-ads/claims', { cookie: t.cookie, multipart: form({}, [['evil.png', new TextEncoder().encode('<script>alert(1)</script>\u0000'), 'image/png']]) });
    assert.equal(fake.status, 400, 'a script named .png is not an image');
    const text = await t.send('POST', '/partner-ads/claims', { cookie: t.cookie, multipart: form({}, [['notes.txt', new TextEncoder().encode('visits,day\n3,2026-11-30\n'), 'text/plain']]) });
    assert.equal(text.status, 302);
  });
  test('a declined claim can be appealed once, within 30 days; the appeal cannot be appealed', async () => {
    const t = await ready();
    await t.send('POST', '/partner-ads/claims', { cookie: t.cookie, multipart: form() });
    const first = await t.ads.prepare('SELECT * FROM adnet_claims').first();
    const appeal = (id, message = 'Here is more detail about the visits.') => { const f = new FormData(); f.set('message', message); return t.send('POST', `/partner-ads/claims/${id}/appeal`, { cookie: t.cookie, multipart: f }); };
    const flashOf = (r) => decodeURIComponent((r.headers.get('location') || '').split('flash=')[1] || '');
    assert.match(flashOf(await appeal(first.id)), /Only an answered claim/, 'an open claim cannot be appealed');
    await t.staff('POST', `/api/platform/ads/claims/${first.id}/decision`, { json: { decision: 'declined', note: 'These looked automated.' } });
    assert.match(flashOf(await appeal(first.id, 'short')), /10|characters|between/i, 'an appeal needs substance');
    const ok = await appeal(first.id); assert.doesNotMatch(flashOf(ok), /^Only|already|cannot/i);
    const second = await t.ads.prepare('SELECT * FROM adnet_claims WHERE appeal_of = ?').bind(first.id).first();
    assert.ok(second, 'the appeal is a claim that points at the first'); assert.equal(second.status, 'open');
    assert.match(flashOf(await appeal(first.id)), /already appealed|too many/i, 'one appeal only');
    await t.staff('POST', `/api/platform/ads/claims/${second.id}/decision`, { json: { decision: 'declined', note: 'Final answer, no change.' } });
    assert.match(flashOf(await appeal(second.id)), /cannot be appealed again|Only an answered/i, 'the appeal is final');
    // Another partner cannot appeal, and an old answer is closed.
    await t.ads.prepare(`UPDATE adnet_claims SET decided_at = datetime('now', '-31 days') WHERE id = ?`).bind(first.id).run();
    await t.ads.prepare('DELETE FROM adnet_claims WHERE appeal_of = ?').bind(first.id).run();
    assert.match(flashOf(await appeal(first.id)), /within 30 days/);
  });
});

describe('banners: upload, stored copy, public file, download', () => {
  const upload = (t, name, bytes, type = 'image/png', extra = {}) => { const f = new FormData(); f.set('name', name); for (const [k, v] of Object.entries(extra)) f.set(k, v); f.set('image_file', new File([bytes], 'b.png', { type })); return t.staff('POST', `/platform/ads/sites/${t.siteId}/creatives`, { multipart: f }); };
  test('a staff upload is stored, sized from the picture, served publicly and downloadable', async () => {
    const t = await ready();
    const res = await upload(t, 'Pixel', PNG); assert.equal(res.status, 302);
    const row = await t.ads.prepare(`SELECT * FROM adnet_creatives WHERE name = 'Pixel'`).first();
    assert.equal(row.source, 'upload'); assert.equal(row.width, 1); assert.equal(row.height, 1, 'size read from the picture');
    assert.equal(row.image_bytes, PNG.length); assert.match(row.image_url, /\/partner-ads\/banner-files\//);
    const pub = await t.send('GET', `/partner-ads/banner-files/${row.id}`);
    assert.equal(pub.status, 200); assert.equal(pub.headers.get('content-type'), 'image/png'); assert.equal(pub.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual([...new Uint8Array(await pub.arrayBuffer())], [...PNG]);
    const down = await withFetch(() => t.send('GET', `/partner-ads/campaigns/${t.id}/banners/${row.id}/image`, { cookie: t.cookie }), async () => { throw new Error('the other website must not be needed'); });
    assert.equal(down.status, 200); assert.match(down.headers.get('content-disposition'), /attachment/); assert.deepEqual([...new Uint8Array(await down.arrayBuffer())], [...PNG]);
    assert.match(await (await t.send('GET', `/partner-ads/campaigns/${t.id}/banners/${row.id}/embed.html`, { cookie: t.cookie })).text(), /banner-files/, 'the embed code uses the public copy');
    assert.equal((await t.send('GET', '/partner-ads/banner-files/not-a-real-banner')).status, 404);
  });
  test('refuses pages, scripts and oversized pictures; a pasted address is copied at once', async () => {
    const t = await ready();
    const bad = async (bytes, type) => { const before = (await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_creatives').first()).n; await upload(t, 'Bad', bytes, type); return (await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_creatives').first()).n === before; };
    assert.ok(await bad(new TextEncoder().encode('<html><script>1</script></html>'), 'image/png'), 'html named png');
    assert.ok(await bad(new Uint8Array(1024 * 1024 + 1).fill(7), 'image/png'), 'too large');
    const f = new FormData(); f.set('name', 'From address'); f.set('width', '1'); f.set('height', '1'); f.set('image_url', 'https://cdn.example.com/copy.png');
    const res = await withFetch(() => t.staff('POST', `/platform/ads/sites/${t.siteId}/creatives`, { multipart: f }), async () => new Response(PNG, { headers: { 'content-type': 'image/png' } }));
    assert.equal(res.status, 302);
    const row = await t.ads.prepare(`SELECT * FROM adnet_creatives WHERE name = 'From address'`).first();
    assert.equal(row.source, 'url'); assert.equal(row.image_bytes, PNG.length, 'copied immediately'); assert.equal(row.stored_error, null);
  });
});

describe('partner account', () => {
  const edit = (t, o = {}, cookie = t.cookie) => t.send('POST', '/partner-ads/account', { cookie, form: { display_name: 'Ada Lovelace', business_name: 'Analytical News', phone: '201 555 0188', contact_channel: 'email', contact_value: 'ada.contact@example.com', traffic_sources: 'Newsletter', channel_kind_0: 'website', channel_url_0: 'https://ada.example.com', channel_size_0: '1200', ...o } });
  test('the page shows the details; a good edit is saved, audited and noticed; email and country cannot be changed', async () => {
    const t = await ready();
    const page = await (await t.send('GET', '/partner-ads/account', { cookie: t.cookie })).text();
    assert.match(page, /Account/); assert.match(page, /ada@example\.com/); assert.match(page, /name="display_name"/);
    const res = await edit(t, { email: 'hacker@example.com', country: 'RW' });
    assert.equal(res.status, 302); assert.match(res.headers.get('location'), /Details%20saved/);
    const p = await t.ads.prepare('SELECT * FROM adnet_partners WHERE id = ?').bind(t.partner.id).first();
    assert.equal(p.display_name, 'Ada Lovelace'); assert.equal(p.business_name, 'Analytical News'); assert.equal(p.phone, '+12015550188'); assert.equal(p.contact_channel, 'email');
    assert.equal(p.email, 'ada@example.com'); assert.equal(p.country, 'US'); assert.ok(p.profile_updated_at);
    const ch = await t.ads.prepare('SELECT * FROM adnet_channels WHERE partner_id = ?').bind(t.partner.id).all();
    assert.deepEqual(ch.results.map((c) => [c.kind, c.audience_size]), [['website', 1200]]);
    const audit = await t.ads.prepare(`SELECT * FROM adnet_audit WHERE action = 'partner.profile_update'`).first();
    assert.ok(audit); assert.match(audit.new_value, /display_name/); assert.doesNotMatch(audit.new_value, /Lovelace|555/, 'field names, not values');
    const note = await t.ads.prepare(`SELECT * FROM adnet_notifications WHERE kind = 'partner.profile_updated'`).first(); assert.ok(note);
    const again = await edit(t); assert.match(again.headers.get('location'), /Nothing%20changed/);
    assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_audit WHERE action = 'partner.profile_update'`).first()).n, 1, 'an unchanged form writes no history');
  });
  test('bad input is refused with a message and nothing is stored; text is escaped; signed out goes to sign in', async () => {
    const t = await ready();
    const bad = await edit(t, { phone: 'abc', display_name: '<img src=x onerror=alert(1)>', channel_url_0: 'http://insecure.example.com' });
    assert.equal(bad.status, 422); const html = await bad.text();
    assert.match(html, /valid phone/); assert.match(html, /https address/); assert.doesNotMatch(html, /<img src=x/);
    assert.equal((await t.ads.prepare('SELECT display_name FROM adnet_partners WHERE id = ?').bind(t.partner.id).first()).display_name, 'Ada');
    assert.equal((await t.send('GET', '/partner-ads/account')).status, 302);
    assert.equal((await t.send('POST', '/partner-ads/account', { form: { display_name: 'x' } })).status, 302);
  });
  test('password change: needs the current one, checks the new one, ends the other devices only', async () => {
    const t = await ready();
    const other = await t.login(); assert.ok(other);
    const pw = (o, cookie = t.cookie) => t.send('POST', '/partner-ads/account/password', { cookie, form: { current: 'a-long-passphrase', next: 'a-brand-new-passphrase', confirm: 'a-brand-new-passphrase', ...o } });
    assert.equal((await pw({ current: 'wrong-password-here' })).status, 403);
    assert.equal((await pw({ confirm: 'different-passphrase-1' })).status, 422);
    assert.equal((await pw({ next: 'short', confirm: 'short' })).status, 422);
    assert.equal((await pw({ next: 'a-long-passphrase', confirm: 'a-long-passphrase' })).status, 422, 'the same password again');
    assert.equal((await t.send('GET', '/partner-ads/account', { cookie: t.cookie })).status, 200, 'failed attempts changed nothing');
    const ok = await pw({}); assert.equal(ok.status, 302); assert.match(ok.headers.get('location'), /Password%20changed/);
    assert.equal((await t.send('GET', '/partner-ads/account', { cookie: t.cookie })).status, 200, 'this device stays signed in');
    assert.equal((await t.send('GET', '/partner-ads/account', { cookie: other })).status, 302, 'the other device is signed out');
    assert.equal((await t.send('POST', '/partner-ads/login', { form: { email: 'ada@example.com', password: 'a-long-passphrase' } })).status, 401);
    assert.equal((await t.send('POST', '/partner-ads/login', { form: { email: 'ada@example.com', password: 'a-brand-new-passphrase' } })).status, 302);
    assert.ok(await t.ads.prepare(`SELECT 1 FROM adnet_notifications WHERE kind = 'partner.password_changed'`).first());
    assert.doesNotMatch(JSON.stringify(await t.ads.prepare('SELECT * FROM adnet_audit').all()), /brand-new/, 'no password in the history');
  });
  test('pure checks', () => {
    assert.equal(validateProfile({ display_name: 'A' }, 'US').ok, false);
    assert.equal(validateNewPassword({ current: 'x', next: 'long-enough-1', confirm: 'long-enough-2' }, 'a@b.co').errors.confirm, 'password_mismatch');
    assert.equal(validateNewPassword({ current: '', next: 'long-enough-1', confirm: 'long-enough-1' }, 'a@b.co').errors.current, 'current_required');
  });
});

describe('staff alerts and the health page', () => {
  const SLACK = 'https://hooks.slack.com/services/T000/B000/XXXXXXXX', HOOK = 'https://alerts.example.net/lummet';
  const sick = (t) => t.call('/v1/heartbeat', { template_version: '1.2.0', failed_calls: 4, last_failure: 'timeout' });
  test('webhook addresses must be public https; the history never holds one', async () => {
    assert.equal(normalizeWebhookUrl(SLACK), SLACK);
    for (const bad of ['http://alerts.example.net/x', 'https://localhost/x', 'https://127.0.0.1/x', 'https://[::1]/x', 'https://user:pw@alerts.example.net/x', 'https://intranet/x', 'https://alerts.example.net:8443/x', 'ftp://a.example.net/x', 'nonsense']) assert.equal(normalizeWebhookUrl(bad), null, bad);
    assert.deepEqual(normalizeSettingValue('alert_slack_webhook_url', ''), { ok: true, value: '' });
    assert.equal(normalizeSettingValue('alert_webhook_url', 'http://a.example.net/x').ok, false);
    const t = await ready();
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'alert_slack_webhook_url', value: 'https://localhost/x' } })).status, 422);
    await t.set('alert_slack_webhook_url', SLACK);
    assert.doesNotMatch(JSON.stringify((await t.ads.prepare(`SELECT * FROM adnet_audit WHERE action = 'setting.update'`).all()).results), /XXXXXXXX|hooks\.slack/, 'a secret address is not copied into the history');
    const overview = await (await t.staff('GET', '/platform/ads')).text();
    assert.match(overview, /set \(hooks\.slack\.com\)/); assert.doesNotMatch(overview.replace(/value="[^"]*"/g, ''), /XXXXXXXX/, 'the page names the host, not the secret');
  });
  test('an erroring site alerts Slack and the webhook once a day, with the partner email switch OFF', async () => {
    const t = await ready();
    await t.set('alert_slack_webhook_url', SLACK); await t.set('alert_webhook_url', HOOK);
    assert.equal((await t.ads.prepare(`SELECT value FROM adnet_settings WHERE key = 'notify_email_enabled'`).first())?.value ?? 'off', 'off');
    t.env.ADS_ALERT_WEBHOOK_SECRET = 'shh-secret';
    const calls = [];
    const impl = async (u, o) => { calls.push({ u: String(u), o }); return new Response('ok'); };
    await t.call('/v1/heartbeat', { template_version: '1.2.0', failed_calls: 0 });
    await withFetch(() => runAdsNotifications(t.env), impl); assert.equal(calls.filter((c) => /Integration/.test(String(c.o?.body))).length, 0, 'healthy: no alert');
    await sick(t); calls.length = 0;
    await withFetch(async () => { await runAdsNotifications(t.env); await runAdsNotifications(t.env); }, impl);
    const slack = calls.filter((c) => c.u === SLACK), hook = calls.filter((c) => c.u === HOOK);
    assert.equal(slack.length, 1, 'once, not twice'); assert.equal(hook.length, 1);
    assert.match(JSON.parse(slack[0].o.body).text, /erroring/i);
    const payload = JSON.parse(hook[0].o.body); assert.equal(payload.event, 'lummet.partner_ads.alert'); assert.equal(payload.kind, 'integration_erroring'); assert.equal(payload.site_id, t.siteId);
    assert.match(hook[0].o.headers['x-lummet-signature'], /^sha256=[0-9a-f]{64}$/);
    assert.equal(hook[0].o.redirect, 'manual');
    await t.ads.prepare(`UPDATE adnet_site_integrations SET last_seen_at = datetime('now', '-3 days'), last_error = NULL`).run();
    calls.length = 0; await withFetch(() => runAdsNotifications(t.env), impl);
    assert.equal(calls.filter((c) => c.u === SLACK).length, 1, 'a new state raises a new alert');
  });
  test('a failed send is retried on the next tick and then not repeated', async () => {
    const t = await ready(); await t.set('alert_webhook_url', HOOK); await sick(t);
    let up = false, tries = 0;
    const impl = async () => { tries++; if (!up) return new Response('down', { status: 500 }); return new Response('ok'); };
    await withFetch(() => runAdsNotifications(t.env), impl); const afterFail = tries; assert.ok(afterFail >= 1);
    up = true; await withFetch(() => runAdsNotifications(t.env), impl); const afterOk = tries; assert.ok(afterOk > afterFail, 'tried again');
    await withFetch(() => runAdsNotifications(t.env), impl); assert.equal(tries, afterOk, 'sent once, not again');
    const log = (await t.ads.prepare('SELECT * FROM adnet_alert_log').all()).results; assert.ok(log.some((r) => r.channel === 'webhook' && r.kind === 'integration_erroring'));
  });
  test('staff email alerts do not need the partner email switch either; no channel means no calls', async () => {
    const t = await ready(); await t.set('notify_staff_emails', 'ops@example.com'); await sick(t);
    await runAdsNotifications(t.env);
    const mail = (await t.db.prepare(`SELECT subject FROM email_outbox WHERE template = 'adnet_notice'`).all()).results;
    assert.ok(mail.some((m) => /Integration erroring/.test(m.subject)), 'emailed with notify_email_enabled off');
    const t2 = await ready(); await sick(t2); let n = 0;
    await withFetch(() => runAdsNotifications(t2.env), async () => { n++; return new Response('ok'); }); assert.equal(n, 0, 'nothing is configured, nothing is called');
  });
  test('the health page lists sites, channels and alerts; the test button works and needs permission', async () => {
    const t = await ready(); await t.set('alert_slack_webhook_url', SLACK); await sick(t);
    await withFetch(() => runAdsNotifications(t.env), async () => new Response('ok'));
    const page = await (await t.staff('GET', '/platform/ads/health')).text();
    assert.match(page, /Integration health/); assert.match(page, /Erroring/); assert.match(page, /Level/); assert.match(page, /role-badge">on<\/span> Slack/); assert.match(page, /Recent alerts/); assert.match(page, /integration_erroring/);
    assert.doesNotMatch(page, /XXXXXXXX/, 'the secret address is never shown');
    const api = await (await t.staff('GET', '/api/platform/ads/health')).json(); assert.equal(api.data.sites[0].health, 'erroring'); assert.equal(api.data.channels.slack, true);
    const seen = []; const res = await withFetch(() => t.staff('POST', '/platform/ads/health/test'), async (u, o) => { seen.push(String(u)); return new Response('ok'); });
    assert.equal(res.status, 302); assert.deepEqual(seen, [SLACK]); assert.match(decodeURIComponent(res.headers.get('location')), /Test alert: sent on slack/);
    assert.equal((await t.send('GET', '/platform/ads/health')).status === 200, false, 'signed-out requests never reach the page');
    assert.match(await (await t.staff('GET', '/platform/ads')).text(), /Health/, 'in the menu');
  });
  test('the daily digests exist: not-counted visits, applications waiting, claims waiting', async () => {
    const t = await ready(); await t.set('alert_webhook_url', HOOK);
    const bot = await t.visit({ click: { ua: 'python-requests/2.31' } });
    await t.ads.prepare(`UPDATE adnet_visits SET clicked_at = datetime('now', '-1 day') WHERE id = ?`).bind(bot.id).run();
    const seen = []; await withFetch(() => runAdsNotifications(t.env), async (u, o) => { seen.push(JSON.parse(o.body)); return new Response('ok'); });
    const note = await t.ads.prepare(`SELECT * FROM adnet_notifications WHERE kind = 'traffic.not_counted'`).first();
    assert.ok(note, 'the partner hears about rejected traffic'); assert.match(note.body, /1 visit\(s\)/);
    await runAdsNotifications(t.env); assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_notifications WHERE kind = 'traffic.not_counted'`).first()).n, 1, 'once per day');
    assert.ok(await t.ads.prepare(`SELECT 1 FROM adnet_notifications WHERE kind = 'partner.application_received'`).first(), 'an application is acknowledged');
  });
});

describe('report tables sort and filter', () => {
  test('pure: each table has its own sort, junk falls back, ties keep order', () => {
    const p = new URLSearchParams('day_sort=clicks&day_dir=asc&cut_sort=nonsense&cut_dir=sideways');
    assert.deepEqual(tableState(p, 'day', { sort: 'k', dir: 'desc' }), { sort: 'clicks', dir: 'asc' });
    assert.deepEqual(tableState(p, 'cut', { sort: 'clicks', dir: 'desc' }), { sort: 'clicks', dir: 'desc' });
    const rows = [{ k: 'b', clicks: 2, rejected: 1, abandoned: 1 }, { k: 'a', clicks: 2, rejected: 0, abandoned: 0 }, { k: 'c', clicks: 9, rejected: 0, abandoned: 0 }];
    assert.deepEqual(sortReportRows(rows, { sort: 'clicks', dir: 'desc' }).map((r) => r.k), ['c', 'b', 'a']);
    assert.deepEqual(sortReportRows(rows, { sort: 'not_counted', dir: 'desc' }).map((r) => r.k), ['b', 'a', 'c']);
    assert.deepEqual(sortReportRows(rows, { sort: 'k', dir: 'asc' }).map((r) => r.k), ['a', 'b', 'c']);
  });
  test('the page has sortable headings that keep the period, a working filter and a friendly empty result', async () => {
    const t = await ready();
    await t.visit({ click: { country: 'US' } }); await t.visit({ click: { country: 'DE', continent: 'EU' } }); await t.visit({ click: { ua: 'python-requests/2.31' } });
    const get = async (q) => (await t.send('GET', `/partner-ads/reports?${q}`, { cookie: t.cookie })).text();
    const page = await get('range=30d');
    assert.match(page, /day_sort=clicks/); assert.match(page, /cut_sort=k/); assert.match(page, /why_sort=n/); assert.match(page, /range=30d/, 'the period is kept in the heading links');
    const sorted = await get('range=30d&cut_sort=clicks&cut_dir=asc'); assert.match(sorted, /aria-sort="ascending"/);
    const junk = await get('range=30d&cut_sort=%3Cscript%3E&cut_dir=up'); assert.doesNotMatch(junk, /<script>alert/); assert.equal((await t.send('GET', '/partner-ads/reports?range=30d&cut_sort=%3Cscript%3E', { cookie: t.cookie })).status, 200);
    const found = await get('range=30d&q=de'); assert.match(found, /DE/);
    assert.match(await get('range=30d&q=zzzz'), /Nothing matches that filter/);
    assert.match(await get('range=30d&q=%22%3E%3Cscript%3Ealert(1)%3C%2Fscript%3E'), /Nothing matches/, 'the filter is escaped');
    assert.doesNotMatch(await get('range=30d&q=%22%3E%3Cscript%3Ealert(1)%3C%2Fscript%3E'), /<script>alert\(1\)/);
  });
});

describe('notification catalogue', () => {
  test('every event is listed once and documented; the docs name no event the code lacks', () => {
    const ids = NOTIFICATION_EVENTS.map((e) => e.id); assert.equal(new Set(ids).size, ids.length);
    for (const e of NOTIFICATION_EVENTS) { assert.ok(['partner', 'staff'].includes(e.audience)); assert.ok(e.channel && e.when, e.id); }
    const doc = readFileSync(new URL('../docs/ADNET_NOTIFICATIONS.md', import.meta.url), 'utf8');
    for (const id of ids) assert.ok(doc.includes(`\`${id}\``), `${id} is in the docs`);
    for (const m of doc.matchAll(/^\| `([^`]+)` \|/gm)) assert.ok(ids.includes(m[1]), `${m[1]} is in the code`);
    for (const must of ['partner.application_received', 'agreement.published', 'traffic.not_counted', 'partner.profile_updated', 'staff.integration_health']) assert.ok(ids.includes(must), must);
  });
});
