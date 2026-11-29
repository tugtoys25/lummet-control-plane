// Partner Ads settings panel: every setting shows what it is now and what kind of answer it takes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { settingsPanel, controlHtml, currentLabel, kindHint } from '../worker/views/pages/adnet-settings-panel.js';
import { ADNET_SETTINGS, settingsInGroup } from '../worker/adnet/config.js';

const defaults = Object.fromEntries(Object.entries(ADNET_SETTINGS).map(([k, d]) => [k, d.default]));

test('a flag is a drop-down with the current option selected, so it can never be saved blank', () => {
  const on = controlHtml('module_enabled', ADNET_SETTINGS.module_enabled, 'on', 'x');
  assert.match(on, /<select /); assert.match(on, /<option value="on" selected>On<\/option>/); assert.match(on, /<option value="off">Off<\/option>/);
  const off = controlHtml('module_enabled', ADNET_SETTINGS.module_enabled, 'off', 'x');
  assert.match(off, /<option value="off" selected>Off<\/option>/);
});

test('a number is a number box with its range and the current value in it', () => {
  const html = controlHtml('session_days', ADNET_SETTINGS.session_days, '14', 'x');
  assert.match(html, /type="number"/); assert.match(html, /min="1"/); assert.match(html, /max="90"/); assert.match(html, /value="14"/); assert.match(html, /required/);
});

test('the address is a URL box with an example, and empty reads "not set"', () => {
  const html = controlHtml('ads_base_url', ADNET_SETTINGS.ads_base_url, '', 'x');
  assert.match(html, /type="url"/); assert.match(html, /placeholder="https:\/\/ads\.example\.com"/);
  assert.equal(currentLabel(ADNET_SETTINGS.ads_base_url, ''), 'not set');
  assert.equal(currentLabel(ADNET_SETTINGS.ads_base_url, 'https://ads.lummet.com'), 'https://ads.lummet.com');
});

test('a choice is a drop-down of its allowed values', () => {
  const html = controlHtml('attribution_model', ADNET_SETTINGS.attribution_model, 'last', 'x');
  assert.match(html, /<option value="last" selected>Last<\/option>/); assert.match(html, /<option value="first">First<\/option>/);
});

test('every group renders every setting: a badge with the current value, a label, a hint and a 44px control', () => {
  for (const group of ['module', 'verification', 'money', 'payouts']) {
    const html = settingsPanel(group, defaults, true);
    for (const k of settingsInGroup(group)) {
      assert.ok(html.includes(`<code>${k}</code>`), `${group}: ${k} card`);
      assert.ok(html.includes(`for="set-${k}"`) && html.includes(`id="set-${k}"`), `${group}: ${k} label is tied to its control`);
      assert.ok(kindHint(ADNET_SETTINGS[k]).length > 0, `${k} hint`);
    }
    assert.match(html, /role-badge/); assert.match(html, /min-height:44px/);
  }
});

test('read-only staff see the current value in words and no form', () => {
  const html = settingsPanel('module', { ...defaults, module_enabled: 'on' }, false);
  assert.ok(!html.includes('<form')); assert.match(html, /Current value: <strong>ON<\/strong>/);
});

test('values are escaped', () => {
  const html = controlHtml('ads_base_url', ADNET_SETTINGS.ads_base_url, '"><script>alert(1)</script>', 'x');
  assert.ok(!html.includes('<script>')); assert.match(html, /&lt;script&gt;/);
});
