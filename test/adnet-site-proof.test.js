// Partner Ads phases 25 + 26: ownership proof (DNS, file, meta tag, live snippet), the approval gate, the snippet script, the landing ping,
// browser reports from sites we do not host, the daily re-check, the staff alerts page, and the additions after that (automatic approval,
// owner reminders, the owner's landings CSV, staff take-over, the "needs proof" filter, the per-key ping limit).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import adsWorker from '../lummet-ads/worker.js';
import { authenticateAdmin } from '../worker/auth.js';
import worker from '../worker/index.js';
import { setup } from './support/ads-chain.js';
import { FIXTURE_PASSWORDS } from './support/fixtures.js';
import { runAdsNotifications } from '../worker/adnet/notify.js';
import { hasMetaToken, proofSatisfied, cnameTarget, checkDns, METHODS } from '../worker/adnet/site-proof.js';
import { snippetSource, cleanPath, PING_PER_MINUTE } from '../worker/adnet/site-beacon.js';
import { MAX_PATHS_PER_DAY } from '../worker/repositories/adnet-site-proof.js';

const ADS = 'https://ads.test';
const set = (t, key, value) => t.staff('PUT', '/api/platform/ads/settings', { json: { key, value } });
const adsEnv = (t) => ({ ADS_DB: t.ads, CREDENTIAL_KEK: t.env.CREDENTIAL_KEK });
const adsReq = (t, path, { method = 'GET', headers = {}, body } = {}) => adsWorker.fetch(new Request(`${ADS}${path}`, { method, headers, body }), adsEnv(t));
const row = (t, id) => t.ads.prepare('SELECT * FROM adnet_sites WHERE id = ?').bind(id).first();
const count = async (t, sql, ...args) => (await t.ads.prepare(sql).bind(...args).first()).n;
// A site's token and public key are made the first time its page is read.
const keysOf = async (t, id = t.siteId) => { await t.staff('GET', `/api/platform/ads/sites/${id}`); const r = await row(t, id); return { token: r.proof_token, key: r.public_key }; };
const newStaffSite = async (t, host, { consent = true } = {}) => {
  const id = (await (await t.staff('POST', '/api/platform/ads/sites', { json: { name: `Site ${host}`, host } })).json()).id;
  if (consent) await t.staff('POST', `/api/platform/ads/sites/${id}/consent`, { json: { note: 'Owner agreed by email' } });
  return id;
};
const proofVia = (t, id, method, body = {}) => t.staff('POST', `/api/platform/ads/sites/${id}/proof`, { json: { method, ...body } });
const approve = (t, id, extra = {}) => t.staff('POST', `/api/platform/ads/sites/${id}/status`, { json: { to: 'approved', ...extra } });
const serveToken = (t, token) => { t.env.PROOF_FETCH = async (_host, path) => (path === '/.well-known/lummet-ads.txt' ? { ok: true, status: 200, text: `${token}\n` } : { ok: false, error: 'site_answered_404' }); };
const ageProofs = (t) => t.ads.prepare(`UPDATE adnet_site_proofs SET checked_at = datetime('now', '-2 days')`).run();
const tick = (t) => runAdsNotifications(t.env);
const withClock = async (ms, fn) => { const real = Date.now; Date.now = () => real() + ms; try { return await fn(); } finally { Date.now = real; } };

describe('proof methods', () => {
  test('meta tag: attribute order, quotes and case do not matter; the wrong name or token never passes', () => {
    const tok = 'abc123';
    for (const tag of ['<meta name="lummet-ads-verification" content="abc123">', "<meta name='lummet-ads-verification' content='abc123'>", '<meta content="abc123" name="lummet-ads-verification" />', '<META NAME="Lummet-Ads-Verification" CONTENT=" abc123 ">']) assert.equal(hasMetaToken(`<html><head>${tag}</head></html>`, tok), true, tag);
    for (const tag of ['<meta name="lummet-ads-verification" content="abc1234">', '<meta name="other" content="abc123">', '<meta name="lummet-ads-verification">', '<p>abc123</p>']) assert.equal(hasMetaToken(`<head>${tag}</head>`, tok), false, tag);
    assert.equal(hasMetaToken('', tok), false); assert.equal(hasMetaToken(null, tok), false);
  });

  test('DNS: a TXT record or a CNAME to <token>.verify.<ads host> passes; anything else fails with a clear message', async () => {
    const token = 'f'.repeat(32), base = 'https://ads.test';
    assert.equal(cnameTarget(token, base), `${token}.verify.ads.test`); assert.equal(cnameTarget(token, ''), '');
    const txt = { PROOF_TXT_RESOLVER: async (n) => (n === '_lummet-ads.shop.example' ? [`lummet-ads-verify=${token}`] : []), PROOF_CNAME_RESOLVER: async () => [] };
    assert.equal((await checkDns(txt, 'shop.example', token, base)).ok, true);
    const cname = { PROOF_TXT_RESOLVER: async () => [], PROOF_CNAME_RESOLVER: async (n) => (n === '_lummet-ads.shop.example' ? [`${token}.verify.ads.test.`] : []) };
    const ok = await checkDns(cname, 'shop.example', token, base);
    assert.equal(ok.ok, true); assert.match(ok.detail, /CNAME/);
    const wrong = { PROOF_TXT_RESOLVER: async () => ['lummet-ads-verify=nope'], PROOF_CNAME_RESOLVER: async () => [`${'0'.repeat(32)}.verify.ads.test`] };
    const bad = await checkDns(wrong, 'shop.example', token, base);
    assert.equal(bad.ok, false); assert.match(bad.detail, /No TXT record/);
    const boom = { PROOF_TXT_RESOLVER: async () => { throw new Error('x'); }, PROOF_CNAME_RESOLVER: async () => { throw new Error('y'); } };
    assert.equal((await checkDns(boom, 'shop.example', token, base)).ok, false); // a failing resolver is a miss, never an error
  });

  test('policy matrix: advisory never blocks, required needs DNS/file/meta, required_or_snippet also accepts the snippet', () => {
    const p = (method, status = 'passed') => ({ method, status });
    const outside = { tenant_id: null }, hosted = { tenant_id: 't1' };
    for (const policy of ['advisory', 'required', 'required_or_snippet']) assert.equal(proofSatisfied(policy, hosted, []), true, `hosted ${policy}`);
    assert.equal(proofSatisfied('advisory', outside, []), true);
    assert.equal(proofSatisfied('required', outside, []), false);
    for (const m of ['dns_txt', 'html_file', 'meta_tag']) { assert.equal(proofSatisfied('required', outside, [p(m)]), true, m); assert.equal(proofSatisfied('required_or_snippet', outside, [p(m)]), true, m); assert.equal(proofSatisfied('required', outside, [p(m, 'failed')]), false, `${m} failed`); }
    assert.equal(proofSatisfied('required', outside, [p('snippet')]), false);
    assert.equal(proofSatisfied('required_or_snippet', outside, [p('snippet')]), true);
    assert.equal(proofSatisfied('required_or_snippet', outside, [p('snippet', 'failed')]), false);
    assert.equal(proofSatisfied('nonsense', outside, []), true); // an unknown policy never locks staff out
    assert.deepEqual(METHODS, ['dns_txt', 'html_file', 'meta_tag', 'snippet']);
  });
});

