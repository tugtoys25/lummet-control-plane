// Drop-downs for Partner Ads, so nobody types an ID or a country code. Plain HTML, no scripts.
import { escapeHtml as h } from "../layout.js";
import { formatMoney } from "../../adnet/money.js";

const CODES = "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW".split(" ");
let countryCache = null;
export function countries() {
  if (countryCache) return countryCache;
  let names = null;
  try { names = new Intl.DisplayNames(["en"], { type: "region" }); } catch (_) { /* codes only */ }
  countryCache = CODES.map((c) => ({ value: c, label: names ? `${names.of(c)} (${c})` : c })).sort((a, b) => a.label.localeCompare(b.label));
  return countryCache;
}
const CONTINENTS = [["AF", "Africa"], ["AN", "Antarctica"], ["AS", "Asia"], ["EU", "Europe"], ["NA", "North America"], ["OC", "Oceania"], ["SA", "South America"]];

/** options: [{ value, label, group? }] */
export function select(name, options, { empty = null, selected = "", required = false, label = name } = {}) {
  const opt = (o) => `<option value="${h(o.value)}"${String(o.value) === String(selected || "") ? " selected" : ""}>${h(o.label)}</option>`;
  const groups = new Map();
  for (const o of options) { const g = o.group || ""; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(o); }
  const inner = [...groups].map(([g, list]) => (g ? `<optgroup label="${h(g)}">${list.map(opt).join("")}</optgroup>` : list.map(opt).join(""))).join("");
  return `<select name="${h(name)}" aria-label="${h(label)}"${required ? " required" : ""} style="max-width:100%">${empty === null ? "" : `<option value="">${h(empty)}</option>`}${inner}</select>`;
}
export const countrySelect = (name = "country", opts = {}) => select(name, countries(), { empty: "Choose a country", required: true, label: "Country", ...opts });

const partner = (p) => ({ value: p.id, label: `${p.display_name} (${p.email})` });
const site = (s) => ({ value: s.id, label: `${s.name} (${s.host})` });
const campaign = (c) => ({ value: c.id, label: `${c.name} · ${c.partner}` });
const tagged = (prefix, group, list, map) => list.map((x) => { const o = map(x); return { value: `${prefix}:${o.value}`, label: o.label, group }; });
const NONE = { partners: [], sites: [], campaigns: [], versions: [], earnings: [] };

export function pickers(data) {
  const d = { ...NONE, ...(data || {}) };
  return {
    partner: (name, opts) => select(name, d.partners.map(partner), { label: "Partner", ...opts }),
    site: (name, opts) => select(name, d.sites.map(site), { label: "Site", ...opts }),
    campaign: (name, opts) => select(name, d.campaigns.map(campaign), { label: "Campaign", ...opts }),
    visit: () => select("visit_id", d.earnings.map((e) => ({ value: e.visit_id, label: `${e.created_at} · ${e.partner} · ${e.campaign} · ${formatMoney(e.amount_micro)} (${e.state})` })), { empty: "Choose an earning", required: true, label: "Earning to reverse" }),
    rateScope: () => select("scope_target", [{ value: "global:", label: "Everyone (global)" }, ...tagged("agreement", "Agreement versions", d.versions, (v) => ({ value: v.id, label: `${v.name} v${v.version} (${v.status})` })), ...tagged("campaign", "Campaigns", d.campaigns, campaign)], { required: true, label: "Rate applies to" }),
    rateTarget: (tiers) => select("applies", [...tiers.map((t) => ({ value: `tier:${t.id}`, label: t.name, group: "Tiers" })), { value: "flat:", label: "Flat rate (campaigns only)", group: "Flat" }, ...tagged("country", "Countries", countries(), (c) => c)], { required: true, label: "Tier or country" }),
    budgetScope: () => select("scope_target", [{ value: "global:", label: "Everything (global)" }, { value: "partner:*", label: "Each partner separately" }, { value: "site:*", label: "Each site separately" }, ...tagged("campaign", "Campaigns", d.campaigns, campaign), ...tagged("partner", "Partners", d.partners, partner), ...tagged("site", "Sites", d.sites, site)], { empty: "Choose what to limit", required: true, label: "Budget for" }),
    geoScope: () => select("scope_target", [{ value: "global:", label: "Everywhere (global)" }, ...tagged("site", "Sites", d.sites, site), ...tagged("campaign", "Campaigns", d.campaigns, campaign)], { required: true, label: "Rule applies to" }),
    place: () => select("place", [...CONTINENTS.map(([v, label]) => ({ value: `continent:${v}`, label, group: "Continents" })), ...tagged("country", "Countries", countries(), (c) => c)], { empty: "Choose a place", required: true, label: "Country or continent" })
  };
}
