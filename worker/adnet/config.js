// Partner Ads (Phase 1). Settings live in ADS_DB (adnet_settings), not in Worker variables, so staff change them without a deploy.
// The module ships OFF: nothing is reachable by partners until staff switch module_enabled on.
import { parseTiers } from "./referral-tiers.js";
const flag = (def, help, group = "verification") => ({ type: "flag", default: def, help, group });
const int = (min, max, def, help, group = "verification") => ({ type: "int", min, max, default: String(def), help, group });
// What partners read above the per-country rates; staff can change it (Finance page) without a deploy.
export const DEFAULT_RATES_NOTE = "Tiers and rates are set and updated by our team. You cannot change them. A change applies to visits counted from then on, and a visit keeps the rate it was counted at. If you accepted a custom agreement, its tiers and rates apply to you.";
export const DEFAULT_CUSTOM_RATE_LABEL = "Custom rate";
export const DEFAULT_REFERRAL_NOTE = "Refer another partner with your link. When they are approved and start earning, you earn a commission on what they earn, paid by us on top of their earnings. It is never taken from them. Commission applies to partners you refer directly, and never to your own earnings.";
export const ADNET_SETTINGS = {
  module_enabled: { type: "flag", default: "off", group: "module", help: "Partner portal and partner sign-in answer only while this is on." },
  registration_open: { type: "flag", default: "off", group: "module", help: "New partners can apply. Existing partners can still sign in when this is off." },
  turnstile_register: { type: "flag", default: "on", group: "module", help: "Security check (Turnstile) on partner sign-up. Needs the platform's Turnstile site and secret keys; without both it stays off." },
  turnstile_login: { type: "flag", default: "on", group: "module", help: "Security check (Turnstile) on partner sign-in. Needs the platform's Turnstile site and secret keys; without both it stays off." },
  turnstile_reset: { type: "flag", default: "on", group: "module", help: "Security check (Turnstile) on the partner forgot-password and reset-password forms. Needs the platform's Turnstile site and secret keys; without both it stays off." },
  session_days: { type: "int", min: 1, max: 90, default: "14", group: "module", help: "How long a partner stays signed in." },
  ads_base_url: { type: "url", default: "", group: "module", help: "Public https address of the lummet-ads Worker, shown to staff when they set up a site integration (no trailing slash). Empty = not set." },
  // ---- Phase 6: notices by email
  notify_email_enabled: { type: "flag", default: "off", group: "module", help: "Email partners their notices (they can opt out). Off: notices stay in the portal only." },
  integration_stale_hours: { type: "int", min: 1, max: 720, default: "24", group: "module", help: "A site integration that has not reported for this many hours is shown as disconnected, and staff are emailed." },
  site_proof_policy: { type: "choice", allowed: ["advisory", "required", "required_or_snippet"], default: "advisory", group: "module", help: "Proof that a partner site we do not host is really controlled by its owner. advisory: the proof is shown and nothing is blocked. required: such a site cannot be approved until a DNS record, a file or a meta tag check has passed (staff can still approve with a written reason, which is audited). required_or_snippet: the live snippet reporting back from the site also counts." },
  site_proof_recheck_action: { type: "choice", allowed: ["alert", "disable"], default: "alert", group: "module", help: "What happens when a site we do not host stops proving ownership (the DNS record, file or meta tag is gone for three daily checks in a row). alert: staff are told and the site keeps working. disable: the site is also switched off, so no new visit counts, and staff can turn it on again after it proves ownership again." },
  outside_site_tracking: { type: "choice", allowed: ["off", "review", "trusted"], default: "review", group: "module", help: "Visits to a site we do not host can only be reported by the live snippet in the visitor's browser, which is easier to fake than a signed report from a server. off: such visits are never counted. review: they are counted only after staff approve them in the review queue (recommended). trusted: they are counted like any other visit." },
  site_auto_approve: flag("off", "A site we do not host is approved automatically the moment its owner proves control (a check that counts under site_proof_policy passes). Off: staff approve every site by hand, as before. A site that was disabled is never approved this way.", "module"),
  site_proof_reminders: flag("on", "Remind a partner (in their notices, and by email when notify_email_enabled is on) once a week when a site they added in My sites still has no passing ownership proof, starting three days after they added it and stopping after two months.", "module"),
  site_landings_weekly: flag("on", "Every Monday, tell the owner of an approved partner-added site (in their notices, and by email when notify_email_enabled is on) how many landings the snippet reported and how many promoter clicks arrived in the last 7 days. Sent only when there was something to report.", "module"),
  site_fee_percent: { type: "int", min: 0, max: 100, default: "0", group: "module", help: "Monthly fee for the owner of a partner-added site, as a percentage of what promoters earned on that site in the month (the owner's own earnings and reversed earnings do not count). 0 = nobody is ever charged, exactly as before. Staff prepare a finished month (Partner Ads > Sites > Promotion cost > Site fees) and then take each fee from the owner's available balance, one by one: a fee is only taken when the balance covers it, never below zero, and staff can waive it with a written reason." },
  partner_sites_enabled: flag("off", "Let an approved partner add a website that Lummet does not host, prove they control it and ask for it to be promoted (Partner Ads portal > My sites). Off: only staff add sites, as before.", "module"),
  partner_site_limit: { type: "int", min: 1, max: 50, default: "5", group: "module", help: "How many sites one partner may add (while partner_sites_enabled is on)." },
  staff_notify_inapp: flag("on", "Show staff an alerts feed (Partner Ads > Alerts) with new applications, sites and campaigns waiting, proof results, payout requests, claims and referral flags. Each person sees only what their permissions allow.", "module"),
  staff_notify_email: flag("off", "Also email each alert, once, to every staff member who has the permission for it (and to the addresses in notify_staff_emails). Off by default so existing alert emails are not doubled; turn it on when you want the Alerts feed emailed. Needs email to be set up for the control plane.", "module"),
  notify_staff_emails: { type: "list", items: "email", default: "", group: "module", help: "Staff addresses told once a day when visits are waiting for review (comma-separated)." },
  alert_slack_webhook_url: { type: "webhook", default: "", group: "module", help: "Slack incoming-webhook address. Staff alerts (integration problems, suspicious traffic, applications and claims waiting) are posted here. Empty = not used. Treat it as a secret." },
  alert_webhook_url: { type: "webhook", default: "", group: "module", help: "Any https address that should receive staff alerts as a JSON POST (set the Worker secret ADS_ALERT_WEBHOOK_SECRET to also get an x-lummet-signature header). Empty = not used. Treat it as a secret." },
  // ---- Phase 3: verification rules (step 3 hard rejects, step 4 engagement, step 5 risk). All editable on Partner Ads > Rules.
  verify_reject_replay: flag("on", "Reject a visit whose token reported a page load more than once."),
  verify_reject_tor: flag("on", "Reject visits from Tor exit nodes (Cloudflare country code T1)."),
  verify_reject_prefetch: flag("on", "Reject visits the browser only prefetched."),
  verify_reject_automation: flag("on", "Reject visits whose browser identifies as automation (headless browsers, scripts, crawlers)."),
  verify_reject_datacenter: flag("on", "Reject visits from cloud and hosting networks (a built-in list of well-known providers plus any network staff list as datacenter). Real visitors rarely browse from these."),
  verify_reject_vpn_proxy: flag("on", "Reject visits from networks staff list as VPN or proxy. Lummet has no built-in VPN or proxy list; reliable detection needs an outside IP-data source."),
  ipintel_provider: { type: "choice", allowed: ["none", "ipqualityscore"], default: "none", group: "verification", help: "Outside IP-data provider that finds active VPNs, Tor and proxies. none = off. Needs the IPINTEL_API_KEY secret on the lummet-ads Worker, and sites forward the visitor address for one lookup (never stored)." },
  ipintel_cache_hours: { type: "int", min: 1, max: 168, default: "24", group: "verification", help: "How long a lookup result is reused for the same (hashed) address." },
  ipintel_daily_cap: { type: "int", min: 100, max: 1000000, default: "20000", group: "verification", help: "Most provider lookups per UTC day. Above it, clicks are judged without the lookup." },
  verify_bot_score_min: int(0, 99, 0, "Reject visits with a Cloudflare bot score below this number. 0 = off. Needs Cloudflare Bot Management; without a score the rule does nothing."),
  verify_reject_unknown_country: flag("on", "Reject visits whose country could not be determined."),
  verify_allowed_devices: { type: "list", allowed: ["desktop", "mobile", "tablet"], default: "desktop,mobile,tablet", group: "verification", help: "Device classes that may qualify (comma-separated: desktop, mobile, tablet)." },
  verify_blocked_referrers: { type: "list", default: "", group: "verification", help: "Referring hostnames whose visits are rejected (comma-separated, for example traffic exchanges)." },
  retention_days: { type: "int", min: 35, max: 3650, default: "180", group: "module", help: "After this many days the network and browser hashes of a visit are erased (country, device, counts and money stay). Must stay above the longest repeat window (30 days) plus a margin, so the minimum is 35." },
  verify_repeat_window_hours: int(0, 720, 24, "A second visit from the same network to the same campaign within this many hours is rejected. 0 = off. The network hash changes at midnight UTC; each visit also carries the previous day's hash, so repeats are caught across one midnight (about 24 to 48 hours), not longer."),
  verify_repeat_match: { type: "choice", allowed: ["network_and_browser", "network_only"], default: "network_and_browser", group: "verification", help: "What counts as the same visitor for the rule above. network_and_browser: same network AND same browser string (many real people share one mobile-carrier address). network_only: the network alone (stricter, may reject honest visitors)." },
  verify_min_seconds: int(0, 600, 10, "Seconds the page must be visible. 0 = off."),
  verify_min_scroll_pct: int(0, 100, 0, "Percent of the page the visitor must scroll. 0 = off."),
  verify_min_pages: int(1, 20, 1, "Pages the visitor must view in the same tab (the landing page counts as one)."),
  verify_require_interaction: flag("off", "The visitor must click, tap or press a key at least once."),
  verify_finalize_minutes: int(5, 1440, 30, "Minutes after the page loaded before a visit that has not met the engagement rules is rejected."),
  risk_spike_per_hour: int(0, 100000, 200, "Send visits to review when one partner gets more than this many clicks in an hour. 0 = off."),
  risk_network_visits: int(0, 10000, 20, "Send visits to review when at least this many of a partner's visits in 24 hours come from one network. 0 = off."),
  risk_network_share_pct: int(1, 100, 60, "...and that network is at least this percent of the partner's visits in 24 hours."),
  risk_identical_visits: int(0, 10000, 10, "Send visits to review when at least this many of a partner's visits in 24 hours behaved identically (same time, scroll, clicks, pages). 0 = off."),
  // ---- Phase 4: money
  hold_hours: int(0, 720, 72, "Hours a qualified visit's earning is held as pending before it becomes available. 0 = available at once. Open decision 2: proposed default.", "money"),
  partner_rates_show: { type: "flag", default: "on", group: "money", help: "Show partners their per-country rates (Earnings page and a campaign's Results tab). Off hides the whole rate list from partners. It changes only what they see: rates and earnings are unchanged." },
  partner_rates_show_note: { type: "flag", default: "on", group: "money", help: "Show the note below above the rate list. Off hides it and keeps your text for later." },
  partner_rates_show_custom: { type: "flag", default: "on", group: "money", help: "Show the countries that have a rate of their own and no tier. Which tiers partners see is chosen per tier on the Rates page." },
  partner_rates_note: { type: "text", max: 500, default: DEFAULT_RATES_NOTE, group: "money", help: "The note partners see above their per-country rates (Earnings page and a campaign's Results tab). Plain text, one paragraph. Empty hides it. It describes a commitment to partners, so keep it consistent with the partner terms." },
  partner_rates_custom_label: { type: "text", max: 60, required: true, default: DEFAULT_CUSTOM_RATE_LABEL, group: "money", help: "The heading partners see for countries that have a rate of their own and no tier." },
  attribution_model: { type: "choice", allowed: ["first", "last"], default: "first", group: "money", help: "When one network clicks links of two partners on the same site inside the window: first = the first partner is paid, last = the latest one is (the earlier one is reversed while still pending)." },
  attribution_window_hours: int(0, 720, 24, "The window for the rule above. 0 = off (every qualified visit can earn). The network hash changes at midnight UTC; each visit also carries the previous day's hash, so it works across one midnight.", "money"),
  require_agreement: flag("off", "Partners must have accepted the current standard agreement before their clicks count. Turn on only after a standard agreement is published (open decision 5).", "money"),
  require_campaign_budget: flag("on", "A campaign cannot be approved or resumed without an active budget.", "money"),
  risk_poor_history_pct: int(0, 100, 80, "Send visits to review when at least this percent of a partner's last 100 decided visits were rejected (with at least 20 decided). 0 = off."),
  // ---- Referrals: partners refer partners (two levels only). Ships OFF. Editable on Partner Ads > Referrals.
  referral_enabled: flag("off", "Partners get a referral link and earn a commission on the earnings of partners they refer. Off: no new referrals are linked and no new commission accrues; existing records are kept.", "referrals"),
  referral_rate_bps: int(0, 5000, 500, "Commission on the referred partner's earnings, in basis points: 100 = 1%, 500 = 5%, 1000 = 10%. Published two-tier (sub-affiliate) programs commonly pay a 5-10% override, sometimes up to 15%. It is paid by you on top of the referred partner's earnings, never taken from them. A referrer can have their own rate (Referrals page).", "referrals"),
  referral_duration_days: int(0, 3650, 365, "How long after a partner joined their referrer keeps earning commission, in days. 0 = for as long as the referred partner earns.", "referrals"),
  referral_cap_per_referred_micro: { type: "money", min: 0, default: "0", group: "referrals", help: "Most commission one referred partner can ever generate for their referrer, in dollars. 0 = no cap." },
  referral_show_rate: flag("on", "Show referrers the rate, duration and cap. Off hides them from partners; commission is unchanged.", "referrals"),
  referral_show_note: flag("on", "Show the note below to referrers. Off hides it and keeps your text for later.", "referrals"),
  referral_note: { type: "text", max: 500, default: DEFAULT_REFERRAL_NOTE, group: "referrals", help: "What referrers read about the program. Plain text, one paragraph. Empty hides it. It describes a commitment to partners, so keep it consistent with the partner terms." },
  // ---- Referrals, phase 24: minimum earnings, volume tiers, monthly budget, notices, link-visit counts, terms guard
  referral_min_referred_micro: { type: "money", min: 0, default: "0", group: "referrals", help: "A referred partner must have this much released earnings in total before their referrer earns any commission on them (then their earlier earnings count too). Filters sign-ups that never earn real money. 0 = no minimum." },
  referral_tiers: { type: "text", max: 200, default: "", group: "referrals", check: "tiers", help: "Volume tiers: the more active partners a referrer has, the higher their rate. Type pairs of partners:percent, for example 5:7, 20:10 = from 5 active referred partners 7%, from 20 partners 10%. Counts must go up and rates must go up, at most 6 tiers, each rate 0 to 50. Empty = no tiers (everyone gets the program rate). On the Referrers tab you can give one referrer their own tiers instead (they replace these for that referrer) or a flat rate (beats any tiers). A tier applies to commissions decided from the moment it is reached; earlier commissions keep their rate." },
  referral_monthly_budget_micro: { type: "money", min: 0, default: "0", group: "referrals", help: "Most referral commission paid in one UTC month, in dollars. When it is reached, further commissions wait (they are not lost) and are paid next month, oldest first. 0 = no limit." },
  referral_notify: flag("on", "Tell referrers when a partner they referred is approved, and once a day when commission was paid to them. In-app always; by email when notify_email_enabled is on and they have not opted out.", "referrals"),
  referral_track_clicks: flag("on", "Count how many different browsers open each referral link per day (a number only; no address or browser details are stored). Referrers and staff see visits next to sign-ups.", "referrals"),
  referral_terms_ack: flag("off", "Switching the program on needs published standard partner terms that mention referral commissions. If your referral terms are agreed some other way (a custom agreement, for example), confirm it here instead.", "referrals"),
  // ---- Phase 5: payouts (Partner Ads > Payouts). Ships OFF. Dollars are typed; the stored value is whole micro-dollars.
  payouts_go_live_ack: { type: "flag", default: "off", group: "payouts", help: "I confirm open decisions 1 to 5 in docs/PLACEHOLDERS.md are answered (who funds visits, thresholds, payout providers, countries and legal review, terms and privacy). Payouts cannot be switched on without this." },
  payouts_enabled: { type: "flag", default: "off", group: "payouts", help: "Partners can add payment details and request payouts. Needs the confirmation above." },
  payout_min_micro: { type: "money", min: 0, default: "5000000", group: "payouts", help: "Smallest payout a partner can request, in dollars (a payout method can set its own higher minimum). Open decision 3: proposed $5." },
  payout_dual_control_micro: { type: "money", min: 0, default: "100000000", group: "payouts", help: "A payout of at least this many dollars must be marked paid by a different staff member than the one who approved it. 0 = every payout. Proposed $100; set your own amount." },
  payout_details_delay_hours: int(0, 720, 72, "After a partner adds payment details they cannot be used for a payout for this many hours (protects against a hijacked account redirecting money). 0 = no wait.", "payouts"),
  payout_require_mfa: flag("on", "Partners need two-factor sign-in (an authenticator app) to add or remove payment details and to request a payout. When off, they confirm with their password instead.", "payouts"),
  payout_max_items: int(100, 20000, 5000, "Most earnings one payout covers (oldest first). A partner with more simply requests again after the first is paid.", "payouts")
};

