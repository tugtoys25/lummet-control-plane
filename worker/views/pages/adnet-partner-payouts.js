// Partner Ads phase 5: partner-facing payments, two-factor and statements pages. Plain forms. Everything from data goes through h().
import { wrap, tag } from "./adnet-partner-campaigns.js";
import { formatMoney } from "../../adnet/money.js";
import { BLOCKER_TEXT, readFields } from "../../adnet/payouts.js";

const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const flash = (f) => (f ? `<div class="flash ${f.type === "success" ? "flash-success" : "flash-error"}">${h(f.message)}</div>` : "");
export const PAYOUT_ERRORS = {
  payouts_not_open: "Payouts are not open yet.", account_not_approved: "Your account must be approved first.", unknown_method: "Choose a payment method from the list.",
  too_many_payment_details: "You can keep up to 5 sets of payment details. Remove one first.", check_the_details: "Check the highlighted details and try again.", label_too_long: "The name is too long (60 characters at most).",
  two_factor_required: "Turn on two-factor sign-in first (Security page).", wrong_code: "That code is not right. Use the current 6-digit code from your authenticator app.", wrong_password: "That password is not right.",
  too_many_attempts: "Too many attempts. Wait a few minutes and try again.", no_payment_details: "Choose payment details first.", payment_details_not_usable: "Those payment details can no longer be used.",
  payment_details_waiting: "New payment details can be used after their waiting period.", payout_already_open: "You already have a payout in progress.", below_minimum: "Your available balance is below the minimum payout.",
  terms_not_accepted: "Accept the current terms first.", payment_details_unreadable: "We could not read those payment details. Add them again.", not_found: "Not found.", already_enabled: "Two-factor sign-in is already on.",
  nothing_to_confirm: "Start the setup first.", not_enabled: "Two-factor sign-in is not on.", only_a_new_request_can_be_cancelled: "Only a new request can be cancelled. Contact us if you need to change a payout in progress.", not_allowed: "That is not possible right now."
};
const money = (n) => h(formatMoney(n));
const STATUS_TEXT = { requested: "Requested", approved: "Approved", processing: "Being paid", paid: "Paid", rejected: "Rejected", failed: "Failed", cancelled: "Cancelled" };
const confirmField = (o) => (o.mfaEnabled ? `<label for="code">Code from your authenticator app</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" required />` : `<label for="pw">Your password</label><input id="pw" name="password" type="password" autocomplete="current-password" required />`);