describe('approval gate and override', () => {
  test('required: approval is refused without proof, a short reason is refused, a written reason approves and is audited and alerted', async () => {
    const t = await setup(); await set(t, 'site_proof_policy', 'required');
    const id = await newStaffSite(t, 'gate.example.com');
    const refused = await approve(t, id); assert.equal(refused.status, 409);
    assert.match((await refused.json()).error, /proof_required/);
    assert.equal((await approve(t, id, { override_reason: 'too short' })).status, 409);
    assert.equal((await row(t, id)).status, 'pending');
    assert.equal((await approve(t, id, { override_reason: 'Owner confirmed by phone on a call' })).status, 200);
    const s = await row(t, id); assert.equal(s.status, 'approved'); assert.equal(s.proof_override_reason, 'Owner confirmed by phone on a call');
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_audit WHERE action = 'site.proof_overridden' AND entity_id = ?`, id), 1);
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_staff_notices WHERE kind = 'feed.proof_overridden'`), 1);
  });

  test('a passed proof approves with no override, records consent by itself and leaves no override trail', async () => {
    const t = await setup(); await set(t, 'site_proof_policy', 'required');
    const id = await newStaffSite(t, 'proven.example.com', { consent: false });
    const { token } = await keysOf(t, id); serveToken(t, token);
    const r = await (await proofVia(t, id, 'html_file')).json();
    assert.equal(r.passed, true);
    assert.ok((await row(t, id)).owner_consent_at, 'consent recorded by the proof');
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_audit WHERE action = 'site.consent' AND entity_id = ? AND actor_type = 'system'`, id), 1);
    assert.equal((await approve(t, id)).status, 200);
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_audit WHERE action = 'site.proof_overridden'`), 0);
    assert.equal((await row(t, id)).proof_method, 'html_file');
  });

  test('advisory (the default) approves without proof exactly as before; a Lummet-hosted site is never gated', async () => {
    const t = await setup();
    const id = await newStaffSite(t, 'advisory.example.com');
    assert.equal((await approve(t, id)).status, 200);
    await set(t, 'site_proof_policy', 'required');
    const hosted = await newStaffSite(t, 'hosted.example.com');
    await t.ads.prepare(`UPDATE adnet_sites SET tenant_id = 'tenant-a' WHERE id = ?`).bind(hosted).run();
    assert.equal((await approve(t, hosted)).status, 200);
  });

  test('a failed check is recorded and alerted; rotating the token clears results and the verified stamp', async () => {
    const t = await setup();
    const id = await newStaffSite(t, 'rotate.example.com');
    const { token } = await keysOf(t, id);
    t.env.PROOF_FETCH = async () => ({ ok: true, status: 200, text: 'nothing here' });
    const miss = await (await proofVia(t, id, 'meta_tag')).json(); assert.equal(miss.passed, false);
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_staff_notices WHERE kind = 'feed.proof_failed'`), 1);
    serveToken(t, token); assert.equal((await (await proofVia(t, id, 'html_file')).json()).passed, true);
    assert.ok((await row(t, id)).proof_verified_at);
    assert.equal((await t.staff('POST', `/api/platform/ads/sites/${id}/proof/rotate`, { json: {} })).status, 200);
    const after = await row(t, id);
    assert.notEqual(after.proof_token, token); assert.equal(after.proof_verified_at, null);
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_site_proofs WHERE site_id = ? AND method IN ('dns_txt','html_file','meta_tag')`, id), 0);
    assert.equal((await t.staff('POST', `/api/platform/ads/sites/${id}/proof`, { json: { method: 'bogus' } })).status, 422);
  });
});

