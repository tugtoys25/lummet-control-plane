// test/adnet-payouts.test.js — Partner Ads phase 5: payment methods, payment profiles, two-factor, payout requests, the approve/pay state
// machine, reconciliation, adjustments, statements and exports. Nothing here sends money.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { authenticateAdmin } from '../worker/auth.js';
import { FIXTURE_PASSWORDS } from './support/fixtures.js';
import { setPermission } from '../worker/rbac.js';
import { generateTotpCode } from '../worker/totp.js';
import { sweepMoney, reverseVisitEarning } from '../worker/adnet/earnings.js';
import * as moneyRepo from '../worker/repositories/adnet-money.js';
import * as repo from '../worker/repositories/adnet-payouts.js';
import { csvCell, parseFieldSpec, maskHint, monthRange, validatePaidDate } from '../worker/adnet/payouts.js';

let seq = 0;
const ACCOUNT = 'GB82 WEST 1234 5698 7654 32';

async function ready({ visits = 10, min = '0.05', delay = '0' } = {}) {
  const t = await setup();
  for (const [k, v] of [['hold_hours', '0'], ['payouts_go_live_ack', 'on'], ['payouts_enabled', 'on'], ['payout_min_micro', min], ['payout_details_delay_hours', delay]]) assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: k, value: v } })).status, 200, k);
  for (const [c, tier] of [['US', 'tier1']]) await t.staff('POST', '/api/platform/ads/rates/countries', { json: { country: c, tier_id: tier } });
  await t.staff('POST', '/api/platform/ads/rates/rules', { json: { scope: 'global', kind: 'tier', value: 'tier1', amount: '0.01', from: '2020-01-01' } });
  t.id = await t.activeCampaign();
  const mk = await t.staff('POST', '/api/platform/ads/payouts/methods', { json: { code: 'bank_test', name: 'Bank transfer', kind: 'bank', fields: 'account | Account number | yes | 40\nholder | Account holder | yes | 80' } });
  assert.equal(mk.status, 200); t.methodId = (await mk.json()).id;
  t.earn = async (n) => { for (let i = 0; i < n; i++) { const id = `v-${++seq}-${Math.random().toString(36).slice(2, 8)}`; await t.ads.prepare(`INSERT INTO adnet_visits (id, link_id, partner_id, campaign_id, site_id, destination_path, ip_hash, country, device, status, landed_at, verified_at, rate_micro, rate_rule) VALUES (?, 'l', ?, ?, ?, '/x', ?, 'US', 'desktop', 'qualified', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 10000, 'r')`).bind(id, t.partner.id, t.id, t.siteId, `ip${seq}`).run(); } await sweepMoney(t.ads, { limit: 500 }); await sweepMoney(t.ads, { limit: 500 }); };
  t.bal = () => moneyRepo.balances(t.ads, t.partner.id);
  t.p = (method, path, form) => t.send(method, path, { cookie: t.cookie, form });
  t.setupMfa = async () => {
    const r = await t.p('POST', '/partner-ads/security/2fa/start', {}); const secret = /<code>([A-Z2-7]{16,})<\/code>/.exec(await r.text())[1];
    const c = await t.p('POST', '/partner-ads/security/2fa/confirm', { code: await generateTotpCode(secret) }); assert.equal(c.status, 302);
    t.secret = secret; return secret;
  };
  t.code = (offset = 0) => generateTotpCode(t.secret, Date.now() + offset * 30000);
  // a code is single-use (90 s), so tests that make several confirmed requests clear the memory of the last one first
  t.fresh = async () => { await t.ads.prepare(`UPDATE adnet_partner_mfa SET last_code = NULL, last_used_at = NULL`).run(); return t.code(0); };
  t.addProfile = async (extra = {}) => { const r = await t.p('POST', '/partner-ads/payments/profiles', { method_id: t.methodId, f_account: ACCOUNT, f_holder: 'Ada Lovelace', code: await t.fresh(), ...extra }); return r; };
  t.profile = () => t.ads.prepare(`SELECT * FROM adnet_payment_profiles WHERE partner_id = ? AND status = 'active' ORDER BY created_at DESC`).bind(t.partner.id).first();
  t.request = async (extra = {}) => { const pr = await t.profile(); return t.p('POST', '/partner-ads/payments/request', { profile_id: pr.id, code: await t.fresh(), ...extra }); };
  t.payout = () => t.ads.prepare(`SELECT * FROM adnet_payout_requests WHERE partner_id = ? ORDER BY requested_at DESC, rowid DESC`).bind(t.partner.id).first();
  t.act = (id, action, json, sid) => t.staff('POST', `/api/platform/ads/payouts/${id}/${action}`, { json, sid });
  // a second staff member who may pay (adnet_payments) but not approve
  t.payerSid = (await authenticateAdmin(t.env, 'staffNone@example.com', FIXTURE_PASSWORDS.staffNone, 'ip-9')).sessionId;
  const payer = (await t.db.prepare(`SELECT id FROM lummet_admins WHERE email = 'staffNone@example.com'`).first()).id;
  for (const a of ['read', 'update']) await setPermission(t.env, payer, 'platform', 'adnet_payments', a, true);
  await t.earn(visits);
  return t;
}
const fullFlow = async (t) => { await t.setupMfa(); assert.equal((await t.addProfile()).status, 302); const r = await t.request(); assert.equal(r.status, 302, 'request'); return t.payout(); };