export function renderPayments(o, { method, errors = {}, values = {}, flashMessage }) {
  const usable = o.profiles.filter((p) => p.status === "active" && p.method_status === "active" && String(p.usable_after) <= o.now);
  const block = o.blockers.map((b) => BLOCKER_TEXT[b] || b);
  const fields = method ? readFields(method.fields) : [];
  const profileRows = o.profiles.map((p) => `<tr><td>${h(p.label)}<div style="color:var(--text-dim)">${h(p.method_name)} ${h(p.hint)}</div></td><td>${tag(p.status)}${p.status === "active" && String(p.usable_after) > o.now ? `<div style="color:var(--text-dim)">usable after ${h(p.usable_after)} UTC</div>` : ""}</td><td>${p.status === "active" ? `<form method="post" action="/partner-ads/payments/profiles/${h(p.id)}/retire" style="display:grid;gap:6px">${confirmField(o)}<button class="btn" type="submit">Remove</button></form>` : ""}</td></tr>`).join("");
  return wrap("Payments", `<h1>Payments</h1>${flash(flashMessage)}
  <table><tbody><tr><th>Pending (held)</th><td>${money(o.balances.pending)}</td></tr><tr><th>Available</th><td><strong>${money(o.balances.available)}</strong></td></tr><tr><th>Requested for payment</th><td>${money(o.balances.in_payout)}</td></tr><tr><th>Paid so far</th><td>${money(o.balances.paid)}</td></tr><tr><th>Minimum payout</th><td>${money(o.minMicro)}</td></tr></tbody></table>
  <p class="muted">A payout covers your oldest available earnings, up to your available balance. <a href="/partner-ads/statements">Monthly statements</a> · <a href="/partner-ads/security">Security (two-factor)</a></p>
  <h2>Request a payout</h2>${o.live ? `<p class="muted">You have a payout in progress: <a href="/partner-ads/payments/${h(o.live.id)}">view it</a>.</p>` : ""}
  ${block.length ? `<ul>${block.map((b) => `<li>${h(b)}</li>`).join("")}</ul>` : ""}
  ${!block.length && usable.length ? `<form method="post" action="/partner-ads/payments/request"><label for="profile_id">Pay to</label><select id="profile_id" name="profile_id" required>${usable.map((p) => `<option value="${h(p.id)}">${h(p.label)} (${h(p.method_name)} ${h(p.hint)})</option>`).join("")}</select>${confirmField(o)}<button class="btn" type="submit">Request payout of ${money(o.balances.available)}</button></form>` : ""}
  <h2>Payment details</h2>${profileRows ? `<table><thead><tr><th>Details</th><th>Status</th><th></th></tr></thead><tbody>${profileRows}</tbody></table>` : `<p class="muted">No payment details yet.</p>`}
  <p class="muted">Details are stored encrypted and only shown to our payments team when they pay you. To change details, add new ones and remove the old: new details wait ${h(o.settings.payout_details_delay_hours)} hours before they can be used, to protect you if someone else gets into your account.</p>
  ${o.settings.payouts_enabled === "on" ? (method ? `<h3>Add ${h(method.name)} details</h3>${method.instructions ? `<p class="muted">${h(method.instructions)}</p>` : ""}${method.fee_note ? `<p class="muted">${h(method.fee_note)}</p>` : ""}
    <form method="post" action="/partner-ads/payments/profiles"><input type="hidden" name="method_id" value="${h(method.id)}" /><label for="label">A name for these details (optional)</label><input id="label" name="label" maxlength="60" value="${h(values.label)}" />
    ${fields.map((f) => `<label for="f_${h(f.key)}">${h(f.label)}${f.required ? "" : " (optional)"}</label><input id="f_${h(f.key)}" name="f_${h(f.key)}" maxlength="${h(f.max)}" value="${h(values[`f_${f.key}`])}" ${f.required ? "required" : ""} autocomplete="off" />${errors[f.key] ? `<div class="flash flash-error">${errors[f.key] === "required" ? "Required." : "Too long."}</div>` : ""}`).join("")}
    ${confirmField(o)}<button class="btn" type="submit">Save details</button></form>` : (o.methods.length ? `<h3>Add payment details</h3><form method="get" action="/partner-ads/payments"><label for="method">Payment method</label><select id="method" name="method">${o.methods.map((m) => `<option value="${h(m.id)}">${h(m.name)}</option>`).join("")}</select><button class="btn" type="submit">Continue</button></form>` : `<p class="muted">No payment methods are available yet.</p>`)) : ""}
  <h2>Your payouts</h2>${o.payouts.length ? `<table><thead><tr><th>Requested</th><th>Amount</th><th>Status</th></tr></thead><tbody>${o.payouts.map((p) => `<tr><td><a href="/partner-ads/payments/${h(p.id)}">${h(String(p.requested_at).slice(0, 10))}</a></td><td>${money(p.amount_micro)}</td><td>${tag(STATUS_TEXT[p.status] || p.status)}</td></tr>`).join("")}</tbody></table>` : `<p class="muted">No payouts yet.</p>`}`);
}

