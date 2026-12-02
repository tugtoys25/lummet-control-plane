// Partner Ads: "My sites", the page for partners who NEED promotion. A plain list, one form to add a site, and one page per site with the steps to follow,
// the ownership-proof card, the pages that can be promoted and what promoters sent. Everything that comes from data goes through h().
import { wrap, tag, guide } from "./adnet-partner-campaigns.js";
import { KIT_CSS, emptyState, chip, card } from "./adnet-ui-kit.js";
import { proofCardHtml, POLICY_TEXT } from "./adnet-site-proof-ui.js";

const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const flashBox = (f) => (f ? `<div class="flash ${f.type === "error" ? "flash-error" : "flash-success"}">${h(f.message)}</div>` : "");
const dim = (t) => `<span class="muted" style="font-size:12px">${h(t)}</span>`;

export const SITE_ERRORS = {
  bad_host: "Enter the website address only, for example example.com (no port, no login, no IP address).",
  name_2_to_80: "Give the site a name (2 to 80 characters).",
  not_allowed_host: "That address belongs to Lummet and cannot be added.",
  host_taken: "That website is already in Partner Ads. If it is yours, contact support and we will help you take it over.",
  site_limit: "You reached the limit of sites you can add. Remove one that is still waiting, or contact support.",
  too_many_attempts: "Too many sites added in a short time. Try again later.",
  too_many_checks: "Too many checks in a short time. Wait a few minutes (DNS changes take a while to spread anyway) and try again.",
  unknown_method: "Choose one of the four ways to prove ownership.",
  bad_path: "Enter the page address starting with a slash, for example /offers/spring (no domain, no question mark).",
  title_2_to_120: "Give the page a title (2 to 120 characters).",
  page_exists: "That page is already in your list.",
  page_limit: "This site has the most pages we allow.",
  cannot_remove: "Only a site that is still waiting and has no campaigns can be removed.",
  not_allowed: "That change is not allowed."
};

const STATUS = { pending: ["Waiting for staff", "info"], approved: ["Approved", "ok"], disabled: ["Paused by staff", "warn"] };
const statusChip = (s) => { const [t, tone] = STATUS[s] || [s, ""]; return chip(t, tone); };
const siteChip = (site) => (site.merged_into ? chip("Merged into another of your sites", "") : statusChip(site.status));
const proofChip = (s) => (s.proof_lost_at ? chip("Proof lost", "bad") : s.proof_verified_at ? chip("Ownership proven", "ok") : chip("Not proven yet", "warn"));
const mini = (label, value, note = "") => `<div style="min-width:120px"><div class="muted" style="font-size:12px">${h(label)}</div><div style="font-size:22px;font-weight:700">${h(value)}</div>${note ? dim(note) : ""}</div>`;

export function renderMySites({ sites, limit, flash = null, error = null, values = {}, policy = "advisory" }) {
  const rows = sites.length ? `<div style="overflow-x:auto"><table><thead><tr><th>Site</th><th>Status</th><th>Ownership</th><th>Added (UTC)</th></tr></thead><tbody>${sites.map((s) => `<tr><td><a href="/partner-ads/sites/${h(s.id)}"><strong>${h(s.name)}</strong></a><div>${dim(s.host)}</div></td><td>${siteChip(s)}</td><td>${proofChip(s)}</td><td>${h(s.created_at)}</td></tr>`).join("")}</tbody></table></div>`
    : emptyState({ title: "No sites yet", body: "Add the website you want other partners to promote. It can be built with anything: WordPress, Shopify, a custom app or plain HTML." });
  const addForm = `<form method="post" action="/partner-ads/sites" style="display:grid;gap:4px;max-width:520px">
    <label for="site-host">Website address</label><input id="site-host" name="host" required maxlength="300" inputmode="url" autocapitalize="off" autocomplete="off" placeholder="example.com" value="${h(values.host || "")}" />
    <label for="site-name">Name (optional)</label><input id="site-name" name="name" maxlength="80" placeholder="My Brand" value="${h(values.name || "")}" />
    <button class="btn" type="submit">Add site</button></form>`;
  return wrap("My sites", `${KIT_CSS}<h1>My sites</h1>${flashBox(flash)}${error ? `<div class="flash flash-error">${h(error)}</div>` : ""}
    ${guide("Get promoted without changing your website", "Add your site, prove it is yours with a DNS record, a small text file, a meta tag or one line of script, and staff can approve it. After that, other partners promote the pages you list and you see the results here.")}
    ${card(`<h2 style="margin:0 0 8px">Your sites ${dim(`${sites.length} of ${limit}`)}</h2>${rows}`)}
    ${card(`<h2 style="margin:0 0 8px">Add a site</h2>${addForm}<p class="muted" style="margin:10px 0 0">${h(POLICY_TEXT[policy] || POLICY_TEXT.advisory)}</p>`)}`);
}