describe('the snippet script', () => {
  test('GET /v1/s/<key>.js serves the script with the key; unknown or malformed keys are 404; a disabled site gets a comment', async () => {
    const t = await setup(); const { key } = await keysOf(t);
    const res = await adsReq(t, `/v1/s/${key}.js`);
    assert.equal(res.status, 200); assert.match(res.headers.get('content-type'), /javascript/); assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    const src = await res.text(); assert.ok(src.includes(JSON.stringify(key))); assert.ok(src.includes(JSON.stringify(ADS)));
    assert.equal((await adsReq(t, `/v1/s/pk_${'0'.repeat(20)}.js`)).status, 404);
    assert.equal((await adsReq(t, '/v1/s/not-a-key.js')).status, 404);
    await t.staff('POST', `/api/platform/ads/sites/${t.siteId}/status`, { json: { to: 'disabled' } });
    const off = await adsReq(t, `/v1/s/${key}.js`); assert.equal(off.status, 200); assert.match(await off.text(), /site disabled/);
  });

  // Runs the real script in a sandbox that stands in for a browser.
  const browser = ({ search = '', pathname = '/en/news/big-story', store = new Map(), hidden = false } = {}) => {
    const listeners = {}, timers = [], beacons = [], images = [], clock = { t: 1_700_000_000_000 }, replaced = [];
    const add = (n, f) => { (listeners[n] ||= []).push(f); };
    class Img { set src(v) { images.push(v); this._s = v; } get src() { return this._s; } }
    class Bl { constructor(parts, o) { this.text = parts.join(''); this.type = o?.type; } }
    const documentEl = { scrollHeight: 2000, clientHeight: 800, scrollTop: 0 };
    const win = { addEventListener: add, pageYOffset: 600, innerHeight: 800 };
    const doc = { documentElement: documentEl, body: { scrollHeight: 2000 }, visibilityState: hidden ? 'hidden' : 'visible', addEventListener: add };
    const sandbox = { window: win, document: doc, location: { pathname, search, hash: '' }, Image: Img, Blob: Bl, URLSearchParams, JSON, Date: { now: () => clock.t }, encodeURIComponent,
      navigator: { sendBeacon: (url, blob) => { beacons.push({ url, body: JSON.parse(blob.text) }); return true; } },
      sessionStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
      history: { state: null, replaceState: (_s, _t, u) => replaced.push(u) }, setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, fetch: () => { throw new Error('fetch should not be needed'); } };
    return { sandbox, run: (src) => vm.runInNewContext(src, sandbox), listeners, timers, beacons, images, clock, replaced, store };
  };
  const TOKEN = `${'a'.repeat(24)}.${'b'.repeat(40)}`;

  test('it pings with the page path, removes ?_lv= from the address, sends load, then engagement with measured time, scroll and clicks', () => {
    const b = browser({ search: `?_lv=${TOKEN}&x=1` });
    b.run(snippetSource(ADS, 'pk_0123456789abcdef0123'));
    assert.equal(b.images.length, 1); assert.match(b.images[0], /^https:\/\/ads\.test\/v1\/ping\?k=pk_0123456789abcdef0123&p=%2Fen%2Fnews%2Fbig-story&_=\d+$/);
    assert.deepEqual(b.replaced, ['/en/news/big-story?x=1']);
    assert.equal(b.store.get('_lvt_pk_0123456789abcdef0123'), TOKEN);
    assert.equal(b.beacons.length, 1); assert.equal(b.beacons[0].url, `${ADS}/v1/b`);
    assert.deepEqual(b.beacons[0].body, { k: 'pk_0123456789abcdef0123', token: TOKEN, events: [{ t: 'load' }] });
    b.listeners.click[0](); b.listeners.click[0](); // two interactions
    b.clock.t += 12_000;
    b.timers.find((x) => x.ms === 12000).fn();     // the 12 s report
    const eng = b.beacons[1].body.events[0];
    assert.equal(eng.t, 'engage'); assert.ok(eng.visible_ms >= 12000 && eng.visible_ms < 13000, String(eng.visible_ms)); assert.equal(eng.scroll_pct, 70); assert.equal(eng.interactions, 2);
    b.listeners.pagehide[0](); assert.equal(b.beacons[2].body.events[0].t, 'engage'); // leaving the page reports once more
  });

  test('a second page of the same visit sends pv (no address change); no token or a malformed one sends nothing but the ping', () => {
    const store = new Map(); const first = browser({ search: `?_lv=${TOKEN}`, store }); first.run(snippetSource(ADS, 'pk_0123456789abcdef0123'));
    const second = browser({ pathname: '/en/casino', store }); second.run(snippetSource(ADS, 'pk_0123456789abcdef0123'));
    assert.deepEqual(second.beacons[0].body.events, [{ t: 'pv' }]); assert.deepEqual(second.replaced, []);
    const none = browser(); none.run(snippetSource(ADS, 'pk_0123456789abcdef0123')); assert.equal(none.images.length, 1); assert.equal(none.beacons.length, 0);
    const bad = browser({ search: '?_lv=short' }); bad.run(snippetSource(ADS, 'pk_0123456789abcdef0123')); assert.equal(bad.beacons.length, 0);
    const otherSite = browser({ store }); otherSite.run(snippetSource(ADS, 'pk_ffffffffffffffffffff')); assert.equal(otherSite.beacons.length, 0, 'the token is kept per site key');
  });

  test('it can never break the page it sits on: a browser without storage, history or sendBeacon still runs without throwing', () => {
    const b = browser({ search: `?_lv=${TOKEN}` });
    b.sandbox.sessionStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
    b.sandbox.history = { replaceState() { throw new Error('nope'); } };
    b.sandbox.navigator = {}; let posted = 0; b.sandbox.fetch = () => { posted += 1; };
    assert.doesNotThrow(() => b.run(snippetSource(ADS, 'pk_0123456789abcdef0123')));
    assert.equal(posted, 1, 'falls back to fetch with keepalive');
    assert.doesNotThrow(() => vm.runInNewContext(snippetSource(ADS, 'pk_0123456789abcdef0123'), {}), 'even with no browser at all');
  });

  test('cleanPath keeps only a plain path', () => {
    assert.equal(cleanPath('/a/b?x=1#h'), '/a/b'); assert.equal(cleanPath('a/b'), ''); assert.equal(cleanPath('/a b'), ''); assert.equal(cleanPath(`/${'x'.repeat(250)}`), ''); assert.equal(cleanPath(null), '');
  });
});

