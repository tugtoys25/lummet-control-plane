// Partner Ads payouts: typed payment-detail fields. Pure functions, no database.
//
// A payment method lists the fields a partner fills in. Older methods only have { key, label, required, max } and are treated as plain
// text. A typed field adds `type` (what the answer must look like), and optionally `help`, `placeholder`, `group` (a section heading),
// `options` (for select fields) and `network_field` (for crypto addresses: the key of the field that holds the chosen network).
//
// These are FORMAT checks: they catch typing mistakes (a wrong IBAN check digit, an address for the wrong network) before staff ever
// see the details. They do not prove that an account exists or belongs to the partner.

export const FIELD_TYPES = [
  "text", "textarea", "email", "phone", "select", "country", "currency",
  "iban", "swift", "aba", "sort_code", "ifsc", "account_number", "crypto_address"
];

const CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const clean = (v) => String(v ?? "").replace(CTRL, "").trim();
const KEY = /^[a-z][a-z0-9_]{1,29}$/;

export const COUNTRIES = {
  AF: "Afghanistan", AL: "Albania", DZ: "Algeria", AD: "Andorra", AO: "Angola", AR: "Argentina", AM: "Armenia", AU: "Australia", AT: "Austria", AZ: "Azerbaijan",
  BH: "Bahrain", BD: "Bangladesh", BY: "Belarus", BE: "Belgium", BJ: "Benin", BO: "Bolivia", BA: "Bosnia and Herzegovina", BW: "Botswana", BR: "Brazil", BG: "Bulgaria",
  BF: "Burkina Faso", KH: "Cambodia", CM: "Cameroon", CA: "Canada", CL: "Chile", CN: "China", CO: "Colombia", CR: "Costa Rica", HR: "Croatia", CY: "Cyprus",
  CZ: "Czechia", CD: "Congo (DRC)", DK: "Denmark", DO: "Dominican Republic", EC: "Ecuador", EG: "Egypt", SV: "El Salvador", EE: "Estonia", ET: "Ethiopia", FI: "Finland",
  FR: "France", GE: "Georgia", DE: "Germany", GH: "Ghana", GR: "Greece", GT: "Guatemala", HN: "Honduras", HK: "Hong Kong", HU: "Hungary", IS: "Iceland",
  IN: "India", ID: "Indonesia", IQ: "Iraq", IE: "Ireland", IL: "Israel", IT: "Italy", CI: "Côte d'Ivoire", JM: "Jamaica", JP: "Japan", JO: "Jordan",
  KZ: "Kazakhstan", KE: "Kenya", KW: "Kuwait", KG: "Kyrgyzstan", LV: "Latvia", LB: "Lebanon", LT: "Lithuania", LU: "Luxembourg", MG: "Madagascar", MW: "Malawi",
  MY: "Malaysia", ML: "Mali", MT: "Malta", MU: "Mauritius", MX: "Mexico", MD: "Moldova", MA: "Morocco", MZ: "Mozambique", MM: "Myanmar", NA: "Namibia",
  NP: "Nepal", NL: "Netherlands", NZ: "New Zealand", NI: "Nicaragua", NE: "Niger", NG: "Nigeria", MK: "North Macedonia", NO: "Norway", OM: "Oman", PK: "Pakistan",
  PA: "Panama", PY: "Paraguay", PE: "Peru", PH: "Philippines", PL: "Poland", PT: "Portugal", QA: "Qatar", RO: "Romania", RW: "Rwanda", SA: "Saudi Arabia",
  SN: "Senegal", RS: "Serbia", SG: "Singapore", SK: "Slovakia", SI: "Slovenia", ZA: "South Africa", KR: "South Korea", ES: "Spain", LK: "Sri Lanka", SE: "Sweden",
  CH: "Switzerland", TW: "Taiwan", TZ: "Tanzania", TH: "Thailand", TG: "Togo", TT: "Trinidad and Tobago", TN: "Tunisia", TR: "Türkiye", UG: "Uganda", UA: "Ukraine",
  AE: "United Arab Emirates", GB: "United Kingdom", US: "United States", UY: "Uruguay", UZ: "Uzbekistan", VE: "Venezuela", VN: "Vietnam", ZM: "Zambia", ZW: "Zimbabwe"
};
export const CURRENCIES = ["USD", "EUR", "GBP", "AED", "AUD", "BDT", "BRL", "CAD", "CHF", "CNY", "CZK", "DKK", "EGP", "GHS", "HKD", "HUF", "IDR", "ILS", "INR", "JPY", "KES", "KRW", "MAD", "MXN", "MYR", "NGN", "NOK", "NZD", "PHP", "PKR", "PLN", "RON", "SAR", "SEK", "SGD", "THB", "TRY", "TZS", "UAH", "UGX", "VND", "XAF", "XOF", "ZAR", "ZMW"];