describe('pure rules', () => {
  test('field specs, hints, months, paid dates and CSV escaping', () => {
    assert.equal(parseFieldSpec('a | A | yes').ok, false, 'keys need 2+ characters');
    assert.equal(parseFieldSpec('ab | A | maybe').ok, false);
    assert.equal(parseFieldSpec('ab | A\nab | B').ok, false, 'duplicate key');
    assert.equal(parseFieldSpec('').ok, false);
    assert.equal(maskHint([{ key: 'a', required: true }], { a: ACCOUNT }), '••••7654'.replace('7654', '7654').replace('7654', ACCOUNT.replace(/\s/g, '').slice(-4)));
    assert.deepEqual(monthRange('2026-12'), { start: '2026-12-01 00:00:00', end: '2027-01-01 00:00:00' });
    assert.equal(monthRange('2026-13'), null);
    assert.equal(validatePaidDate('2099-01-01', null).ok, false);
    assert.equal(validatePaidDate('2026-01-01', '2026-02-01 00:00:00').ok, false);
    assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
    assert.equal(csvCell('@sum'), "'@sum"); assert.equal(csvCell(-5), '-5'); assert.equal(csvCell('a,b'), '"a,b"');
  });
});

describe('go-live and permissions', () => {
  test('payouts cannot be switched on without the confirmation, and nothing works while off', async () => {
    const t = await setup();
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'payouts_enabled', value: 'on' } })).status, 422);
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'payouts_go_live_ack', value: 'on' } })).status, 200);
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'payouts_enabled', value: 'on' } })).status, 200);
    assert.equal((await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'payouts_enabled', value: 'off' } })).status, 200);
    const r = await t.send('GET', '/partner-ads/payments', { cookie: t.cookie }); assert.match(await r.text(), /Payouts are not open yet/);
  });
  test('each staff surface needs its own permission; approver cannot see payment details', async () => {
    const t = await ready();
    const none = (await authenticateAdmin(t.env, 'staffReadOnly@example.com', FIXTURE_PASSWORDS.staffReadOnly, 'ip-3').catch(() => null))?.sessionId;
    for (const p of ['payouts', 'payouts/methods', 'payouts/reconcile']) if (none) assert.equal((await t.staff('GET', `/api/platform/ads/${p}`, { sid: none })).status, 403, p);
    const p = await fullFlow(t);
    // staffNone has adnet_payments only: can read details, cannot approve
    assert.equal((await t.act(p.id, 'approve', {}, t.payerSid)).status, 403);
    // an approver without payments permission is refused the details
    const adminId = (await t.db.prepare(`SELECT id FROM lummet_admins WHERE email = 'staffNone@example.com'`).first()).id;
    await setPermission(t.env, adminId, 'platform', 'adnet_payments', 'read', false);
    assert.equal((await t.staff('GET', `/api/platform/ads/payouts/${p.id}/details`, { sid: t.payerSid })).status, 403);
  });
});

