// test/geo-rules.test.js: pure country-rule logic (foundation of the geo-aware site). Not run by the author.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCountryList, countryListError, visitorCountry, ruleOf, ruleAllows, describeRule, countriesOf, isOpenRule, GROUPS, UNKNOWN } from '../worker/geo-rules.js';
import { createTestDb, applyMigrations } from './support/d1-shim.js';

describe('parsing bulk entries', () => {
  test('commas, spaces, semicolons and new lines; case and duplicates; UK means GB', () => {
    assert.deepEqual(parseCountryList('de, AT;ch\nde uk').codes, ['DE', 'AT', 'CH', 'GB']);
    assert.deepEqual(parseCountryList('').codes, []); assert.deepEqual(parseCountryList(null).codes, []);
  });
  test('groups expand to explicit codes', () => {
    assert.equal(parseCountryList('@EU').codes.length, 27); assert.ok(parseCountryList('@eea').codes.includes('NO'));
    assert.deepEqual(parseCountryList('@DACH @benelux').codes, ['DE', 'AT', 'CH', 'BE', 'NL', 'LU']); assert.equal(GROUPS.EEA.length, 30);
  });
  test('unknown tokens are reported, special Cloudflare codes are accepted', () => {
    const r = parseCountryList('DE ZZ @NOPE Germany'); assert.equal(r.ok, false); assert.deepEqual(r.invalid, ['ZZ', '@NOPE', 'Germany']);
    assert.ok(parseCountryList('XX T1').ok);
    assert.match(countryListError('Allowed', 'ZZ'), /"ZZ" is not a valid country code/); assert.equal(countryListError('Allowed', 'DE,FR'), '');
  });
});

describe('rule evaluation', () => {
  test('empty rule = everyone, including unknown visitors', () => {
    const r = ruleOf('', ''); assert.ok(isOpenRule(r)); assert.ok(ruleAllows(r, 'US')); assert.ok(ruleAllows(r, UNKNOWN)); assert.equal(describeRule(r), 'Everyone');
  });
  test('allow list: only those countries; unknown visitors are not in it', () => {
    const r = ruleOf('DE,AT', ''); assert.ok(ruleAllows(r, 'DE')); assert.ok(!ruleAllows(r, 'FR')); assert.ok(!ruleAllows(r, UNKNOWN)); assert.equal(describeRule(r), 'Only DE, AT');
  });
  test('deny list: everyone except', () => {
    const r = ruleOf('', 'US'); assert.ok(!ruleAllows(r, 'US')); assert.ok(ruleAllows(r, 'FR')); assert.ok(ruleAllows(r, UNKNOWN)); assert.equal(describeRule(r), 'Everyone except US');
  });
  test('deny wins over allow', () => {
    const r = ruleOf('@DACH', 'CH'); assert.ok(ruleAllows(r, 'DE')); assert.ok(!ruleAllows(r, 'CH')); assert.equal(describeRule(r), 'Only DE, AT, CH (not CH)');
  });
  test('a stored rule with junk never throws and ignores the junk', () => {
    const r = ruleOf('DE, nonsense', ['FR']); assert.ok(ruleAllows(r, 'DE')); assert.ok(!ruleAllows(r, 'FR'));
  });
  test('countriesOf gathers every mentioned country', () => {
    assert.deepEqual([...countriesOf([ruleOf('DE', 'US'), null, ruleOf('FR', '')])].sort(), ['DE', 'FR', 'US']);
  });
});

describe('visitor country', () => {
  test('request.cf.country wins, then the CF-IPCountry header; invalid or missing is unknown', () => {
    const req = (h, cf) => { const r = new Request('https://x.test/', { headers: h }); if (cf) r.cf = cf; return r; };
    assert.equal(visitorCountry(req({ 'cf-ipcountry': 'fr' }, { country: 'DE' })), 'DE');
    assert.equal(visitorCountry(req({ 'cf-ipcountry': 'fr' })), 'FR'); assert.equal(visitorCountry(req({ 'cf-ipcountry': 'ZZZ' })), UNKNOWN); assert.equal(visitorCountry(req({})), UNKNOWN);
  });
});

describe('migration 0121', () => {
  test('adds the geo columns and the two override tables; existing rows stay open', async () => {
    const db = createTestDb(); applyMigrations(db);
    for (const t of ['lummet_nav_links', 'lummet_homepage_sections', 'lummet_pages', 'lummet_advertisements']) {
      const cols = (await db.prepare(`PRAGMA table_info(${t})`).all()).results.map((c) => c.name);
      assert.ok(cols.includes('geo_allow') && cols.includes('geo_deny'), t);
    }
    assert.ok((await db.prepare("SELECT 1 FROM lummet_geo_overrides").all()).results && (await db.prepare("SELECT 1 FROM lummet_geo_override_links").all()).results);
    assert.ok(readFileSync(new URL('../migrations/0121_geo_aware_site.sql', import.meta.url), 'utf8').includes('Additive'));
  });
});
