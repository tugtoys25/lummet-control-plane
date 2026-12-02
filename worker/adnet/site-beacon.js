// Partner Ads: the live snippet for a site we do not host. A site owner (or staff) puts ONE line on their pages:
//   <script async src="https://<lummet-ads>/v1/s/<public key>.js"></script>
// The script carries the site's public key for them, so there is nothing else to configure, whatever the site is built with. It does three things:
//   1. every time someone lands on a page it sends one tiny request home (GET /v1/ping): we count landings per site, day and page (a number only; no address,
//      browser string or visitor id is stored) and the first one proves the placement is live;
//   2. when the visitor arrived through a Partner Ads link (the address carries ?_lv=<token>) it removes that token from the address bar and reports the
//      arrival and the engagement (time on page, scroll, clicks, further pages) with POST /v1/b, which is what lets a promoter be paid for a site that cannot sign requests;
//   3. keeps the token for the rest of that tab, so a second page of the same visit counts as a page view.
// Every report must come from a page on the site's own address (the browser's Origin or Referer), so another site cannot report for it. The public key is an identifier,
// not a secret. The secret that signs visit tokens never leaves lummet-ads. A browser can be imitated by a script, so visits reported this way are held for staff review
// by default (setting outside_site_tracking). Money is only ever paid on visits that pass the same checks as any other visit (worker/adnet/verification.js).
import * as repo from "../repositories/adnet-site-proof.js";
import * as adsRepo from "../repositories/adnet-ads.js";
import { sameSiteHost } from "./site-proof.js";
import { notify } from "./staff-notice-write.js";
import { getSettings, throttleHit } from "../repositories/adnet.js";
import { SETTING_DEFAULTS } from "./config.js";
import { readToken, integrationSecret, hmacHex, dayHashInput, MAX_BODY } from "./protocol.js";
import { processEvents } from "./ads-service.js";

/** Most pings one site key may send in a minute; beyond it a ping is answered as usual but not counted, so a page that loops (or a script) cannot flood the counters. */
export const PING_PER_MINUTE = 600;

