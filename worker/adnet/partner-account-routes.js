// Partner-facing account routes (called by partner-routes.js once a partner is signed in).
//   GET  /partner-ads/account            the page
//   POST /partner-ads/account            { display_name, business_name, phone, contact_channel, contact_value, traffic_sources, channel_kind_N, channel_url_N, channel_size_N }
//   POST /partner-ads/account/password   { current, next, confirm }
import { hasChromeMarkers, CHROME_HEADER } from "../site-chrome.js";
import * as repo from "../repositories/adnet.js";
import * as svc from "./partner-service.js";
import { renderAccount, accountTab } from "../views/pages/adnet-partner-account.js";

const NO_STORE = { "cache-control": "no-store" };
const page = (html, status = 200) => new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", ...(hasChromeMarkers(html) ? { [CHROME_HEADER]: "1" } : {}), ...NO_STORE } });
const go = (message, type = "success", tab = "profile") => new Response(null, { status: 302, headers: { Location: `/partner-ads/account?${tab === "profile" ? "" : `tab=${tab}&`}flash=${encodeURIComponent(message)}&flash_type=${type}`, ...NO_STORE } });

export async function handlePartnerAccountRoute({ env, db, request, url, method, path, partner, requestId }) {
  if (path !== "/partner-ads/account" && path !== "/partner-ads/account/password") return null;
  const readForm = async () => { try { return await request.formData(); } catch (_) { return new FormData(); } };
  const str = (form, k, max) => { const v = form.get(k); return typeof v === "string" ? v.slice(0, max) : ""; };
  const channels = await repo.listChannels(db, partner.id);

  if (method === "GET" && path === "/partner-ads/account") {
    const f = url.searchParams.get("flash");
    return page(renderAccount({ partner, channels, tab: accountTab(url.searchParams.get("tab")), flashMessage: f ? { message: f.slice(0, 200), type: url.searchParams.get("flash_type") === "error" ? "error" : "success" } : null }));
  }
  if (method !== "POST") return null;
  const form = await readForm();
  const tab = accountTab(str(form, "tab", 20));

  if (path === "/partner-ads/account/password") {
    const res = await svc.changePassword(env, db, request, partner, { current: str(form, "current", 200), next: str(form, "next", 201), confirm: str(form, "confirm", 201) }, { requestId });
    if (res.ok) return go("Password changed. Your other devices were signed out.", "success", "security");
    if (res.error) return go("Too many attempts. Try again later.", "error", "security");
    return page(renderAccount({ partner, channels, tab: "security", pwErrors: res.errors }), res.status || 400);
  }

  const input = {
    display_name: str(form, "display_name", 200), business_name: str(form, "business_name", 300), phone: str(form, "phone", 40), contact_channel: str(form, "contact_channel", 20), contact_value: str(form, "contact_value", 200), traffic_sources: str(form, "traffic_sources", 600),
    channels: [0, 1, 2, 3, 4].map((i) => ({ kind: str(form, `channel_kind_${i}`, 20), url: str(form, `channel_url_${i}`, 400), audience_size: str(form, `channel_size_${i}`, 20) }))
  };
  const res = await svc.updateProfile(db, partner, input, { requestId });
  if (res.ok) return go(res.changed.length ? (tab === "channels" ? "Channels saved." : "Details saved.") : "Nothing changed.", "success", tab);
  if (res.error) return go("Too many changes. Try again later.", "error", tab);
  return page(renderAccount({ partner, channels, tab, values: input, errors: res.errors }), res.status || 400);
}