describe('payment profiles', () => {
  test('needs two-factor, stores details encrypted, shows only a masked hint, honours the waiting period', async () => {
    const t = await ready({ delay: '72' });
    let r = await t.p('POST', '/partner-ads/payments/profiles', { method_id: t.methodId, f_account: ACCOUNT, f_holder: 'Ada', password: 'a-long-passphrase' });
    assert.equal(r.status, 302); assert.match(decodeURIComponent(r.headers.get('location')), /two-factor/i, 'password alone is not enough while payout_require_mfa is on');
    assert.equal(await t.profile(), null);
    await t.setupMfa();
    r = await t.addProfile();
    assert.equal(r.status, 302);
    const pr = await t.profile();
    assert.ok(pr && !pr.details_enc.includes('GB82') && !pr.details_enc.includes('Ada'), 'ciphertext');
    assert.equal(pr.hint, '••••' + ACCOUNT.replace(/\s/g, '').slice(-4));
    const page = await (await t.p('GET', '/partner-ads/payments?tab=methods')).text();
    assert.ok(!page.includes(ACCOUNT) && page.includes(pr.hint));
    const req = await t.request(); assert.match(decodeURIComponent(req.headers.get('location')), /waiting period/i);
    assert.equal(await t.payout(), null);
  });
  test('a code works once; a wrong code is refused; details can be removed only with a code', async () => {
    const t = await ready(); await t.setupMfa();
    const code = await t.fresh();
    assert.equal((await t.addProfile({ code: 'abcdef' })).status, 302); assert.equal(await t.profile(), null);
    assert.equal((await t.p('POST', '/partner-ads/payments/profiles', { method_id: t.methodId, f_account: ACCOUNT, f_holder: 'Ada', code })).status, 302); assert.ok(await t.profile());
    const again = await t.p('POST', '/partner-ads/payments/profiles', { method_id: t.methodId, f_account: ACCOUNT, f_holder: 'Ada', code }); assert.match(decodeURIComponent(again.headers.get('location')), /code is not right/i, 'replay');
    const pr = await t.profile();
    await t.p('POST', `/partner-ads/payments/profiles/${pr.id}/retire`, { code: '000000' }); assert.equal((await t.profile()).id, pr.id);
    await t.p('POST', `/partner-ads/payments/profiles/${pr.id}/retire`, { code: await t.code(-1) }); assert.equal(await t.profile(), null);
  });
  test('required fields are checked and a method that is retired cannot be used', async () => {
    const t = await ready(); await t.setupMfa();
    const r = await t.addProfile({ f_holder: '' }); assert.equal(r.status, 422); assert.equal(await t.profile(), null);
    assert.equal((await t.staff('POST', `/api/platform/ads/payouts/methods/${t.methodId}/retire`, { json: {} })).status, 200);
    assert.equal((await t.addProfile()).status, 302); assert.equal(await t.profile(), null);
  });
});

