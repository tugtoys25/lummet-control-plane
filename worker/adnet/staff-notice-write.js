// Partner Ads: writing a staff notice. Kept tiny (no email, no permissions) so the public lummet-ads Worker can use it without pulling in the control plane.
import * as repo from "../repositories/adnet-staff-notices.js";

/** token -> the permissions (any one of them, "read") that let a person see it, and where to act on it. */
export const TOKENS = {
  partners: { resources: ["adnet_partners"], label: "Partners", path: "/platform/ads/partners" },
  sites: { resources: ["adnet_sites"], label: "Sites", path: "/platform/ads/sites" },
  campaigns: { resources: ["adnet_campaigns"], label: "Campaigns", path: "/platform/ads/campaigns" },
  payouts: { resources: ["adnet_payouts"], label: "Payouts", path: "/platform/ads/payouts" },
  claims: { resources: ["adnet_review"], label: "Claims", path: "/platform/ads/claims" },
  review: { resources: ["adnet_review"], label: "Review", path: "/platform/ads/review" },
  referrals: { resources: ["adnet_referrals", "adnet_finance"], label: "Referrals", path: "/platform/ads/referrals" },
  health: { resources: ["adnet_sites"], label: "Health", path: "/platform/ads/health" }
};
export const on = (settings) => settings.staff_notify_inapp !== "off" || settings.staff_notify_email !== "off";
/** Writes a notice once. Never throws into the action that caused it. Returns true when it is new. */
export async function notify(db, settings, n) {
  try { return on(settings) && TOKENS[n.token] ? await repo.create(db, { id: n.id, kind: n.kind, resource: n.token, title: n.title, body: n.body, link: n.link || TOKENS[n.token].path }) : false; } catch (_) { return false; }
}