const KEY = /^pk_[0-9a-f]{20}$/;
const GIF = Uint8Array.from(atob("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"), (c) => c.charCodeAt(0));
const quiet = () => new Response(GIF, { status: 200, headers: { "content-type": "image/gif", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
const noContent = () => new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
const js = (body, status = 200, cache = "public, max-age=300") => new Response(body, { status, headers: { "content-type": "application/javascript; charset=utf-8", "cache-control": cache, "x-content-type-options": "nosniff" } });
const httpsHost = (v) => { try { const u = new URL(String(v || "")); return u.protocol === "https:" ? u.hostname : ""; } catch (_) { return ""; } };

/** The script a site loads. Plain ES5 so it runs on any page; everything is in try/catch so it can never break the site it sits on. */
export const snippetSource = (origin, key) => `(function(){try{
var O=${JSON.stringify(origin)},K=${JSON.stringify(key)},W=window,D=document,L=location;
var i=new Image();i.referrerPolicy="origin";i.src=O+"/v1/ping?k="+K+"&p="+encodeURIComponent(L.pathname.slice(0,200))+"&_="+Date.now();
var S="_lvt_"+K,tok=null,first=false;
try{var q=new URLSearchParams(L.search);tok=q.get("_lv");
if(tok){first=true;try{sessionStorage.setItem(S,tok)}catch(e){}q.delete("_lv");var qs=q.toString();try{history.replaceState(history.state,"",L.pathname+(qs?"?"+qs:"")+L.hash)}catch(e){}}
else{try{tok=sessionStorage.getItem(S)}catch(e){}}}catch(e){}
if(!tok||!/^[A-Za-z0-9_.-]{20,400}$/.test(tok))return;
var vis=0,last=D.visibilityState==="hidden"?0:Date.now(),maxS=0,inter=0,done=false;
function send(ev){try{var b=JSON.stringify({k:K,token:tok,events:ev});
if(navigator.sendBeacon&&navigator.sendBeacon(O+"/v1/b",new Blob([b],{type:"text/plain"})))return;
fetch(O+"/v1/b",{method:"POST",body:b,mode:"no-cors",keepalive:true,headers:{"content-type":"text/plain"}})}catch(e){}}
function tick(){if(last){var n=Date.now();vis+=n-last;last=n}}
function sc(){try{var d=D.documentElement,h=Math.max(d.scrollHeight,D.body?D.body.scrollHeight:0,1),p=Math.round(((W.pageYOffset||d.scrollTop||0)+(W.innerHeight||d.clientHeight||0))/h*100);if(p>maxS)maxS=Math.min(100,p)}catch(e){}}
function report(){tick();sc();send([{t:"engage",visible_ms:vis,scroll_pct:maxS,interactions:inter}])}
W.addEventListener("scroll",sc,{passive:true});
["click","keydown","touchstart"].forEach(function(n){W.addEventListener(n,function(){inter++},{passive:true,capture:true})});
D.addEventListener("visibilitychange",function(){if(D.visibilityState==="hidden"){tick();last=0;if(!done)report()}else{last=Date.now()}});
W.addEventListener("pagehide",function(){if(!done)report()});
send([{t:first?"load":"pv"}]);
sc();[5,12,25,45,90,180,360,720].forEach(function(s){setTimeout(function(){if(!done&&D.visibilityState!=="hidden")report()},s*1000)});
setTimeout(function(){done=true},2*3600*1000);
}catch(e){}})();`;
export const cleanPath = (p) => { const s = String(p ?? "").split(/[?#]/)[0]; return /^\/[\x21-\x7e]{0,198}$/.test(s) ? s : ""; };

/** GET /v1/s/<key>.js, GET /v1/ping?k=&p= and POST /v1/b. A ping and a report are always answered the same way, whether they counted or not, so nobody can probe keys. */
export async function handleBeacon(env, db, request, url, { now = new Date() } = {}) {
  if (request.method === "POST" && url.pathname === "/v1/b") return handleBrowserEvents(env, db, request, now);
  const script = /^\/v1\/s\/([^/]+)\.js$/.exec(url.pathname);
  if (script && request.method === "GET") {
    if (!KEY.test(script[1])) return js("/* unknown key */", 404, "no-store");
    const site = await repo.siteByPublicKey(db, script[1]);
    if (!site) return js("/* unknown key */", 404, "no-store");
    return js(site.status === "disabled" ? "/* site disabled */" : snippetSource(url.origin, script[1]));
  }
  if (url.pathname !== "/v1/ping" || request.method !== "GET") return null;
  const key = url.searchParams.get("k") || "";
  const path = cleanPath(url.searchParams.get("p"));
  const referer = httpsHost(request.headers.get("referer"));
  if (KEY.test(key) && path && referer) {
    const site = await repo.siteByPublicKey(db, key).catch(() => null);
    const busy = site && site.status !== "disabled" && sameSiteHost(referer, site.host) && (await throttleHit(db, `ping:${key}`, 60, Math.floor(now.getTime() / 1000)).catch(() => 0)) > PING_PER_MINUTE;
    if (site && !busy && site.status !== "disabled" && sameSiteHost(referer, site.host)) {
      const day = now.toISOString().slice(0, 10);
      await repo.recordLanding(db, site.id, day, path).catch(() => {});
      await adsRepo.touchSnippetSeen(db, site.id).catch(() => {});
      // Only the first landing (or the first after a failed check) changes the proof; every later page view is just a count.
      if (site.snippet_status !== "passed") {
        const first = await repo.saveProof(db, site.id, "snippet", "passed", `Landing reported from ${path}.`).catch(() => false);
        // Consent and automatic approval after a snippet pass are done by the control plane's five-minute tick (settleProvenSites), so this public Worker stays small.
        if (first) await notify(db, await getSettings(db, SETTING_DEFAULTS), { id: `proof:${site.id}:snippet:passed`, kind: "feed.proof_passed", token: "sites", title: `Live snippet is reporting: ${site.host}`, body: "The first landing arrived from a page on the site.", link: `/platform/ads/sites/${site.id}` });
      }
    }
  }
  return quiet();
}

/** POST /v1/b { k, token, events:[{t:"load"|"engage"|"pv", ...}] } from the snippet. Answers 204 whatever happened. */
export async function handleBrowserEvents(env, db, request, now = new Date()) {
  try {
    const len = Number(request.headers.get("content-length") || 0);
    if (len > MAX_BODY) return noContent();
    const text = await request.text();
    if (text.length > MAX_BODY) return noContent();
    let body; try { body = JSON.parse(text); } catch (_) { return noContent(); }
    if (!body || typeof body !== "object" || Array.isArray(body) || !KEY.test(String(body.k || ""))) return noContent();
    const site = await repo.siteByPublicKey(db, body.k);
    // Sites Lummet hosts report with their signed key; this path is only for the others, so it can never be used to get around a signature.
    if (!site || site.status !== "approved" || site.tenant_id) return noContent();
    const claimed = httpsHost(request.headers.get("origin")) || httpsHost(request.headers.get("referer"));
    if (!claimed || !sameSiteHost(claimed, site.host)) return noContent();
    const settings = await getSettings(db, SETTING_DEFAULTS);
    if (settings.module_enabled !== "on" || settings.outside_site_tracking === "off") return noContent();
    const ip = request.headers.get("CF-Connecting-IP") || "";
    const nowSec = Math.floor(now.getTime() / 1000);
    if (ip && (await throttleHit(db, `bev:${(await hmacHex("adnet-throttle", ip)).slice(0, 32)}`, 60, nowSec)) > 240) return noContent();
    const t = await readToken(env, db, body.token, { ignoreExpiry: true });
    if (!t.ok || t.siteId !== site.id) return noContent();
    const integration = await adsRepo.getIntegration(db, t.integrationId);
    if (!integration) return noContent();
    const ipHash = ip ? await hmacHex(await integrationSecret(env, integration), dayHashInput(ip, now)) : null;
    await processEvents(env, db, site.id, { token: body.token, events: body.events }, { source: "browser", ipHash });
  } catch (_) { /* a report must never become an error on someone else's page */ }
  return noContent();
}