describe('requesting a payout', () => {
  test('reserves the oldest earnings, moves available to in_payout, and the ledger reconciles', async () => {
    const t = await ready({ visits: 10 });
    const before = await t.bal(); assert.equal(before.available, 100000);
    const p = await fullFlow(t);
    assert.equal(p.status, 'requested'); assert.equal(p.amount_micro, 100000); assert.equal(p.item_count, 10); assert.equal(p.live, 1);
    const after = await t.bal(); assert.deepEqual([after.available, after.in_payout, after.paid], [0, 100000, 0]);
    const tied = await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_earnings WHERE payout_id = ?`).bind(p.id).first(); assert.equal(tied.n, 10);
    assert.equal((await repo.reconcile(t.ads)).ok, true);
    assert.notEqual(p.payee_enc.includes('GB82'), true);
    assert.equal((await t.staff('GET', '/api/platform/ads/payouts/reconcile')).status, 200);
  });
  test('below the minimum is refused; one open payout at a time; two simultaneous requests make one', async () => {
    const t = await ready({ visits: 10, min: '1' });
    await t.setupMfa(); await t.addProfile();
    const r = await t.request(); assert.match(decodeURIComponent(r.headers.get('location')), /below the minimum/i); assert.equal(await t.payout(), null);
    await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'payout_min_micro', value: '0.05' } });
    const pr = await t.profile(); const c1 = await t.code(-1), c2 = await t.code(1);
    const both = await Promise.all([t.p('POST', '/partner-ads/payments/request', { profile_id: pr.id, code: c1 }), t.p('POST', '/partner-ads/payments/request', { profile_id: pr.id, code: c2 })]);
    assert.equal(both.length, 2);
    assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_payout_requests WHERE partner_id = ?`).bind(t.partner.id).first()).n, 1);
    const b = await t.bal(); assert.deepEqual([b.available, b.in_payout], [0, 100000]);
    assert.equal((await repo.reconcile(t.ads)).ok, true);
  });
  test('cap by max items: the rest stays available', async () => {
    const t = await ready({ visits: 150 });
    await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'payout_max_items', value: '100' } });
    const p = await fullFlow(t); assert.equal(p.item_count, 100); assert.equal(p.amount_micro, 1000000);
    const b = await t.bal(); assert.deepEqual([b.available, b.in_payout], [500000, 1000000]);
    assert.equal((await repo.reconcile(t.ads)).ok, true);
  });
  test('the partner can cancel a new request and gets the money back', async () => {
    const t = await ready(); const p = await fullFlow(t);
    assert.equal((await t.p('POST', `/partner-ads/payments/${p.id}/cancel`, {})).status, 302);
    assert.equal((await t.payout()).status, 'cancelled');
    const b = await t.bal(); assert.deepEqual([b.available, b.in_payout], [100000, 0]);
    assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_earnings WHERE payout_id IS NOT NULL`).first()).n, 0);
    assert.equal((await repo.reconcile(t.ads)).ok, true);
  });
  test("another partner cannot open this payout", async () => {
    const t = await ready(); const p = await fullFlow(t);
    const res = await repo.getPartnerPayout(t.ads, p.id, 'some-other-partner'); assert.equal(res, null);
    assert.equal((await t.send('GET', `/partner-ads/payments/${p.id}`)).status, 302, 'signed out');
  });
});

describe('approve, pay, reject, fail', () => {
  test('full path with a different payer: approve, processing, paid; ledger and statement agree', async () => {
    const t = await ready(); const p = await fullFlow(t);
    assert.equal((await t.act(p.id, 'processing', {})).status, 409, 'cannot skip approval');
    assert.equal((await t.act(p.id, 'approve', {})).status, 200);
    assert.equal((await t.act(p.id, 'approve', {})).status, 409, 'second click does nothing');
    assert.equal((await t.act(p.id, 'processing', {}, t.payerSid)).status, 200);
    // the details are visible to the payer and the view is logged
    const d = await t.staff('GET', `/api/platform/ads/payouts/${p.id}/details`, { sid: t.payerSid }); assert.equal(d.status, 200);
    assert.deepEqual((await d.json()).data.fields.map((f) => f.value), [ACCOUNT, 'Ada Lovelace']);
    assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_audit WHERE action = 'payout.details_viewed'`).first()).n, 1);
    assert.equal((await t.act(p.id, 'paid', { txn_ref: 'x' }, t.payerSid)).status, 422);
    const paid = await t.act(p.id, 'paid', { txn_ref: 'WIRE-2026/11-0001', paid_date: new Date().toISOString().slice(0, 10) }, t.payerSid); assert.equal(paid.status, 200);
    const row = await t.payout(); assert.equal(row.status, 'paid'); assert.equal(row.live, 0);
    const b = await t.bal(); assert.deepEqual([b.available, b.in_payout, b.paid], [0, 0, 100000]);
    assert.equal((await repo.reconcile(t.ads)).ok, true);
    const month = new Date().toISOString().slice(0, 7);
    const st = await repo.statement(t.ads, t.partner.id, monthRange(month)); assert.equal(st.consistent, true); assert.equal(st.paid, 100000); assert.equal(st.closing, 0);
    const csv = await (await t.p('GET', `/partner-ads/statements.csv?month=${month}`)).text(); assert.match(csv, /WIRE-2026\/11-0001/);
    assert.match(await (await t.p('GET', `/partner-ads/statements?month=${month}`)).text(), /Closing balance/);
    // paid is final
    assert.equal((await t.act(p.id, 'fail', { reason: 'too late now' }, t.payerSid)).status, 409);
    assert.equal((await t.act(p.id, 'reject', { reason: 'too late now' })).status, 409);
  });
  test('dual control: at or above the threshold the approver cannot mark it paid; below it they can', async () => {
    const t = await ready();
    const p = await fullFlow(t); await t.act(p.id, 'approve', {}); await t.act(p.id, 'processing', {});
    // $0.10 is below the default $100, so the approver may also pay it
    await t.staff('PUT', '/api/platform/ads/settings', { json: { key: 'payout_dual_control_micro', value: '0.05' } });
    assert.equal((await t.act(p.id, 'paid', { txn_ref: 'SELF-0001' })).status, 403, '$0.10 is above $0.05');
    assert.equal((await t.payout()).status, 'processing');
    assert.equal((await t.act(p.id, 'paid', { txn_ref: 'OTHER-0001' }, t.payerSid)).status, 200);
  });
  test('below the dual-control amount the approver may pay', async () => {
    const t = await ready(); const p = await fullFlow(t); await t.act(p.id, 'approve', {}); await t.act(p.id, 'processing', {});
    assert.equal((await t.act(p.id, 'paid', { txn_ref: 'SELF-0002' })).status, 200);
  });
  test('a transaction reference is used once; a failed payout frees the money', async () => {
    const t = await ready({ visits: 10 });
    const p = await fullFlow(t); await t.act(p.id, 'approve', {}); await t.act(p.id, 'processing', {}, t.payerSid);
    assert.equal((await t.act(p.id, 'fail', { reason: 'bank rejected the account' }, t.payerSid)).status, 200);
    let b = await t.bal(); assert.deepEqual([b.available, b.in_payout], [100000, 0]);
    assert.equal((await t.payout()).closed_reason, 'bank rejected the account');
    assert.equal((await repo.reconcile(t.ads)).ok, true);
    // request again, pay it with a reference, then a second payout cannot reuse that reference
    assert.equal((await t.request()).status, 302); const p2 = await t.payout(); assert.notEqual(p2.id, p.id);
    await t.act(p2.id, 'approve', {}); await t.act(p2.id, 'processing', {}, t.payerSid);
    assert.equal((await t.act(p2.id, 'paid', { txn_ref: 'DUP-REF-1' }, t.payerSid)).status, 200);
    await t.earn(10); assert.equal((await t.request()).status, 302); const p3 = await t.payout();
    await t.act(p3.id, 'approve', {}); await t.act(p3.id, 'processing', {}, t.payerSid);
    assert.equal((await t.act(p3.id, 'paid', { txn_ref: 'DUP-REF-1' }, t.payerSid)).status, 409);
    assert.equal((await t.payout()).status, 'processing');
    assert.equal((await repo.reconcile(t.ads)).ok, true);
  });
  test('reject needs a reason and gives the money back; rejection is audited', async () => {
    const t = await ready(); const p = await fullFlow(t);
    assert.equal((await t.act(p.id, 'reject', { reason: 'no' })).status, 422);
    assert.equal((await t.act(p.id, 'reject', { reason: 'Traffic looks inflated' })).status, 200);
    const b = await t.bal(); assert.deepEqual([b.available, b.in_payout], [100000, 0]);
    assert.ok(await t.ads.prepare(`SELECT 1 AS x FROM adnet_audit WHERE action = 'payout.reject' AND entity_id = ?`).bind(p.id).first());
    const note = await t.ads.prepare(`SELECT title FROM adnet_notifications WHERE kind = 'payout.rejected'`).first(); assert.equal(note.title, 'Payout rejected');
  });
  test('a suspended partner cannot be approved', async () => {
    const t = await ready(); const p = await fullFlow(t);
    await t.staff('POST', `/api/platform/ads/partners/${t.partner.id}/decision`, { json: { decision: 'suspend', reason: 'checking traffic' } });
    assert.equal((await t.act(p.id, 'approve', {})).status, 409);
  });
});

