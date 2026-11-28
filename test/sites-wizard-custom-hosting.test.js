// Create-site wizard + custom Cloudflare hosting: the hosting choice lives in step 2, Continue validates it, and Review shows it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { renderSitesPage } from '../worker/views/customer-pages/sites.js';

const base = {
  sites: [], products: [{ id: 'prod_casino_news', name: 'Casino news' }], canManage: true, organizationId: 'o1',
  platformDomains: [{ id: 'pd1', hostname: 'lummet.app', label: 'Lummet', isDefault: true }],
  customHosting: { enabled: true, accounts: [{ id: 'a1', label: 'Mine', accountName: 'Acme', accountId: 'x', status: 'verified', workersSubdomain: 'acme' }] },
};
const scriptsOf = (html) => [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].filter((m) => !/src=/.test(m[0])).map((m) => m[1]);

test('wizard with custom hosting: the hosting choice and panel sit inside step 2; scripts still parse', () => {
  const html = renderSitesPage(base);
  const step2 = html.split('data-wiz="2"')[1].split('data-wiz="3"')[0];
  for (const id of ['site-name', 'site-domain', 'ch-panel', 'ch-account', 'ch-landing', 'ch-preview', 'site-address-block']) assert.match(step2, new RegExp(`id="${id}"`), id);
  assert.match(html, /__custom__/);
  for (const s of scriptsOf(html)) assert.doesNotThrow(() => new vm.Script(s));
});

test('wizard script: Continue on step 2 runs the custom-hosting check; Review shows the hosting and the real address', () => {
  const js = scriptsOf(renderSitesPage(base)).join('\n');
  assert.match(js, /lummetChValidate\(\)/);
  assert.match(js, /\['Hosting', hosting\]/);
  assert.match(js, /text\('ch-preview'\)/);
  assert.match(js, /Your Cloudflare account: /);
  // the plain address check is skipped for custom hosting
  assert.match(js, /else if \(typeof addrOk/);
});

test('without custom hosting the wizard is unchanged: no hosting panel, address review row kept', () => {
  const html = renderSitesPage({ ...base, customHosting: null });
  assert.doesNotMatch(html, /id="ch-panel"/);
  assert.match(html, /\(automatic\)/);
  for (const s of scriptsOf(html)) assert.doesNotThrow(() => new vm.Script(s));
});
