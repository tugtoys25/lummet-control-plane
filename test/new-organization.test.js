// One account can own several organizations: a New organization page, the switcher entry, closed organizations leaving the switcher.
import * as orgs from '../worker/organizations.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, applyMigrations } from './support/d1-shim.js';
import worker from '../worker/index.js';

const ctx = { waitUntil(p) { Promise.resolve(p).catch(() => {}); }, passThroughOnException() {} };
let ipn = 20;
const makeEnv = () => { const db = createTestDb(); applyMigrations(db); return { LUMMET_DB: db, ENVIRONMENT: 'production', PLATFORM_DOMAIN_SUFFIX: 'lummet.app', CF_ZONE_ID: 'z', CREDENTIAL_KEK: btoa('k'.repeat(32)) }; };
async function call(env, method, path, { body, cookie } = {}) {
  const h = new Headers({ 'CF-Connecting-IP': `198.51.100.${(ipn++ % 240) + 1}` });
  if (cookie) h.set('Cookie', cookie);
  let payload; if (body !== undefined) { h.set('Content-Type', 'application/json'); payload = JSON.stringify(body); }
  const res = await worker.fetch(new Request('https://cp.test' + path, { method, headers: h, body: payload, redirect: 'manual' }), env, ctx);
  const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text, headers: res.headers, cookie: (res.headers.get('Set-Cookie') || '').split(';')[0] };
}

async function signup(env) {
  const r = await call(env, 'POST', '/api/customer/signup', { body: { email: 'multi@example.com', password: 'Correct-Horse-Battery-9', organizationName: 'First Org', displayName: 'T' } });
  assert.equal(r.status, 200, r.text);
  return { cookie: r.cookie, first: r.json.organizationId };
}
const options = (html) => [...html.matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]);

test('one account creates a second organization and owns both', async () => {
  const env = makeEnv(); const { cookie, first } = await signup(env);
  const page = await call(env, 'GET', '/app/organizations/new', { cookie });
  assert.equal(page.status, 200); assert.ok(page.text.includes('New organization') && page.text.includes('neworg-form'));
  const r = await call(env, 'POST', '/api/organizations', { cookie, body: { name: 'Second Org' } });
  assert.equal(r.status, 200, r.text);
  const roles = (await env.LUMMET_DB.prepare(`SELECT organization_id, role FROM organization_users`).all()).results;
  assert.equal(roles.length, 2); assert.ok(roles.every((x) => x.role === 'owner'));
  const ov = await call(env, 'GET', `/app/overview?org=${r.json.organizationId}`, { cookie });
  const o = options(ov.text);
  assert.ok(o.includes(first) && o.includes(r.json.organizationId) && o.includes('__new__'));
});

test('switcher offers New organization and the Account page links to it', async () => {
  const env = makeEnv(); const { cookie } = await signup(env);
  assert.ok(options((await call(env, 'GET', '/app/overview', { cookie })).text).includes('__new__'));
  assert.ok((await call(env, 'GET', '/app/account', { cookie })).text.includes('/app/organizations/new'));
});

test('limit: closed organizations do not count; the limit is enforced', async () => {
  const env = makeEnv(); const { cookie, first } = await signup(env);
  for (let i = 1; i < orgs.MAX_OWNED_ORGANIZATIONS; i++) assert.equal((await call(env, 'POST', '/api/organizations', { cookie, body: { name: 'O' + i } })).status, 200);
  const over = await call(env, 'POST', '/api/organizations', { cookie, body: { name: 'Too many' } });
  assert.equal(over.status, 409); assert.equal(over.json.error, 'organization_limit_reached');
  assert.ok((await call(env, 'GET', '/app/organizations/new', { cookie })).text.includes('limit for one account'));
  await env.LUMMET_DB.prepare(`UPDATE organizations SET status='closed' WHERE id = ?`).bind(first).run();
  assert.equal((await call(env, 'POST', '/api/organizations', { cookie, body: { name: 'After close' } })).status, 200);
});

test('closed organizations leave the switcher; a deep link and an all-closed account still work', async () => {
  const env = makeEnv(); const { cookie, first } = await signup(env);
  const r = await call(env, 'POST', '/api/organizations', { cookie, body: { name: 'Second Org' } }); const second = r.json.organizationId;
  await env.LUMMET_DB.prepare(`UPDATE organizations SET status='closed' WHERE id = ?`).bind(first).run();
  const o = options((await call(env, 'GET', `/app/overview?org=${second}`, { cookie })).text);
  assert.ok(o.includes(second) && !o.includes(first));
  assert.ok(options((await call(env, 'GET', `/app/overview?org=${first}`, { cookie })).text).includes(first), 'deep link still opens it');
  await env.LUMMET_DB.prepare(`UPDATE organizations SET status='closed' WHERE id = ?`).bind(second).run();
  const all = options((await call(env, 'GET', '/app/overview', { cookie })).text);
  assert.ok(all.includes(first) && all.includes(second));
  assert.equal((await env.LUMMET_DB.prepare(`SELECT COUNT(*) c FROM organizations`).first()).c, 2, 'nothing deleted');
});
