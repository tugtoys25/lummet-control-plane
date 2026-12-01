// Partner Ads payments: methods can be installed and uninstalled at any time. An uninstalled method is not offered to partners who do not
// use it yet; partners who already use it keep it (payouts included). "Stop completely" (retire) still blocks everyone.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { authenticateAdmin } from '../worker/auth.js';
import { FIXTURE_PASSWORDS } from './support/fixtures.js';
import { setPermission } from '../worker/rbac.js';
import { generateTotpCode } from '../worker/totp.js';
import { sweepMoney } from '../worker/adnet/earnings.js';

let seq = 0;
const SEPA_IBAN = 'DE89 3704 0044 0532 0130 00';
const GB_IBAN = 'GB82 WEST 1234 5698 7654 32';

async function ready({ earn = true } = {}) {
  const t = await setup();
  for (const [k, v] of [['hold_hours', '0'], ['payouts_go_live_ack', 'on'], ['payouts_enabled', 'on'], ['payout_min_micro', '0.05'], ['payout_details_delay_hours', '0'], ['payout_require_mfa', 'off']]) assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: k, value: v } })).status, 200, k);
  await t.staff('POST', '/api/platform/ads/rates/countries', { json: { country: 'US', tier_id: 'tier1' } });
  await t.staff('POST', '/api/platform/ads/rates/rules', { json: { scope: 'global', kind: 'tier', value: 'tier1', amount: '0.01', from: '2020-01-01' } });
  t.id = await t.activeCampaign();
  t.p = (method, path, form) => t.send(method, path, { cookie: t.cookie, form });
  t.install = (template, extra = {}) => t.staff('POST', '/platform/ads/payouts/methods/from-template', { form: { template, ...extra } });
  t.act = (id, verb, sid) => t.staff('POST', `/platform/ads/payouts/methods/${id}/${verb}`, { sid });
  t.method = (code) => t.ads.prepare('SELECT * FROM adnet_payout_methods WHERE code = ?').bind(code).first();
  t.msg = (r) => decodeURIComponent(r.headers.get('location'));
  t.earn = async (n) => { for (let i = 0; i < n; i++) { const id = `v-${++seq}-${Math.random().toString(36).slice(2, 8)}`; await t.ads.prepare(`INSERT INTO adnet_visits (id, link_id, partner_id, campaign_id, site_id, destination_path, ip_hash, country, device, status, landed_at, verified_at, rate_micro, rate_rule) VALUES (?, 'l', ?, ?, ?, '/x', ?, 'US', 'desktop', 'qualified', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 10000, 'r')`).bind(id, t.partner.id, t.id, t.siteId, `ip${seq}`).run(); } await sweepMoney(t.ads, { limit: 500 }); await sweepMoney(t.ads, { limit: 500 }); };
  t.setupMfa = async () => {
    const r = await t.p('POST', '/partner-ads/security/2fa/start', {}); const secret = /<code>([A-Z2-7]{16,})<\/code>/.exec(await r.text())[1];
    assert.equal((await t.p('POST', '/partner-ads/security/2fa/confirm', { code: await generateTotpCode(secret) })).status, 302); t.secret = secret;
  };
  t.fresh = async () => { await t.ads.prepare('UPDATE adnet_partner_mfa SET last_code = NULL, last_used_at = NULL').run(); return generateTotpCode(t.secret); };
  t.addSepa = async (m) => t.p('POST', '/partner-ads/payments/profiles', { method_id: m.id, f_account_name: 'Ada', f_iban: SEPA_IBAN, f_holder_country: 'DE', code: await t.fresh() });
  t.requestPayout = async () => { const pr = await t.ads.prepare(`SELECT * FROM adnet_payment_profiles WHERE partner_id = ? AND status = 'active'`).bind(t.partner.id).first(); return t.p('POST', '/partner-ads/payments/request', { profile_id: pr.id, code: await t.fresh() }); };
  await t.setupMfa();
  if (earn) await t.earn(10);
  return t;
}