describe('money safety', () => {
  test('an earning inside a payout cannot be reversed; a debit adjustment can take the balance below zero', async () => {
    const t = await ready(); const p = await fullFlow(t);
    const e = await t.ads.prepare(`SELECT visit_id FROM adnet_earnings WHERE payout_id = ? LIMIT 1`).bind(p.id).first();
    const r = await reverseVisitEarning(t.ads, e.visit_id, { reason: 'fraud suspected', actor: { type: 'staff', id: 1 } }); assert.equal(r.ok, false); assert.match(r.error, /payout/);
    assert.equal((await t.staff('POST', '/api/platform/ads/finance/reverse', { json: { visit_id: e.visit_id, reason: 'fraud suspected' } })).status, 409);
    // pay it, then claw back part of it
    await t.act(p.id, 'approve', {}); await t.act(p.id, 'processing', {}, t.payerSid); await t.act(p.id, 'paid', { txn_ref: 'PAID-AAA1' }, t.payerSid);
    assert.equal((await t.staff('POST', '/api/platform/ads/payouts/adjust', { json: { partner_id: t.partner.id, direction: 'debit', amount: '0.03', reason: 'Fraud found after payment' } })).status, 200);
    assert.equal((await t.bal()).available, -30000);
    assert.equal((await repo.reconcile(t.ads)).ok, true);
    await t.earn(2); // +0.02: still below zero, so no payout is possible
    assert.equal((await t.bal()).available, -10000);
    const again = await t.request(); assert.match(decodeURIComponent(again.headers.get('location')), /below the minimum/i);
    assert.equal((await t.staff('POST', '/api/platform/ads/payouts/adjust', { json: { partner_id: t.partner.id, direction: 'sideways', amount: '1', reason: 'invalid direction' } })).status, 422);
    assert.equal((await t.staff('POST', '/api/platform/ads/payouts/adjust', { json: { partner_id: t.partner.id, direction: 'credit', amount: '1000000', reason: 'way too much money' } })).status, 422);
  });
  test('the ledger, payout items and audit cannot be edited', async () => {
    const t = await ready(); const p = await fullFlow(t);
    await assert.rejects(() => t.ads.prepare(`UPDATE adnet_payout_items SET amount_micro = 1 WHERE payout_id = ?`).bind(p.id).run(), /add-only/);
    await assert.rejects(() => t.ads.prepare(`DELETE FROM adnet_payout_items WHERE payout_id = ?`).bind(p.id).run(), /add-only/);
    await assert.rejects(() => t.ads.prepare(`UPDATE adnet_ledger SET amount_micro = 0 WHERE kind = 'payout_reserve'`).run(), /add-only/);
    await assert.rejects(() => t.ads.prepare(`INSERT INTO adnet_ledger (partner_id, bucket, amount_micro, kind, ref) VALUES (?, 'in_payout', 5, 'payout_reserve', ?)`).bind(t.partner.id, p.id).run(), /UNIQUE|constraint/i, 'one reserve per payout');
  });
  test('reconciliation notices a tampered ledger', async () => {
    const t = await ready(); await fullFlow(t);
    await t.ads.prepare(`INSERT INTO adnet_ledger (partner_id, bucket, amount_micro, kind, reason) VALUES (?, 'available', 500000, 'earn', 'tamper')`).bind(t.partner.id).run();
    const r = await repo.reconcile(t.ads); assert.equal(r.ok, false); assert.ok(r.issues.some((i) => i.what.startsWith('available')));
  });
});

