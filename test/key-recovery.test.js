import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, privateDecrypt, constants } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setup } from './support/ads-chain.js';
import { authenticateAdmin } from '../worker/auth.js';
import { FIXTURE_PASSWORDS } from './support/fixtures.js';
import { sealCredentialKek } from '../worker/key-recovery.js';

const pair = (bits = 3072) => generateKeyPairSync('rsa', { modulusLength: bits, publicKeyEncoding: { type: 'spki', format: 'der' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const open = (privateKey, b64) => privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(b64, 'base64')).toString();
const PAGE = '/api/platform/saas/key-recovery';

test('off by default: no card, nothing sealed', async () => {
  const t = await setup();
  assert.doesNotMatch(await (await t.staff('GET', '/platform/saas/key-rotation')).text(), /Key recovery/);
  const res = await t.staff('POST', PAGE);
  assert.equal(res.status, 404);
  assert.doesNotMatch(await res.text(), /textarea/);
});

test('super admin gets only sealed text, which the private key opens; the use is audited', async () => {
  const t = await setup(); const k = pair();
  t.env.KEK_ESCROW_PUBLIC_KEY = k.publicKey.toString('base64');
  assert.match(await (await t.staff('GET', '/platform/saas/key-rotation')).text(), /Seal the key for recovery/);
  const res = await t.staff('POST', PAGE, { form: { go: '1' } }); // as the browser form sends it
  assert.equal(res.status, 200);
  assert.match(res.headers.get('cache-control'), /no-store/);
  const html = await res.text();
  assert.ok(!html.includes(t.env.CREDENTIAL_KEK));
  assert.equal(open(k.privateKey, html.match(/<textarea[^>]*>([^<]+)<\/textarea>/)[1]), t.env.CREDENTIAL_KEK);
  const log = await t.db.prepare(`SELECT COUNT(*) AS n FROM lummet_audit_logs WHERE resource = 'credential_kek'`).first();
  assert.equal(log.n, 1);
});

test('signed-out visitors and ordinary staff are refused', async () => {
  const t = await setup(); t.env.KEK_ESCROW_PUBLIC_KEY = pair().publicKey.toString('base64');
  const sid = (await authenticateAdmin(t.env, 'staffA@example.com', FIXTURE_PASSWORDS.staffA, 'ip-2')).sessionId;
  for (const res of [await t.staff('POST', PAGE, { sid }), await t.send('POST', PAGE)]) {
    assert.notEqual(res.status, 200);
    assert.doesNotMatch(await res.text(), /textarea/);
  }
  assert.notEqual((await t.staff('GET', PAGE)).status, 200);
});

test('weak or broken public keys are refused', async () => {
  const KEK = Buffer.alloc(32, 1).toString('base64');
  assert.equal((await sealCredentialKek({ CREDENTIAL_KEK: KEK, KEK_ESCROW_PUBLIC_KEY: pair(2048).publicKey.toString('base64') })).error, 'escrow_public_key_too_short');
  assert.equal((await sealCredentialKek({ CREDENTIAL_KEK: KEK, KEK_ESCROW_PUBLIC_KEY: 'nonsense' })).error, 'escrow_public_key_invalid');
});

test('the owner script opens the sealed text with openssl, and shows nothing on a key id mismatch', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kek-')), k = pair();
  writeFileSync(path.join(dir, 'private.pem'), k.privateKey, { mode: 0o600 });
  const KEK = Buffer.alloc(32, 7).toString('base64');
  const r = await sealCredentialKek({ CREDENTIAL_KEK: KEK, KEK_ESCROW_PUBLIC_KEY: k.publicKey.toString('base64') });
  const run = (id) => execFileSync('bash', ['scripts/kek-recovery.sh', 'open', id], { input: `${r.sealed}\n\n\n`, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, KEK_DIR: dir } });
  assert.ok(run(r.keyId).includes(KEK));
  assert.throws(() => run('00000000'), (e) => !String(e.stdout).includes(KEK) && /does not match/.test(String(e.stdout)));
  rmSync(dir, { recursive: true, force: true });
});