/** The five steps from "added" to "being promoted", each with its state and a hint for the next move. */
export function siteSteps({ site, satisfied, pages, promo }) {
  const proven = !!site.proof_verified_at && !site.proof_lost_at;
  const activePages = pages.filter((p) => p.status === "active").length;
  return [
    { label: "Site added", state: "done", hint: "" },
    { label: "Ownership proven", state: proven ? "done" : "todo", hint: site.proof_lost_at ? "Your proof is gone. Put it back and check again." : "Do any one of the four options below, then press Check now." },
    { label: "Approved by staff", state: site.status === "approved" ? "done" : "todo", hint: site.merged_into ? "Staff merged this site into another of yours." : site.status === "disabled" ? "Staff paused this site." : proven || satisfied ? "Waiting for staff. You will get a notice here." : "Staff look at the site after ownership is proven." },
    { label: "Pages listed", state: activePages ? "done" : "todo", hint: "Add the pages you want promoted (at least one)." },
    { label: "Receiving promotion", state: promo.clicks ? "done" : "todo", hint: "Starts when a partner makes a campaign for one of your pages." }
  ];
}
const MARK = { done: "✓", todo: "○" };
const stepList = (steps) => { const next = steps.find((s) => s.state === "todo"); return `<ol style="list-style:none;padding:0;margin:0;display:grid;gap:6px">${steps.map((s) => `<li style="display:flex;gap:10px;align-items:baseline"><span aria-hidden="true" style="width:18px;color:${s.state === "done" ? "#15803d" : "var(--text-dim,#667085)"}">${MARK[s.state]}</span><span><strong>${h(s.label)}</strong>${s === next && s.hint ? `<div>${dim(s.hint)}</div>` : ""}</span></li>`).join("")}</ol>`; };

export function renderMySite({ site, proofs, landing, pages, promo, instr, policy, satisfied, canAddPages, flash = null }) {
  const base = `/partner-ads/sites/${site.id}`;
  const steps = siteSteps({ site, satisfied, pages, promo });
  const pageRows = pages.length ? `<div style="overflow-x:auto"><table><thead><tr><th>Page</th><th>Title</th><th>Type</th><th>Visible</th><th></th></tr></thead><tbody>${pages.map((p) => `<tr><td><code>${h(p.path)}</code></td><td>${h(p.title)}</td><td>${tag(p.kind)}</td><td>${p.status === "active" ? chip("Yes", "ok") : chip("Hidden", "")}</td><td><form method="post" action="${base}/pages/${h(p.id)}/status"><input type="hidden" name="status" value="${p.status === "active" ? "hidden" : "active"}" /><button class="btn alt" type="submit">${p.status === "active" ? "Hide" : "Show"}</button></form></td></tr>`).join("")}</tbody></table></div>`
    : emptyState({ title: "No pages yet", body: "List the pages you want promoted, for example your home page or an offer page." });
  const addPage = canAddPages ? `<form method="post" action="${base}/pages" style="display:grid;gap:4px;max-width:520px;margin-top:12px">
    <label for="pg-path">Page address (path only)</label><input id="pg-path" name="path" required maxlength="200" autocapitalize="off" placeholder="/offers/spring" />
    <label for="pg-title">Title</label><input id="pg-title" name="title" required maxlength="120" placeholder="Spring offer" />
    <label for="pg-kind">Type</label><select id="pg-kind" name="kind"><option value="page">Page</option><option value="post">Post or article</option></select>
    <button class="btn" type="submit">Add page</button></form>` : `<p class="muted">${h(SITE_ERRORS.page_limit)}</p>`;
  const perf = site.status === "approved"
    ? `<div style="display:flex;gap:18px;flex-wrap:wrap;margin:8px 0">${mini("Campaigns", promo.campaigns, `${promo.activeCampaigns} active`)}${mini("Clicks (30 days)", promo.clicks)}${mini("Reached your site", promo.landed)}${mini("Counted visits", promo.qualified)}${mini("Under review", promo.inReview)}</div>
      ${promo.topPages.length ? `<div style="overflow-x:auto"><table><thead><tr><th>Page</th><th>Clicks</th><th>Counted</th></tr></thead><tbody>${promo.topPages.map((p) => `<tr><td><code>${h(p.path)}</code></td><td>${p.clicks}</td><td>${p.qualified}</td></tr>`).join("")}</tbody></table></div>` : `<p class="muted">No visits yet. They appear here as soon as partners start sending traffic.</p>`}
      <p class="muted">Visits that arrive through the live snippet are checked by staff before they count, so some may show as under review for a short time.</p>`
    : `<p class="muted">Results appear here once staff approve the site.</p>`;
  const remove = site.status === "pending" && !promo.campaigns ? `<form method="post" action="${base}/remove" data-confirm="Remove this site and its proof results? You can add it again later."><button class="btn alt" type="submit">Remove this site</button></form>` : "";
  const proof = proofCardHtml({ site, proofs, instr, policy, landing, actionBase: base, canEdit: true, audience: "partner" });
  return wrap("My sites", `${KIT_CSS}<p><a href="/partner-ads/sites">&larr; My sites</a></p><h1>${h(site.name)} ${siteChip(site)}</h1>${flashBox(flash)}
    <p>${h(site.host)} ${proofChip(site)}</p>
    ${card(`<h2 style="margin:0 0 8px">Your progress</h2>${stepList(steps)}`)}
    ${card(proof)}
    ${landing && landing.hits ? card(`<h2 style="margin:0 0 8px">Landings reported by the snippet</h2><p class="muted" style="margin:0 0 8px">${h(landing.hits)} in the last 7 days on ${h(landing.paths)} page(s). A number per day and page only; nothing about visitors is stored.</p><a class="btn alt" href="${base}/landings.csv" download>Download CSV (90 days)</a>`) : ""}
    ${card(`<h2 style="margin:0 0 8px">Pages you want promoted</h2>${pageRows}${addPage}`)}
    ${card(`<h2 style="margin:0 0 8px">What promoters sent you</h2>${perf}`)}
    ${remove ? card(`<h2 style="margin:0 0 8px">Remove</h2>${remove}`) : ""}`);
}
