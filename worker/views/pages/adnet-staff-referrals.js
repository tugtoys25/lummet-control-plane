// Partner Ads: staff page for partner referrals (program settings, review queue, referrers, relationships, commissions). Plain forms. Data goes through h().
import { renderShell, escapeHtml as h } from "../layout.js";
import { settingsPanel } from "./adnet-settings-panel.js";
import { formatMoney } from "../../adnet/money.js";
import { percentText } from "../../adnet/referrals.js";

export const STAFF_TABS = [["overview", "Overview & settings"], ["referrers", "Referrers"], ["partners", "Referred partners"], ["commissions", "Commissions"]];
const dim = (t) => `<span style="color:var(--text-dim);font-size:12px">${h(t)}</span>`;
const flashBox = (f) => (f ? `<div class="flash ${f.type === "error" ? "flash-error" : "flash-success"}">${h(f.message)}</div>` : "");
const badge = (s) => `<span class="role-badge">${h(s)}</span>`;
const table = (heads, rows, empty) => (rows.length ? `<div style="overflow-x:auto"><table><thead><tr>${heads.map((x) => `<th>${h(x)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : `<p style="color:var(--text-dim)">${h(empty)}</p>`);
const hid = (n, v) => `<input type="hidden" name="${h(n)}" value="${h(v)}" />`;
const post = (action, inner, btn, style = "") => `<form method="post" action="${h(action)}" style="display:inline-flex;gap:6px;flex-wrap:wrap;align-items:center;${style}">${inner}<button class="btn" type="submit">${h(btn)}</button></form>`;
const money = (n) => h(formatMoney(n));
const partnerLink = (id, name) => `<a href="/platform/ads/partners/${h(id)}">${h(name || id)}</a>`;
const STATUS = { credited: "paid", clawed_back: "taken back", clawback_review: "needs settling" };

const kpi = (t) => `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin:10px 0 16px">${[
  ["Referrers", t.referrers, "partners with at least one referral"], ["Referred partners", t.referred, `${t.review} waiting for review`], ["Commission paid", money(t.paid), `${money(t.last30)} in the last 30 days`], ["Taken back", money(t.clawed), `${t.clawReview} to settle`]
].map(([a, b, c]) => `<div class="card" style="padding:12px"><div style="color:var(--text-dim);font-size:12px">${h(a)}</div><div style="font-size:22px;font-weight:700">${b}</div>${dim(c)}</div>`).join("")}</div>`;

const tabs = (tab) => `<nav style="display:flex;gap:6px;flex-wrap:wrap;margin:10px 0">${STAFF_TABS.map(([id, label]) => `<a class="btn" style="${id === tab ? "" : "background:transparent;color:inherit;border:1px solid var(--border)"}" href="/platform/ads/referrals${id === "overview" ? "" : `?tab=${id}`}">${h(label)}</a>`).join("")}</nav>`;
const search = (tab, q, extra = "") => `<form method="get" action="/platform/ads/referrals" style="display:flex;gap:8px;flex-wrap:wrap;margin:8px 0">${hid("tab", tab)}${extra}<input type="search" name="q" value="${h(q)}" placeholder="Filter by name, email or code" maxlength="80" aria-label="Filter" /><button class="btn" type="submit">Filter</button></form>`;
const pager = (tab, page, hasMore, qs = "") => (page > 1 || hasMore ? `<p>${page > 1 ? `<a href="?tab=${tab}${qs}&amp;page=${page - 1}">Previous</a> ` : ""}${hasMore ? `<a href="?tab=${tab}${qs}&amp;page=${page + 1}">Next</a>` : ""}</p>` : "");

export function renderStaffReferrals(env, admin, { tab, q, status, page, settings, program, totals, canEdit, flash, referrers = [], relationships = [], commissions = [], choices = [], review = [], clawReview = [], hasMore }) {
  let inner;
  if (tab === "referrers") {
    inner = `${search("referrers", q)}<p style="color:var(--text-dim);max-width:780px">Each referrer can have their own rate (empty uses the program rate, ${h(percentText(program.rateBps))}) or be blocked from new referrals and commission. Changes apply to earnings from then on; a commission keeps the rate it was paid at.</p>
    ${table(["Referrer", "Code", "Referred", "Earned", "Rate and status"], referrers.map((r) => [`${partnerLink(r.id, r.display_name)}<br>${dim(r.email)}`, `<code>${h(r.referral_code || "none")}</code>`, h(r.referred), money(r.earned),
      canEdit ? post("/platform/ads/referrals/override", `${hid("partner_id", r.id)}<label style="font-size:12px">Rate % <input type="number" name="rate_percent" min="0" max="50" step="0.01" inputmode="decimal" style="width:90px" value="${r.referral_rate_bps === null || r.referral_rate_bps === undefined ? "" : h(Number(r.referral_rate_bps) / 100)}" placeholder="${h(Number(program.rateBps) / 100)}" /></label><label style="font-size:12px"><input type="checkbox" name="blocked" value="on"${r.referral_blocked ? " checked" : ""} /> Blocked</label>`, "Save") + (r.referral_code ? ` ${post("/platform/ads/referrals/code-reset", hid("partner_id", r.id), "New code")}` : "") : `${r.referral_rate_bps === null || r.referral_rate_bps === undefined ? "Program rate" : h(percentText(r.referral_rate_bps))} ${r.referral_blocked ? badge("blocked") : ""}`]), "No referrers yet.")}${pager("referrers", page, hasMore, q ? `&amp;q=${encodeURIComponent(q)}` : "")}`;
  } else if (tab === "partners") {
    const opts = (cur) => `<option value="">No referrer (detach)</option>${choices.map((c) => `<option value="${h(c.id)}"${c.id === cur ? " selected" : ""}>${h(c.display_name)}</option>`).join("")}`;
    inner = `${search("partners", q)}${table(["Partner", "Referred by", "Joined", "Commission so far", "State", "Change"], relationships.map((r) => [`${partnerLink(r.id, r.display_name)}<br>${dim(r.email)}`, partnerLink(r.referred_by, r.referrer_name), h(String(r.referred_at || "").slice(0, 10)), money(r.commission_micro), `${badge(r.status)} ${r.referral_review ? badge("held for review") : ""}`,
      canEdit ? `${r.referral_review ? `${post("/platform/ads/referrals/review", `${hid("partner_id", r.id)}${hid("decision", "approve")}`, "Approve")} ${post("/platform/ads/referrals/review", `${hid("partner_id", r.id)}${hid("decision", "reject")}`, "Reject")}<br>` : ""}${post("/platform/ads/referrals/reassign", `${hid("partner_id", r.id)}<select name="referrer_id" aria-label="New referrer">${opts(r.referred_by)}</select><input type="text" name="reason" required minlength="5" maxlength="300" placeholder="Reason" aria-label="Reason" />`, "Apply")}` : ""]), "Nobody has been referred yet.")}${pager("partners", page, hasMore, q ? `&amp;q=${encodeURIComponent(q)}` : "")}`;
  } else if (tab === "commissions") {
    const f = (s, l) => `<a class="btn" style="${status === s ? "" : "background:transparent;color:inherit;border:1px solid var(--border)"}" href="/platform/ads/referrals?tab=commissions${s ? `&amp;status=${s}` : ""}">${h(l)}</a>`;
    inner = `<p style="display:flex;gap:6px;flex-wrap:wrap">${f("", "All")}${f("credited", "Paid")}${f("clawed_back", "Taken back")}${f("clawback_review", "Needs settling")}</p>${table(["Date (UTC)", "Referrer", "Referred partner", "Their earning", "Rate", "Commission", "Status", ""], commissions.map((c) => [h(String(c.created_at).slice(0, 10)), partnerLink(c.referrer_id, c.referrer_name), partnerLink(c.referred_id, c.referred_name), money(c.base_micro), h(percentText(c.rate_bps)), money(c.amount_micro), badge(STATUS[c.status] || c.status), canEdit && c.status === "clawback_review" ? post("/platform/ads/referrals/settle", hid("visit_id", c.visit_id), "Take back") : ""]), "No commissions yet.")}${pager("commissions", page, hasMore, status ? `&amp;status=${status}` : "")}<p style="color:var(--text-dim);max-width:780px">Needs settling: the referred partner's earning was reversed after the commission was already inside a payout. "Take back" debits the referrer's balance (a new ledger row, never an edit).</p>`;
  } else {
    inner = `${kpi(totals)}
    <h2>Needs a decision</h2>
    <p style="color:var(--text-dim);max-width:780px">Sign-ups that came from the same network as their referrer are linked but earn nothing until you decide.</p>
    ${table(["Partner", "Referred by", "Joined", ""], review.map((r) => [partnerLink(r.id, r.display_name), partnerLink(r.referred_by, r.referrer_name), h(String(r.referred_at || "").slice(0, 10)), canEdit ? `${post("/platform/ads/referrals/review", `${hid("partner_id", r.id)}${hid("decision", "approve")}`, "Approve")} ${post("/platform/ads/referrals/review", `${hid("partner_id", r.id)}${hid("decision", "reject")}`, "Reject")}` : ""]), "Nothing is waiting for review.")}
    ${clawReview.length ? `<p><a href="/platform/ads/referrals?tab=commissions&amp;status=clawback_review">${clawReview.length}+ commission${clawReview.length === 1 ? "" : "s"} need settling</a></p>` : ""}
    <h2>Program settings</h2>
    <p style="color:var(--text-dim);max-width:780px">Two levels only: a referrer earns on the partners they refer directly, paid by you on top of what the referred partner earns. Typical programs pay 5-15% of the referred partner's earnings. Switch the program on only after the partner terms mention referral commissions. Partners see the program only while it is on. Rate, duration and cap can be hidden from partners; commission is unchanged.</p>
    ${settingsPanel("referrals", settings, canEdit)}`;
  }
  return renderShell({ title: "Referrals · Partner Ads", activeKey: "ads-referrals", admin, env, bodyHtml: `<h1>Referrals</h1>${flashBox(flash)}${tabs(tab)}${inner}` });
}
