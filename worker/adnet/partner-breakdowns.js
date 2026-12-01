// Partner Ads: extra ways to cut a partner's report: continent, tier, campaign, link, source (the referring site) and device.
// Everything is scoped by partner id; labels use partner-safe wording. Tier is worked out from the staff country-to-tier list, so a
// country with no tier shows as "No tier". Used by the Reports page and its CSV/Excel export.
import * as repo from "../repositories/adnet-ads.js";
import * as moneyRepo from "../repositories/adnet-money.js";
import { linkUrl, LINK_KIND_LABEL } from "./links.js";

export const BREAKDOWNS = [
  { id: "country", label: "Country" }, { id: "continent", label: "Continent" }, { id: "tier", label: "Tier" },
  { id: "campaign", label: "Campaign" }, { id: "link", label: "Link" }, { id: "source", label: "Source" }, { id: "device", label: "Device" }
];
export const BREAKDOWN_IDS = BREAKDOWNS.map((b) => b.id);
export const breakdownLabel = (id) => BREAKDOWNS.find((b) => b.id === id)?.label || "Country";
const SUM = (a, r) => ({ clicks: a.clicks + r.clicks, landed: a.landed + r.landed, qualified: a.qualified + r.qualified, in_review: a.in_review + r.in_review, rejected: a.rejected + r.rejected, abandoned: a.abandoned + r.abandoned });
const ZERO = () => ({ clicks: 0, landed: 0, qualified: 0, in_review: 0, rejected: 0, abandoned: 0 });

/** Rows of { k, clicks, landed, qualified, in_review, rejected, abandoned }, biggest first. `k` is the label shown to the partner. */
export async function loadBreakdown(db, partnerId, range, by, { campaignId = "" } = {}) {
  const q = { partnerId, since: range.since, until: range.until, limit: 500, ...(campaignId ? { campaignId } : {}) };
  if (by === "tier") {
    const [byCountry, tiers] = await Promise.all([repo.report(db, { ...q, by: "country" }), moneyRepo.listCountryTiers(db)]);
    const tierOf = new Map(tiers.map((t) => [t.country, t.tier_id]));
    const names = { tier1: "Tier 1", tier2: "Tier 2", tier3: "Tier 3" };
    const out = new Map();
    for (const r of byCountry) { const label = tierOf.has(r.k) ? (names[tierOf.get(r.k)] || tierOf.get(r.k)) : "No tier"; out.set(label, SUM(out.get(label) || ZERO(), r)); }
    return [...out].map(([k, v]) => ({ k, ...v })).sort((a, b) => b.clicks - a.clicks || a.k.localeCompare(b.k));
  }
  if (by === "campaign") {
    const [rows, campaigns] = await Promise.all([repo.report(db, { ...q, by: "campaign" }), repo.listPartnerCampaigns(db, partnerId)]);
    const name = new Map(campaigns.map((c) => [c.id, c.name]));
    return rows.map((r) => ({ ...r, k: name.get(r.k) || "Removed campaign" }));
  }
  if (by === "link") {
    const [rows, links] = await Promise.all([repo.report(db, { ...q, by: "link" }), repo.listPartnerLinks(db, partnerId)]);
    const label = new Map(links.map((l) => [l.id, `${l.campaign_name} · ${LINK_KIND_LABEL[l.kind] || l.kind}${l.kind === "reserved" ? ` (${l.domain_host})` : ""}`]));
    return rows.map((r) => ({ ...r, k: label.get(r.k) || "Removed link" }));
  }
  const group = { country: "country", continent: "continent", source: "referrer", device: "device" }[by] || "country";
  const rows = await repo.report(db, { ...q, by: group });
  return rows.map((r) => ({ ...r, k: by === "source" && r.k === "—" ? "Direct or unknown" : r.k }));
}

/** Per-link results for the range, keyed by link id: { clicks, landed, qualified, in_review, not_counted }. */
export async function perLinkResults(db, partnerId, range) {
  const rows = await repo.report(db, { partnerId, since: range.since, until: range.until, by: "link", limit: 500 });
  return new Map(rows.map((r) => [r.k, { clicks: r.clicks, landed: r.landed, qualified: r.qualified, in_review: r.in_review, not_counted: r.rejected + r.abandoned }]));
}

export const linkAddress = (l) => linkUrl(l, { siteHost: l.site_host, pagePath: l.page_path, domainHost: l.domain_host });
