// test/adnet-payout-forms.test.js: ready-made payment methods and typed payment-detail forms (Partner Ads payouts), the clearer two-factor
// pages, and the shared table/earnings widgets. Nothing here changes how payouts are requested, approved or paid.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { generateTotpCode } from '../worker/totp.js';
import { ibanValid, abaValid, checkValue, validateFieldList, normalizeField } from '../worker/adnet/payout-fields.js';
import { TEMPLATES, RECOMMENDED, templateToMethod, getTemplate } from '../worker/adnet/payout-templates.js';
import { parseFieldSpec, fieldSpecText, validateDetails, readFields } from '../worker/adnet/payouts.js';

const SEPA_IBAN = 'DE89 3704 0044 0532 0130 00';
const TRON = 'TQrY8tryqsYVCYS3MFbtffiPp2ccyn4STm';
const EVM = '0x52908400098527886E0F7030069857D2E4169EE7';

async function ready({ requireMfa = false } = {}) {
  const t = await setup();
  const settings = [['payouts_go_live_ack', 'on'], ['payouts_enabled', 'on'], ['payout_details_delay_hours', '0'], ['payout_require_mfa', requireMfa ? 'on' : 'off']];
  for (const [k, v] of settings) assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: k, value: v } })).status, 200, k);
  t.p = (method, path, form) => t.send(method, path, { cookie: t.cookie, form });
  t.install = (template, extra = {}) => t.staff('POST', '/platform/ads/payouts/methods/from-template', { form: { template, ...extra } });
  t.methodByCode = (code) => t.ads.prepare('SELECT * FROM adnet_payout_methods WHERE code = ?').bind(code).first();
  t.setupMfa = async () => {
    const r = await t.p('POST', '/partner-ads/security/2fa/start', {}); const secret = /<code>([A-Z2-7]{16,})<\/code>/.exec(await r.text())[1];
    assert.equal((await t.p('POST', '/partner-ads/security/2fa/confirm', { code: await generateTotpCode(secret) })).status, 302);
    t.secret = secret; return secret;
  };
  t.fresh = async () => { await t.ads.prepare('UPDATE adnet_partner_mfa SET last_code = NULL, last_used_at = NULL').run(); return generateTotpCode(t.secret); };
  return t;
}