describe('staff: install and uninstall at any time', () => {
  test('the page shows each template as not installed, installed or uninstalled, with the matching button', async () => {
    const t = await ready({ earn: false });
    let html = await (await t.staff('GET', '/platform/ads/payouts/methods')).text();
    assert.doesNotMatch(html, /methods\/[\w-]+\/uninstall/);
    await t.install('bank_sepa'); const m = await t.method('bank_sepa');
    html = await (await t.staff('GET', '/platform/ads/payouts/methods')).text();
    assert.ok(html.includes(`/payouts/methods/${m.id}/uninstall`)); assert.match(html, /Installed/);
    assert.equal((await t.act(m.id, 'uninstall')).status, 302);
    html = await (await t.staff('GET', '/platform/ads/payouts/methods')).text();
    assert.ok(html.includes(`/payouts/methods/${m.id}/install`)); assert.match(html, /Uninstalled/); assert.match(html, /nobody uses it/); assert.doesNotMatch(html, new RegExp(`methods/${m.id}/uninstall`));
  });

  test('uninstall and install are audited, repeatable at any time, and install brings a retired method back', async () => {
    const t = await ready({ earn: false });
    await t.install('wallet_paypal'); const m = await t.method('paypal');
    assert.match(t.msg(await t.act(m.id, 'uninstall')), /Uninstalled/);
    let row = await t.method('paypal'); assert.equal(row.accepting_new, 0); assert.equal(row.status, 'active');
    assert.match(t.msg(await t.act(m.id, 'uninstall')), /nothing_to_change/, 'twice does nothing');
    assert.match(t.msg(await t.act(m.id, 'install')), /Installed/);
    assert.equal((await t.method('paypal')).accepting_new, 1);
    await t.act(m.id, 'uninstall'); await t.act(m.id, 'retire'); assert.equal((await t.method('paypal')).status, 'retired');
    assert.match(t.msg(await t.act(m.id, 'install')), /Installed/);
    row = await t.method('paypal'); assert.equal(row.status, 'active'); assert.equal(row.accepting_new, 1);
    const log = (await t.ads.prepare(`SELECT old_value, new_value FROM adnet_audit WHERE action = 'payout_method.availability' ORDER BY id`).all()).results;
    assert.deepEqual(log.map((r) => `${r.old_value}>${r.new_value}`), ['installed>uninstalled', 'uninstalled>installed', 'installed>uninstalled', 'uninstalled>installed']);
    assert.match(t.msg(await t.act(crypto.randomUUID(), 'install')), /nothing_to_change/, 'an unknown method changes nothing');
  });

  test('installing a template again (one click or the recommended set) restores the uninstalled method instead of failing', async () => {
    const t = await ready({ earn: false });
    await t.install('recommended'); const m = await t.method('bank_sepa');
    await t.act(m.id, 'uninstall');
    const r = t.msg(await t.install('bank_sepa')); assert.match(r, /1 method added \(1 installed again\)/);
    assert.equal((await t.method('bank_sepa')).accepting_new, 1); assert.equal((await t.method('bank_sepa')).id, m.id, 'the same method, not a copy');
    await t.act(m.id, 'uninstall');
    assert.match(t.msg(await t.install('recommended')), /1 method added \(1 installed again\), 6 already existed/);
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_payout_methods').first()).n, 7);
  });

  test('only staff who may update payments can do it', async () => {
    const t = await ready({ earn: false });
    await t.install('bank_sepa'); const m = await t.method('bank_sepa');
    const sid = (await authenticateAdmin(t.env, 'staffNone@example.com', FIXTURE_PASSWORDS.staffNone, 'ip-9')).sessionId;
    assert.equal((await t.act(m.id, 'uninstall', sid)).status, 403);
    const id = (await t.db.prepare(`SELECT id FROM lummet_admins WHERE email = 'staffNone@example.com'`).first()).id;
    await setPermission(t.env, id, 'platform', 'adnet_payouts', 'read', true);
    assert.equal((await t.act(m.id, 'uninstall', sid)).status, 403, 'read is not enough');
    await setPermission(t.env, id, 'platform', 'adnet_payouts', 'update', true);
    assert.equal((await t.act(m.id, 'uninstall', sid)).status, 302);
  });
});

describe('partners: an uninstalled method keeps whoever already uses it', () => {
  test('nobody new can choose it: it is not offered and adding details is refused', async () => {
    const t = await ready({ earn: false });
    await t.install('bank_sepa'); await t.install('wallet_paypal'); const sepa = await t.method('bank_sepa'); const paypal = await t.method('paypal');
    await t.act(sepa.id, 'uninstall');
    const picker = await (await t.p('GET', '/partner-ads/payments?tab=methods')).text();
    assert.ok(!picker.includes(`payments?method=${sepa.id}`), 'not offered'); assert.ok(picker.includes(`payments?method=${paypal.id}`), 'the others are');
    const refused = await t.addSepa(sepa); assert.notEqual(t.msg(refused), '/partner-ads/payments', 'refused with a message');
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_payment_profiles').first()).n, 0, 'nothing stored');
    await t.act(sepa.id, 'install');
    assert.equal((await t.addSepa(sepa)).status, 302, 'installed again: works');
  });

  test('a partner who already uses it still sees it, can add more details for it and can request and be paid a payout', async () => {
    const t = await ready();
    await t.install('bank_sepa'); const m = await t.method('bank_sepa');
    assert.equal((await t.addSepa(m)).status, 302);
    await t.act(m.id, 'uninstall');
    const page = await (await t.p('GET', '/partner-ads/payments?tab=methods')).text();
    assert.match(page, /••••3000/, 'their saved details are still there');
    assert.ok(page.includes(`payments?method=${m.id}`), 'and the method is still offered to them');
    assert.equal((await t.addSepa(m)).status, 302, 'they can add new details for it');
    assert.doesNotMatch(await (await t.p('GET', '/partner-ads/payments?tab=methods')).text(), /payment_details_not_usable|not usable/i);
    const req = await t.requestPayout(); assert.equal(req.status, 302, await req.text());
    const payout = await t.ads.prepare('SELECT * FROM adnet_payout_requests').first(); assert.ok(payout); assert.equal(payout.method_id, m.id);
    const list = await (await t.staff('GET', '/platform/ads/payouts/methods')).text(); assert.match(list, /1 partner still uses it|2 partners still use it/);
  });

  test('"Stop completely" (retire) still blocks the partners who use it, and install brings them back', async () => {
    const t = await ready();
    await t.install('bank_sepa'); const m = await t.method('bank_sepa'); assert.equal((await t.addSepa(m)).status, 302);
    await t.act(m.id, 'retire');
    await t.requestPayout();
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_payout_requests').first()).n, 0, 'no payout while stopped completely');
    assert.equal((await t.act(m.id, 'install')).status, 302);
    await t.requestPayout();
    assert.equal((await t.ads.prepare('SELECT COUNT(*) AS n FROM adnet_payout_requests').first()).n, 1, 'and one once it is installed again');
  });
});
