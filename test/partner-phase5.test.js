// Partner Ads, restructuring phase 1: grouped sidebar, Overview (unseen notices only), Notifications page.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { onboardingSteps } from '../worker/views/pages/adnet-partner-overview.js';
import { withUnreadBadge } from '../worker/adnet/partner-routes.js';

describe('onboarding steps', () => {
  test('approval comes first, the next action needs approval, and finished steps are marked done', () => {
    const base = { partner: { status: 'pending' }, campaigns: [], mfaEnabled: false, profileCount: 0, termsAccepted: false, clicks: 0 };
    const s = onboardingSteps(base);
    assert.equal(s.find((x) => x.id === 'approval').done, false);
    assert.ok(s.filter((x) => x.needs === 'approved').length >= 4);
    const all = onboardingSteps({ partner: { status: 'approved' }, campaigns: [{}], mfaEnabled: true, profileCount: 1, termsAccepted: true, clicks: 3 });
    assert.ok(all.every((x) => x.done));
  });
});

describe('unread badge', () => {
  test('is added to the Notifications link only, and only on html', async () => {
    const html = '<a href="/partner-ads/notifications" class="active" aria-current="page">Notifications</a><a href="/partner-ads/account">Account</a>';
    const res = await withUnreadBadge(new Response(html, { headers: { 'content-type': 'text/html' } }), 120);
    const out = await res.text();
    assert.match(out, /class="active has-badge"[^>]*>Notifications<span class="nav-badge" aria-label="99\+ unread">99\+<\/span><\/a>/);
    assert.match(out, />Account<\/a>/);
    const none = await withUnreadBadge(new Response(html, { headers: { 'content-type': 'text/html' } }), 0);
    assert.equal(await none.text(), html);
    const json = new Response('{}', { headers: { 'content-type': 'application/json' } });
    assert.equal(await withUnreadBadge(json, 4), json);
    assert.equal(await withUnreadBadge(null, 4), null);
  });
});

describe('Overview and Notifications pages', () => {
  const note = (t, id, title, read = false) => t.ads.prepare(`INSERT INTO adnet_notifications (id, partner_id, kind, title, body, created_at, read_at) VALUES (?, ?, 'test', ?, 'Body of it', '2026-11-01 10:00:00', ?)`).bind(id, t.partner.id, title, read ? '2026-11-02 10:00:00' : null).run();
  test('the sidebar is grouped and shows the unread count; Overview lists only unseen notices', async () => {
    const t = await setup();
    await t.ads.prepare('DELETE FROM adnet_notifications').run();
    await note(t, 'note-seen-0001', 'Old seen notice', true); await note(t, 'note-new-00001', 'Fresh unseen notice');
    const html = await (await t.send('GET', '/partner-ads', { cookie: t.cookie })).text();
    for (const s of ['Overview', 'Promote', 'Performance', 'Money', 'Settings', 'Getting started', 'Fresh unseen notice', 'Available to pay out', 'Top campaigns by earnings', 'Your application']) assert.ok(html.includes(s), s);
    assert.ok(!html.includes('Old seen notice'), 'seen notices are not on Overview');
    assert.match(html, /Notifications<span class="nav-badge" aria-label="1 unread">1</);
  });
  test('Notifications keeps everything, filters, and marks one or all as seen', async () => {
    const t = await setup();
    await t.ads.prepare('DELETE FROM adnet_notifications').run();
    await note(t, 'note-seen-0001', 'Old seen notice', true); await note(t, 'note-new-00001', 'Fresh unseen notice');
    const all = await (await t.send('GET', '/partner-ads/notifications', { cookie: t.cookie })).text();
    assert.ok(all.includes('Old seen notice') && all.includes('Fresh unseen notice'));
    const unread = await (await t.send('GET', '/partner-ads/notifications?filter=unread', { cookie: t.cookie })).text();
    assert.ok(unread.includes('Fresh unseen notice') && !unread.includes('Old seen notice'));
    const one = await t.send('POST', '/partner-ads/notifications/note-new-00001/read', { cookie: t.cookie, form: { back: 'overview' } });
    assert.equal(one.status, 302); assert.equal(one.headers.get('location'), '/partner-ads');
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_notifications WHERE read_at IS NULL').first()).n, 0);
    const after = await (await t.send('GET', '/partner-ads', { cookie: t.cookie })).text();
    assert.ok(!after.includes('Fresh unseen notice') && !/nav-badge" aria-label="\d+ unread/.test(after));
    const seen = await (await t.send('GET', '/partner-ads/notifications?filter=read', { cookie: t.cookie })).text();
    assert.ok(seen.includes('Fresh unseen notice'));
  });
  test('one partner cannot mark another partner\'s notice as seen', async () => {
    const t = await setup();
    await t.ads.prepare(`INSERT INTO adnet_notifications (id, partner_id, kind, title, created_at) VALUES ('other-note-0001', 'someone-else', 'test', 'Theirs', '2026-11-01 10:00:00')`).run();
    await t.send('POST', '/partner-ads/notifications/other-note-0001/read', { cookie: t.cookie, form: {} });
    assert.equal((await t.ads.prepare(`SELECT read_at FROM adnet_notifications WHERE id = 'other-note-0001'`).first()).read_at, null);
  });
  test('the email preference now lives on Notifications and still saves', async () => {
    const t = await setup();
    const r = await t.send('POST', '/partner-ads/preferences', { cookie: t.cookie, form: { email_notices: 'off', back: 'notifications' } });
    assert.equal(r.status, 302); assert.match(r.headers.get('location'), /^\/partner-ads\/notifications/);
    assert.equal((await t.ads.prepare('SELECT email_notices FROM adnet_partners WHERE id = ?').bind(t.partner.id).first()).email_notices, 'off');
  });
});
