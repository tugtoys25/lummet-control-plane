// =====================================================
// GEO RULES (pure, no SQL): one rule shape for every geo-aware element of the public site.
//   rule = { allow: Set<code>, deny: Set<code> }   allow empty = everyone; deny always wins; both empty = everyone.
// Staff type codes in bulk (commas, spaces, new lines) and group tokens (@EU, @EEA, @NORDIC, @GCC, @DACH, @BENELUX);
// groups are expanded to explicit codes when saved. Stored as "DE,AT,CH".
// Visitor country: request.cf.country (authoritative on Workers), else the CF-IPCountry header. Missing/invalid = "XX" (unknown).
// =====================================================

const CODES = `AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW XK`.split(/\s+/);
export const SPECIAL = ["XX", "T1"]; // Cloudflare: unknown country, Tor
export const COUNTRY_CODES = new Set([...CODES, ...SPECIAL]);
export const UNKNOWN = "XX";
export const OTHER = "-"; // cache bucket for every country no rule mentions

export const GROUPS = {
  EU: "AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE".split(" "),
  NORDIC: ["DK", "FI", "IS", "NO", "SE"],
  GCC: ["BH", "KW", "OM", "QA", "SA", "AE"],
  DACH: ["DE", "AT", "CH"],
  BENELUX: ["BE", "NL", "LU"]
};
GROUPS.EEA = [...GROUPS.EU, "IS", "LI", "NO"];
const ALIASES = { UK: "GB" };

/** "de, AT;ch\n@benelux uk" -> { ok, codes: ["DE","AT","CH","BE","NL","LU","GB"], invalid: [] } (sorted order of first appearance, no duplicates). */
export function parseCountryList(input) {
  const codes = []; const invalid = [];
  const add = (c) => { if (!codes.includes(c)) codes.push(c); };
  for (const raw of String(input ?? "").split(/[\s,;|]+/).filter(Boolean)) {
    const t = raw.toUpperCase();
    if (t.startsWith("@")) { const g = GROUPS[t.slice(1)]; if (g) g.forEach(add); else invalid.push(raw); continue; }
    const c = ALIASES[t] || t;
    if (COUNTRY_CODES.has(c)) add(c); else invalid.push(raw);
  }
  return { ok: invalid.length === 0, codes, invalid };
}
export const formatCountryList = (codes) => (codes || []).join(",");

/** Staff-facing validation message for a list field, or "" when fine. */
export function countryListError(label, input) {
  const r = parseCountryList(input);
  return r.ok ? "" : `${label}: ${r.invalid.slice(0, 5).map((x) => `"${x}"`).join(", ")} ${r.invalid.length === 1 ? "is not a" : "are not"} valid country code${r.invalid.length === 1 ? "" : "s"} (use two letters such as DE, or a group such as @EU).`;
}

export function visitorCountry(request) {
  const raw = String(request?.cf?.country || request?.headers?.get?.("cf-ipcountry") || "").trim().toUpperCase();
  return COUNTRY_CODES.has(raw) ? raw : UNKNOWN;
}

/** Build a rule from the two stored strings (or arrays). Unknown tokens are ignored: a stored rule never throws. */
export function ruleOf(allow, deny) {
  const set = (v) => new Set(parseCountryList(Array.isArray(v) ? v.join(",") : v).codes);
  return { allow: set(allow), deny: set(deny) };
}
export const isOpenRule = (rule) => !rule || (!rule.allow.size && !rule.deny.size);

/** Does a visitor from `country` see an element with this rule? Deny wins; an empty allow list means everyone. */
export function ruleAllows(rule, country) {
  if (isOpenRule(rule)) return true;
  const c = String(country || UNKNOWN).toUpperCase();
  if (rule.deny.has(c)) return false;
  return rule.allow.size === 0 || rule.allow.has(c);
}

/** Plain-words summary for staff lists. */
export function describeRule(rule) {
  if (isOpenRule(rule)) return "Everyone";
  const a = [...rule.allow].join(", "), d = [...rule.deny].join(", ");
  if (a && d) return `Only ${a} (not ${d})`;
  return a ? `Only ${a}` : `Everyone except ${d}`;
}

/** Every country a set of rules mentions (the cache only needs one copy per mentioned country plus one "other"). */
export function countriesOf(rules) {
  const out = new Set();
  for (const r of rules) if (r) { r.allow.forEach((c) => out.add(c)); r.deny.forEach((c) => out.add(c)); }
  return out;
}
