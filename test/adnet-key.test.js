// Partner Ads with its own key: the control plane makes a site key, lummet-ads reads it without the master key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './support/ads-chain.js';
import { signRequest } from '../worker/adnet/protocol.js';
import adsWorker from '../lummet-ads/worker.js';

test('site key made under ADS_CREDENTIAL_KEK works on lummet-ads, which never holds CREDENTIAL_KEK', async () => {
  const t = await setup();
  const adsKey = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  t.env.ADS_CREDENTIAL_KEK = adsKey;
  const made = await (await t.staff('POST', `/api/platform/ads/sites/${t.siteId}/integrations`, { json: {} })).json();
  const beat = async (env) => {
    const path = '/v1/heartbeat', body = JSON.stringify({ template_version: 'x' });
    const headers = await signRequest({ integrationId: made.integration_id, secret: made.secret, path, body });
    return (await adsWorker.fetch(new Request(`https://ads.test${path}`, { method: 'POST', body, headers: { 'content-type': 'application/json', ...headers } }), { ADS_DB: t.ads, ...env })).status;
  };
  assert.equal(await beat({ ADS_CREDENTIAL_KEK: adsKey }), 200);
  assert.notEqual(await beat({ CREDENTIAL_KEK: t.env.CREDENTIAL_KEK }), 200);
});
