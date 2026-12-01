// Partner Ads, phase 4: which rate applies to a click. First match wins, top to bottom (blueprint):
//   1 campaign override for this partner: country, then tier, then flat
//   2 the partner's accepted agreement: country rate
//   3 the partner's accepted agreement: tier rate (the agreement's own country-to-tier assignments first, else the global ones)
//   4 global custom country rate
//   5 global tier rate
// Permission to be paid is separate from price: geography is checked before this (a blocked country never gets here) and a higher rate never
// overrides a block. An unknown country earns nothing. The result is stored on the visit at click time and never recomputed.
import * as money from "../repositories/adnet-money.js";

export const rateDay = (at = new Date()) => at.toISOString().slice(0, 10);
const UNKNOWN = new Set(["", "XX", "T1"]);

/** Pure core: `rules` are the rules in force (newest first), the rest are lookups. Returns { amountMicro, ruleId, reason }. */
export function pickRate({ country, rules, globalTier, agreementTier }) {
  const c = String(country || "");
  if (UNKNOWN.has(c)) return { amountMicro: 0, ruleId: "none", reason: "unknown_country" };
  const find = (scope, kind, value) => rules.find((r) => r.scope === scope && r.target_kind === kind && r.target_value === value);
  const hit = (r) => ({ amountMicro: Number(r.amount_micro), ruleId: r.id, reason: Number(r.amount_micro) === 0 ? "zero_rate_rule" : null });
  const order = [
    () => find("campaign", "country", c), () => globalTier && find("campaign", "tier", globalTier), () => find("campaign", "flat", ""),
    () => find("agreement", "country", c), () => (agreementTier || globalTier) && find("agreement", "tier", agreementTier || globalTier),
    () => find("global", "country", c), () => globalTier && find("global", "tier", globalTier)
  ];
  for (const f of order) { const r = f(); if (r) return hit(r); }
  return { amountMicro: 0, ruleId: "none", reason: globalTier ? "no_rate_for_tier" : "country_not_in_a_tier" };
}

export async function resolveRate(db, { partnerId, campaignId, country, at = new Date() }) {
  const c = String(country || "");
  if (UNKNOWN.has(c)) return { amountMicro: 0, ruleId: "none", reason: "unknown_country" };
  const version = await money.acceptedVersionForRates(db, partnerId);
  const [rules, globalTier, agreementTier] = await Promise.all([
    money.rulesInForce(db, { campaignId, versionId: version?.id, at: rateDay(at) }), money.getCountryTier(db, c), money.agreementTierFor(db, version?.id, c)
  ]);
  return pickRate({ country: c, rules, globalTier, agreementTier });
}

/**
 * What a partner would earn per verified visit in each country that has a rate (for the partner's own pages). Zero rates are left out.
 * Speed: this used to call resolveRate once per country (two database round trips each, up to 80 countries: about 160 trips one after
 * another, which is what made the Earnings page and a campaign's Results tab take a minute or more). The accepted terms, the rules in
 * force and both tier lists are the same for every country, so they are read once (two round trips in all) and the pure pickRate()
 * works each country out in memory. The answer is exactly what resolveRate gives for each country.
 */
export async function ratePreviewList(db, { partnerId, campaignId = "", limit = 80 }) {
  const [tiers, active, version] = await Promise.all([money.listCountryTiers(db), money.listRateRules(db, { activeOnly: true }), money.acceptedVersionForRates(db, partnerId)]);
  const countries = new Set(tiers.map((c) => c.country));
  for (const r of active) if (r.target_kind === "country" && (r.scope === "global" || r.scope_id === campaignId)) countries.add(r.target_value);
  const list = [...countries].sort().slice(0, limit).filter((c) => !UNKNOWN.has(String(c || "")));
  if (!list.length) return [];
  const [rules, agreementTiers] = await Promise.all([
    money.rulesInForce(db, { campaignId, versionId: version?.id, at: rateDay() }),
    version?.id ? money.listAgreementTiers(db, version.id) : []
  ]);
  const globalTierOf = new Map(tiers.map((t) => [t.country, t.tier_id]));
  const agreementTierOf = new Map(agreementTiers.map((t) => [t.country, t.tier_id]));
  const out = [];
  for (const country of list) {
    const r = pickRate({ country, rules, globalTier: globalTierOf.get(country) || null, agreementTier: agreementTierOf.get(country) || null });
    if (r.amountMicro > 0) out.push({ country, amountMicro: r.amountMicro });
  }
  return out;
}
