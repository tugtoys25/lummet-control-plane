// lummet-ads: the public Worker for Partner Ads. Separate from the control plane so click spikes and unknown domains never touch
// billing, the customer portal or the staff console. It shares ADS_DB and the ads key (ADS_CREDENTIAL_KEK, else CREDENTIAL_KEK) with the control plane.
//   POST /v1/clicks | /v1/events | /v1/heartbeat   signed by a site integration (see worker/adnet/protocol.js)
//   GET  /v1/s/{public key}.js | /v1/ping | POST /v1/b   the live snippet, its landing report and its visit reports (worker/adnet/site-beacon.js)
//   GET  /{code}                                   reserved redirect domains only
import { adsDb } from "../worker/adnet/config.js";
import { handleSigned, handleReservedRedirect, sweepAll } from "../worker/adnet/ads-service.js";
import { handleBeacon } from "../worker/adnet/site-beacon.js";

const plain = (text, status) => new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const db = adsDb(env);
    if (!db) return plain("Service not configured", 503);
    try {
      if (url.pathname.startsWith("/v1/")) {
        if ((request.method === "GET" && (url.pathname === "/v1/ping" || url.pathname.startsWith("/v1/s/"))) || (request.method === "POST" && url.pathname === "/v1/b")) return (await handleBeacon(env, db, request, url)) || plain("Not found", 404);
        return url.pathname in { "/v1/clicks": 1, "/v1/events": 1, "/v1/heartbeat": 1 } ? await handleSigned(env, db, request, url.pathname) : plain("Not found", 404);
      }
      const m = request.method === "GET" ? /^\/([0-9A-Za-z]{4,16})\/?$/.exec(url.pathname) : null;
      if (m) return await handleReservedRedirect(env, db, request, url.hostname, m[1]);
      return plain("Not found", 404);
    } catch (e) {
      console.error(JSON.stringify({ event: "lummet_ads_error", message: String(e && e.message).slice(0, 200) }));
      return plain("Server error", 500);
    }
  },
  // Cron trigger (see wrangler.example.jsonc): finishes visits whose time is up.
  async scheduled(_event, env, ctx) {
    const db = adsDb(env);
    if (db) ctx.waitUntil(sweepAll(db).then((r) => console.log(JSON.stringify({ event: "lummet_ads_sweep", ...r }))).catch((e) => console.error(JSON.stringify({ event: "lummet_ads_sweep_error", message: String(e && e.message).slice(0, 200) }))));
  }
};
