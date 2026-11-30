// Turnstile on partner sign-up and sign-in: on by default, switchable, never locks anyone out without keys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';

const widget = /class="cf-turnstile[^"]*" data-sitekey="site-key"/;
const form = (extra = {}) => ({ email: 'nobody@example.com', password: 'wrong-password-123', ...extra });
const on = async () => {
  const t = await setup();
  Object.assign(t.env, { TURNSTILE_SITE_KEY: 'site-key', TURNSTILE_SECRET_KEY: 'secret-key' });
  await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'registration_open', value: 'on' } });
  return t;
};
const csp = (res) => `${res.headers.get('content-security-policy')} ${res.headers.get('content-security-policy-report-only')}`;

test('on by default: both forms show the widget and the policy allows it', async () => {
  const t = await on();
  for (const path of ['/partner-ads/login', '/partner-ads/register']) {
    const res = await t.send('GET', path);
    assert.match(await res.text(), widget, path);
    assert.match(csp(res), /frame-src https:\/\/challenges\.cloudflare\.com/, path);
    assert.equal(res.headers.get('x-lummet-turnstile'), null);
  }
});

test('a missing or failed answer is refused; a good one goes on to the normal checks', async (ctx) => {
  const t = await on();
  let success = false;
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => (String(url).includes('siteverify')
    ? Response.json({ success, hostname: 'lummet.test' }) : real(url, init));
  ctx.after(() => { globalThis.fetch = real; });
  const count = async () => (await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_partners').first()).n;
  const before = await count();
  for (const path of ['/partner-ads/login', '/partner-ads/register']) {
    const missing = await t.send('POST', path, { form: form() });
    assert.equal(missing.status, 422, path);
    assert.match(await missing.text(), /security check/);
    assert.equal((await t.send('POST', path, { form: form({ 'cf-turnstile-response': 'bad' }) })).status, 422);
  }
  assert.equal(await count(), before);
  success = true;
  const res = await t.send('POST', '/partner-ads/login', { form: form({ 'cf-turnstile-response': 'good' }) });
  assert.doesNotMatch(await res.text(), /security check (failed|could not)|complete the security/);
});

test('staff can switch each form off; without keys it stays off', async () => {
  const t = await on();
  assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'turnstile_login', value: 'off' } })).status, 200);
  const login = await t.send('GET', '/partner-ads/login');
  assert.doesNotMatch(await login.text(), /cf-turnstile/);
  assert.doesNotMatch(csp(login), /challenges\.cloudflare/);
  assert.match(await (await t.send('GET', '/partner-ads/register')).text(), widget);
  delete t.env.TURNSTILE_SECRET_KEY;
  assert.doesNotMatch(await (await t.send('GET', '/partner-ads/register')).text(), /cf-turnstile/);
  assert.match(await (await t.staff('GET', '/platform/ads')).text(), /turnstile_register/);
});