// ---------- IBAN (ISO 13616): length per country, then mod 97
const IBAN_LENGTH = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29, BY: 28, CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24,
  FI: 18, FR: 27, GB: 22, GE: 22, GR: 27, GT: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LI: 21, LT: 20, LU: 20, LV: 21,
  MC: 27, MD: 24, ME: 22, MK: 19, MR: 27, MT: 31, MU: 30, NL: 18, NO: 15, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, SA: 24, SE: 24, SI: 19, SK: 24, SM: 27,
  TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20
};
export function ibanValid(raw) {
  const s = String(raw).replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  if (IBAN_LENGTH[s.slice(0, 2)] && IBAN_LENGTH[s.slice(0, 2)] !== s.length) return false;
  let rem = 0;
  for (const ch of s.slice(4) + s.slice(0, 4)) { const v = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55); for (const d of v) rem = (rem * 10 + Number(d)) % 97; }
  return rem === 1;
}
export const abaValid = (s) => /^\d{9}$/.test(s) && (3 * (+s[0] + +s[3] + +s[6]) + 7 * (+s[1] + +s[4] + +s[7]) + (+s[2] + +s[5] + +s[8])) % 10 === 0;

// ---------- crypto networks. `family` picks the address pattern; the list is what a select field offers.
export const NETWORKS = {
  trc20: { label: "Tron (TRC-20)", family: "tron" }, erc20: { label: "Ethereum (ERC-20)", family: "evm" }, bep20: { label: "BNB Smart Chain (BEP-20)", family: "evm" },
  polygon: { label: "Polygon", family: "evm" }, arbitrum: { label: "Arbitrum One", family: "evm" }, optimism: { label: "Optimism", family: "evm" }, base: { label: "Base", family: "evm" },
  solana: { label: "Solana", family: "solana" }, bitcoin: { label: "Bitcoin", family: "bitcoin" }, litecoin: { label: "Litecoin", family: "litecoin" },
  xrp: { label: "XRP Ledger", family: "xrp" }, ton: { label: "TON", family: "ton" }, doge: { label: "Dogecoin", family: "doge" }
};
const B58 = "[1-9A-HJ-NP-Za-km-z]";
const ADDRESS = {
  evm: /^0x[a-fA-F0-9]{40}$/, tron: new RegExp(`^T${B58}{33}$`), solana: new RegExp(`^${B58}{32,44}$`),
  bitcoin: new RegExp(`^(bc1[a-z0-9]{25,87}|[13]${B58}{25,34})$`), litecoin: new RegExp(`^(ltc1[a-z0-9]{25,87}|[LM3]${B58}{26,33})$`),
  xrp: new RegExp(`^r${B58}{24,34}$`), ton: /^(EQ|UQ)[A-Za-z0-9_-]{46}$/, doge: new RegExp(`^D[5-9A-HJ-NP-U]${B58}{32}$`)
};
export const networkOptions = (ids) => ids.map((id) => ({ value: id, label: NETWORKS[id].label }));
export function addressValid(network, value) {
  const n = NETWORKS[network];
  return n ? ADDRESS[n.family].test(value) : /^[A-Za-z0-9:_.-]{10,120}$/.test(value);
}

// ---------- fields
/** One field as stored: only known keys, trimmed, bounded. Returns null when it cannot be a field. */
export function normalizeField(f) {
  if (!f || !KEY.test(String(f.key ?? ""))) return null;
  const label = clean(f.label).slice(0, 60); if (!label) return null;
  const type = FIELD_TYPES.includes(f.type) ? f.type : "text";
  const out = { key: f.key, label, required: f.required !== false && f.required !== "no", max: Math.max(1, Math.min(300, Number.parseInt(f.max, 10) || 120)), type };
  const help = clean(f.help).slice(0, 200); if (help) out.help = help;
  const placeholder = clean(f.placeholder).slice(0, 60); if (placeholder) out.placeholder = placeholder;
  const group = clean(f.group).slice(0, 40); if (group) out.group = group;
  if (type === "crypto_address" && KEY.test(String(f.network_field ?? ""))) out.network_field = f.network_field;
  if (type === "crypto_address" && NETWORKS[f.network]) out.network = f.network;
  if (type === "select") {
    const seen = new Set(); const options = [];
    for (const o of Array.isArray(f.options) ? f.options : []) {
      const value = clean(o?.value).slice(0, 40), text = clean(o?.label ?? o?.value).slice(0, 60);
      if (value && text && !seen.has(value)) { seen.add(value); options.push({ value, label: text }); }
    }
    if (options.length < 2 || options.length > 60) return null;
    out.options = options;
  }
  return out;
}

