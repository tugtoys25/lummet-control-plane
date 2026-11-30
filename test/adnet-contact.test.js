// Partner application: phone by country, preferred contact channel, terms acceptance, and the Turnstile slot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { DIAL, FORMATS, normalizePhone, normalizeContact } from '../worker/adnet/contact.js';
import { normalizeEmail } from '../worker/adnet/validate.js';
import { countries } from '../worker/views/pages/adnet-pickers.js';
import { renderRegister, renderPublicTerms } from '../worker/views/pages/adnet-partner.js';

test('every country has a dialling code and every example is a valid number', () => {
  for (const c of countries()) assert.match(DIAL[c.value] || '', /^\d{1,3}$/, c.value);
  for (const [country, f] of Object.entries(FORMATS)) assert.ok(normalizePhone(country, f[3]), `${country} ${f[3]}`);
});

test('phone numbers become E.164 for the chosen country', () => {
  for (const typed of ['788 123 456', '0788123456', '+250 788 123 456', '00250788123456', '250788123456', '(788) 123-456'])
    assert.equal(normalizePhone('RW', typed), '+250788123456', typed);
  assert.equal(normalizePhone('CI', '01 23 45 67 89'), '+2250123456789'); // the leading 0 belongs to the number
  assert.equal(normalizePhone('IT', '06 1234 5678'), '+390612345678');
  assert.equal(normalizePhone('GB', '07400 123456'), '+447400123456');
  for (const bad of ['', '12', '78812345', '7881234567890', 'call me', '+254712123456', '788<script>']) assert.equal(normalizePhone('RW', bad), null, bad);
});

test('each contact channel checks its own detail', () => {
  const c = (channel, value) => normalizeContact(channel, value, 'RW', normalizeEmail);
  assert.equal(c('telegram', 'https://t.me/ada_ads'), '@ada_ads');
  assert.equal(c('telegram', '0788123456'), '+250788123456');
  assert.equal(c('whatsapp', '+254 712 123456'), '+254712123456'); // may live in another country
  assert.equal(c('call', '788 123 456'), '+250788123456');
  assert.equal(c('email', ' Ada@Example.com '), 'ada@example.com');
  for (const [channel, value] of [['telegram', '@ab'], ['telegram', 'a b c d e'], ['whatsapp', 'ada'], ['call', ''], ['email', 'ada@'], ['sms', '788123456']]) assert.equal(c(channel, value), null, `${channel} ${value}`);
});

const application = (o = {}) => ({ email: 'rw@example.com', password: 'a-long-passphrase', display_name: 'Aline', country: 'RW', phone: '0788 123 456', contact_channel: 'telegram', contact_value: '@aline_ads', terms: 'on',
  strategy: 'A Telegram channel and a newsletter about local news.', accurate: 'on', channel_kind_0: 'telegram', channel_url_0: 'https://t.me/aline_ads', ...o });

test('stored with terms proof; refused without terms, phone or channel', async () => {
  const t = await setup();
  await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'registration_open', value: 'on' } });
  for (const [over, message] of [[{ terms: '' }, /Accept the Partner Ads terms/], [{ phone: '12' }, /valid phone number/], [{ contact_channel: '' }, /Choose how we should contact/], [{ contact_value: '!!' }, /Telegram username/]]) {
    const res = await t.send('POST', '/partner-ads/register', { form: application(over) });
    assert.equal(res.status, 422);
    assert.match(await res.text(), message);
  }
  await t.ads.prepare('DELETE FROM adnet_throttle').run(); // sign-ups are limited to five an hour per address
  assert.equal((await t.send('POST', '/partner-ads/register', { form: application() })).status, 200);
  const row = await t.ads.prepare(`SELECT * FROM adnet_partners WHERE email = 'rw@example.com'`).first();
  assert.deepEqual([row.phone, row.contact_channel, row.contact_value, row.terms_version], ['+250788123456', 'telegram', '@aline_ads', 'none-published']);
  assert.ok(row.terms_accepted_at);
  const detail = await (await t.staff('GET', `/platform/ads/partners/${row.id}`)).text();
  assert.match(detail, /href="tel:\+250788123456"/);
  assert.match(detail, /https:\/\/t\.me\/aline_ads/);
  assert.equal((await t.send('GET', '/partner-ads/partner-terms')).status, 200);
});

test('the form keeps entries on error, orders phone under country, and gives Turnstile its own space', () => {
  const html = renderRegister({ values: application(), errors: {}, turnstileSiteKey: 'k' });
  assert.ok(html.indexOf('name="country"') < html.indexOf('name="phone"') && html.indexOf('name="phone"') < html.indexOf('name="strategy"'));
  assert.match(html, /id="pa-dial"[^>]*>\+250</);
  assert.match(html, /value="telegram" required checked/);
  assert.match(html, /name="terms" value="on" required checked/);
  assert.match(html, /min-height:65px[\s\S]*data-size="flexible"/);
  assert.ok(html.indexOf('name="terms"') < html.indexOf('class="cf-turnstile') && html.indexOf('class="cf-turnstile') < html.indexOf('type="submit"'));
  const script = html.match(/<script nonce="[^"]*">\(function\(\)\{\nvar D=[\s\S]*?<\/script>/)[0];
  new Function(script.replace(/^<script[^>]*>|<\/script>$/g, '')); // parses
});

test('legal links point at the public site and are always shown', () => {
  const form = renderRegister({ values: {}, errors: {} });
  assert.match(form, /Partner Ads terms<\/a> and the <a href="https:/);
  assert.match(form, /<a href="https:\/\/lummet\.com\/privacy" target="_blank" rel="noopener">privacy notice<\/a>/);
  for (const html of [form, renderPublicTerms({ version: null }), renderPublicTerms({ version: { title: 'T', version: 1, body: 'b' } })]) assert.doesNotMatch(html, /\/legal\//);
  const terms = renderPublicTerms({ version: null });
  assert.match(terms, /href="https:\/\/lummet\.com\/terms">Lummet terms of service/); assert.match(terms, /href="https:\/\/lummet\.com\/privacy">privacy notice/);
});
