// Backups that page by size, ads keys on managed sites, pickers and the shared layouts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { expandTargets } from '../worker/adnet/targets.js';
import { pickers, countries } from '../worker/views/pages/adnet-pickers.js';
import { siteIntegration, adsOptions } from '../worker/repositories/adnet-pickers.js';
import { renderLogin, renderRegister, renderDashboard } from '../worker/views/pages/adnet-partner.js';

test('one drop-down fills the two fields the routes check', () => {
  assert.deepEqual(expandTargets({ scope_target: 'campaign:abc', place: 'continent:EU' }), { scope_target: 'campaign:abc', place: 'continent:EU', scope: 'campaign', scope_id: 'abc', kind: 'continent', value: 'EU' });
  assert.deepEqual(expandTargets({ scope: 'global' }), { scope: 'global' });
  assert.ok(countries().length > 240 && pickers().place().includes('country:RW'));
});

test('a linked, approved site gets its newest key; others get nothing', async () => {
  const t = await setup();
  assert.equal(await siteIntegration(t.ads, 'tenant-x', 'a.example'), null);
  await t.ads.prepare(`UPDATE adnet_sites SET tenant_id = 'tenant-x' WHERE id = ?`).bind(t.siteId).run();
  await t.ads.prepare(`INSERT INTO adnet_settings (key, value, updated_by) VALUES ('ads_base_url', 'https://ads.test', 't') ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
  const made = await (await t.staff('POST', `/api/platform/ads/sites/${t.siteId}/integrations`, { json: {} })).json();
  assert.equal((await siteIntegration(t.ads, 'tenant-x', 'a.example'))?.baseUrl, 'https://ads.test');
  assert.ok(made.integration_id);
  const options = await adsOptions(t.ads);
  assert.ok(options.sites.some((s) => s.id === t.siteId));
});

test('staff pages offer drop-downs instead of ID boxes', async () => {
  const t = await setup();
  for (const path of ['/platform/ads/finance', '/platform/ads/rates', '/platform/ads/rules', '/platform/ads/reports', '/platform/ads/agreements', '/platform/ads/sites']) {
    const res = await t.staff('GET', path);
    assert.equal(res.status, 200, path);
    const html = await res.text();
    assert.doesNotMatch(html, /<input[^>]*name="(scope_id|visit_id|partner_id|campaign|partner|site|tenant_id|country)"(?![^>]*type="hidden")/, path);
  }
});

test('partner pages use the sitewide shells', () => {
  for (const html of [renderLogin({}), renderRegister({})]) assert.match(html, /auth-chrome[\s\S]*lummet:site-header/);
  assert.match(renderRegister({}), /<select name="country"/);
  const dash = renderDashboard({ partner: { display_name: 'A', status: 'approved', email: 'a@b.c' }, channels: [], notifications: [] });
  assert.match(dash, /class="sidebar"[\s\S]*\/partner-ads\/earnings/);
  assert.match(dash, /lummet:site-footer-compact/);
});

test('backup shrinks the page after a memory error and still verifies', async () => {
  const { createControlPlaneBackup, verifyControlPlaneBackup, runControlPlaneBackupIfDue } = await import('../worker/cp-backup.js');
  const t = await setup();
  const real = t.env.LUMMET_DB, store = new Map();
  let refused = 0;
  const flaky = { prepare(sql) {
    const s = real.prepare(sql);
    if (!/SELECT rowid AS __rowid/.test(sql)) return s;
    return { bind: (after, limit) => ({ all: async () => { if (limit > 3) { refused++; throw new Error("D1_ERROR: D1 DB's isolate exceeded its memory limit and was reset."); } return s.bind(after, limit).all(); } }) };
  } };
  const BACKUPS = { put: async (k, v) => void store.set(k, v), get: async (k) => (store.has(k) ? { text: async () => store.get(k) } : null), delete: async (k) => void store.delete(k) };
  const env = { ...t.env, LUMMET_DB: flaky, BACKUPS };
  const r = await createControlPlaneBackup(env, { retryDelayMs: 0 });
  assert.equal(r.ok, true, JSON.stringify(await real.prepare('SELECT error_message FROM control_plane_backups').first()));
  assert.ok(refused > 0);
  assert.equal((await verifyControlPlaneBackup(env, r.backupId)).ok, true);
  await real.prepare(`UPDATE control_plane_backups SET status = 'failed', completed_at = CURRENT_TIMESTAMP`).run();
  assert.equal((await runControlPlaneBackupIfDue(env)).reason, 'waiting_after_failure');
});

test('a managed deployment carries the ads settings, and only with ADS_DB', async () => {
  const { buildSiteBindings } = await import('../worker/site-bindings.js');
  const { encryptSecret, aadFor } = await import('../worker/crypto.js');
  const t = await setup();
  const cred = await encryptSecret(t.env, 'super-secret', aadFor('tenant_api_credentials', 'cred-1', 'encrypted_secret'));
  await t.env.LUMMET_DB.prepare(`INSERT INTO tenants (id, name, host, api_base_url) VALUES ('7', 'T', 't.example', 'https://t.example')`).run();
  await t.env.LUMMET_DB.prepare(`INSERT INTO tenant_api_credentials (tenant_id, credential_id, encrypted_secret, secret_iv, status) VALUES ('7', 'cred-1', ?, ?, 'active')`).bind(cred.encryptedSecret, cred.secretIv).run();
  await t.ads.prepare(`UPDATE adnet_sites SET tenant_id = '7' WHERE id = ?`).bind(t.siteId).run();
  await t.ads.prepare(`INSERT INTO adnet_settings (key, value, updated_by) VALUES ('ads_base_url', 'https://ads.test', 't') ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
  const made = await (await t.staff('POST', `/api/platform/ads/sites/${t.siteId}/integrations`, { json: {} })).json();
  const r = { resource_id: 'x' };
  const args = { site: { id: 's1', tenant_id: '7' }, deploymentId: 1, host: 't.example', hasAssets: false, resources: { d1: r, kv: r, r2: r } };
  const bound = Object.fromEntries((await buildSiteBindings(t.env, args)).map((b) => [b.name, b.text]));
  assert.equal(bound.ADS_SECRET, made.secret);
  assert.equal(bound.ADS_INTEGRATION_ID, made.integration_id);
  assert.ok(!(await buildSiteBindings({ ...t.env, ADS_DB: undefined }, args)).some((b) => b.name.startsWith('ADS_')));
});
