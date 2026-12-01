// Partner Ads: forgot password and reset password.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { decryptSecret, aadFor } from '../worker/crypto.js';
import { validateResetPassword } from '../worker/adnet/validate.js';

const EMAIL = 'ada@example.com';
const OLD = 'a-long-passphrase';
const NEW = 'a-brand-new-passphrase';
const sameHtml = async (r) => (await r.text()).replace(/nonce="[^"]+"/g, 'nonce="-"');

async function ready({ portal = true } = {}) {
  const t = await setup();
  if (portal) t.env.PORTAL_BASE_URL = 'https://app.test';
  t.forgot = (email = EMAIL, ip = '2.2.2.2') => t.send('POST', '/partner-ads/forgot-password', { form: { email }, ip });
  t.reset = (token, next = NEW, confirm = next, ip = '3.3.3.3') => t.send('POST', '/partner-ads/reset-password', { form: { token, next, confirm }, ip });
  t.mails = async () => (await t.env.LUMMET_DB.prepare(`SELECT * FROM email_outbox WHERE template = 'password_reset' ORDER BY created_at, rowid`).all()).results;
  t.tokenFrom = async (row) => {
    const body = JSON.parse(await decryptSecret(t.env, row.body_encrypted, row.body_iv, aadFor('email_outbox', row.id, 'body_encrypted')));
    const m = body.text.match(/https:\/\/app\.test\/partner-ads\/reset-password\?token=([A-Za-z0-9_-]{43})/);
    assert.ok(m, 'the email carries a reset link');
    return m[1];
  };
  t.lastToken = async () => t.tokenFrom((await t.mails()).at(-1));
  t.loginStatus = async (password) => (await t.send('POST', '/partner-ads/login', { form: { email: EMAIL, password }, ip: '9.9.9.9' })).status;
  return t;
}

describe('forgot password', () => {
  test('the sign-in page links to it and the form is public', async () => {
    const t = await ready();
    assert.match(await (await t.send('GET', '/partner-ads/login')).text(), /href="\/partner-ads\/forgot-password"/);
    const r = await t.send('GET', '/partner-ads/forgot-password');
    assert.equal(r.status, 200); assert.match(await r.text(), /name="email"/);
  });

  test('a known and an unknown address get the same answer; only the known one gets an email, with a link that works once', async () => {
    const t = await ready();
    const known = await t.forgot(EMAIL);
    const unknown = await t.forgot('nobody@example.com');
    assert.equal(known.status, 200); assert.equal(unknown.status, 200);
    assert.equal(await sameHtml(known), await sameHtml(unknown));
    const mails = await t.mails();
    assert.equal(mails.length, 1); assert.equal(mails[0].to_email, EMAIL);
    const token = await t.lastToken();
    // only the hash is stored: the token appears nowhere in the database
    const row = await t.ads.prepare('SELECT * FROM adnet_password_resets').first();
    assert.ok(row); assert.notEqual(row.token_hash, token); assert.match(row.token_hash, /^[0-9a-f]{64}$/);
    assert.ok(!JSON.stringify(row).includes(token));
    assert.ok(await t.ads.prepare(`SELECT 1 FROM adnet_audit WHERE action = 'partner.password_reset_requested'`).first());
  });

  test('works while the partner is pending, ignores a closed account and malformed input, and needs no email setting', async () => {
    const t = await ready();
    await t.ads.prepare(`UPDATE adnet_partners SET status = 'disabled'`).run();
    assert.equal((await t.forgot(EMAIL)).status, 200);
    assert.equal((await t.forgot('not-an-email')).status, 200);
    assert.equal((await t.mails()).length, 0, 'a closed account gets nothing');
    await t.ads.prepare(`UPDATE adnet_partners SET status = 'pending'`).run();
    assert.equal((await t.forgot(EMAIL, '2.2.2.3')).status, 200);
    assert.equal((await t.mails()).length, 1);
  });

  test('without PORTAL_BASE_URL nothing is queued (the link is never built from the request Host) and the answer does not change', async () => {
    const t = await ready({ portal: false });
    assert.equal((await t.forgot(EMAIL)).status, 200);
    assert.equal((await t.mails()).length, 0);
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_password_resets').first()).n, 0);
  });

  test('a new request replaces the earlier link; requests are throttled per address', async () => {
    const t = await ready();
    await t.forgot(EMAIL, '2.2.2.1'); const first = await t.lastToken();
    await t.forgot(EMAIL, '2.2.2.2'); const second = await t.lastToken();
    assert.notEqual(first, second);
    assert.equal((await t.send('GET', `/partner-ads/reset-password?token=${first}`)).status, 400, 'the earlier link is gone');
    assert.equal((await t.send('GET', `/partner-ads/reset-password?token=${second}`)).status, 200);
    await t.forgot(EMAIL, '2.2.2.3');
    const limited = await t.forgot(EMAIL, '2.2.2.4');
    assert.equal(limited.status, 429); assert.match(await limited.text(), /Too many attempts/);
    assert.equal((await t.mails()).length, 3, 'the fourth asked for nothing');
  });
});

