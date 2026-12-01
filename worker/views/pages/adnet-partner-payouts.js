// Partner Ads phase 5: partner-facing payments, two-factor and statements pages. Plain forms. Everything from data goes through h().
import { wrap, tag } from "./adnet-partner-campaigns.js";
import { formatMoney } from "../../adnet/money.js";
import { BLOCKER_TEXT, readFields, MAX_PROFILES } from "../../adnet/payouts.js";
import { FIELD_ERRORS } from "../../adnet/payout-fields.js";
import { templatesByKind } from "../../adnet/payout-templates.js";
import { qrSvg } from "../../adnet/qr.js";
import { CHART_CSS, kpiCards } from "./adnet-partner-charts.js";
import { KIT_CSS, chip, card, emptyState, dataTable, tableScript, fieldGroups, earningsBar } from "./adnet-ui-kit.js";
import { OVERVIEW_CSS } from "./adnet-partner-overview.js";
import { nbaStrip } from "./adnet-partner-nba.js";
import { sectionAction } from "../../adnet/partner-guidance.js";

const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const flash = (f) => (f ? `<div class="flash ${f.type === "success" ? "flash-success" : "flash-error"}">${h(f.message)}</div>` : "");
export const PAYOUT_ERRORS = {
  payouts_not_open: "Payouts are not open yet.", account_not_approved: "Your account must be approved first.", unknown_method: "Choose a payment method from the list.",
  too_many_payment_details: "You can keep up to 5 sets of payment details. Remove one first.", check_the_details: "Check the highlighted details and try again.", label_too_long: "The name is too long (60 characters at most).",
  two_factor_required: "Turn on two-factor protection first (Security page).", wrong_code: "That code is not right. Use the current 6-digit code from your authenticator app.", wrong_password: "That password is not right.",
  too_many_attempts: "Too many attempts. Wait a few minutes and try again.", no_payment_details: "Choose payment details first.", payment_details_not_usable: "Those payment details can no longer be used.",
  payment_details_waiting: "New payment details can be used after their waiting period.", payout_already_open: "You already have a payout in progress.", below_minimum: "Your available balance is below the minimum payout.",
  terms_not_accepted: "Accept the current terms first.", payment_details_unreadable: "We could not read those payment details. Add them again.", not_found: "Not found.", already_enabled: "Two-factor protection is already on.",
  nothing_to_confirm: "Start the setup first.", not_enabled: "Two-factor protection is not on.", only_a_new_request_can_be_cancelled: "Only a new request can be cancelled. Contact us if you need to change a payout in progress.", not_allowed: "That is not possible right now."
};
const money = (n) => h(formatMoney(n));
export const PAY_TABS = [["summary", "Summary", "/partner-ads/payments"], ["request", "Request payout", "/partner-ads/payments?tab=request"], ["methods", "Payment methods", "/partner-ads/payments?tab=methods"], ["history", "Payout history", "/partner-ads/payments?tab=history"], ["statements", "Statements", "/partner-ads/statements"], ["security", "Security", "/partner-ads/security"]];
/** The sub-tab bar shared by every payments page. */
export const payTabs = (active) => `${OVERVIEW_CSS}<nav class="tabs" aria-label="Payments sections">${PAY_TABS.map(([id, label, href]) => `<a href="${h(href).replace(/&amp;/g, "&amp;")}"${id === active ? ' aria-current="page"' : ""}>${h(label)}</a>`).join("")}</nav>`;
const STATUS_TEXT = { requested: "Requested", approved: "Approved", processing: "Being paid", paid: "Paid", rejected: "Rejected", failed: "Failed", cancelled: "Cancelled" };
const confirmField = (o, suffix = "") => (o.mfaEnabled ? `<label for="code${suffix}">Code from your authenticator app</label><input id="code${suffix}" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" required />` : `<label for="pw${suffix}">Your password</label><input id="pw${suffix}" name="password" type="password" autocomplete="current-password" required />`);
const BLOCKER_LINK = { two_factor_required: ["/partner-ads/security", "Set up two-factor"], terms_not_accepted: ["/partner-ads/terms", "Read and accept the terms"], no_payment_details: ["/partner-ads/payments?tab=methods#add-details", "Add payment details"] };