describe('the landing ping', () => {
  const ping = (t, key, path, referer) => adsReq(t, `/v1/ping?k=${key}&p=${encodeURIComponent(path)}`, { headers: referer ? { referer } : {} });
  const gifOf = async (res) => Buffer.from(await res.arrayBuffer()).toString('hex');

  test('a landing from a page on the site counts and passes the snippet proof once; every answer is the same image', async () => {
    const t = await setup(); const { key } = await keysOf(t);
    const first = await ping(t, key, '/en/news/big-story', 'https://level.casino/en/news/big-story');
    assert.equal(first.status, 200); assert.equal(first.headers.get('content-type'), 'image/gif');
    const gif = await gifOf(first);
    await ping(t, key, '/en/news/big-story', 'https://www.level.casino/other'); // the www twin is the same site
    await ping(t, key, '/en/casino', 'https://level.casino/');
    assert.equal((await t.ads.prepare(`SELECT hits FROM adnet_site_landings WHERE site_id = ? AND path = '/en/news/big-story'`).bind(t.siteId).first()).hits, 2);
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_site_landings WHERE site_id = ?`, t.siteId), 2);
    assert.equal((await t.ads.prepare(`SELECT status FROM adnet_site_proofs WHERE site_id = ? AND method = 'snippet'`).bind(t.siteId).first()).status, 'passed');
    assert.equal((await row(t, t.siteId)).proof_verified_at, null, 'a landing alone does not say "ownership proven" while the policy does not count the snippet');
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_staff_notices WHERE kind = 'feed.proof_passed'`), 1, 'staff are told once');
    for (const res of [await ping(t, key, '/x', 'https://evil.example/'), await ping(t, 'pk_ffffffffffffffffffff', '/x', 'https://level.casino/'), await ping(t, 'garbage', '/x', 'https://level.casino/')]) { assert.equal(res.status, 200); assert.equal(await gifOf(res), gif); }
  });

  test('a forged or missing Referer, an http page, a bad path or a disabled site counts nothing', async () => {
    const t = await setup(); const { key } = await keysOf(t);
    await ping(t, key, '/x', 'https://evil.example/'); await ping(t, key, '/x'); await ping(t, key, '/x', 'http://level.casino/'); await ping(t, key, 'no-slash', 'https://level.casino/'); await ping(t, key, '/x', 'https://level.casino.evil.example/');
    assert.equal(await count(t, 'SELECT COUNT(*) AS n FROM adnet_site_landings'), 0);
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_site_proofs WHERE method = 'snippet'`), 0);
    await t.staff('POST', `/api/platform/ads/sites/${t.siteId}/status`, { json: { to: 'disabled' } });
    await ping(t, key, '/x', 'https://level.casino/'); assert.equal(await count(t, 'SELECT COUNT(*) AS n FROM adnet_site_landings'), 0);
  });

  test(`only ${MAX_PATHS_PER_DAY} different paths per site and day are kept (made-up paths cannot fill the table), but known ones keep counting`, async () => {
    const t = await setup(); const { key } = await keysOf(t);
    for (let i = 0; i < MAX_PATHS_PER_DAY + 5; i += 1) await ping(t, key, `/p${i}`, 'https://level.casino/');
    assert.equal(await count(t, 'SELECT COUNT(*) AS n FROM adnet_site_landings'), MAX_PATHS_PER_DAY);
    await ping(t, key, '/p0', 'https://level.casino/');
    assert.equal((await t.ads.prepare(`SELECT hits FROM adnet_site_landings WHERE path = '/p0'`).first()).hits, 2);
  });

  test(`one site key counts at most ${PING_PER_MINUTE} pings a minute; the rest are answered the same way and not counted`, async () => {
    const t = await setup(); const { key } = await keysOf(t);
    for (let i = 0; i < PING_PER_MINUTE + 15; i += 1) await ping(t, key, '/busy', 'https://level.casino/');
    assert.equal((await t.ads.prepare(`SELECT hits FROM adnet_site_landings WHERE path = '/busy'`).first()).hits, PING_PER_MINUTE);
    assert.equal((await ping(t, key, '/busy', 'https://level.casino/')).status, 200);
  });
});

describe('browser reports (POST /v1/b)', () => {
  const adsFetch = (t, url, o = {}) => { const req = new Request(url, { headers: { 'CF-Connecting-IP': '9.9.9.9', 'User-Agent': 'Mozilla/5.0 (Windows)', ...(o.headers || {}) }, redirect: 'manual' }); Object.defineProperty(req, 'cf', { value: { country: 'FR', continent: 'EU' } }); return adsWorker.fetch(req, adsEnv(t)); };
  const prepared = async (t) => {
    const { key } = await keysOf(t); const id = await t.activeCampaign(); const link = await t.link(id, 'reserved', t.domainId);
    const res = await adsFetch(t, `https://supui.com/${link.code}`); const token = new URL(res.headers.get('location')).searchParams.get('_lv');
    assert.ok(token); return { key, token, id };
  };
  const report = (t, key, token, events, { origin = 'https://level.casino', headers = {}, raw } = {}) => adsReq(t, '/v1/b', { method: 'POST', headers: { 'content-type': 'text/plain', ...(origin ? { origin } : {}), ...headers }, body: raw ?? JSON.stringify({ k: key, token, events }) });
  const visit = (t) => t.ads.prepare('SELECT * FROM adnet_visits').first();
  const ENGAGED = [{ t: 'engage', visible_ms: 12000, scroll_pct: 60, interactions: 2 }];

  test('load marks the visit as browser-reported and landed; with the default (review) it never qualifies by itself', async () => {
    const t = await setup(); const { key, token } = await prepared(t);
    assert.equal((await report(t, key, token, [{ t: 'load' }])).status, 204);
    let v = await visit(t); assert.equal(v.source, 'browser'); assert.ok(v.landed_at);
    assert.equal((await withClock(15000, () => report(t, key, token, ENGAGED))).status, 204);
    v = await visit(t); assert.ok(v.visible_ms >= 10000); assert.notEqual(v.status, 'qualified'); assert.equal(v.status, 'in_review');
  });

  test('outside_site_tracking = trusted qualifies the same visit; off ignores every report', async () => {
    const t = await setup(); await set(t, 'outside_site_tracking', 'trusted'); const { key, token } = await prepared(t);
    await report(t, key, token, [{ t: 'load' }]); await withClock(15000, () => report(t, key, token, ENGAGED));
    assert.equal((await visit(t)).status, 'qualified');
    const off = await setup(); await set(off, 'outside_site_tracking', 'off'); const o = await prepared(off);
    assert.equal((await report(off, o.key, o.token, [{ t: 'load' }])).status, 204);
    const v = await visit(off); assert.equal(v.landed_at, null); assert.equal(v.source, 'server');
  });

  test('a report must come from the site\'s own https address: another site, no Origin, http, or a look-alike host is ignored', async () => {
    const t = await setup(); const { key, token } = await prepared(t);
    for (const origin of ['https://evil.example', 'http://level.casino', 'https://level.casino.evil.example', null]) { assert.equal((await report(t, key, token, [{ t: 'load' }], { origin })).status, 204); assert.equal((await visit(t)).landed_at, null, String(origin)); }
    assert.equal((await report(t, key, token, [{ t: 'load' }], { origin: null, headers: { referer: 'https://www.level.casino/page' } })).status, 204);
    assert.ok((await visit(t)).landed_at, 'the Referer of the site itself is accepted when there is no Origin');
  });

  test('refused: a tenant-hosted site, a token of another site, a bad key, bad JSON, an oversized body, an unapproved site', async () => {
    const t = await setup(); const { key, token } = await prepared(t);
    const other = await newStaffSite(t, 'second-outside.example'); const otherKeys = await keysOf(t, other); await approve(t, other);
    await report(t, otherKeys.key, token, [{ t: 'load' }], { origin: 'https://second-outside.example' });
    assert.equal((await visit(t)).landed_at, null, 'a token made for another site is refused');
    for (const raw of ['{not json', JSON.stringify({ k: 'bad', token, events: [{ t: 'load' }] }), JSON.stringify([1, 2]), 'x'.repeat(20000)]) assert.equal((await report(t, key, token, [], { raw })).status, 204);
    assert.equal((await visit(t)).landed_at, null);
    await t.ads.prepare(`UPDATE adnet_sites SET status = 'pending' WHERE id = ?`).bind(t.siteId).run();
    await report(t, key, token, [{ t: 'load' }]); assert.equal((await visit(t)).landed_at, null);
    await t.ads.prepare(`UPDATE adnet_sites SET status = 'approved', tenant_id = 'tenant-a' WHERE id = ?`).bind(t.siteId).run();
    await report(t, key, token, [{ t: 'load' }]); assert.equal((await visit(t)).landed_at, null, 'a hosted site signs its own reports');
  });

  test('a repeated load is not a second landing, and the answer is always an empty 204', async () => {
    const t = await setup(); const { key, token } = await prepared(t);
    await report(t, key, token, [{ t: 'load' }]); const again = await report(t, key, token, [{ t: 'load' }]);
    assert.equal(again.status, 204); assert.equal(await again.text(), '');
    assert.equal((await visit(t)).source, 'browser');
  });
});

