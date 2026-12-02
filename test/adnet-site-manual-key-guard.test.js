// A site staff added by hand stays on the manual-key flow: a proof check must not make a hidden second key beside the manual one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';

const count = async (t, sql, ...args) => (await t.ads.prepare(sql).bind(...args).first()).n;
const keysOf = async (t, id) => { await t.staff('GET', `/api/platform/ads/sites/${id}`); const r = await t.ads.prepare('SELECT * FROM adnet_sites WHERE id = ?').bind(id).first(); return r.proof_token; };
const serveToken = (t, token) => { t.env.PROOF_FETCH = async (_h, path) => (path === '/.well-known/lummet-ads.txt' ? { ok: true, status: 200, text: `${token}\n` } : { ok: false, error: 'site_answered_404' }); };
const staffSite = async (t, host) => {
  const id = (await (await t.staff('POST', '/api/platform/ads/sites', { json: { name: `Site ${host}`, host } })).json()).id;
  await t.staff('POST', `/api/platform/ads/sites/${id}/consent`, { json: { note: 'Owner agreed by email' } });
  return id;
};
const activeKeys = (t, id) => count(t, `SELECT COUNT(*) AS n FROM adnet_site_integrations WHERE site_id = ? AND status = 'active'`, id);

test('manual-key site approved without a key: a passing proof makes no hidden key, the manual key is the only one', async () => {
  const t = await setup(); const id = await staffSite(t, 'manual-guard.example.org');
  assert.equal((await t.staff('POST', `/api/platform/ads/sites/${id}/status`, { json: { to: 'approved' } })).status, 200);
  serveToken(t, await keysOf(t, id));
  const r = await (await t.staff('POST', `/api/platform/ads/sites/${id}/proof`, { json: { method: 'html_file' } })).json();
  assert.equal(r.passed, true);
  assert.equal(await activeKeys(t, id), 0, 'no hidden key');
  const made = await t.staff('POST', `/api/platform/ads/sites/${id}/integrations`, { json: {} });
  assert.ok(made.status < 400);
  assert.equal(await activeKeys(t, id), 1, 'exactly the manual key');
});

test('a site with a revoked manual key does not get a hidden key either', async () => {
  const t = await setup(); const id = await staffSite(t, 'manual-guard2.example.org');
  await t.staff('POST', `/api/platform/ads/sites/${id}/status`, { json: { to: 'approved' } });
  await t.staff('POST', `/api/platform/ads/sites/${id}/integrations`, { json: {} });
  await t.ads.prepare(`UPDATE adnet_site_integrations SET status = 'revoked', revoked_at = CURRENT_TIMESTAMP WHERE site_id = ?`).bind(id).run();
  serveToken(t, await keysOf(t, id));
  await t.staff('POST', `/api/platform/ads/sites/${id}/proof`, { json: { method: 'html_file' } });
  assert.equal(await activeKeys(t, id), 0);
});