/** The method list as cards grouped by kind: what a partner sees first when adding payment details. */
function methodPicker(methods) {
  const groups = templatesByKind().map((g) => ({ ...g, items: methods.filter((m) => m.kind === g.kind) })).filter((g) => g.items.length);
  if (!groups.length) return emptyState({ title: "No payment methods are available yet", body: "Our team has not switched on a way to pay you yet. You will get a notice here when one is ready." });
  return groups.map((g) => `<div class="kindhead">${h(g.label)}</div><div class="mcards">${g.items.map((m) => `<a class="mcard" href="/partner-ads/payments?method=${h(m.id)}#add-details"><strong>${h(m.name)}</strong><small>${h(m.fee_note || "")}</small>${m.min_micro ? `<small>Minimum ${money(m.min_micro)}</small>` : ""}<span class="mgo">Add details</span></a>`).join("")}</div>`).join("");
}

function profileCard(p, o) {
  const waiting = p.status === "active" && String(p.usable_after) > o.now;
  const state = p.status !== "active" ? chip("Removed") : waiting ? chip("Waiting period", "warn") : chip("Ready to use", "ok");
  return `<div class="pcard"><div class="pdetail"><div><strong>${h(p.label)}</strong> ${state}<small>${h(p.method_name)} <span class="hint">${h(p.hint)}</span></small>${waiting ? `<small>Can be used after ${h(p.usable_after)} UTC. This delay protects you if someone else gets into your account.</small>` : ""}</div>
  ${p.status === "active" ? `<details class="inline"><summary>Remove</summary><form method="post" action="/partner-ads/payments/profiles/${h(p.id)}/retire">${confirmField(o, `_${h(p.id)}`)}<button class="btn" type="submit">Remove these details</button></form></details>` : ""}</div></div>`;
}