describe('field types', () => {
  test('IBAN, ABA, phone, sort code, IFSC, SWIFT and crypto addresses are checked and tidied', () => {
    assert.ok(ibanValid(SEPA_IBAN)); assert.ok(!ibanValid('DE89 3704 0044 0532 0130 01')); assert.ok(!ibanValid('DE89 3704 0044 0532 01')); assert.ok(ibanValid('GB82 WEST 1234 5698 7654 32'));
    assert.ok(abaValid('021000021')); assert.ok(!abaValid('021000022'));
    const v = (type, raw, extra = {}, all = {}) => checkValue({ type, required: true, max: 120, ...extra }, raw, all);
    assert.deepEqual(v('iban', SEPA_IBAN, { max: 34 }), { value: 'DE89370400440532013000' });
    assert.equal(v('iban', 'DE89 3704 0044 0532 0130 01').error, 'invalid_iban');
    assert.deepEqual(v('phone', '+254 712-345 678', { max: 20 }), { value: '+254712345678' });
    assert.equal(v('phone', '0712345678', { max: 20 }).error, 'phone_needs_country_code');
    assert.deepEqual(v('sort_code', '20 00 00', { max: 8 }), { value: '20-00-00' });
    assert.equal(v('ifsc', 'hdfc0001234').value, 'HDFC0001234'); assert.equal(v('ifsc', 'HDFC1001234').error, 'invalid_ifsc');
    assert.equal(v('swift', 'deutdeff').value, 'DEUTDEFF'); assert.equal(v('swift', 'DEUT').error, 'invalid_swift');
    assert.equal(v('email', ' Ada@Example.COM ').value, 'ada@example.com'); assert.equal(v('email', 'nope').error, 'invalid_email');
    assert.equal(v('country', 'de').value, 'DE'); assert.equal(v('country', 'ZZ').error, 'invalid_country');
    assert.equal(v('select', 'x', { options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }).error, 'invalid_choice');
    const addr = { type: 'crypto_address', required: true, max: 120, network_field: 'network' };
    assert.equal(checkValue(addr, TRON, { network: 'trc20' }).value, TRON); assert.equal(checkValue(addr, EVM, { network: 'erc20' }).value, EVM);
    assert.equal(checkValue(addr, EVM, { network: 'trc20' }).error, 'invalid_address', 'an EVM address on Tron is refused');
    assert.equal(checkValue(addr, TRON, { network: 'erc20' }).error, 'invalid_address');
    assert.equal(v('text', '').error, 'required'); assert.deepEqual(v('text', '', { required: false }), { value: '' }); assert.equal(v('text', 'x'.repeat(10), { max: 5 }).error, 'too_long');
  });
  test('older four-column methods behave exactly as before', () => {
    const spec = parseFieldSpec('account | Account number | yes | 40\nholder | Account holder | no | 80');
    assert.deepEqual(spec.fields, [{ key: 'account', label: 'Account number', required: true, max: 40 }, { key: 'holder', label: 'Account holder', required: false, max: 80 }]);
    assert.equal(fieldSpecText(spec.fields), 'account | Account number | yes | 40\nholder | Account holder | no | 80');
    assert.deepEqual(validateDetails(spec.fields, { f_account: 'GB82 WEST', f_holder: '' }), { ok: true, values: { account: 'GB82 WEST' } });
    assert.deepEqual(validateDetails(spec.fields, { f_account: '' }).errors, { account: 'required' });
    assert.equal(validateDetails(spec.fields, { f_account: 'x'.repeat(41) }).errors.account, 'too_long');
  });
  test('the text form accepts type, help and choices, and round-trips', () => {
    const r = parseFieldSpec('net | Network | yes | 20 | select | Pick one | trc20=Tron; erc20=Ethereum\naddr | Address | yes | 120 | crypto_address:net | Paste it');
    assert.ok(r.ok, r.error); assert.equal(r.fields[1].network_field, 'net'); assert.equal(r.fields[0].options.length, 2);
    assert.deepEqual(parseFieldSpec(fieldSpecText(r.fields)).fields, r.fields);
    assert.equal(parseFieldSpec('ab | A | yes | 10 | nonsense').ok, false);
    assert.equal(parseFieldSpec('addr | Address | yes | 120 | crypto_address:net').ok, false, 'an address field needs its network choice first');
    assert.equal(parseFieldSpec('ab | A | yes | 10 | select | h | only').ok, false, 'a select needs two choices');
    assert.equal(parseFieldSpec(Array.from({ length: 17 }, (_, i) => `f${i}x | F${i}`).join('\n')).ok, false);
  });
  test('every template is a valid method and its own sample answers pass', () => {
    assert.ok(TEMPLATES.length >= 15); const codes = new Set(), ids = new Set();
    for (const t of TEMPLATES) {
      assert.ok(!codes.has(t.code) && !ids.has(t.id), `unique ${t.id}`); codes.add(t.code); ids.add(t.id);
      const m = templateToMethod(t); assert.ok(m.ok, `${t.id}: ${m.error}`); assert.ok(m.method.fields.length >= 2 && m.method.fields.length <= 16);
      assert.ok(/^[a-z][a-z0-9_]{2,29}$/.test(m.method.code), t.id);
      assert.ok(validateFieldList(m.method.fields).ok);
      for (const f of m.method.fields) assert.deepEqual(normalizeField(f), f, `${t.id}.${f.key} is already normalized`);
    }
    for (const id of RECOMMENDED) assert.ok(getTemplate(id), id);
  });
  test('the SEPA, US and USDT templates accept real-looking answers and refuse typos', () => {
    const sepa = readFields(JSON.stringify(templateToMethod(getTemplate('bank_sepa')).method.fields));
    assert.equal(validateDetails(sepa, { f_account_name: 'Ada', f_iban: SEPA_IBAN, f_holder_country: 'DE' }).ok, true);
    assert.equal(validateDetails(sepa, { f_account_name: 'Ada', f_iban: 'DE89 3704 0044 0532 0130 09', f_holder_country: 'DE' }).errors.iban, 'invalid_iban');
    const usdt = templateToMethod(getTemplate('crypto_usdt')).method.fields;
    assert.equal(validateDetails(usdt, { f_network: 'trc20', f_address: TRON }).ok, true);
    assert.equal(validateDetails(usdt, { f_network: 'trc20', f_address: EVM }).errors.address, 'invalid_address');
    assert.equal(validateDetails(usdt, { f_network: 'unknown', f_address: TRON }).errors.network, 'invalid_choice');
  });
});