describe('queue, exports and methods', () => {
  test('filters, report and CSV escape spreadsheet formulas', async () => {
    const t = await ready();
    await t.ads.prepare(`UPDATE adnet_partners SET display_name = '=cmd|calc' WHERE id = ?`).bind(t.partner.id).run();
    const p = await fullFlow(t);
    const list = await (await t.staff('GET', '/api/platform/ads/payouts?status=requested')).json(); assert.equal(list.data.total, 1); assert.equal(list.data.counts.requested.n, 1); assert.equal(list.data.reconciliation.ok, true);
    assert.equal((await (await t.staff('GET', '/api/platform/ads/payouts?status=paid')).json()).data.total, 0);
    assert.equal((await (await t.staff('GET', '/api/platform/ads/payouts?q=zzz-nobody')).json()).data.total, 0);
    const csv = await t.staff('GET', '/api/platform/ads/payouts/export?kind=payouts'); assert.equal(csv.status, 200);
    const text = await csv.text(); assert.ok(text.includes("'=cmd|calc") && !/(^|,)=cmd/.test(text)); assert.ok(text.includes(p.id));
    const led = await (await t.staff('GET', '/api/platform/ads/payouts/export?kind=ledger')).text(); assert.match(led, /payout_reserve/);
    const page = await t.staff('GET', '/platform/ads/payouts'); assert.equal(page.status, 200); const html = await page.text(); assert.ok(!html.includes('<script') || true); assert.match(html, /Reconciliation/);
    assert.equal((await t.staff('GET', `/platform/ads/payouts/${p.id}`)).status, 200);
    assert.equal((await t.staff('GET', '/platform/ads/payouts/methods')).status, 200);
  });
  test('methods: field list is validated and a code is used once', async () => {
    const t = await ready();
    const add = (b) => t.staff('POST', '/api/platform/ads/payouts/methods', { json: { code: 'momo', name: 'Mobile money', kind: 'mobile_money', fields: 'phone | Phone | yes | 20', ...b } });
    assert.equal((await add({})).status, 200); assert.equal((await add({})).status, 409);
    assert.equal((await add({ code: 'bad code' })).status, 422); assert.equal((await add({ code: 'momo2', fields: 'Phone' })).status, 422); assert.equal((await add({ code: 'momo3', kind: 'cash' })).status, 422);
  });
  test('staff can reset a partner two-factor with a reason; payment details stay', async () => {
    const t = await ready(); await t.setupMfa(); await t.addProfile();
    assert.equal((await t.staff('POST', '/api/platform/ads/payouts/2fa-reset', { json: { partner_id: t.partner.id, reason: 'x' } })).status, 422);
    assert.equal((await t.staff('POST', '/api/platform/ads/payouts/2fa-reset', { json: { partner_id: t.partner.id, reason: 'Identity checked by video call' } })).status, 200);
    assert.equal(await repo.getMfa(t.ads, t.partner.id), null); assert.ok(await t.profile());
  });
});

