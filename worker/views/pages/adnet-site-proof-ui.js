// Partner Ads: the "Prove ownership" card, shared by the staff site page and the partner's My sites page. Inner HTML only (the caller wraps it in its own card).
// Every value that comes from data goes through h(). A value to copy is a one-tap select box that wraps on a phone.
import { escapeHtml as h } from "../layout.js";
import { METHODS, METHOD_LABEL, META_NAME, PROOF_FILE_PATH, PROOF_FILE_PATH_ALT, TXT_PREFIX } from "../../adnet/site-proof.js";

const dim = (t) => `<span style="color:var(--text-dim,#667085);font-size:12px">${h(t)}</span>`;
const copyBox = (v) => `<code style="display:block;padding:10px 12px;margin:4px 0;border:1px solid var(--border-strong,#cbd5e1);border-radius:8px;overflow-wrap:anywhere;word-break:break-all;user-select:all;-webkit-user-select:all">${h(v)}</code>`;
const chip = (text, tone) => `<span class="role-badge" style="${tone === "ok" ? "color:#15803d" : tone === "bad" ? "color:#b42318" : ""}">${h(text)}</span>`;
const form = (action, inner, label, { confirm = "" } = {}) => `<form method="post" action="${h(action)}"${confirm ? ` data-confirm="${h(confirm)}"` : ""} style="display:inline-flex;gap:6px;flex-wrap:wrap;align-items:center;margin:4px 0">${inner}<button class="btn" type="submit">${h(label)}</button></form>`;
const hid = (n, v) => `<input type="hidden" name="${h(n)}" value="${h(v)}" />`;

export const POLICY_TEXT = {
  advisory: "Proof is shown but nothing is blocked.",
  required: "A site we do not host cannot be approved until its owner has proved control with a DNS record, a text file or a meta tag.",
  required_or_snippet: "A site we do not host cannot be approved until its owner has proved control with a DNS record, a text file or a meta tag, or the live snippet has reported a landing from the site."
};

const HOW = {
  dns_txt: (i) => `<p>Add <strong>one</strong> of these at your domain's DNS (Cloudflare, GoDaddy, Namecheap, Route 53 ... the panel is called "DNS records"). It proves you control the whole domain, and works for a site built with anything.</p>
    <p>${dim("Option A: a TXT record")}</p>${dim(`Type TXT, name`)}${copyBox(i.dns.name)}${dim("value")}${copyBox(i.dns.value)}
    ${i.cname.value ? `<p>${dim("Option B: a CNAME record (if your panel will not take a TXT, or you prefer one)")}</p>${dim("Type CNAME, name")}${copyBox(i.cname.name)}${dim("target")}${copyBox(i.cname.value)}` : `<p>${dim("A CNAME option appears once staff set the lummet-ads address (ads_base_url).")}</p>`}`,
  html_file: (i) => `<p>Put a plain text file on the site that contains <strong>only</strong> this token (no HTML, no extra lines). Any language or platform works, as long as the address below answers with the text.</p>
    ${dim("File address")}${copyBox(i.file.url)}${dim(`If your host cannot serve a folder that starts with a dot, ${PROOF_FILE_PATH_ALT} works too:`)}${copyBox(i.file.altUrl)}${dim("File content")}${copyBox(i.file.content)}`,
  meta_tag: (i) => `<p>Paste this line inside the <code>&lt;head&gt;</code> of your home page (or another page you name). It must be in the HTML the server sends, not added later by a script.</p>${copyBox(i.meta)}`,
  snippet: (i) => `<p>Paste this one line on every page that can receive visitors (just before <code>&lt;/head&gt;</code> or <code>&lt;/body&gt;</code>). It carries the site's key by itself. It reports each landing and, for visitors who came through a Partner Ads link, the arrival and engagement. It never reads or stores anything about the visitor.</p>${i.snippet ? copyBox(i.snippet) : `<p>${dim("Staff have not set the lummet-ads address (ads_base_url) yet, so the line cannot be built.")}</p>`}`
};