export function renderPayout(p, { flashMessage }) {
  return wrap("Payout", `<p><a href="/partner-ads/payments">&larr; Payments</a></p><h1>Payout of ${money(p.amount_micro)}</h1>${flash(flashMessage)}
  <table><tbody><tr><th>Status</th><td>${tag(STATUS_TEXT[p.status] || p.status)}</td></tr><tr><th>Requested</th><td>${h(p.requested_at)} UTC</td></tr><tr><th>Pay to</th><td>${h(p.method_name)} ${h(p.payee_hint)}</td></tr><tr><th>Earnings covered</th><td>${h(p.item_count)}</td></tr>
  ${p.status === "paid" ? `<tr><th>Paid on</th><td>${h(p.paid_date)}</td></tr><tr><th>Reference</th><td><code>${h(p.txn_ref)}</code></td></tr>` : ""}
  ${p.closed_reason && ["rejected", "failed"].includes(p.status) ? `<tr><th>Why</th><td>${h(String(p.closed_reason).replace(/^(staff|system|partner):[^ ]*$/, ""))}</td></tr>` : ""}</tbody></table>
  ${["rejected", "failed", "cancelled"].includes(p.status) ? `<p class="muted">The money is back in your available balance.</p>` : ""}
  ${p.status === "requested" ? `<form method="post" action="/partner-ads/payments/${h(p.id)}/cancel"><button class="btn" type="submit">Cancel this request</button></form>` : ""}`);
}

export function renderSecurity({ enabled, pending, setup, flashMessage }) {
  return wrap("Security", `<h1>Security</h1>${flash(flashMessage)}<p><a href="/partner-ads/payments">&larr; Payments</a></p>
  <h2>Two-factor sign-in</h2>
  ${enabled ? `<p>${tag("on")} You need a code from your authenticator app to change payment details and request payouts.</p>
    <form method="post" action="/partner-ads/security/2fa/disable"><label for="pw">Password</label><input id="pw" name="password" type="password" autocomplete="current-password" required /><label for="code">Current code</label><input id="code" name="code" inputmode="numeric" required /><button class="btn" type="submit">Turn off</button></form>`
  : setup ? `<p>Add this key in your authenticator app (Google Authenticator, Authy, 1Password and similar), choosing "time-based", then enter the 6-digit code to finish. This key is shown only now.</p>
    <p><code>${h(setup.secret)}</code></p><p class="muted">Or open on your phone: <code>${h(setup.url)}</code></p>
    <form method="post" action="/partner-ads/security/2fa/confirm"><label for="code">Code from the app</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" required /><button class="btn" type="submit">Turn on</button></form>`
  : `<p>${tag("off")} ${pending ? "Setup was started but not finished. Start again to get a new key." : "Protect your payment details with a code from an authenticator app."}</p>
    <form method="post" action="/partner-ads/security/2fa/start"><button class="btn" type="submit">Set up two-factor sign-in</button></form>`}`);
}

export function renderStatement(st, { month, prev, next, flashMessage }) {
  const line = (k, v) => `<tr><th>${h(k)}</th><td>${money(v)}</td></tr>`;
  return wrap("Statement", `<p><a href="/partner-ads/payments">&larr; Payments</a></p><h1>Statement ${h(month)}</h1>${flash(flashMessage)}
  <p class="muted"><a href="/partner-ads/statements?month=${h(prev)}">&larr; ${h(prev)}</a> · <a href="/partner-ads/statements?month=${h(next)}">${h(next)} &rarr;</a> · <a href="/partner-ads/statements.csv?month=${h(month)}">Download CSV</a> · <a href="/partner-ads/statements.csv?month=${h(month)}&amp;format=xlsx">Download Excel</a> (all amounts USD, UTC months)</p>
  <table><tbody>${line("Opening balance owed to you", st.opening)}${line("Earned", st.earned)}${line("Reversals", st.reversals)}${line("Adjustments", st.adjustments)}${line("Paid out", -st.paid)}<tr><th>Closing balance owed to you</th><td><strong>${money(st.closing)}</strong></td></tr></tbody></table>
  <p class="muted">Balance owed is pending, available and requested-for-payment money together.</p>
  <h2>Payouts</h2>${st.payouts.length ? `<table><thead><tr><th>Requested</th><th>Amount</th><th>Status</th><th>Reference</th></tr></thead><tbody>${st.payouts.map((p) => `<tr><td>${h(String(p.requested_at).slice(0, 10))}</td><td>${money(p.amount_micro)}</td><td>${tag(STATUS_TEXT[p.status] || p.status)}</td><td>${h(p.txn_ref || "")}</td></tr>`).join("")}</tbody></table>` : `<p class="muted">No payouts this month.</p>`}`);
}