describe('the daily re-check', () => {
  const lostSetup = async (t) => {
    await set(t, 'ads_base_url', ADS);
    const { token } = await keysOf(t); serveToken(t, token);
    assert.equal((await (await proofVia(t, t.siteId, 'html_file')).json()).passed, true);
    return token;
  };
  const gone = (t) => { t.env.PROOF_FETCH = async () => ({ ok: false, error: 'site_not_reachable' }); };

  test('one failed look changes nothing, a pass resets the count, three in a row lose the proof (staff alert, owner notice)', async () => {
    const t = await setup(); const token = await lostSetup(t);
    await t.ads.prepare(`UPDATE adnet_sites SET owner_partner_id = ? WHERE id = ?`).bind(t.partner.id, t.siteId).run();
    gone(t); await ageProofs(t); await tick(t);
    assert.equal((await t.ads.prepare(`SELECT fail_streak FROM adnet_site_proofs WHERE method = 'html_file'`).first()).fail_streak, 1);
    assert.equal((await row(t, t.siteId)).proof_lost_at, null);
    serveToken(t, token); await ageProofs(t); await tick(t);
    assert.equal((await t.ads.prepare(`SELECT fail_streak FROM adnet_site_proofs WHERE method = 'html_file'`).first()).fail_streak, 0);
    gone(t); for (let i = 0; i < 3; i += 1) { await ageProofs(t); await tick(t); }
    const s = await row(t, t.siteId); assert.ok(s.proof_lost_at); assert.equal(s.status, 'approved', 'alert only: the site keeps working');
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_staff_notices WHERE kind = 'feed.proof_lost'`), 1);
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_notifications WHERE kind = 'site.proof_lost' AND partner_id = ?`, t.partner.id), 1);
    await ageProofs(t); await tick(t); assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_staff_notices WHERE kind = 'feed.proof_lost'`), 1, 'told once');
    serveToken(t, token); assert.equal((await (await proofVia(t, t.siteId, 'html_file')).json()).passed, true);
    assert.equal((await row(t, t.siteId)).proof_lost_at, null, 'a pass clears "proof lost"');
  });

  test('site_proof_recheck_action = disable also switches the site off, with a system history row', async () => {
    const t = await setup(); await lostSetup(t); await set(t, 'site_proof_recheck_action', 'disable');
    gone(t); for (let i = 0; i < 3; i += 1) { await ageProofs(t); await tick(t); }
    assert.equal((await row(t, t.siteId)).status, 'disabled');
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_audit WHERE action = 'site.disabled' AND actor_type = 'system' AND entity_id = ?`, t.siteId), 1);
  });

  test('another passing proof keeps the site; the snippet and hosted sites are never re-checked by this job', async () => {
    const t = await setup(); const token = await lostSetup(t);
    t.env.PROOF_TXT_RESOLVER = async () => [`lummet-ads-verify=${token}`]; t.env.PROOF_CNAME_RESOLVER = async () => [];
    assert.equal((await (await proofVia(t, t.siteId, 'dns_txt')).json()).passed, true);
    t.env.PROOF_FETCH = async () => ({ ok: false, error: 'gone' }); // only the file disappears
    for (let i = 0; i < 4; i += 1) { await ageProofs(t); await tick(t); }
    assert.equal((await row(t, t.siteId)).proof_lost_at, null);
    await t.ads.prepare(`UPDATE adnet_sites SET tenant_id = 'tenant-a' WHERE id = ?`).bind(t.siteId).run();
    const before = await t.ads.prepare('SELECT checked_at FROM adnet_site_proofs WHERE method = ?').bind('html_file').first();
    await ageProofs(t); await tick(t);
    assert.equal((await t.ads.prepare('SELECT checked_at FROM adnet_site_proofs WHERE method = ?').bind('html_file').first()).checked_at <= before.checked_at, true);
  });
});