export function renderPayments(o, { method, errors = {}, values = {}, flashMessage, tab }) {
  tab = ["summary", "request", "methods", "history"].includes(tab) ? tab : method ? "methods" : "summary";
  const usable = o.profiles.filter((p) => p.status === "active" && p.method_status === "active" && String(p.usable_after) <= o.now);
  const block = o.blockers;
  const fields = method ? readFields(method.fields) : [];
  const live = o.profiles.filter((p) => p.status === "active");
  const twoFactor = o.mfaEnabled
    ? card(`<div class="pcard-head"><h3>Two-factor protection ${chip("On", "ok")}</h3><a href="/partner-ads/security">Manage</a></div><p class="muted" style="margin:6px 0 0">A code from your authenticator app is needed to add or remove payment details and to request a payout.</p>`)
    : card(`<div class="pcard-head"><h3>Two-factor protection ${chip(o.settings.payout_require_mfa === "on" ? "Required" : "Recommended", "warn")}</h3><a class="btn" href="/partner-ads/security">Turn on</a></div><p class="muted" style="margin:6px 0 0">${o.settings.payout_require_mfa === "on" ? "You need it before you can add payment details or request a payout." : "Without it, anyone who learns your password could redirect your payouts. With it, a code from your phone is needed for every change to payment details."}</p>`, "warn");
  const kpi = kpiCards([{ label: "Available to request", text: formatMoney(o.balances.available), delta: false }, { label: "Pending (held)", text: formatMoney(o.balances.pending), delta: false }, { label: "Requested", text: formatMoney(o.balances.in_payout), delta: false }, { label: "Paid so far", text: formatMoney(o.balances.paid), delta: false }]);
  const requestCard = card(`<div class="pcard-head"><h2>Request a payout</h2><span class="muted">Minimum ${money(o.minMicro)}</span></div>
    ${o.live ? `<p class="muted">You have a payout in progress: <a href="/partner-ads/payments/${h(o.live.id)}">view it</a>.</p>` : ""}
    ${block.length ? `<ul class="checks">${block.map((b) => { const l = BLOCKER_LINK[b]; return `<li><span>${h(BLOCKER_TEXT[b] || b)}${l ? ` <a href="${h(l[0])}">${h(l[1])}</a>` : ""}</span></li>`; }).join("")}</ul>` : ""}
    ${!block.length && usable.length ? `<form method="post" action="/partner-ads/payments/request" class="pf"><fieldset><legend>Where should we pay?</legend><div class="row"><div class="fld"><label for="profile_id">Pay to</label><select id="profile_id" name="profile_id" required>${usable.map((p) => `<option value="${h(p.id)}">${h(p.label)} (${h(p.method_name)} ${h(p.hint)})</option>`).join("")}</select></div></div></fieldset><fieldset class="confirm"><legend>Confirm it is you</legend><div class="row"><div class="fld">${confirmField(o)}</div></div></fieldset><div><button class="btn" type="submit">Request payout of ${money(o.balances.available)}</button></div></form>` : ""}`);
  const detailsHead = `<h2 id="add-details">Payment details</h2>`;
  const saved = live.length || o.profiles.length ? o.profiles.map((p) => profileCard(p, o)).join("") : emptyState({ title: "No payment details yet", body: "Add the account you want to be paid into. It is stored encrypted and only our payments team sees it when they pay you." });
  let addPart = "";
  if (o.settings.payouts_enabled === "on") {
    if (method) {
      addPart = card(`<div class="pcard-head"><h3>${h(method.name)}</h3><a href="/partner-ads/payments?tab=methods#add-details">Choose a different method</a></div>
      ${method.instructions ? `<p>${h(method.instructions)}</p>` : ""}${method.fee_note ? `<p class="muted">${h(method.fee_note)}</p>` : ""}
      <form method="post" action="/partner-ads/payments/profiles" class="pf"><input type="hidden" name="method_id" value="${h(method.id)}" />
        <fieldset><legend>Name these details</legend><div class="row"><div class="fld"><label for="label">A name you will recognise <span class="opt">(optional)</span></label><input id="label" name="label" maxlength="60" value="${h(values.label)}" placeholder="${h(method.name)}" /></div></div></fieldset>
        ${fieldGroups(fields, { values, errors, message: (c) => FIELD_ERRORS[c] || c })}
        <fieldset class="confirm"><legend>Confirm it is you</legend><div class="row"><div class="fld">${confirmField(o, "_add")}<div class="pf-help">${o.mfaEnabled ? "Open your authenticator app and enter the current 6-digit code." : "We ask for your password because these details decide where your money goes."}</div></div></div></fieldset>
        <p class="muted" style="margin:0">New details can be used for payouts after ${h(o.settings.payout_details_delay_hours)} hours.</p>
        <div><button class="btn" type="submit">Save payment details</button></div></form>`);
    } else addPart = card(`<h3>Add payment details</h3><p class="muted" style="margin-top:0">Choose how you want to be paid. You can keep up to ${MAX_PROFILES} sets of details.</p>${methodPicker(o.methods)}`);
  }
  const payoutsTable = dataTable({
    heads: [{ label: "Requested", sort: "text" }, { label: "Amount", sort: "num", num: true }, { label: "Method", sort: "text" }, { label: "Status", sort: "text" }],
    rows: o.payouts.map((p) => [{ html: `<a href="/partner-ads/payments/${h(p.id)}">${h(String(p.requested_at).slice(0, 10))}</a>`, v: p.requested_at }, { html: money(p.amount_micro), v: p.amount_micro }, `${h(p.method_name || "")} <span class="muted">${h(p.payee_hint || "")}</span>`, { html: tag(STATUS_TEXT[p.status] || p.status), v: STATUS_TEXT[p.status] || p.status }]),
    empty: emptyState({ title: "No payouts yet", body: "When you have an available balance and payment details, you can request your first payout above." }), filterLabel: "Filter payouts"
  });
  const earnings = card(`<h3>Where your earnings are</h3>${earningsBar(o.balances, formatMoney)}<p class="muted" style="margin:10px 0 0">A payout covers your oldest available earnings, up to your available balance. <a href="/partner-ads/statements">Monthly statements</a> · <a href="/partner-ads/earnings">Earnings details</a></p>`);
  const canRequest = !block.length && usable.length > 0;
  const readiness = canRequest
    ? card(`<div class="pcard-head"><h3>You can request a payout ${chip("Ready", "ok")}</h3><a class="btn" href="/partner-ads/payments?tab=request">Request ${money(o.balances.available)}</a></div><p class="muted" style="margin:6px 0 0">Your payment details are ready and nothing is blocking a payout.</p>`, "ok")
    : card(`<div class="pcard-head"><h3>Before you can request a payout</h3></div>${block.length ? `<ul class="checks">${block.map((b) => { const l = BLOCKER_LINK[b]; return `<li><span>${h(BLOCKER_TEXT[b] || b)}${l ? ` <a href="${h(l[0])}">${h(l[1])}</a>` : ""}</span></li>`; }).join("")}</ul>` : `<p class="muted">Add payment details to get started.</p>`}`, "warn");
  const how = card(`<h3>How payouts work</h3><ol class="muted" style="margin:6px 0 0;padding-left:20px;display:grid;gap:4px"><li>Verified visits are held for a while, then move to <strong>available</strong>.</li><li>Add payment details once. They can be used ${h(o.settings.payout_details_delay_hours)} hours after you save them.</li><li>Request a payout when your available balance reaches ${money(o.minMicro)}. You confirm with your two-factor code or password.</li><li>Our payments team pays you and adds the reference to <a href="/partner-ads/payments?tab=history">your payout history</a>.</li></ol>`);
  const recent = o.payouts.slice(0, 3);
  const recentCard = card(`<div class="pcard-head"><h3>Latest payouts</h3><a href="/partner-ads/payments?tab=history">All payouts</a></div>${recent.length ? `<table><tbody>${recent.map((p) => `<tr><td><a href="/partner-ads/payments/${h(p.id)}">${h(String(p.requested_at).slice(0, 10))}</a></td><td>${money(p.amount_micro)}</td><td>${tag(STATUS_TEXT[p.status] || p.status)}</td></tr>`).join("")}</tbody></table>` : `<p class="muted" style="margin:6px 0 0">No payouts yet. Your first one will show here.</p>`}`);
  const strip = tab === "summary" ? "" : nbaStrip(sectionAction("payments", { tab, blockers: block, available: o.balances.available, minMicro: o.minMicro, live: !!o.live }));
  const intro = (t, d) => `<h1>Payments</h1><p class="muted">${d}</p>${flash(flashMessage)}${payTabs(tab)}${strip}`;
  let inner;
  if (tab === "request") inner = `${intro("request", "Ask for your available balance to be paid out. You confirm the request with your two-factor code or password.")}${kpi}${requestCard}${canRequest ? "" : `<p class="muted">Not ready yet? The <a href="/partner-ads/payments">Summary</a> shows what is left to do.</p>`}`;
  else if (tab === "methods") inner = `${intro("methods", "Choose where you want to be paid. Details are stored encrypted, and a short waiting period protects you if someone else gets into your account.")}${twoFactor}${detailsHead}${saved}${addPart}`;
  else if (tab === "history") inner = `${intro("history", "Every payout you have asked for, with its status. Open one to see the reference and which earnings it covered.")}<h2>Your payouts</h2>${payoutsTable}${tableScript()}<p class="muted">Statuses: <strong>Requested</strong> (you can still cancel), <strong>Approved</strong>, <strong>Being paid</strong>, <strong>Paid</strong>. Rejected, failed or cancelled payouts go back to your available balance. <a href="/partner-ads/statements">Monthly statements</a></p>`;
  else inner = `${intro("summary", "Your balances, what is stopping a payout, and where to go next.")}${kpi}${readiness}${earnings}${twoFactor}${recentCard}${how}`;
  return wrap("Payments", `${KIT_CSS}${CHART_CSS}${inner}`);
}

