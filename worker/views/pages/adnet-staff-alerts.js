// Partner Ads: the staff Alerts page. A list of what happened, newest first, limited to what this person's permissions cover (worker/adnet/staff-notices.js).
import { renderShell, escapeHtml as h } from "../layout.js";
import { TOKENS } from "../../adnet/staff-notice-write.js";

const flashBox = (f) => (f ? `<div class="flash ${f.type === "error" ? "flash-error" : "flash-success"}">${h(f.message)}</div>` : "");
const post = (action, inner, btn) => `<form method="post" action="${h(action)}" style="display:inline-flex;gap:6px;align-items:center">${inner}<button class="btn" type="submit">${h(btn)}</button></form>`;

export function renderAlerts(env, admin, { rows, unread, unreadOnly, page, pageSize, hasMore, flash }) {
  const list = rows.length
    ? `<div style="overflow-x:auto"><table><thead><tr><th>When (UTC)</th><th>Area</th><th>Alert</th><th></th></tr></thead><tbody>${rows.map((n) => `<tr${n.read ? "" : ' style="font-weight:600"'}><td>${h(n.created_at)}</td><td>${h(TOKENS[n.resource]?.label || n.resource)}</td><td>${n.link ? `<a href="${h(n.link)}">${h(n.title)}</a>` : h(n.title)}${n.body ? `<div style="font-weight:400;color:var(--text-dim);font-size:13px">${h(n.body)}</div>` : ""}</td><td>${n.read ? "" : post("/platform/ads/alerts/read", `<input type="hidden" name="id" value="${h(n.id)}" />`, "Mark read")}</td></tr>`).join("")}</tbody></table></div>`
    : `<p style="color:var(--text-dim)">${unreadOnly ? "Nothing unread." : "Nothing yet. New applications, sites and campaigns waiting, proof results, payout requests, claims and referral flags appear here."}</p>`;
  const pager = `${page > 1 ? `<a href="/platform/ads/alerts?page=${page - 1}${unreadOnly ? "&unread=1" : ""}">&larr; Newer</a> ` : ""}${hasMore ? `<a href="/platform/ads/alerts?page=${page + 1}${unreadOnly ? "&unread=1" : ""}">Older &rarr;</a>` : ""}`;
  return renderShell({ title: "Alerts · Partner Ads", activeKey: "ads-overview", admin, env, bodyHtml: `<p><a href="/platform/ads">&larr; Partner Ads</a></p><h1>Alerts ${unread ? `<span class="role-badge">${h(unread)} unread</span>` : ""}</h1>${flashBox(flash)}
    <p style="display:flex;gap:10px;flex-wrap:wrap;align-items:center"><a href="/platform/ads/alerts${unreadOnly ? "" : "?unread=1"}">${unreadOnly ? "Show all" : "Show unread only"}</a>${unread ? post("/platform/ads/alerts/read", '<input type="hidden" name="all" value="1" />', "Mark all read") : ""}</p>${list}<p>${pager}</p>
    <p style="color:var(--text-dim);font-size:13px;max-width:720px">You see only the alerts your permissions cover. Staff are also emailed once for each alert (setting staff_notify_email). The two switches are staff_notify_inapp and staff_notify_email on the Overview page.</p>` });
}