describe('staff alerts', () => {
  test('the page lists alerts, marks them read and shows the unread count on the overview', async () => {
    const t = await setup(); const id = await newStaffSite(t, 'alerts.example.com');
    await t.ads.prepare(`INSERT INTO adnet_sites (id, name, host) VALUES ('fresh-site-1', 'Fresh', 'fresh.example.org')`).run();
    await tick(t);
    const list = await (await t.staff('GET', '/api/platform/ads/alerts')).json();
    assert.ok(list.data.some((n) => n.kind === 'feed.site_waiting' && n.link.includes('fresh-site-1')), JSON.stringify(list.data.map((n) => n.kind)));
    assert.ok(list.unread >= 1);
    assert.match(await (await t.staff('GET', '/platform/ads/alerts')).text(), /Fresh/);
    assert.equal((await (await t.staff('GET', '/api/platform/ads/status')).json()).data.unread_alerts, list.unread);
    const one = list.data[0].id;
    await t.staff('POST', '/api/platform/ads/alerts/read', { json: { id: one } });
    assert.equal((await (await t.staff('GET', '/api/platform/ads/alerts')).json()).unread, list.unread - 1);
    await t.staff('POST', '/api/platform/ads/alerts/read', { json: { all: true } });
    assert.equal((await (await t.staff('GET', '/api/platform/ads/alerts')).json()).unread, 0);
    assert.ok(id);
  });

  test('each person sees only the alerts their permissions cover; nobody without any gets the page', async () => {
    const t = await setup();
    await t.ads.prepare(`INSERT INTO adnet_staff_notices (id, kind, resource, title) VALUES ('n-sites', 'feed.site_waiting', 'sites', 'A site waits'), ('n-pay', 'feed.payout_requested', 'payouts', 'A payout waits')`).run();
    const admin = await t.db.prepare(`SELECT id FROM lummet_admins WHERE email = 'staffA@example.com'`).first();
    const login = async () => `lummet_session=${(await authenticateAdmin(t.env, 'staffA@example.com', FIXTURE_PASSWORDS.staffA, 'ip-9')).sessionId}`;
    const see = (cookie) => worker.fetch(new Request('https://lummet.test/api/platform/ads/alerts', { headers: { Cookie: cookie, 'CF-Connecting-IP': '1.1.1.1' } }), t.env, { waitUntil() {} });
    assert.equal((await see(await login())).status, 403, 'no permission, no feed');
    await t.db.prepare(`INSERT INTO lummet_admin_permissions (admin_id, area, resource, action, allowed) VALUES (?, 'platform', 'adnet_sites', 'read', 1)`).bind(admin.id).run();
    const body = await (await see(await login())).json();
    assert.deepEqual(body.data.map((n) => n.id), ['n-sites']);
    assert.equal(body.unread, 1);
  });

  test('with staff_notify_email on, each person with the permission gets one email per alert, never two; off (the default) sends none', async () => {
    const t = await setup();
    const mails = async () => (await t.db.prepare(`SELECT to_email FROM email_outbox WHERE template = 'adnet_notice' AND subject LIKE 'Lummet Partner Ads:%'`).all()).results;
    await t.ads.prepare(`INSERT INTO adnet_sites (id, name, host) VALUES ('mail-site-1', 'Mail', 'mail.example.org')`).run();
    await tick(t); assert.equal((await mails()).length, 0, 'off by default');
    await set(t, 'staff_notify_email', 'on');
    await t.ads.prepare(`INSERT INTO adnet_sites (id, name, host) VALUES ('mail-site-2', 'Mail two', 'mail2.example.org')`).run();
    await tick(t); await tick(t); await tick(t);
    const sent = await mails(); const sup = sent.filter((m) => m.to_email === 'superadmin@example.com');
    assert.equal(sup.length, 1, JSON.stringify(sent));
    assert.equal(new Set(sent.map((m) => m.to_email)).size, sent.length, 'one email per person');
  });
});