describe('staff: methods', () => {
  test('the page lists templates; one click installs; the recommended set installs once and skips what exists', async () => {
    const t = await ready();
    const page = await t.staff('GET', '/platform/ads/payouts/methods'); assert.equal(page.status, 200);
    const html = await page.text(); assert.match(html, /Bank transfer \(international wire, SWIFT\)/); assert.match(html, /Install the recommended set/); assert.match(html, /No payment methods yet/);
    let r = await t.install('bank_sepa'); assert.equal(r.status, 302); assert.ok(await t.methodByCode('bank_sepa'));
    r = await t.install('bank_sepa'); assert.match(decodeURIComponent(r.headers.get('location')), /already_used/i);
    r = await t.install('recommended'); assert.match(decodeURIComponent(r.headers.get('location')), /6 methods added, 1 already existed/);
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_payout_methods').first()).n, RECOMMENDED.length);
    assert.match(decodeURIComponent((await t.install('recommended')).headers.get('location')), /already_exist/i);
    const m = await t.methodByCode('bank_wire'); assert.ok(JSON.parse(m.fields).some((f) => f.type === 'swift'));
    const after = await (await t.staff('GET', '/platform/ads/payouts/methods')).text(); assert.match(after, /Preview the partner form/); assert.match(after, /Installed/);
  });
  test('customise before installing; bad input is refused; the API takes a field list as JSON', async () => {
    const t = await ready();
    assert.equal((await t.staff('GET', '/platform/ads/payouts/methods?template=crypto_usdt')).status, 200);
    let r = await t.install('crypto_usdt', { code: 'tether', name: 'Tether payout', min: '25', fee_note: 'Sender pays network fees', sort: '3' }); assert.equal(r.status, 302);
    const m = await t.methodByCode('tether'); assert.equal(m.name, 'Tether payout'); assert.equal(m.min_micro, 25000000); assert.equal(m.sort, 3);
    assert.match(decodeURIComponent((await t.install('nope')).headers.get('location')), /unknown_template/);
    assert.match(decodeURIComponent((await t.install('wallet_wise', { code: 'Bad Code' })).headers.get('location')), /code_lowercase/);
    assert.match(decodeURIComponent((await t.install('wallet_wise', { min: 'abc' })).headers.get('location')), /minimum_must_be_dollars/);
    const api = (fields, code) => t.staff('POST', '/api/platform/ads/payouts/methods', { json: { code, name: 'Custom', kind: 'wallet', fields } });
    assert.equal((await api([{ key: 'email', label: 'Email', type: 'email', required: true, max: 80 }], 'custom_a')).status, 200);
    assert.equal((await api([{ key: 'email', label: 'Email', type: 'email' }, { key: 'email', label: 'Again' }], 'custom_b')).status, 422);
    assert.equal((await api([], 'custom_c')).status, 422);
    const api2 = await t.staff('POST', '/api/platform/ads/payouts/methods/from-template', { json: { template: 'wallet_paypal', code: 'pp2' } }); assert.equal(api2.status, 200);
  });
});

describe('partner: forms', () => {
  test('a grouped, typed form is shown; mistakes are explained per field; a correct answer is stored encrypted and tidied', async () => {
    const t = await ready(); await t.install('bank_sepa'); const m = await t.methodByCode('bank_sepa');
    const picker = await (await t.p('GET', '/partner-ads/payments?tab=methods')).text(); assert.match(picker, /Add payment details/); assert.match(picker, new RegExp(`payments\\?method=${m.id}`)); assert.match(picker, /Bank transfer/);
    const form = await (await t.p('GET', `/partner-ads/payments?method=${m.id}`)).text();
    assert.match(form, /<legend>Bank<\/legend>/); assert.match(form, /name="f_iban"/); assert.match(form, /autocapitalize="characters"/); assert.match(form, /<select id="f_holder_country"/); assert.match(form, /Confirm it is you/);
    const bad = await t.p('POST', '/partner-ads/payments/profiles', { method_id: m.id, f_account_name: 'Ada', f_iban: 'DE89 3704 0044 0532 0130 01', f_holder_country: 'DE', password: 'a-long-passphrase' });
    assert.equal(bad.status, 422); const body = await bad.text(); assert.match(body, /That IBAN is not valid/); assert.ok(body.includes('value="DE89 3704 0044 0532 0130 01"'), 'what was typed is kept'); assert.ok(!/name="password"[^>]*value=/.test(body));
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_payment_profiles').first()).n, 0);
    const ok = await t.p('POST', '/partner-ads/payments/profiles', { method_id: m.id, f_account_name: 'Ada', f_iban: SEPA_IBAN, f_holder_country: 'de', password: 'a-long-passphrase' });
    assert.equal(ok.status, 302);
    const pr = await t.ads.prepare('SELECT * FROM adnet_payment_profiles').first();
    assert.ok(!pr.details_enc.includes('DE89') && pr.hint.startsWith('••••')); assert.equal(pr.hint, '••••3000');
    const page = await (await t.p('GET', '/partner-ads/payments?tab=methods')).text(); assert.ok(!page.includes('DE89') && page.includes('••••3000')); assert.match(page, /Waiting period|Ready to use/);
  });
  test('crypto: the address is matched to the chosen network', async () => {
    const t = await ready(); await t.install('crypto_usdt'); const m = await t.methodByCode('usdt');
    const send = (f) => t.p('POST', '/partner-ads/payments/profiles', { method_id: m.id, password: 'a-long-passphrase', ...f });
    const wrong = await send({ f_network: 'trc20', f_address: EVM }); assert.equal(wrong.status, 422); assert.match(await wrong.text(), /does not match the network/);
    assert.equal((await send({ f_network: 'erc20', f_address: TRON })).status, 422);
    assert.equal((await send({ f_network: 'trc20', f_address: TRON })).status, 302);
  });
  test('mobile money needs a country code; select values cannot be invented', async () => {
    const t = await ready(); await t.install('mobile_money_africa'); const m = await t.methodByCode('momo_africa');
    const base = { method_id: m.id, password: 'a-long-passphrase', f_account_name: 'Ada', f_operator: 'M-Pesa', f_country: 'KE' };
    const local = await t.p('POST', '/partner-ads/payments/profiles', { ...base, f_phone: '0712 345 678' }); assert.equal(local.status, 422); assert.match(await local.text(), /country code/);
    assert.equal((await t.p('POST', '/partner-ads/payments/profiles', { ...base, f_operator: 'Evil Pay', f_phone: '+254712345678' })).status, 422);
    assert.equal((await t.p('POST', '/partner-ads/payments/profiles', { ...base, f_phone: '+254 712 345 678' })).status, 302);
  });
});

