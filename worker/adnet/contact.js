// Phone numbers and preferred contact channel for partner applications. Pure functions: no database, no environment.
// Numbers are stored as E.164 ("+<country code><number>"). Length limits are applied only where they are well established;
// elsewhere the international E.164 limits apply, so a real number is never refused by a guess.

/** ISO 3166-1 country -> international calling code. */
export const DIAL = Object.fromEntries(("AD376 AE971 AF93 AG1 AI1 AL355 AM374 AO244 AQ672 AR54 AS1 AT43 AU61 AW297 AX358 AZ994 BA387 BB1 BD880 BE32 BF226 BG359 BH973 BI257 BJ229 BL590 BM1 BN673 BO591 BQ599 BR55 BS1 BT975 BV47 BW267 BY375 BZ501 " +
  "CA1 CC61 CD243 CF236 CG242 CH41 CI225 CK682 CL56 CM237 CN86 CO57 CR506 CU53 CV238 CW599 CX61 CY357 CZ420 DE49 DJ253 DK45 DM1 DO1 DZ213 EC593 EE372 EG20 EH212 ER291 ES34 ET251 FI358 FJ679 FK500 FM691 FO298 FR33 GA241 GB44 GD1 GE995 GF594 GG44 GH233 GI350 GL299 GM220 " +
  "GN224 GP590 GQ240 GR30 GS500 GT502 GU1 GW245 GY592 HK852 HM672 HN504 HR385 HT509 HU36 ID62 IE353 IL972 IM44 IN91 IO246 IQ964 IR98 IS354 IT39 JE44 JM1 JO962 JP81 KE254 KG996 KH855 KI686 KM269 KN1 KP850 KR82 KW965 KY1 KZ7 LA856 LB961 LC1 LI423 LK94 LR231 LS266 LT370 " +
  "LU352 LV371 LY218 MA212 MC377 MD373 ME382 MF590 MG261 MH692 MK389 ML223 MM95 MN976 MO853 MP1 MQ596 MR222 MS1 MT356 MU230 MV960 MW265 MX52 MY60 MZ258 NA264 NC687 NE227 NF672 NG234 NI505 NL31 NO47 NP977 NR674 NU683 NZ64 OM968 PA507 PE51 PF689 PG675 PH63 PK92 PL48 PM508 " +
  "PN64 PR1 PS970 PT351 PW680 PY595 QA974 RE262 RO40 RS381 RU7 RW250 SA966 SB677 SC248 SD249 SE46 SG65 SH290 SI386 SJ47 SK421 SL232 SM378 SN221 SO252 SR597 SS211 ST239 SV503 SX1 SY963 SZ268 TC1 TD235 TF262 TG228 TH66 TJ992 TK690 TL670 TM993 TN216 TO676 TR90 TT1 TV688 TW886 " +
  "TZ255 UA380 UG256 UM1 US1 UY598 UZ998 VA39 VC1 VE58 VG1 VI1 VN84 VU678 WF681 WS685 YE967 YT262 ZA27 ZM260 ZW263").split(" ").map((x) => [x.slice(0, 2), x.slice(2)]));

// [shortest, longest, digit groups, example] of the national number.
export const FORMATS = {
  RW: [9, 9, [3, 3, 3], "788 123 456"], KE: [9, 9, [3, 3, 3], "712 123 456"], UG: [9, 9, [3, 3, 3], "712 345 678"], TZ: [9, 9, [3, 3, 3], "712 345 678"],
  BI: [8, 8, [2, 2, 2, 2], "79 56 12 34"], CD: [9, 9, [3, 3, 3], "991 234 567"], NG: [10, 10, [3, 3, 4], "802 123 4567"], GH: [9, 9, [2, 3, 4], "23 123 4567"],
  ZA: [9, 9, [2, 3, 4], "71 123 4567"], ET: [9, 9, [2, 3, 4], "91 123 4567"], EG: [10, 10, [3, 3, 4], "100 123 4567"], CM: [9, 9, [1, 2, 2, 2, 2], "6 71 23 45 67"],
  CI: [10, 10, [2, 2, 2, 2, 2], "01 23 45 67 89"], SN: [9, 9, [2, 3, 2, 2], "70 123 45 67"], MA: [9, 9, [3, 2, 2, 2], "650 12 34 56"], TN: [8, 8, [2, 3, 3], "20 123 456"],
  US: [10, 10, [3, 3, 4], "201 555 0123"], CA: [10, 10, [3, 3, 4], "506 234 5678"], GB: [9, 10, [4, 6], "7400 123456"], FR: [9, 9, [1, 2, 2, 2, 2], "6 12 34 56 78"],
  ES: [9, 9, [3, 3, 3], "612 345 678"], PT: [9, 9, [3, 3, 3], "912 345 678"], NL: [9, 9, [1, 4, 4], "6 1234 5678"], BE: [8, 9, [3, 2, 2, 2], "470 12 34 56"],
  CH: [9, 9, [2, 3, 2, 2], "78 123 45 67"], PL: [9, 9, [3, 3, 3], "512 345 678"], IN: [10, 10, [5, 5], "81234 56789"], PK: [10, 10, [3, 7], "301 2345678"],
  BR: [10, 11, [2, 5, 4], "11 96123 4567"], AE: [8, 9, [2, 3, 4], "50 123 4567"], SA: [9, 9, [2, 3, 4], "50 123 4567"], AU: [9, 9, [3, 3, 3], "412 345 678"]
};
// These countries keep the leading 0 as part of the international number.
export const KEEP_ZERO = ["IT", "SM", "VA", "CI", "CG"];

export const CONTACT_CHANNELS = ["telegram", "whatsapp", "call", "email"];
export const CONTACT_LABEL = { telegram: "Telegram", whatsapp: "WhatsApp", call: "Phone call", email: "Email" };

/** "+<digits>" or null. A number without "+" or "00" is read as a number of `country`. */
export function normalizePhone(country, raw, { anyCountry = false } = {}) {
  const dial = DIAL[country];
  const text = String(raw ?? "").trim();
  if (!dial || !/^\+?[\d\s().-]{4,24}$/.test(text)) return null;
  let digits = text.replace(/\D/g, "");
  const international = text.startsWith("+") || digits.startsWith("00");
  if (international && !text.startsWith("+")) digits = digits.slice(2);
  if (international && !digits.startsWith(dial)) return anyCountry && /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
  const [min, max] = FORMATS[country] || [4, 15 - dial.length];
  let national = international ? digits.slice(dial.length) : digits;
  if (!international && national.length > max && national.startsWith(dial)) national = national.slice(dial.length); // typed the code without "+"
  if (!KEEP_ZERO.includes(country) && national.startsWith("0")) national = national.slice(1); // domestic trunk prefix
  return national.length >= min && national.length <= max && dial.length + national.length <= 15 ? `+${dial}${national}` : null;
}

/** The detail for the chosen channel, normalised, or null. `normalizeEmail` is passed in so there is one email rule. */
export function normalizeContact(channel, raw, country, normalizeEmail) {
  const value = String(raw ?? "").trim();
  if (channel === "email") return normalizeEmail(value);
  if (channel === "whatsapp" || channel === "call") return normalizePhone(country, value, { anyCountry: true });
  if (channel !== "telegram") return null;
  const name = value.replace(/^(https?:\/\/)?(t\.me|telegram\.me)\//i, "").replace(/^@/, "");
  if (/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(name)) return `@${name}`;
  return /^(\+|00)?[\d\s().-]+$/.test(value) ? normalizePhone(country, value, { anyCountry: true }) : null;
}