describe('reset password', () => {
  test('the page needs a live link, is not cached and sends no Referer', async () => {
    const t = await ready();
    await t.forgot(); const token = await t.lastToken();
    const ok = await t.send('GET', `/partner-ads/reset-password?token=${token}`);
    assert.equal(ok.status, 200); assert.equal(ok.headers.get('referrer-policy'), 'no-referrer'); assert.match(ok.headers.get('cache-control'), /no-store/);
    assert.match(await ok.text(), /name="next"/);
    for (const bad of ['', 'x', 'A'.repeat(43), "'><script>"]) {
      const r = await t.send('GET', `/partner-ads/reset-password?token=${encodeURIComponent(bad)}`);
      assert.equal(r.status, 400); assert.match(await r.text(), /not valid/);
    }
  });

  test('a good reset changes the password, ends every session, uses the link up and notifies the partner', async () => {
    const t = await ready();
    assert.equal((await t.send('GET', '/partner-ads', { cookie: t.cookie })).status, 200);
    await t.forgot(); const token = await t.lastToken();
    const r = await t.reset(token);
    assert.equal(r.status, 302); assert.equal(r.headers.get('location'), '/partner-ads/login?reset=1');
    assert.equal(await t.loginStatus(OLD), 401); assert.equal(await t.loginStatus(NEW), 302);
    assert.equal((await t.send('GET', '/partner-ads', { cookie: t.cookie })).status, 302, 'the old session is gone');
    assert.equal((await t.reset(token, 'another-passphrase-1')).status, 400, 'the link works once');
    assert.equal(await t.loginStatus('another-passphrase-1'), 401);
    assert.ok(await t.ads.prepare(`SELECT 1 FROM adnet_audit WHERE action = 'partner.password_reset'`).first());
    assert.ok(await t.ads.prepare(`SELECT 1 FROM adnet_notifications WHERE kind = 'partner.password_changed' AND title = 'Your password was reset'`).first());
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_password_resets').first()).n, 0);
    assert.match(await (await t.send('GET', '/partner-ads/login?reset=1')).text(), /Your password was changed/);
  });

  test('a bad new password is explained and the link stays usable', async () => {
    const t = await ready();
    await t.forgot(); const token = await t.lastToken();
    for (const [next, confirm, re] of [['short', 'short', /at least 10/], [NEW, NEW + 'x', /do not match/], [EMAIL + 'x'.repeat(0), EMAIL, /differ from the email/]]) {
      const r = await t.reset(token, next, confirm);
      assert.equal(r.status, 422); assert.match(await r.text(), re);
    }
    assert.equal(await t.loginStatus(OLD), 302, 'nothing changed');
    assert.equal((await t.reset(token)).status, 302);
  });

  test('an expired link, a forged token and a closed account are refused', async () => {
    const t = await ready();
    await t.forgot(); const token = await t.lastToken();
    await t.ads.prepare(`UPDATE adnet_password_resets SET expires_at = '2000-01-01T00:00:00Z'`).run();
    assert.equal((await t.reset(token)).status, 400);
    assert.equal((await t.reset('A'.repeat(43))).status, 400);
    assert.equal(await t.loginStatus(OLD), 302);
    await t.forgot(EMAIL, '2.2.2.7'); const fresh = await t.lastToken();
    await t.ads.prepare(`UPDATE adnet_partners SET status = 'disabled'`).run();
    assert.equal((await t.reset(fresh)).status, 400);
  });

  test('two requests with the same link: exactly one wins', async () => {
    const t = await ready();
    await t.forgot(); const token = await t.lastToken();
    const results = await Promise.all([t.reset(token, 'first-new-passphrase', 'first-new-passphrase', '4.4.4.1'), t.reset(token, 'second-new-passphrase', 'second-new-passphrase', '4.4.4.2')]);
    assert.deepEqual(results.map((r) => r.status).sort(), [302, 400]);
  });

  test('a reset also clears the sign-in lockout for that address', async () => {
    const t = await ready();
    for (let i = 0; i < 9; i++) await t.send('POST', '/partner-ads/login', { form: { email: EMAIL, password: 'wrong-' + i }, ip: '8.8.8.' + i });
    assert.equal(await t.loginStatus(OLD), 429, 'locked out');
    await t.forgot(); const token = await t.lastToken();
    assert.equal((await t.reset(token)).status, 302);
    assert.equal(await t.loginStatus(NEW), 302, 'can sign in again');
  });

  test('the password rule has no current-password field', () => {
    assert.deepEqual(validateResetPassword({ next: NEW, confirm: NEW }, EMAIL), { ok: true });
    assert.equal(validateResetPassword({ next: 'x'.repeat(201), confirm: 'x'.repeat(201) }, EMAIL).errors.next, 'password_too_long');
  });
});