/**
 * @param {object} o
 * @param {object} o.site        the adnet_sites row
 * @param {Array}  o.proofs      rows of adnet_site_proofs
 * @param {object} o.instr       instructions() result
 * @param {string} o.policy      site_proof_policy
 * @param {object} o.landing     { hits, paths, lastDay }
 * @param {string} o.actionBase  where the forms post, e.g. /platform/ads/sites/<id> or /partner-ads/sites/<id>
 * @param {boolean} o.canEdit
 * @param {"staff"|"partner"} o.audience
 * @param {string} [o.tracking]  outside_site_tracking (shown to staff)
 */
export function proofCardHtml({ site, proofs, instr, policy, landing, actionBase, canEdit, audience = "staff", tracking = "review" }) {
  const by = Object.fromEntries(proofs.map((p) => [p.method, p]));
  const verified = !!site.proof_verified_at && !site.proof_lost_at;
  const status = site.proof_lost_at ? chip("Proof lost", "bad") : verified ? chip(`Verified (${METHOD_LABEL[site.proof_method] || site.proof_method})`, "ok") : chip("Not verified yet", "");
  const result = (m) => { const p = by[m]; return p ? `<div>${chip(p.status === "passed" ? "Passed" : "Not found", p.status === "passed" ? "ok" : "bad")} ${dim(`${p.checked_at} UTC`)}<div>${dim(p.detail || "")}</div></div>` : dim("Not checked yet."); };
  const rows = METHODS.map((m) => `<details style="border:1px solid var(--border,#e4e7ec);border-radius:8px;padding:8px 12px;margin:6px 0"${by[m]?.status === "passed" || (!verified && m === "dns_txt") ? " open" : ""}>
    <summary style="cursor:pointer;font-weight:600">${h(METHOD_LABEL[m])} ${by[m] ? chip(by[m].status === "passed" ? "Passed" : "Not found", by[m].status === "passed" ? "ok" : "bad") : ""}${m === "snippet" ? ` ${dim(audience === "staff" ? "shows the placement is live and carries visit reports" : "shows your pages are live and reports visits")}` : ""}</summary>
    ${HOW[m](instr)}
    ${canEdit ? form(`${actionBase}/proof`, `${hid("method", m)}${m === "meta_tag" ? `<input name="page" placeholder="/ (home page) or /some/page" maxlength="200" aria-label="Page that carries the tag" />` : ""}`, m === "snippet" ? "Check for a landing" : "Check now") : ""}
    ${result(m)}${m === "snippet" ? `<div>${dim(landing.hits ? `${landing.hits} landing(s) in the last 7 days on ${landing.paths} page(s), last on ${landing.lastDay}.` : "No landing reported yet.")}</div>` : ""}</details>`).join("");
  const intro = audience === "staff"
    ? `<p>${h(POLICY_TEXT[policy] || POLICY_TEXT.advisory)} ${dim("Setting: site_proof_policy.")}</p>${site.proof_override_reason ? `<div class="flash flash-error">Approved without a passing proof. Reason: ${h(site.proof_override_reason)}</div>` : ""}${site.proof_lost_at ? `<div class="flash flash-error">Every proof that used to pass has failed three daily checks in a row (since ${h(site.proof_lost_at)}).</div>` : ""}<p>${dim(`Visits to this site are reported by the live snippet in the visitor's browser (setting outside_site_tracking: ${tracking}).`)}</p>`
    : `<p>To be promoted on Lummet's network we need to know the site is yours. Do <strong>any one</strong> of the four things below, then press <strong>Check now</strong>. The first three prove ownership; the live snippet also lets us count visits that partners send you. You can use all four.</p>${site.proof_lost_at ? `<div class="flash flash-error">We could no longer find your proof (checked three days in a row). Put it back and check again, or your site may be paused.</div>` : ""}`;
  const rotate = canEdit && audience === "staff" ? form(`${actionBase}/proof/rotate`, "", "Make a new token", { confirm: "The DNS record, file and meta tag with the old token stop working. Continue?" }) + dim(" Use this if the token leaked or the owner changed.") : canEdit ? form(`${actionBase}/proof/rotate`, "", "Make a new token", { confirm: "Your DNS record, file and meta tag with the old token will stop working. Continue?" }) : "";
  return `<h2 style="margin:0">Ownership proof ${status}</h2>${intro}${rows}${rotate}`;
}