export function renderPayout(p, { flashMessage }) {
  return wrap("Payout", `${payTabs("history")}<p><a href="/partner-ads/payments">&larr; Payments</a></p><h1>Payout of ${money(p.amount_micro)}</h1>${flash(flashMessage)}${nbaStrip(sectionAction("payout", { status: p.status, amount: p.amount_micro }))}
  <table><tbody><tr><th>Status</th><td>${tag(STATUS_TEXT[p.status] || p.status)}</td></tr><tr><th>Requested</th><td>${h(p.requested_at)} UTC</td></tr><tr><th>Pay to</th><td>${h(p.method_name)} ${h(p.payee_hint)}</td></tr><tr><th>Earnings covered</th><td>${h(p.item_count)}</td></tr>
  ${p.status === "paid" ? `<tr><th>Paid on</th><td>${h(p.paid_date)}</td></tr><tr><th>Reference</th><td><code>${h(p.txn_ref)}</code></td></tr>` : ""}
  ${p.closed_reason && ["rejected", "failed"].includes(p.status) ? `<tr><th>Why</th><td>${h(String(p.closed_reason).replace(/^(staff|system|partner):[^ ]*$/, ""))}</td></tr>` : ""}</tbody></table>
  ${["rejected", "failed", "cancelled"].includes(p.status) ? `<p class="muted">The money is back in your available balance.</p>` : ""}
  ${p.status === "requested" ? `<form method="post" action="/partner-ads/payments/${h(p.id)}/cancel"><button class="btn" type="submit">Cancel this request</button></form>` : ""}`);
}

