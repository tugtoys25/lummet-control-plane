// Partner Ads: proof that a site we do not host is controlled by the people who ask to be paid on it. Four ways, staff choose how strict to be (setting site_proof_policy):
//   dns_txt    a TXT record at _lummet-ads.<host> with the site's token, or a CNAME there pointing at <token>.verify.<lummet-ads host>   proves control of the domain
//              (stored under the one method name dns_txt; the result says which record was found)
//   html_file  https://<host>/.well-known/lummet-ads.txt containing the token           proves control of the web server
//   meta_tag   <meta name="lummet-ads-verification" content="<token>"> in a page        proves control of the page
//   snippet    a one-line script on the page; it reports each landing back to us         proves the placement is live (counts only under required_or_snippet)
// Everything we fetch goes through the outbound URL rules (https only, no private addresses, no credentials), only to the site's own address (www and non-www are the same site),
// never follows a redirect to anywhere else, and reads at most 256 KB.
import { checkOutboundUrlResolved } from "../url-safety.js";
import { lookupTXT, lookupCNAME } from "../dns-doh.js";
import * as repo from "../repositories/adnet-site-proof.js";

export const METHODS = ["dns_txt", "html_file", "meta_tag", "snippet"];
export const METHOD_LABEL = { dns_txt: "DNS record (TXT or CNAME)", html_file: "Text file on the site", meta_tag: "Meta tag in a page", snippet: "Live snippet" };
export const POLICIES = ["advisory", "required", "required_or_snippet"];
export const PROOF_FILE_PATH = "/.well-known/lummet-ads.txt";
/** Some hosts cannot serve a dot-folder; the same file at the top level counts too. */
export const PROOF_FILE_PATH_ALT = "/lummet-ads.txt";
export const CNAME_LABEL = "verify";
export const TXT_PREFIX = "lummet-ads-verify=";
export const META_NAME = "lummet-ads-verification";
const MAX_BYTES = 256 * 1024;

const hexOf = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");
export const newToken = () => hexOf(16);
export const newPublicKey = () => `pk_${hexOf(10)}`;
export const makeKeys = () => ({ token: newToken(), publicKey: newPublicKey() });
export const dnsName = (host) => `_lummet-ads.${host}`;
export const sameSiteHost = (a, b) => String(a || "").toLowerCase().replace(/\.$/, "").replace(/^www\./, "") === String(b || "").toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const adsHostOf = (baseUrl) => { try { return new URL(String(baseUrl || "")).hostname.toLowerCase(); } catch (_) { return ""; } };
/** The CNAME target for a site: <token>.verify.<lummet-ads host>. Empty until ads_base_url is set. */
export const cnameTarget = (token, baseUrl) => { const h = adsHostOf(baseUrl); return h ? `${token}.${CNAME_LABEL}.${h}` : ""; };

/** What staff or the site owner has to put where. `baseUrl` is the lummet-ads address (ads_base_url); without it the snippet and the CNAME value cannot be built yet. */
export function instructions({ host, proofToken, publicKey, baseUrl }) {
  const base = String(baseUrl || "").replace(/\/+$/, "");
  return {
    dns: { name: dnsName(host), type: "TXT", value: `${TXT_PREFIX}${proofToken}` },
    cname: { name: dnsName(host), type: "CNAME", value: cnameTarget(proofToken, baseUrl) },
    file: { url: `https://${host}${PROOF_FILE_PATH}`, altUrl: `https://${host}${PROOF_FILE_PATH_ALT}`, content: proofToken },
    meta: `<meta name="${META_NAME}" content="${esc(proofToken)}">`,
    snippet: base ? `\u003cscript async src="${esc(base)}/v1/s/${esc(publicKey)}.js"></script>` : ""
  };
}

/** Does a policy accept this method as proof? */
export const countsAsProof = (policy, method) => method === "snippet" ? policy === "required_or_snippet" : METHODS.includes(method);
/** The site is allowed to be approved under this policy. Sites hosted by Lummet (linked to a tenant) are ours already. */
export function proofSatisfied(policy, site, proofs) {
  if (site.tenant_id || policy === "advisory" || !POLICIES.includes(policy)) return true;
  return proofs.some((p) => p.status === "passed" && countsAsProof(policy, p.method));
}

/** GET one page of the site, same host only, redirects followed by hand (at most 3, each checked). Returns { ok, status, text } or { ok:false, error }. */
export async function fetchSitePage(env, host, path = "/") {
  if (typeof env?.PROOF_FETCH === "function") return env.PROOF_FETCH(host, path);
  let current = `https://${host}${path}`;
  for (let hop = 0; hop < 4; hop += 1) {
    const safe = await checkOutboundUrlResolved(current, env);
    if (!safe.ok) return { ok: false, error: safe.error };
    if (!sameSiteHost(safe.url.hostname, host)) return { ok: false, error: "redirected_to_another_site" };
    let res;
    try { res = await fetch(safe.url.toString(), { redirect: "manual", signal: AbortSignal.timeout(6000), headers: { "user-agent": "lummet-partner-ads-verify", accept: "text/html,text/plain" } }); } catch (_) { return { ok: false, error: "site_not_reachable" }; }
    if (res.status >= 300 && res.status < 400) { const to = res.headers.get("location"); if (!to) return { ok: false, error: "bad_redirect" }; try { current = new URL(to, safe.url).toString(); } catch (_) { return { ok: false, error: "bad_redirect" }; } continue; }
    if (res.status !== 200) return { ok: false, error: `site_answered_${res.status}` };
    const reader = res.body && res.body.getReader ? res.body.getReader() : null;
    let text = "";
    if (reader) { const dec = new TextDecoder(); let n = 0; for (;;) { const { done, value } = await reader.read(); if (done) break; n += value.length; text += dec.decode(value, { stream: true }); if (n > MAX_BYTES) { try { await reader.cancel(); } catch (_) { /* ignore */ } break; } } } else text = (await res.text()).slice(0, MAX_BYTES);
    return { ok: true, status: 200, text: text.slice(0, MAX_BYTES) };
  }
  return { ok: false, error: "too_many_redirects" };
}