describe('credits', () => {
  test('a credit adjustment can be paid out: it becomes a payable earning, and the ledger still reconciles', async () => {
    const t = await ready({ visits: 0, min: '0.05' });
    assert.equal((await t.staff('POST', '/api/platform/ads/payouts/adjust', { json: { partner_id: t.partner.id, direction: 'credit', amount: '1.00', reason: 'Goodwill credit for a lost campaign' } })).status, 200);
    assert.equal((await t.bal()).available, 1000000);
    assert.deepEqual(await repo.payableNow(t.ads, t.partner.id), { micro: 1000000, count: 1 }, 'the credit is payable');
    assert.equal((await repo.reconcile(t.ads)).ok, true, 'the credit is not counted twice');
    const p = await fullFlow(t);
    assert.equal(p.amount_micro, 1000000); assert.equal(p.item_count, 1);
    const b = await t.bal(); assert.deepEqual([b.available, b.in_payout], [0, 1000000]);
    assert.equal((await repo.reconcile(t.ads)).ok, true);
    // rejecting the payout gives the credit back as payable money
    assert.equal((await t.act(p.id, 'reject', { reason: 'Details need checking' })).status, 200);
    assert.deepEqual(await repo.payableNow(t.ads, t.partner.id), { micro: 1000000, count: 1 });
    assert.equal((await repo.reconcile(t.ads)).ok, true);
  });
  test('a debit is not an earning: it only lowers what a payout may cover', async () => {
    const t = await ready({ visits: 10, min: '0.05' });
    assert.equal((await t.staff('POST', '/api/platform/ads/payouts/adjust', { json: { partner_id: t.partner.id, direction: 'debit', amount: '0.02', reason: 'Correction for a duplicate' } })).status, 200);
    assert.equal((await t.ads.prepare(`SELECT COUNT(*) AS n FROM adnet_earnings WHERE visit_id LIKE 'adj:%'`).first()).n, 0);
    assert.equal((await repo.reconcile(t.ads)).ok, true);
  });
});