describe('phase 26 additions', () => {
  const ownerSite = async (t, host = 'owned.example.com') => {
    await set(t, 'partner_sites_enabled', 'on');
    const res = await t.send('POST', '/partner-ads/sites', { cookie: t.cookie, form: { host, name: 'Owned' } });
    assert.equal(res.status, 302); return res.headers.get('location').match(/sites\/([\w-]+)/)[1];
  };
  const ownerProof = (t, id, method = 'html_file') => t.send('POST', `/partner-ads/sites/${id}/proof`, { cookie: t.cookie, form: { method } });
  const flash = (res) => decodeURIComponent((/flash=([^&]*)/.exec(res.headers.get('location')) || [])[1] || '');

  test('site_auto_approve: a counting proof approves a waiting site by itself (history, owner notice, staff alert); off keeps staff in charge', async () => {
    const t = await setup(); const id = await ownerSite(t); const { token } = await keysOf(t, id); serveToken(t, token);
    assert.equal(flash(await ownerProof(t, id)).includes('approved automatically'), false);
    assert.equal((await row(t, id)).status, 'pending', 'default is off');
    await set(t, 'site_auto_approve', 'on'); await ownerProof(t, id);
    const s = await row(t, id); assert.equal(s.status, 'approved');
    assert.ok(await t.ads.prepare(`SELECT 1 AS x FROM adnet_audit WHERE action = 'site.approved' AND actor_type = 'system' AND entity_id = ?`).bind(id).first());
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_notifications WHERE kind = 'site.decision' AND partner_id = ?`, t.partner.id), 1);
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_staff_notices WHERE kind = 'feed.site_auto_approved'`), 1);
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_site_integrations WHERE site_id = ? AND status = 'active'`, id), 1, 'the hidden browser key exists');
  });

  test('auto-approve never touches a disabled site, a site with no passing proof, or a hosted site; the proof policy decides what counts', async () => {
    const t = await setup(); await set(t, 'site_auto_approve', 'on');
    const id = await ownerSite(t); const { token } = await keysOf(t, id); serveToken(t, token);
    await t.ads.prepare(`UPDATE adnet_sites SET status = 'disabled' WHERE id = ?`).bind(id).run(); await ownerProof(t, id);
    assert.equal((await row(t, id)).status, 'disabled');
    t.env.PROOF_FETCH = async () => ({ ok: true, status: 200, text: 'wrong' });
    const id2 = await ownerSite(t, 'second-owned.example.com'); await ownerProof(t, id2); assert.equal((await row(t, id2)).status, 'pending');
    await set(t, 'site_proof_policy', 'required'); // the snippet alone does not count under "required"
    const id3 = await ownerSite(t, 'third-owned.example.com'); const k3 = await keysOf(t, id3);
    await adsReq(t, `/v1/ping?k=${k3.key}&p=/`, { headers: { referer: 'https://third-owned.example.com/' } }); await tick(t);
    assert.equal((await row(t, id3)).status, 'pending'); assert.equal((await row(t, id3)).owner_consent_at, null);
  });

  test('the tick settles a site whose snippet reported (policy required_or_snippet): consent, then approval when auto-approve is on', async () => {
    const t = await setup(); await set(t, 'site_proof_policy', 'required_or_snippet');
    const id = await ownerSite(t); const { key } = await keysOf(t, id);
    await adsReq(t, `/v1/ping?k=${key}&p=/home`, { headers: { referer: 'https://owned.example.com/home' } });
    assert.equal((await row(t, id)).owner_consent_at, null, 'the public Worker only counts');
    await tick(t); let s = await row(t, id); assert.ok(s.owner_consent_at); assert.equal(s.status, 'pending');
    await set(t, 'site_auto_approve', 'on'); await tick(t); assert.equal((await row(t, id)).status, 'approved');
  });

  test('owner reminders: weekly, only for a waiting unproven partner site, not before three days, switchable, never twice in a week', async () => {
    const t = await setup(); const id = await ownerSite(t); const n = () => count(t, `SELECT COUNT(*) AS n FROM adnet_notifications WHERE kind = 'site.proof_reminder'`);
    await tick(t); assert.equal(await n(), 0, 'too new');
    await t.ads.prepare(`UPDATE adnet_sites SET created_at = datetime('now', '-4 days') WHERE id = ?`).bind(id).run();
    await tick(t); await tick(t); assert.equal(await n(), 1);
    await set(t, 'site_proof_reminders', 'off'); await runAdsNotifications(t.env, { now: Date.now() + 8 * 86400000 }); assert.equal(await n(), 1, 'switched off');
    await set(t, 'site_proof_reminders', 'on'); await runAdsNotifications(t.env, { now: Date.now() + 8 * 86400000 }); assert.equal(await n(), 2, 'a new week, a new reminder');
    await t.ads.prepare(`UPDATE adnet_sites SET created_at = datetime('now', '-70 days') WHERE id = ?`).bind(id).run();
    await runAdsNotifications(t.env, { now: Date.now() + 16 * 86400000 }); assert.equal(await n(), 2, 'stops after two months');
    const proven = await ownerSite(t, 'proven-owner.example.com'); await t.ads.prepare(`UPDATE adnet_sites SET created_at = datetime('now', '-5 days'), proof_verified_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(proven).run();
    await runAdsNotifications(t.env, { now: Date.now() + 24 * 86400000 }); assert.equal(await n(), 2, 'a proven site is never nudged');
  });

  test('the owner downloads the snippet landings as a CSV; nobody else can', async () => {
    const t = await setup(); const id = await ownerSite(t); const { key } = await keysOf(t, id);
    await adsReq(t, `/v1/ping?k=${key}&p=/offers/spring`, { headers: { referer: 'https://owned.example.com/' } });
    await adsReq(t, `/v1/ping?k=${key}&p=/offers/spring`, { headers: { referer: 'https://owned.example.com/' } });
    const res = await t.send('GET', `/partner-ads/sites/${id}/landings.csv`, { cookie: t.cookie });
    assert.equal(res.status, 200); assert.match(res.headers.get('content-type'), /text\/csv/); assert.match(res.headers.get('content-disposition'), /attachment; filename="landings-owned\.example\.com\.csv"/);
    const lines = (await res.text()).trim().split('\r\n'); assert.equal(lines[0], '"date_utc","page","landings"'); assert.match(lines[1], /^"\d{4}-\d\d-\d\d","\/offers\/spring","2"$/);
    assert.match(await (await t.send('GET', `/partner-ads/sites/${id}`, { cookie: t.cookie })).text(), /landings\.csv/);
    assert.equal((await t.send('GET', `/partner-ads/sites/${id}/landings.csv`)).status, 302, 'not signed in');
    await t.ads.prepare(`UPDATE adnet_sites SET owner_partner_id = 'someone-else' WHERE id = ?`).bind(id).run();
    assert.equal((await t.send('GET', `/partner-ads/sites/${id}/landings.csv`, { cookie: t.cookie })).status, 404);
  });

  test('staff take over a partner\'s site: a written reason is required, the partner is told, the site leaves their list and nothing else changes', async () => {
    const t = await setup(); const id = await ownerSite(t);
    const post = (body) => t.staff('POST', `/api/platform/ads/sites/${id}/takeover`, { json: body });
    assert.equal((await post({ reason: 'short' })).status, 422);
    assert.equal((await post({ reason: 'The real owner contacted us directly' })).status, 200);
    const s = await row(t, id); assert.equal(s.owner_partner_id, null); assert.equal(s.host, 'owned.example.com'); assert.equal(s.status, 'pending');
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_audit WHERE action = 'site.taken_over' AND entity_id = ?`, id), 1);
    assert.equal(await count(t, `SELECT COUNT(*) AS n FROM adnet_notifications WHERE partner_id = ? AND title LIKE 'Staff took over%'`, t.partner.id), 1);
    assert.equal((await t.send('GET', `/partner-ads/sites/${id}`, { cookie: t.cookie })).status, 404);
    assert.equal((await post({ reason: 'The real owner contacted us directly' })).status, 409, 'nobody owns it any more');
    assert.equal((await t.staff('POST', `/api/platform/ads/sites/${t.siteId}/takeover`, { json: { reason: 'A staff-made site has no partner owner' } })).status, 409);
    assert.doesNotMatch(await (await t.staff('GET', `/platform/ads/sites/${id}`)).text(), /Take over from partner/);
  });

  test('the staff list can be filtered to "needs proof" and shows landing counts', async () => {
    const t = await setup(); const id = await newStaffSite(t, 'needs-proof.example.com'); const { key } = await keysOf(t, id);
    const proven = await newStaffSite(t, 'already-proven.example.com'); const pk = await keysOf(t, proven); serveToken(t, pk.token); await proofVia(t, proven, 'html_file');
    const hosted = await newStaffSite(t, 'hosted-one.example.com'); await t.ads.prepare(`UPDATE adnet_sites SET tenant_id = 'tenant-a' WHERE id = ?`).bind(hosted).run();
    await adsReq(t, `/v1/ping?k=${key}&p=/a`, { headers: { referer: 'https://needs-proof.example.com/' } });
    const api = await (await t.staff('GET', '/api/platform/ads/sites?filter=needs_proof')).json();
    const hosts = api.data.map((s) => s.host);
    assert.ok(hosts.includes('needs-proof.example.com')); assert.ok(hosts.includes('level.casino'));
    assert.ok(!hosts.includes('already-proven.example.com')); assert.ok(!hosts.includes('hosted-one.example.com'));
    assert.equal(api.data.find((s) => s.host === 'needs-proof.example.com').landings_7d, 1);
    const page = await (await t.staff('GET', '/platform/ads/sites?filter=needs_proof')).text();
    assert.match(page, /Needs proof \(\d+\)/); assert.match(page, /1 landings \(7 days\)/);
    assert.match(await (await t.staff('GET', '/platform/ads/sites')).text(), /href="\/platform\/ads\/sites\?filter=needs_proof"/);
  });

  test('the partner "Remove" form asks first: the page carries data-confirm and loads the shell script that honours it', async () => {
    const t = await setup(); const id = await ownerSite(t);
    const html = await (await t.send('GET', `/partner-ads/sites/${id}`, { cookie: t.cookie })).text();
    assert.match(html, /data-confirm="Remove this site/);
    assert.match(html, /<script[^>]+src="[^"]*\.js"[^>]*defer/);
  });
});
