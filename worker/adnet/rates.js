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

/** What a partner would earn per verified visit in each country that has a rate (for the partner's own pages). Zero rates are left out. */
export async function ratePreviewList(db, { partnerId, campaignId = "", limit = 80 }) {
  const countries = new Set((await money.listCountryTiers(db)).map((c) => c.country));
  for (const r of await money.listRateRules(db, { activeOnly: true })) if (r.target_kind === "country" && (r.scope === "global" || r.scope_id === campaignId)) countries.add(r.target_value);
  const out = [];
  for (const country of [...countries].sort().slice(0, limit)) {
    const r = await resolveRate(db, { partnerId, campaignId, country });
    if (r.amountMicro > 0) out.push({ country, amountMicro: r.amountMicro });
  }
  return out;
}