export const PARTNER_STATUSES = ["pending", "approved", "rejected", "suspended", "disabled"];
// from -> allowed decisions. "disabled" is permanent: no way out.
export const DECISIONS = {
  approve: { from: ["pending"], to: "approved" },
  reject: { from: ["pending"], to: "rejected", reasonRequired: true },
  suspend: { from: ["approved"], to: "suspended", reasonRequired: true },
  reactivate: { from: ["suspended"], to: "approved" },
  disable: { from: ["pending", "approved", "suspended", "rejected"], to: "disabled", reasonRequired: true }
};
export const REASON_MAX = 500;

export const adsDb = (env) => (env && env.ADS_DB && typeof env.ADS_DB.prepare === "function" ? env.ADS_DB : null);

/** A public https address for an alert webhook: no credentials, no port tricks, no address literals, no local names. Or null. */
export function normalizeWebhookUrl(raw) {
  let u; try { u = new URL(String(raw ?? "").trim()); } catch (_) { return null; }
  const host = u.hostname.toLowerCase();
  if (u.protocol !== "https:" || u.username || u.password || u.hash || (u.port && u.port !== "443") || String(raw).length > 400) return null;
  if (!host.includes(".") || /^[\d.]+$/.test(host) || host.includes(":") || host.startsWith("[") || /(^|\.)(localhost|local|internal|lan|home|corp|test|invalid|example)$/.test(host)) return null;
  return u.toString();
}