describe('two-factor and the shared widgets', () => {
  test('the setup page has a QR code and the typed key; the payments page says whether it is on or required', async () => {
    const t = await ready();
    let page = await (await t.p('GET', '/partner-ads/payments')).text(); assert.match(page, /Two-factor protection/); assert.match(page, /Recommended/);
    const start = await (await t.p('POST', '/partner-ads/security/2fa/start', {})).text();
    assert.match(start, /<svg[^>]*role="img"/); assert.match(start, /<code>[A-Z2-7]{16,}<\/code>/); assert.match(start, /Finish setup/);
    await t.setupMfa();
    page = await (await t.p('GET', '/partner-ads/payments')).text(); assert.match(page, /Two-factor protection <span class="chip ok">On/);
    assert.match(await (await t.p('GET', '/partner-ads/security')).text(), /Turn off two-factor/);
  });
  test('when two-factor is required the pages say so and adding details is refused without it', async () => {
    const t = await ready({ requireMfa: true }); await t.install('wallet_paypal'); const m = await t.methodByCode('paypal');
    assert.match(await (await t.p('GET', '/partner-ads/payments')).text(), /Required/);
    assert.match(await (await t.p('GET', '/partner-ads/security')).text(), /Required for payouts/);
    const r = await t.p('POST', '/partner-ads/payments/profiles', { method_id: m.id, f_email: 'ada@example.com', f_account_name: 'Ada', f_country: 'GB', password: 'a-long-passphrase' });
    assert.match(decodeURIComponent(r.headers.get('location') || ''), /two-factor/i);
    await t.setupMfa();
    const ok = await t.p('POST', '/partner-ads/payments/profiles', { method_id: m.id, f_email: 'Ada@Example.com', f_account_name: 'Ada', f_country: 'GB', code: await t.fresh() }); assert.equal(ok.status, 302);
  });
  test('tables are filterable and sortable (script carries the page nonce) and empty states explain what to do', async () => {
    const t = await ready(); const html = await (await t.p('GET', '/partner-ads/payments?tab=history')).text();
    assert.match(html, /No payouts yet/); assert.match(await (await t.p('GET', '/partner-ads/payments?tab=methods')).text(), /No payment details yet/);
    const m = await t.p('GET', '/platform/ads/payouts/methods'.replace('/platform', '/partner-ads')); assert.ok([200, 404, 302].includes(m.status));
    const staff = await t.staff('GET', '/platform/ads/payouts/methods'); const sh = await staff.text(); assert.equal(sh.includes('lnt'), false, 'no unresolved nonce placeholder');
    await t.install('recommended'); const listed = await t.staff('GET', '/platform/ads/payouts/methods'); const lh = await listed.text();
    assert.match(lh, /<table class="dt" data-dt="dt\d+"/); assert.match(lh, /data-sort="text"/); assert.match(lh, /data-dt-filter/);
    const nonce = /<script nonce="([^"]+)">\(function\(\)\{document\.querySelectorAll\('table\[data-dt\]'\)/.exec(lh)?.[1]; assert.ok(nonce, 'table script present'); const csp = (listed.headers.get('content-security-policy') || '') + (listed.headers.get('content-security-policy-report-only') || ''); assert.ok(csp.includes(`'nonce-${nonce}'`), 'the script nonce is the one the policy allows');
  });
  test('the overview shows pending, available and paid money as one bar, and nudges two-factor', async () => {
    const t = await ready(); const home = await (await t.p('GET', '/partner-ads')).text();
    assert.match(home, /Pending, available and paid/); assert.match(home, /class="ebar"/); assert.match(home, /turn on two-factor protection/);
    await t.setupMfa(); assert.ok(!/turn on two-factor protection/.test(await (await t.p('GET', '/partner-ads')).text()));
  });
});
