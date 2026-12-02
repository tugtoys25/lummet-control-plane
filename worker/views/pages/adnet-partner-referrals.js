// Partner Ads: the partner's Referrals page (refer partners, earn a commission). Server-rendered; tabs by ?tab=. All data goes through h().
import { wrap, guide, tag } from "./adnet-partner-campaigns.js";
import { OVERVIEW_CSS } from "./adnet-partner-overview.js";
import { LINK_UI_CSS, copyScript } from "./adnet-partner-link-ui.js";
import { KIT_CSS, card, chip, emptyState } from "./adnet-ui-kit.js";
import { qrSvg } from "../../adnet/qr.js";
import { formatMoney } from "../../adnet/money.js";
import { percentText } from "../../adnet/referrals.js";

const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const money = (n) => h(formatMoney(n));
const day = (t) => h(String(t || "").slice(0, 10));
export const REFERRAL_TABS = [["overview", "Overview"], ["partners", "Referred partners"], ["commissions", "Commissions"], ["terms", "How it works"]];
export const referralTab = (t) => (REFERRAL_TABS.some(([id]) => id === t) ? t : "overview");
/** A referred partner's name is shown shortened ("Dana K."), so referrers do not see each other's partners' full details. */
export const maskName = (n) => { const w = String(n || "").trim().split(/\s+/).filter(Boolean); return w.length === 0 ? "Partner" : w.length === 1 ? w[0] : `${w[0]} ${w[w.length - 1][0].toUpperCase()}.`; };
const STATUS = { pending: "Waiting for approval", approved: "Active", rejected: "Not approved", suspended: "Suspended", disabled: "Closed" };
const COMM = { credited: "Paid to you", clawed_back: "Taken back", clawback_review: "Taken back (being settled)" };

function tabsBar(active) {
  return `<nav class="tabs" aria-label="Referral sections">${REFERRAL_TABS.map(([id, label]) => `<a href="/partner-ads/referrals${id === "overview" ? "" : `?tab=${id}`}"${id === active ? ' aria-current="page"' : ""}>${h(label)}</a>`).join("")}</nav>`;
}

function termsRows(program, ratePercent) {
  if (!program.showRate) return `<p class="muted">Our team sets the commission. You see each commission here when it is paid.</p>`;
  return `<table><tbody><tr><th>Your commission</th><td><strong>${h(ratePercent)}</strong> of what each partner you refer earns</td></tr><tr><th>How long</th><td>${program.durationDays > 0 ? `${h(program.durationDays)} days after they join` : "For as long as they earn"}</td></tr><tr><th>Most per partner</th><td>${program.capMicro > 0 ? money(program.capMicro) : "No limit"}</td></tr></tbody></table>`;
}

const HOW = `<ol class="muted" style="margin:6px 0 0;padding-left:20px;display:grid;gap:6px"><li>Share your referral link with someone who would make a good partner.</li><li>They sign up through it and our team reviews their application as usual.</li><li>Once they are approved and their earnings become available, you earn a commission on them.</li><li>Commission is added to your available balance. Request it in <a href="/partner-ads/payments?tab=request">Payments</a> like any other earning.</li></ol>`;
const RULES = `<ul class="muted" style="margin:6px 0 0;padding-left:20px;display:grid;gap:6px"><li>It is paid by us on top of their earnings. It is never taken from the partner you refer.</li><li>Only partners you refer directly count. There are no further levels.</li><li>You cannot earn on your own earnings, and an account that signs up from the same network as yours is checked by our team first.</li><li>If a referred partner's earning is reversed, the commission on it is taken back.</li><li>Our team can pause or end referral commissions for abuse. See the <a href="/partner-ads/terms">terms</a>.</li></ul>`;