const result = (ok, detail) => ({ ok, detail });
export async function checkDns(env, host, token, baseUrl = "") {
  const lookup = typeof env?.PROOF_TXT_RESOLVER === "function" ? env.PROOF_TXT_RESOLVER : lookupTXT;
  const lookupC = typeof env?.PROOF_CNAME_RESOLVER === "function" ? env.PROOF_CNAME_RESOLVER : lookupCNAME;
  const want = `${TXT_PREFIX}${token}`;
  for (const name of [dnsName(host), host]) {
    const values = await lookup(name).catch(() => []);
    if (values.some((v) => String(v).trim() === want)) return result(true, `Found the TXT record at ${name}.`);
  }
  // A CNAME is for people whose DNS panel will not take a TXT record next to other records (or who find a CNAME easier). The value must start with the token.
  const target = cnameTarget(token, baseUrl);
  const prefix = `${token}.${CNAME_LABEL}.`.toLowerCase();
  const got = await lookupC(dnsName(host)).catch(() => []);
  const found = (Array.isArray(got) ? got : got?.targets || []).map((v) => String(v).trim().toLowerCase().replace(/\.$/, ""));
  if (found.some((v) => (target ? v === target.toLowerCase() : v.startsWith(prefix)))) return result(true, `Found the CNAME record at ${dnsName(host)}.`);
  return result(false, `No TXT record with the value ${want}${target ? `, and no CNAME to ${target},` : ""} at ${dnsName(host)} yet. DNS changes can take a while to spread; try again in a few minutes.`);
}
export async function checkFile(env, host, token) {
  let last = null;
  for (const path of [PROOF_FILE_PATH, PROOF_FILE_PATH_ALT]) {
    const r = await fetchSitePage(env, host, path);
    if (!r.ok) { last = result(false, `Could not read https://${host}${path}: ${String(r.error).replace(/_/g, " ")}.`); continue; }
    if (r.text.trim() === token) return result(true, `The file ${path} is there and holds the token.`);
    last = result(false, `The file ${path} is there but its content is not the token (only the token, nothing else).`);
  }
  return last;
}
const META_RE = /<meta\b[^>]*>/gi;
export function hasMetaToken(html, token) {
  for (const tag of String(html || "").match(META_RE) || []) {
    const name = /\bname\s*=\s*["']?([^"'\s>]+)/i.exec(tag); const content = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(tag);
    if (name && content && name[1].toLowerCase() === META_NAME && content[1].trim() === token) return true;
  }
  return false;
}
export async function checkMeta(env, host, token, page = "/") {
  const path = /^\/[^\s?#]{0,198}$/.test(page) ? page : "/";
  const r = await fetchSitePage(env, host, path);
  if (!r.ok) return result(false, `Could not read https://${host}${path}: ${String(r.error).replace(/_/g, " ")}.`);
  return hasMetaToken(r.text, token) ? result(true, `The meta tag is on ${path}.`) : result(false, `The meta tag with the token was not found in the HTML of ${path} (it must be in the page the server sends, not added later by a script).`);
}
/** The snippet reports by itself; "checking" it looks at whether a landing arrived recently. */
export async function checkSnippet(db, siteId) {
  const s = await repo.landingSummary(db, siteId);
  return s.hits > 0 ? result(true, `${s.hits} landing(s) reported in the last 7 days on ${s.paths} page(s).`) : result(false, "No landing has been reported yet. Open a page that carries the snippet, then check again.");
}

/** Runs one check and stores the result. Returns { ok, detail, firstPass }. */
export async function runProof(env, db, site, method, { page = "/", baseUrl = "" } = {}) {
  if (!METHODS.includes(method)) return { ok: false, detail: "unknown_method", firstPass: false };
  const keys = await repo.ensureKeys(db, site.id, makeKeys);
  const r = method === "dns_txt" ? await checkDns(env, site.host, keys.proof_token, baseUrl)
    : method === "html_file" ? await checkFile(env, site.host, keys.proof_token)
      : method === "meta_tag" ? await checkMeta(env, site.host, keys.proof_token, page)
        : await checkSnippet(db, site.id);
  const firstPass = await repo.saveProof(db, site.id, method, r.ok ? "passed" : "failed", r.detail);
  return { ok: r.ok, detail: r.detail, firstPass };
}