export function normalizeSettingValue(key, raw0) {
  const raw = raw0;
  const def = ADNET_SETTINGS[key];
  if (!def) return { ok: false, error: "unknown_setting" };
  const v = String(raw ?? "").trim().toLowerCase();
  if (def.type === "url") {
    const raw = String(raw0 ?? "").trim();
    if (raw === "") return { ok: true, value: "" };
    try { const u = new URL(raw); return u.protocol === "https:" && !u.username && !u.password && !u.search && !u.hash && (u.pathname === "/" || u.pathname === "") ? { ok: true, value: u.origin } : { ok: false, error: "must_be_an_https_address_without_a_path" }; } catch (_) { return { ok: false, error: "must_be_an_https_address_without_a_path" }; }
  }
  if (def.type === "webhook") {
    const text = String(raw0 ?? "").trim();
    if (text === "") return { ok: true, value: "" };
    const w = normalizeWebhookUrl(text);
    return w ? { ok: true, value: w } : { ok: false, error: "must_be_a_public_https_address" };
  }
  if (def.type === "text") {
    // One plain line of text: control characters and line breaks become single spaces; it is escaped wherever it is shown.
    const text = String(raw0 ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
    if (def.required && text === "") return { ok: false, error: "cannot_be_empty" };
    if (text.length > def.max) return { ok: false, error: `at_most_${def.max}_characters` };
    if (def.check === "tiers") { const t = parseTiers(String(raw0 ?? "")); return t.ok ? { ok: true, value: t.value } : { ok: false, error: t.error }; }
    return { ok: true, value: text };
  }
  if (def.type === "list") {
    const items = String(raw ?? "").toLowerCase().split(",").map((x) => x.trim()).filter(Boolean);
    if (items.length > 50) return { ok: false, error: "at_most_50_items" };
    const ok = def.items === "email" ? items.every((x) => /^[^\s@,]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(x)) : def.allowed ? items.every((x) => def.allowed.includes(x)) : items.every((x) => /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/.test(x));
    if (!ok) return { ok: false, error: def.allowed ? `choose_from_${def.allowed.join("_")}` : def.items === "email" ? "email_addresses_only" : "hostnames_only" };
    if (def.allowed && items.length === 0) return { ok: false, error: "choose_at_least_one" };
    return { ok: true, value: [...new Set(items)].join(",") };
  }
  if (def.type === "choice") { const v2 = String(raw ?? "").trim().toLowerCase(); return def.allowed.includes(v2) ? { ok: true, value: v2 } : { ok: false, error: `choose_${def.allowed.join("_or_")}` }; }
  if (def.type === "money") {
    const t = String(raw ?? "").trim().replace(/^\$/, "");
    const m = /^(\d{1,10})(?:\.(\d{1,6}))?$/.exec(t);
    const micro = m ? Number(m[1]) * 1000000 + Number((m[2] || "").padEnd(6, "0")) : null;
    return micro !== null && Number.isSafeInteger(micro) && micro >= (def.min || 0) && micro <= 1e9 * 1000000 ? { ok: true, value: String(micro) } : { ok: false, error: "must_be_dollars_with_up_to_6_decimals" };
  }
  if (def.type === "flag") return v === "on" || v === "off" ? { ok: true, value: v } : { ok: false, error: "must_be_on_or_off" };
  if (!/^\d{1,6}$/.test(v)) return { ok: false, error: "must_be_a_whole_number" };
  const n = Number(v);
  return n >= def.min && n <= def.max ? { ok: true, value: String(n) } : { ok: false, error: `must_be_${def.min}_to_${def.max}` };
}

export const SETTING_DEFAULTS = Object.fromEntries(Object.entries(ADNET_SETTINGS).map(([k, d]) => [k, d.default]));

export const settingsInGroup = (group) => Object.entries(ADNET_SETTINGS).filter(([, d]) => (d.group || "module") === group).map(([k]) => k);
