// Partner Ads: the partner's traffic-claims page. A plain form and a list; everything from data goes through h().
import { wrap, tag } from "./adnet-partner-campaigns.js";
import { CHART_CSS } from "./adnet-partner-charts.js";
const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const CLAIM_KINDS = { automated_flagged: "Real visitors were flagged as automated", not_counted: "Real visits were not counted", other: "Something else about my traffic" };
export const CLAIM_STATUS = { open: "Waiting for staff", upheld: "Upheld", declined: "Answered" };
export const CLAIM_ERRORS = { kind_required: "Choose what the claim is about.", message_10_to_1500: "Describe what happened (10 to 1500 characters).", bad_dates: "Use valid dates: the start on or before the end, not in the future.", too_many_open: "You have too many open claims. Wait for answers first.", campaign_not_found: "Choose one of your campaigns." };

export function renderClaims({ claims, campaigns, values, notCounted, error, flashMessage }) {
  const flash = flashMessage ? `<div class="flash ${flashMessage.type === "success" ? "flash-success" : "flash-error"}">${h(flashMessage.message)}</div>` : "";
  const opts = Object.entries(CLAIM_KINDS).map(([k, t]) => `<option value="${k}"${values.kind === k ? " selected" : ""}>${h(t)}</option>`).join("");
  const camps = campaigns.map((c) => `<option value="${h(c.id)}"${values.campaign_id === c.id ? " selected" : ""}>${h(c.name)}</option>`).join("");
  const list = claims.length ? `<div style="overflow-x:auto"><table><thead><tr><th>Sent (UTC)</th><th>About</th><th>Dates</th><th>Status</th><th>Staff answer</th></tr></thead><tbody>${claims.map((c) => `<tr><td>${h(c.created_at)}</td><td>${h(CLAIM_KINDS[c.kind])}${c.campaign_name ? `<div class="muted">${h(c.campaign_name)}</div>` : ""}</td><td>${h(c.from_day)} to ${h(c.to_day)}</td><td>${tag(CLAIM_STATUS[c.status])}</td><td>${c.staff_note ? h(c.staff_note) : '<span class="muted">—</span>'}</td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">No claims yet.</div>`;
  return wrap("Claims", `${CHART_CSS}<h1>Traffic claims</h1>${flash}${error ? `<div class="flash flash-error">${h(CLAIM_ERRORS[error] || error)}</div>` : ""}
  <p class="muted" style="max-width:760px">If you believe genuine visitors were flagged as automated or were not counted, tell staff here. Staff look at the traffic and answer. A claim does not change anything by itself, and detection rules are not shared.</p>
  <p>In the dates below, <strong>${Number(notCounted)}</strong> visit${notCounted === 1 ? " was" : "s were"} not counted. <a href="/partner-ads/reports?range=custom&amp;from=${h(values.from)}&amp;to=${h(values.to)}">See the report</a>.</p>
  <form method="post" action="/partner-ads/claims" style="display:grid;gap:4px;max-width:560px">
    <label for="kind">What is it about?</label><select id="kind" name="kind" required style="width:100%">${opts}</select>
    <label for="campaign_id">Campaign</label><select id="campaign_id" name="campaign_id" style="width:100%"><option value="">All my campaigns</option>${camps}</select>
    <div style="display:flex;gap:10px;flex-wrap:wrap"><span><label for="from">From (UTC)</label><input type="date" id="from" name="from" required value="${h(values.from)}" /></span><span><label for="to">To (UTC)</label><input type="date" id="to" name="to" required value="${h(values.to)}" /></span></div>
    <label for="message">What happened?</label><textarea id="message" name="message" required minlength="10" maxlength="1500" rows="5" style="width:100%">${h(values.message)}</textarea>
    <button class="btn" type="submit">Send claim</button></form>
  <h2 style="margin-top:22px">Your claims</h2>${list}`);
}
