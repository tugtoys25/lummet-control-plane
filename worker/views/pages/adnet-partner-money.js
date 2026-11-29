// Partner Ads phase 4: partner-facing earnings and terms pages. Plain forms. Everything from data goes through h().
import { wrap, tag } from "./adnet-partner-campaigns.js";
import { formatMoney } from "../../adnet/money.js";

const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const flash = (f) => (f ? `<div class="flash flash-${f.type === "success" ? "success" : "error"}">${h(f.message)}</div>` : "");
// Partner-safe wording for why a verified visit earned nothing.
const WHY = { agreement_not_accepted: "Terms not accepted yet", partner_not_approved: "Account was not approved at the time", attributed_to_other_partner: "Credited to another partner", unknown_country: "Country unknown", country_not_in_a_tier: "No rate for that country", no_rate_for_tier: "No rate for that country", no_rate: "No rate set", zero_rate_rule: "No payment for that country" };
const whyText = (r) => (String(r || "").startsWith("limit_") ? "A budget limit was reached" : WHY[r] || "No earning");

export function renderEarnings({ balances, byCampaign, reasons, rates, flashMessage }) {
  const total = balances.pending + balances.available + balances.paid;
  return wrap("Earnings", `<h1>Earnings</h1>${flash(flashMessage)}
  <table><tbody><tr><th>Pending (held)</th><td><strong>${h(formatMoney(balances.pending))}</strong></td></tr><tr><th>Available</th><td><strong>${h(formatMoney(balances.available))}</strong></td></tr><tr><th>Requested for payment</th><td>${h(formatMoney(balances.in_payout))}</td></tr><tr><th>Paid</th><td>${h(formatMoney(balances.paid))}</td></tr></tbody></table>
  <p class="muted">Verified visits are held for a while before they become available. A visit can still be reversed during the hold if it turns out not to be genuine. Request a payout on the <a href="/partner-ads/payments">Payments</a> page.${total < 0 ? " Your balance is negative because of reversals; it is settled against future earnings." : ""}</p>
  <h2>By campaign</h2>${byCampaign.length ? `<table><thead><tr><th>Campaign</th><th>Earning visits</th><th>Pending</th><th>Available</th></tr></thead><tbody>${byCampaign.map((r) => `<tr><td><a href="/partner-ads/campaigns/${h(r.campaign_id)}">${h(r.name)}</a></td><td>${h(r.visits)}</td><td>${h(formatMoney(r.pending))}</td><td>${h(formatMoney(r.approved))}</td></tr>`).join("")}</tbody></table>` : `<p class="muted">Nothing earned yet.</p>`}
  ${reasons.length ? `<h2>Verified visits that earned nothing</h2><table><tbody>${reasons.map((r) => `<tr><td>${h(whyText(r.reason))}</td><td>${h(r.n)}</td></tr>`).join("")}</tbody></table>` : ""}
  <h2>Rates</h2>${rates.length ? `<details open><summary>Per verified visit, by country</summary><table><tbody>${rates.map((r) => `<tr><th>${h(r.country)}</th><td>${h(formatMoney(r.amountMicro))}</td></tr>`).join("")}</tbody></table></details>` : `<p class="muted">No rates are set yet.</p>`}`);
}

export function renderTerms({ versions, flashMessage }) {
  return wrap("Terms", `<h1>Terms</h1>${flash(flashMessage)}${versions.length ? versions.map((v) => `<h2>${h(v.title)} ${tag(v.accepted ? "accepted" : "not accepted")}</h2><pre style="white-space:pre-wrap;font:inherit">${h(v.body)}</pre>
    ${v.accepted ? "" : `<form method="post" action="/partner-ads/terms/${h(v.id)}/accept"><label class="check" style="display:flex;gap:8px;font-weight:400"><input type="checkbox" name="agree" required /> I have read and accept these terms.</label><button class="btn" type="submit">Accept</button></form>`}`).join("") : `<p class="muted">There are no terms to accept at the moment.</p>`}`);
}