describe('security check (Turnstile)', () => {
  const widget = /class="cf-turnstile[^"]*" data-sitekey="site-key"/;
  test('both forms show it by default, refuse a missing or failed answer without using the link up, and staff can switch it off', async (ctx) => {
    const t = await ready();
    await t.forgot(); const token = await t.lastToken();
    Object.assign(t.env, { TURNSTILE_SITE_KEY: 'site-key', TURNSTILE_SECRET_KEY: 'secret-key' });
    let success = false;
    const real = globalThis.fetch;
    globalThis.fetch = async (url, init) => (String(url).includes('siteverify') ? Response.json({ success, hostname: 'lummet.test' }) : real(url, init));
    ctx.after(() => { globalThis.fetch = real; });
    assert.match(await (await t.send('GET', '/partner-ads/forgot-password')).text(), widget);
    assert.match(await (await t.send('GET', `/partner-ads/reset-password?token=${token}`)).text(), widget);
    const mails = (await t.mails()).length;
    const hashBefore = (await t.ads.prepare('SELECT password_hash FROM adnet_partners').first()).password_hash;
    const missing = await t.forgot('ada@example.com', '5.5.5.5');
    assert.equal(missing.status, 422); assert.match(await missing.text(), /security check/);
    assert.equal((await t.mails()).length, mails, 'no email without the check');
    const noCheck = await t.reset(token);
    assert.equal(noCheck.status, 422); assert.match(await noCheck.text(), /security check/);
    assert.equal((await t.ads.prepare('SELECT password_hash FROM adnet_partners').first()).password_hash, hashBefore, 'password unchanged');
    success = true;
    const good = await t.send('POST', '/partner-ads/reset-password', { form: { token, next: NEW, confirm: NEW, 'cf-turnstile-response': 'good' } });
    assert.equal(good.status, 302, 'the link was still usable after the refused attempts');
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'turnstile_reset', value: 'off' } })).status, 200);
    assert.doesNotMatch(await (await t.send('GET', '/partner-ads/forgot-password')).text(), /cf-turnstile/);
    assert.equal((await t.forgot(EMAIL, '5.5.5.6')).status, 200, 'no answer needed once switched off');
    assert.match(await (await t.staff('GET', '/platform/ads')).text(), /turnstile_reset/);
  });
});
