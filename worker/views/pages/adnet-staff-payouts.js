// Partner Ads phase 5: staff pages for payouts, payment methods, reconciliation and adjustments. Plain forms. Data goes through h().
import { renderShell, escapeHtml as h } from "../layout.js";
import { settingsPanel } from "./adnet-settings-panel.js";
import { formatMoney } from "../../adnet/money.js";
import { METHOD_KINDS, PAYOUT_STATUSES, TRANSITIONS, fieldSpecText, readFields } from "../../adnet/payouts.js";
import { RECOMMENDED, KIND_LABEL, templatesByKind } from "../../adnet/payout-templates.js";
import { KIT_CSS, chip, emptyState, dataTable, tableScript, fieldGroups } from "./adnet-ui-kit.js";

const dim = (t) => `<span style="color:var(--text-dim);font-size:12px">${h(t)}</span>`;
const flashBox = (f) => (f ? `<div class="flash ${f.type === "error" ? "flash-error" : "flash-success"}">${h(f.message)}</div>` : "");
const badge = (s) => `<span class="role-badge">${h(s)}</span>`;
const table = (heads, rows, empty) => rows.length ? `<div style="overflow-x:auto"><table><thead><tr>${heads.map((x) => `<th>${h(x)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : `<p style="color:var(--text-dim)">${h(empty)}</p>`;
const shell = (env, admin, title, body) => renderShell({ title, activeKey: "ads-payouts", admin, bodyHtml: body, env });
const post = (action, inner, btn) => `<form method="post" action="${h(action)}" style="display:inline-flex;gap:6px;flex-wrap:wrap;align-items:center">${inner}<button class="btn" type="submit">${h(btn)}</button></form>`;
const row = "display:flex;gap:8px;flex-wrap:wrap;margin-top:8px";
const m$ = (n) => h(formatMoney(n));
const sub = (active) => `<p style="display:flex;gap:14px;flex-wrap:wrap"><a href="/platform/ads/payouts"${active === "queue" ? ' style="font-weight:700"' : ""}>Payout queue</a><a href="/platform/ads/payouts/methods"${active === "methods" ? ' style="font-weight:700"' : ""}>Payment methods</a><a href="/platform/ads/finance">Finance</a></p>`;

export function renderQueue(env, admin, { list, total, page, pageSize, filters, counts, report, recon, settings, canAct, canFinance, flash }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const qs = (p) => new URLSearchParams({ ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)), page: String(p) }).toString();
  const awaiting = (counts.requested?.n || 0) + (counts.approved?.n || 0) + (counts.processing?.n || 0);
  return shell(env, admin, "Payouts · Partner Ads", `<h1>Payouts</h1>${flashBox(flash)}${sub("queue")}
    <p style="color:var(--text-dim);max-width:800px">A payout reserves a partner's oldest available earnings and moves that money from Available to In payout in the ledger. Staff approve, then a payer starts processing, pays outside the platform and records the transaction reference. A rejected or failed payout gives the money back. Payment details are shown only to payers and every view is logged.</p>
    <p><strong>${awaiting}</strong> open payouts: requested ${counts.requested?.n || 0} (${m$(counts.requested?.micro || 0)}) · approved ${counts.approved?.n || 0} (${m$(counts.approved?.micro || 0)}) · processing ${counts.processing?.n || 0} (${m$(counts.processing?.micro || 0)}) · paid ${counts.paid?.n || 0} (${m$(counts.paid?.micro || 0)})</p>
    <form method="get" action="/platform/ads/payouts" style="${row}"><select name="status"><option value="">Any status</option>${PAYOUT_STATUSES.map((s) => `<option value="${s}"${filters.status === s ? " selected" : ""}>${s}</option>`).join("")}</select><input name="q" value="${h(filters.q)}" placeholder="Partner, email, reference or id" size="26" /><input name="from" value="${h(filters.from)}" placeholder="From YYYY-MM-DD" size="14" /><input name="to" value="${h(filters.to)}" placeholder="To YYYY-MM-DD" size="14" /><button class="btn" type="submit">Filter</button><a href="/platform/ads/payouts/export?kind=payouts&${h(qs(1))}">Export CSV</a> <a href="/platform/ads/payouts/export?kind=payouts&${h(qs(1))}&amp;format=xlsx">Export Excel</a></form>
    ${table(["Requested (UTC)", "Partner", "Amount", "Earnings", "Method", "Status", ""], list.map((r) => [h(r.requested_at), `<a href="/platform/ads/partners/${h(r.partner_id)}">${h(r.display_name || r.partner_id)}</a>`, `<strong>${m$(r.amount_micro)}</strong>`, h(r.item_count), `${h(r.method_name)} ${dim(r.payee_hint)}`, badge(r.status), `<a href="/platform/ads/payouts/${h(r.id)}">Open</a>`]), "No payouts match.")}
    <p>${total} payouts · page ${page} of ${pages} ${page > 1 ? `<a href="?${h(qs(page - 1))}">Previous</a>` : ""} ${page < pages ? `<a href="?${h(qs(page + 1))}">Next</a>` : ""}</p>
    <h2>Report</h2><form method="get" action="/platform/ads/payouts" style="${row}"><input type="hidden" name="status" value="${h(filters.status)}" /><input name="rfrom" value="${h(report.from)}" size="12" /><input name="rto" value="${h(report.to)}" size="12" /><button class="btn" type="submit">Run report</button></form>
    ${table(["Status", "Payouts", "Amount"], report.data.byStatus.map((x) => [badge(x.status), x.n, m$(x.micro)]), "No payouts in that period.")}
    ${table(["Paid by method", "Payouts", "Amount"], report.data.paidByMethod.map((x) => [h(x.method), x.n, m$(x.micro)]), "Nothing paid in that period.")}
    <p>Owed to partners now: pending <strong>${m$(report.data.owed.pending)}</strong> · available <strong>${m$(report.data.owed.available)}</strong> · in payout <strong>${m$(report.data.owed.in_payout)}</strong> · paid ever ${m$(report.data.owed.paid)}</p>
    ${recon ? `<h2>Reconciliation</h2><p>${recon.ok ? `${badge("all agree")} The ledger agrees with earnings, payouts and items for ${recon.checkedPartners} partners.` : `${badge("MISMATCH")} ${recon.issues.length} problems. Do not pay until these are explained.`}</p>${recon.ok ? "" : table(["Partner / payout", "Check", "Ledger", "Expected"], recon.issues.map((i) => [h(i.partnerId || i.payoutId), h(i.what), i.ledger === undefined ? "" : m$(i.ledger), i.expected === undefined ? "" : m$(i.expected)]), "")}` : ""}
    ${canFinance ? `<h2>Adjust a balance</h2><p style="color:var(--text-dim);max-width:800px">A correction is a new ledger row, never an edit. A debit can take Available below zero (for example fraud found after payment); the partner then earns it back before the next payout.</p><form method="post" action="/platform/ads/payouts/adjust" style="${row}"><input name="partner_id" placeholder="Partner id" required size="34" /><select name="direction"><option value="debit">debit (take back)</option><option value="credit">credit (add)</option></select><input name="amount" placeholder="Dollars" required size="10" /><input name="reason" placeholder="Reason (5+ characters)" required size="30" maxlength="500" /><button class="btn" type="submit">Record adjustment</button></form><p><a href="/platform/ads/payouts/export?kind=ledger">Export whole ledger CSV</a> <a href="/platform/ads/payouts/export?kind=ledger&amp;format=xlsx">Export whole ledger Excel</a></p>` : ""}
    ${canAct ? `<h2>Reset a partner's two-factor</h2><form method="post" action="/platform/ads/payouts/2fa-reset" style="${row}"><input name="partner_id" placeholder="Partner id" required size="34" /><input name="reason" placeholder="Why (verified identity how?)" required size="30" maxlength="500" /><button class="btn" type="submit">Reset</button></form>` : ""}
    <h2>Settings</h2>${settingsPanel("payouts", settings, canAct)}`);
}

export function renderPayout(env, admin, { p, items, itemSummary, audit, canApprove, canPay, canReveal, revealed, dual, flash }) {
  const act = (name, label, extra = "") => post(`/platform/ads/payouts/${h(p.id)}/${name}`, extra, label);
  const reason = `<input name="reason" placeholder="Reason (5+ characters)" required size="28" maxlength="500" />`;
  const can = (name) => (TRANSITIONS[name].perm === "adnet_payments" ? canPay : canApprove) && TRANSITIONS[name].from.includes(p.status);
  const sameStaff = dual && p.approved_by === String(admin.id);
  return shell(env, admin, "Payout · Partner Ads", `<p><a href="/platform/ads/payouts">&larr; Payouts</a></p><h1>Payout ${m$(p.amount_micro)} ${badge(p.status)}</h1>${flashBox(flash)}
    ${table(["Field", "Value"], [["Partner", `<a href="/platform/ads/partners/${h(p.partner_id)}">${h(p.display_name || p.partner_id)}</a> ${dim(p.email)} ${badge(p.partner_status || "?")}`], ["Method", `${h(p.method_name)} ${dim(p.payee_hint)}`], ["Requested", h(p.requested_at)], ["Earnings covered", `${h(itemSummary.count)} totalling ${m$(itemSummary.micro)}`], ["Approved", p.approved_by ? `${h(p.approved_at)} by staff ${h(p.approved_by)}` : "—"], ["Processing", p.processing_by ? `${h(p.processing_at)} by staff ${h(p.processing_by)}` : "—"], ["Paid", p.status === "paid" ? `${h(p.paid_date)} by staff ${h(p.paid_by)} · reference <code>${h(p.txn_ref)}</code>` : "—"], ["Closed", p.closed_at ? `${h(p.closed_at)} · ${h(p.closed_reason || "")}` : "—"], ["Large payout rule", dual ? "Must be paid by someone other than the approver." : "Not required at this size."]], "")}
    ${canReveal ? (revealed ? `<h2>Payment details</h2>${table(["Field", "Value"], revealed.fields.map((f) => [h(f.label), `<code>${h(f.value)}</code>`]), "")}${revealed.method?.instructions ? `<p>${dim(revealed.method.instructions)}</p>` : ""}` : `<p><a href="/platform/ads/payouts/${h(p.id)}/details">Show payment details</a> ${dim("(this view is logged)")}</p>`) : dim("Payment details are visible only to staff with payment permission.")}
    <h2>Actions</h2>
    <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-start">
    ${can("approve") ? act("approve", "Approve") : ""}
    ${can("reject") ? act("reject", "Reject", reason) : ""}
    ${can("processing") ? act("processing", "Start processing") : ""}
    ${can("paid") ? (sameStaff ? dim("You approved this payout, so someone else must mark it paid.") : act("paid", "Mark paid", `<input name="txn_ref" placeholder="Transaction reference" required size="22" /><input name="paid_date" placeholder="Paid date YYYY-MM-DD (default today)" size="22" />`)) : ""}
    ${can("fail") ? act("fail", "Mark failed", reason) : ""}
    </div>
    <h2>Earnings covered</h2>${table(["Visit", "Amount", "Campaign", "Released"], items.map((i) => [`<code>${h(String(i.visit_id).slice(0, 8))}…</code>`, m$(i.amount_micro), i.campaign_id ? `<code>${h(String(i.campaign_id).slice(0, 8))}…</code>` : "", h(i.released_at || "")]), "None.")}
    ${itemSummary.count > items.length ? dim(`Showing the first ${items.length} of ${itemSummary.count}.`) : ""}
    <h2>History</h2>${table(["When", "Who", "What", "From → to", "Reason"], audit.map((a) => [h(a.at), h(`${a.actor_type} ${a.actor_id || ""}`), h(a.action), h(`${a.old_value || ""} → ${a.new_value || ""}`), h(a.reason || "")]), "Nothing yet.")}`);
}

// A method is installed (offered to everyone), uninstalled (not offered to new partners; the ones who use it keep it) or retired (stopped completely).
const stateOf = (m) => (m.status === "retired" ? "retired" : m.accepting_new === 0 ? "uninstalled" : "installed");
const stateChip = (m) => {
  const st = stateOf(m), users = Number(m.users || 0);
  if (st === "installed") return `${chip("Installed", "ok")}${users ? ` ${dim(`${users} partner${users === 1 ? "" : "s"} use it`)}` : ""}`;
  if (st === "uninstalled") return `${chip("Uninstalled", "")} ${dim(users ? `${users} partner${users === 1 ? "" : "s"} still use${users === 1 ? "s" : ""} it` : "nobody uses it")}`;
  return `${chip("Retired", "")} ${dim("stopped for everyone")}`;
};
const methodActions = (m, { stop = true } = {}) => {
  const to = (verb) => `/platform/ads/payouts/methods/${h(m.id)}/${verb}`, st = stateOf(m);
  const hardStop = stop ? ` ${post(to("retire"), "", "Stop completely")}` : "";
  if (st === "installed") return `${post(to("uninstall"), "", "Uninstall")}${hardStop}`;
  if (st === "uninstalled") return `${post(to("install"), "", "Install again")}${hardStop}`;
  return `${post(to("install"), "", "Install again")}`;
};

export function renderMethods(env, admin, { methods, canEdit, flash, template = null }) {
  const kindOpts = (sel) => METHOD_KINDS.map((k) => `<option value="${k}"${k === sel ? " selected" : ""}>${KIND_LABEL[k] || k.replace("_", " ")}</option>`).join("");
  const byCode = new Map(methods.map((m) => [m.code, m]));
  const templateControls = (t) => {
    const m = byCode.get(t.code);
    if (!m) return `<span class="mgo"><a href="/platform/ads/payouts/methods?template=${h(t.id)}#add-method">Customise</a> ${post("/platform/ads/payouts/methods/from-template", `<input type="hidden" name="template" value="${h(t.id)}" />`, "Install")}</span>`;
    return `<span class="mgo">${stateChip(m)} ${methodActions(m, { stop: false })}</span>`;
  };
  const preview = (m) => { const fields = readFields(m.fields); return `<details class="inline"><summary>Preview the partner form</summary><div class="pf" style="margin-top:8px">${fieldGroups(fields, { disabled: true, message: (c) => c })}</div></details>`; };
  const list = methods.length ? dataTable({
    heads: [{ label: "Method", sort: "text" }, { label: "Kind", sort: "text" }, { label: "Fields" }, { label: "Minimum", sort: "num", num: true }, { label: "Status", sort: "text" }, { label: "" }],
    rows: methods.map((m) => [{ html: `<strong>${h(m.name)}</strong> ${dim(m.code)}`, v: m.name }, KIND_LABEL[m.kind] || h(m.kind), `${readFields(m.fields).map((f) => h(f.label)).join(", ")}${preview(m)}`, { html: m.min_micro == null ? "default" : m$(m.min_micro), v: m.min_micro ?? -1 }, { html: stateChip(m), v: stateOf(m) },
      canEdit ? `${methodActions(m)}<details class="inline"><summary>Edit text and minimum</summary><form method="post" action="/platform/ads/payouts/methods/${h(m.id)}/update" style="display:grid;gap:6px;max-width:420px"><input name="name" value="${h(m.name)}" required maxlength="80" /><input name="min" value="${m.min_micro == null ? "" : h(formatMoney(m.min_micro).replace(/[$,]/g, ""))}" placeholder="Minimum dollars (empty = default)" /><input name="fee_note" value="${h(m.fee_note || "")}" placeholder="Fee note shown to partners" maxlength="200" /><textarea name="instructions" rows="3" maxlength="600" placeholder="Instructions shown to partners">${h(m.instructions || "")}</textarea><input name="sort" value="${h(m.sort)}" size="4" /><button class="btn" type="submit">Save</button></form></details>` : ""]),
    empty: "", filterLabel: "Filter methods"
  }) : emptyState({ title: "No payment methods yet", body: "Partners cannot add payment details until one exists. Install the recommended set below, or pick from the templates." });
  const gallery = templatesByKind().map((g) => `<div class="kindhead">${h(g.label)}</div><div class="mcards">${g.items.map((t) => `<div class="mcard"><strong>${h(t.name)}</strong><small>${h(t.region)} · ${t.fields.length} fields</small><small>${h(t.summary)}</small>${canEdit ? templateControls(t) : ""}</div>`).join("")}</div>`).join("");
  const sample = template ? { code: template.code, name: template.name, kind: template.kind, fields: fieldSpecText(template.fields), instructions: template.instructions, fee: template.fee_note } : { code: "", name: "", kind: "bank", fields: fieldSpecText([{ key: "account_name", label: "Account holder", required: true, max: 80, type: "text", help: "As on the account" }, { key: "iban", label: "IBAN", required: true, max: 34, type: "iban" }]), instructions: "", fee: "" };
  return shell(env, admin, "Payment methods · Partner Ads", `${KIT_CSS}<div class="pa"><h1>Payment methods</h1>${flashBox(flash)}${sub("methods")}
    <p style="color:var(--text-dim);max-width:800px">Methods are what partners can be paid by. Each one is a ready-made form: partners see grouped, checked fields (for example an IBAN is verified, a crypto address is matched to its network). Install or uninstall a method at any time: uninstalling stops offering it to partners who do not use it yet, while partners who already use it keep it and can still be paid by it. \"Stop completely\" also blocks the partners who use it. The field list is fixed once created: to change it, uninstall the method and add a new one. Open decision 3: choose providers and countries with counsel before switching payouts on.</p>
    ${canEdit ? `<div class="pcard"><div class="pcard-head"><div><h3>Start here</h3><span class="muted">Adds ${RECOMMENDED.length} widely used methods: international wire, SEPA, US ACH, mobile money (Africa), PayPal, Wise and USDT. Anything already installed is skipped.</span></div>${post("/platform/ads/payouts/methods/from-template", `<input type="hidden" name="template" value="recommended" />`, "Install the recommended set")}</div></div>` : ""}
    <h2>Installed methods</h2>${list}
    <h2>Templates</h2><p class="muted" style="margin-top:0">Install as is with one click, or customise the name, minimum and wording first. Partners always see the same checked form.</p>${gallery}
    ${canEdit ? `<h2 id="add-method">${template ? `Customise: ${h(template.name)}` : "Add a method by hand"}</h2><div class="pcard"><form method="post" action="${template ? "/platform/ads/payouts/methods/from-template" : "/platform/ads/payouts/methods"}" style="display:grid;gap:8px;max-width:620px">${template ? `<input type="hidden" name="template" value="${h(template.id)}" />` : ""}<input name="code" placeholder="Short code, e.g. bank_eur" required maxlength="30" value="${h(sample.code)}" /><input name="name" placeholder="Name shown to partners" required maxlength="80" value="${h(sample.name)}" />
      ${template ? `<p class="muted" style="margin:0">Kind: ${h(KIND_LABEL[template.kind])} · the fields come from the template: ${template.fields.map((f) => h(f.label)).join(", ")}.</p>` : `<select name="kind">${kindOpts(sample.kind)}</select>
      <textarea name="fields" rows="6" required placeholder="One field per line: key | Label | required (yes/no) | max length | type | help | choices">${h(sample.fields)}</textarea>
      <p class="muted" style="margin:0">Types: text, textarea, email, phone, select, country, currency, iban, swift, aba, sort_code, ifsc, account_number, crypto_address:network_key. For select, list choices as value=Label; value=Label. The first four columns alone still work.</p>`}
      <input name="min" placeholder="Minimum dollars (optional)" /><input name="fee_note" placeholder="Fee note (optional)" maxlength="200" value="${h(sample.fee)}" /><textarea name="instructions" rows="3" maxlength="600" placeholder="Instructions shown to partners (optional)">${h(sample.instructions)}</textarea><span><button class="btn" type="submit">${template ? "Add this method" : "Add method"}</button></span></form></div>` : ""}</div>${tableScript()}`);
}