export function renderReferrals({ partner, program, ratePercent, code, link, totals, tab, referred = [], commissions = [], page = 0, hasMore = false, registrationOpen = true, blocked = false, flashMessage = null }) {
  tab = referralTab(tab);
  const head = `<h1>Referrals</h1>`;
  const flash = flashMessage ? `<div class="flash ${flashMessage.type === "success" ? "flash-success" : "flash-error"}">${h(flashMessage.message)}</div>` : "";
  if (!program.enabled) {
    return wrap("Referrals", `${KIT_CSS}${head}${guide("Referral program", "Earn a commission when partners you refer start earning.", [["/partner-ads/help", "Help center", 1]])}${card(emptyState({ title: "Referrals are not open right now", body: "When the program opens you will find your referral link and your commissions here. We will tell you in your notifications." }))}`);
  }
  const note = program.showNote && program.note ? `<p class="muted">${h(program.note)}</p>` : "";
  const pager = (t) => (page > 0 || hasMore ? `<div class="pager">${page > 0 ? `<a href="/partner-ads/referrals?tab=${t}&amp;page=${page - 1}">&larr; Newer</a>` : ""}${hasMore ? `<a href="/partner-ads/referrals?tab=${t}&amp;page=${page + 1}">Older &rarr;</a>` : ""}</div>` : "");
  const approved = partner.status === "approved";
  const kpi = `<div class="tiles"><div class="tile"><small>Partners you referred</small><strong style="font-size:22px">${h(totals.referred)}</strong><small>${h(totals.approved)} active, ${h(totals.waiting)} waiting for approval</small></div><div class="tile"><small>Commission earned</small><strong style="font-size:22px">${money(totals.earned)}</strong><small>${money(totals.last30)} in the last 30 days</small></div><div class="tile"><small>Taken back</small><strong style="font-size:22px">${money(totals.clawed)}</strong><small>From reversed earnings</small></div></div>`;
  let inner;
  if (tab === "partners") {
    inner = card(`<h3>Partners you referred</h3>${referred.length ? `<div style="overflow-x:auto"><table><thead><tr><th>Partner</th><th>Joined</th><th>Status</th><th>Your commission</th></tr></thead><tbody>${referred.map((r) => `<tr><td>${h(maskName(r.display_name))}</td><td>${day(r.referred_at)}</td><td>${tag(STATUS[r.status] || r.status)}${r.referral_review ? ` ${chip("Being checked", "warn")}` : ""}</td><td>${money(r.commission_micro)}</td></tr>`).join("")}</tbody></table></div>${pager("partners")}` : emptyState({ title: "No referred partners yet", body: approved ? "Share your link below. Everyone who signs up through it appears here." : "Once your account is approved, share your link and they will appear here.", action: `<a class="btn" href="/partner-ads/referrals">Get my link</a>` })}`);
  } else if (tab === "commissions") {
    inner = card(`<h3>Commissions</h3>${commissions.length ? `<div style="overflow-x:auto"><table><thead><tr><th>Date (UTC)</th><th>Partner</th><th>Their earning</th><th>Rate</th><th>Commission</th><th>Status</th></tr></thead><tbody>${commissions.map((c) => `<tr><td>${day(c.created_at)}</td><td>${h(maskName(c.referred_name))}</td><td>${money(c.base_micro)}</td><td>${h(percentText(c.rate_bps))}</td><td>${c.status === "credited" ? money(c.amount_micro) : `&minus;${money(c.amount_micro)}`}</td><td>${tag(COMM[c.status] || c.status)}</td></tr>`).join("")}</tbody></table></div>${pager("commissions")}<p class="muted">Commissions are in your balance as <strong>Adjustments</strong> on your <a href="/partner-ads/statements">statements</a>.</p>` : emptyState({ title: "No commissions yet", body: "A commission appears when a partner you referred earns money that has passed its hold period." })}`);
  } else if (tab === "terms") {
    inner = `${card(`<h3>How it works</h3>${HOW}`)}${card(`<h3>Your commission</h3>${termsRows(program, ratePercent)}`)}${card(`<h3>Rules</h3>${RULES}`)}`;
  } else {
    inner = `${kpi}${card(`<div class="pcard-head"><h3>Your referral link</h3>${code ? chip(`Code ${code}`, "info") : ""}</div>${approved && code ? `<p class="muted" style="margin:4px 0 8px">Share this link. Whoever signs up through it is linked to you automatically; nobody needs to type a code.</p><div class="lk"><a class="lk-url" href="${h(link)}" target="_blank" rel="noopener noreferrer">${h(link)}</a><button type="button" class="btn-copy" data-copy="${h(link)}" aria-label="Copy referral link">Copy</button></div><details class="lk-qr"><summary>QR code</summary><div class="qr-box">${qrSvg(link, { size: 160, label: "Referral link QR code" })}</div></details>${registrationOpen ? "" : `<p class="muted">New applications are closed right now. Your link works again when they reopen.</p>`}${blocked ? `<div class="flash flash-error">Referrals are paused on your account. Contact us if you think this is a mistake.</div>` : ""}` : `<p class="muted">Your referral link appears here once your account is approved.</p>`}`)}${card(`<h3>Program terms</h3>${note}${termsRows(program, ratePercent)}<p><a href="/partner-ads/referrals?tab=terms">How it works and the rules</a></p>`)}`;
  }
  return wrap("Referrals", `${KIT_CSS}${OVERVIEW_CSS}${LINK_UI_CSS}${head}${guide("Earn when partners you refer earn", "Invite other partners with your link. When they are approved and start earning, you earn a commission on their earnings, paid on top of what they earn.", [["/partner-ads/help?topic=earnings", "How earning works", 1]])}${flash}${tabsBar(tab)}${inner}${tab === "overview" ? copyScript() : ""}`);
}