export function renderSecurity({ enabled, pending, setup, flashMessage, required = false }) {
  const covers = `<ul class="checks"><li><span>Adding or removing payment details</span></li><li><span>Requesting a payout</span></li><li><span>Turning two-factor off</span></li></ul>`;
  const qr = setup ? qrSvg(setup.url, { size: 176, label: "QR code for your authenticator app" }) : null;
  return wrap("Security", `${KIT_CSS}<h1>Security</h1><p class="muted">Two-factor protects the money side of your account. Turn it on once, then keep your recovery codes somewhere safe. Payment details and payouts are locked behind it.</p>${flash(flashMessage)}${payTabs("security")}${nbaStrip(sectionAction("security", { enabled, pending, required }))}<p><a href="/partner-ads/payments">&larr; Payments</a></p>
  ${card(`<div class="pcard-head"><h2>Two-factor protection</h2>${enabled ? chip("On", "ok") : chip(required ? "Required for payouts" : "Off", "warn")}</div>
  <p class="muted" style="margin-top:6px">A code from an authenticator app is asked for before anything that could redirect your money:</p>${covers}
  ${enabled ? `<details class="inline"><summary>Turn off two-factor</summary><form method="post" action="/partner-ads/security/2fa/disable"><label for="pw">Password</label><input id="pw" name="password" type="password" autocomplete="current-password" required /><label for="code">Current code</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" required /><button class="btn" type="submit">Turn off</button></form></details>
    <p class="muted">Lost your phone? Contact us. We confirm who you are before we reset it.</p>`
  : setup ? `<h3>Finish setup</h3><ol><li>Open your authenticator app (Google Authenticator, Authy, 1Password and similar).</li><li>Scan the code, or type the key. Choose "time-based".</li><li>Enter the 6-digit code it shows.</li></ol>
    <div class="qr-setup">${qr ? `<div class="qr-img">${qr}</div>` : ""}<div><p style="margin:0 0 4px">Key to type if you cannot scan:</p><p style="margin:0"><code>${h(setup.secret)}</code></p><p class="muted">This key is shown only now. If you leave this page, start again to get a new one.</p></div></div>
    <form method="post" action="/partner-ads/security/2fa/confirm" class="pf" style="margin-top:12px"><fieldset class="confirm"><legend>Enter the code from the app</legend><div class="row"><div class="fld"><label for="code">6-digit code</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" required /></div></div></fieldset><div><button class="btn" type="submit">Turn on</button></div></form>
    <p class="muted">Or open on your phone: <code>${h(setup.url)}</code></p>`
  : `<p>${pending ? "Setup was started but not finished. Start again to get a new key." : "Protect your payment details with a code from an authenticator app."}</p><form method="post" action="/partner-ads/security/2fa/start"><button class="btn" type="submit">Set up two-factor</button></form>`}`)}`);
}

export function renderStatement(st, { month, prev, next, flashMessage }) {
  const line = (k, v) => `<tr><th>${h(k)}</th><td>${money(v)}</td></tr>`;
  return wrap("Statement", `<p><a href="/partner-ads/payments">&larr; Payments</a></p><h1>Statement ${h(month)}</h1><p class="muted">A monthly summary of what you earned and were paid, from your opening to your closing balance. Keep it for your own records, or download it as CSV or Excel.</p>${flash(flashMessage)}${payTabs("statements")}${nbaStrip(sectionAction("statements", { earned: st.earned, paid: st.paid, payouts: st.payouts.filter((x) => ["requested", "approved", "processing", "paid"].includes(x.status)).length }))}
  <p class="muted"><a href="/partner-ads/statements?month=${h(prev)}">&larr; ${h(prev)}</a> · <a href="/partner-ads/statements?month=${h(next)}">${h(next)} &rarr;</a> · <a href="/partner-ads/statements.csv?month=${h(month)}">Download CSV</a> · <a href="/partner-ads/statements.csv?month=${h(month)}&amp;format=xlsx">Download Excel</a> (all amounts USD, UTC months)</p>
  <table><tbody>${line("Opening balance owed to you", st.opening)}${line("Earned", st.earned)}${line("Reversals", st.reversals)}${line("Adjustments", st.adjustments)}${line("Paid out", -st.paid)}<tr><th>Closing balance owed to you</th><td><strong>${money(st.closing)}</strong></td></tr></tbody></table>
  <p class="muted">Balance owed is pending, available and requested-for-payment money together.</p>
  <h2>Payouts</h2>${st.payouts.length ? `<table><thead><tr><th>Requested</th><th>Amount</th><th>Status</th><th>Reference</th></tr></thead><tbody>${st.payouts.map((p) => `<tr><td>${h(String(p.requested_at).slice(0, 10))}</td><td>${money(p.amount_micro)}</td><td>${tag(STATUS_TEXT[p.status] || p.status)}</td><td>${h(p.txn_ref || "")}</td></tr>`).join("")}</tbody></table>` : `<p class="muted">No payouts this month. When you <a href="/partner-ads/payments?tab=request">request a payout</a>, it shows here with its status and reference.</p>`}`);
}
