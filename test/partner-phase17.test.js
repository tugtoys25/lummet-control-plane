// Partner Ads, phase 17: copying a banner picture from its web address follows safe redirects, and a failed download gives a way back.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

describe('banner copy from a remote address', async () => {
  const { fetchRemoteImage } = await import('../worker/adnet/banners.js');
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
  const reply = (status, headers = {}, body = png) => ({ ok: status >= 200 && status < 300, status, headers: new Headers(headers), arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) });
  test('a redirect to another https address is followed and the picture arrives', async () => {
    const seen = [];
    const fetcher = async (url, opts) => { seen.push([url, opts.headers['user-agent']]); return url.includes('/old') ? reply(301, { location: 'https://cdn.example.com/new.png' }) : reply(200); };
    const got = await fetchRemoteImage('https://shop.example.com/old.png', fetcher);
    assert.ok(got.bytes && got.bytes.length === png.length);
    assert.deepEqual(seen.map((x) => x[0]), ['https://shop.example.com/old.png', 'https://cdn.example.com/new.png']);
    assert.match(seen[0][1], /^LummetBannerCopy/);
  });
  test('a redirect to a local, plain-http or numeric address is refused, and loops stop', async () => {
    for (const to of ['http://shop.example.com/a.png', 'https://127.0.0.1/a.png', 'https://localhost/a.png', 'https://user:pw@shop.example.com/a.png']) {
      assert.equal((await fetchRemoteImage('https://shop.example.com/a.png', async () => reply(302, { location: to }))).error, 'bad_address', to);
    }
    assert.equal((await fetchRemoteImage('https://shop.example.com/a.png', async () => reply(302, { location: 'https://shop.example.com/a.png' }))).error, 'fetch_failed');
  });
  test('a refusal or a network error is a fetch failure, and a bad address never reaches the network', async () => {
    assert.equal((await fetchRemoteImage('https://shop.example.com/a.png', async () => reply(403))).error, 'fetch_failed');
    assert.equal((await fetchRemoteImage('https://shop.example.com/a.png', async () => { throw new Error('boom'); })).error, 'fetch_failed');
    let called = false;
    assert.equal((await fetchRemoteImage('http://shop.example.com/a.png', async () => { called = true; return reply(200); })).error, 'bad_address');
    assert.equal(called, false);
  });
});