/** A whole field list for a new method: 1 to 16 fields, unique keys, every crypto field pointing at a select that exists before it. */
export function validateFieldList(list) {
  if (!Array.isArray(list)) return { ok: false, error: "fields_must_be_a_list" };
  const fields = []; const seen = new Set();
  for (const raw of list) {
    const f = normalizeField(raw);
    if (!f) return { ok: false, error: "a_field_is_not_valid_check_key_label_and_choices" };
    if (seen.has(f.key)) return { ok: false, error: "field_keys_must_be_lowercase_letters_digits_underscore_and_unique" };
    if (f.network_field && !fields.some((x) => x.key === f.network_field && x.type === "select")) return { ok: false, error: "an_address_field_needs_a_network_choice_before_it" };
    seen.add(f.key); fields.push(f);
  }
  if (fields.length < 1 || fields.length > 16) return { ok: false, error: "a_method_needs_1_to_16_fields" };
  return { ok: true, fields };
}

/** Checks one answer. Returns { value } (normalized) or { error } with a stable code. An empty optional answer is { value: "" }. */
export function checkValue(field, raw, all = {}) {
  const type = field.type || "text";
  let v = type === "textarea" ? String(raw ?? "").replace(CTRL, "").trim() : clean(raw);
  if (!v) return field.required ? { error: "required" } : { value: "" };
  const max = field.max || 120;
  // Types that people type with spaces or dashes are measured after tidying (an IBAN with spaces is longer than its 34 characters).
  const tidied = ["iban", "swift", "aba", "sort_code", "ifsc", "account_number", "crypto_address", "phone"].includes(type);
  if (v.length > (tidied ? 120 : max)) return { error: "too_long" };
  const r = checkTyped(field, type, v, all);
  return r.value !== undefined && tidied && r.value.length > max ? { error: "too_long" } : r;
}
function checkTyped(field, type, v, all) {
  switch (type) {
    case "email": v = v.toLowerCase(); return /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(v) && v.length <= 254 ? { value: v } : { error: "invalid_email" };
    case "phone": {
      let d = v.replace(/[\s().-]/g, ""); if (d.startsWith("00")) d = `+${d.slice(2)}`;
      return /^\+[1-9]\d{7,14}$/.test(d) ? { value: d } : { error: /^\d/.test(d) ? "phone_needs_country_code" : "invalid_phone" };
    }
    case "select": return (field.options || []).some((o) => o.value === v) ? { value: v } : { error: "invalid_choice" };
    case "country": { v = v.toUpperCase(); return COUNTRIES[v] ? { value: v } : { error: "invalid_country" }; }
    case "currency": { v = v.toUpperCase(); return CURRENCIES.includes(v) ? { value: v } : { error: "invalid_currency" }; }
    case "iban": { v = v.replace(/\s+/g, "").toUpperCase(); return ibanValid(v) ? { value: v } : { error: "invalid_iban" }; }
    case "swift": { v = v.replace(/\s+/g, "").toUpperCase(); return /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(v) ? { value: v } : { error: "invalid_swift" }; }
    case "aba": { v = v.replace(/[\s-]/g, ""); return abaValid(v) ? { value: v } : { error: "invalid_aba" }; }
    case "sort_code": { const d = v.replace(/[\s-]/g, ""); return /^\d{6}$/.test(d) ? { value: `${d.slice(0, 2)}-${d.slice(2, 4)}-${d.slice(4)}` } : { error: "invalid_sort_code" }; }
    case "ifsc": { v = v.replace(/\s+/g, "").toUpperCase(); return /^[A-Z]{4}0[A-Z0-9]{6}$/.test(v) ? { value: v } : { error: "invalid_ifsc" }; }
    case "account_number": { v = v.replace(/[\s-]/g, ""); return /^[A-Za-z0-9]{4,34}$/.test(v) ? { value: v } : { error: "invalid_account_number" }; }
    case "crypto_address": { v = v.replace(/\s+/g, ""); return addressValid(field.network || (field.network_field ? all[field.network_field] : ""), v) ? { value: v } : { error: "invalid_address" }; }
    default: return { value: v };
  }
}

/** Sentences for the error codes above (the partner pages use these). */
export const FIELD_ERRORS = {
  required: "This is required.", too_long: "This is too long.", invalid_email: "Enter a valid email address.", invalid_phone: "Enter a valid phone number.",
  phone_needs_country_code: "Start with the country code, for example +254 712 345 678.", invalid_choice: "Choose one of the options.", invalid_country: "Choose a country from the list.",
  invalid_currency: "Choose a currency from the list.", invalid_iban: "That IBAN is not valid. Check every character, including the two check digits.", invalid_swift: "A SWIFT/BIC code has 8 or 11 letters and digits, for example DEUTDEFF.",
  invalid_aba: "A US routing number has 9 digits and a valid check digit.", invalid_sort_code: "A UK sort code has 6 digits, for example 20-00-00.", invalid_ifsc: "An IFSC has 11 characters, for example HDFC0001234.",
  invalid_account_number: "Use 4 to 34 letters and digits, with no symbols.", invalid_address: "That address does not match the network you chose. Check the network and copy the address again."
};
