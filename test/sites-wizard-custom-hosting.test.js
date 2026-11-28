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
  assert.match(js, /getElementById\('ch-preview'\)/);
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

// Run the real wizard script against a stub page: step 3 (Review) must list the hosting AND the address chosen in step 2.
function runWizard({ custom, previewText }) {
  const html = renderSitesPage(base);
  const js = scriptsOf(html).find((x) => x.includes("Create a site: guided steps"));
  const start = js.indexOf("(function () {\n        var form = document.getElementById('create-site-form')");
  const block = js.slice(start, js.indexOf('// ---- Delete a site'));
  const mk = (o = {}) => ({ hidden: false, style: {}, value: '', textContent: '', children: [], _l: {}, _a: {}, addEventListener(e, f) { this._l[e] = f; }, setAttribute(k, v) { this._a[k] = v; }, getAttribute(k) { return this._a[k]; },
    appendChild(c) { this.children.push(c); }, focus() {}, querySelector() { return mk(); }, querySelectorAll() { return []; }, set innerHTML(v) { this.children = []; }, get innerHTML() { return ''; }, ...o });
  const els = {};
  const add = (id, o) => { els[id] = mk(o); return els[id]; };
  const stepEls = [mk(), mk(), mk()];
  add('create-site-form', { querySelectorAll: () => stepEls });
  add('wiz-steps', { querySelectorAll: () => [] }); add('wiz-back'); add('wiz-next'); add('wiz-submit'); add('wiz-review');
  add('site-name', { value: 'stagingx' }); add('site-product', { tagName: 'SELECT', options: [{ text: 'Casino News' }], selectedIndex: 0 });
  add('ch-account', { tagName: 'SELECT', value: 'a1', options: [{ text: 'Mine (Acme)' }], selectedIndex: 0 });
  add('ch-preview', { textContent: previewText }); add('site-address-suffix', { textContent: '.lummet.app' }); add('site-subdomain', { value: '' });
  const ctx = { document: { getElementById: (id) => els[id] || null, createElement: () => mk() }, alert() {}, Array,
    lummetIsCustom: () => custom, lummetChValidate: () => null, lummetChPreview() {} };
  vm.runInNewContext(block, ctx);
  els['wiz-next']._l.click(); els['wiz-next']._l.click(); // step 1 -> 2 -> 3 (fills the review)
  const out = []; const kids = els['wiz-review'].children;
  for (let i = 0; i < kids.length; i += 2) out.push([kids[i].textContent, kids[i + 1].textContent]);
  return Object.fromEntries(out);
}

test('Review (real wizard script on a stub page): custom hosting lists the hosting and the address from step 2; unresolved address is left out', () => {
  const r = runWizard({ custom: true, previewText: 'lummet-site-stagingx.acme.workers.dev' });
  assert.equal(r.Hosting, 'Your Cloudflare account: Mine (Acme)');
  assert.equal(r.Address, 'lummet-site-stagingx.acme.workers.dev');
  assert.equal(r.Name, 'stagingx');
  assert.equal(runWizard({ custom: true, previewText: '\u2014' }).Address, undefined);
  const plain = runWizard({ custom: false, previewText: 'ignored' });
  assert.equal(plain.Hosting, undefined); assert.equal(plain.Address, '(automatic).lummet.app');
});
