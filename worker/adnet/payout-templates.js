// Partner Ads payouts: ready-made payment methods. Staff install one with a click instead of typing field lists; the partner then sees a
// complete, grouped, validated form. A template is only a starting point: once installed it is an ordinary method (same table, same rules),
// so nothing here changes how payouts, approval or payment recording work.
import { validateFieldList, networkOptions, CURRENCIES } from "./payout-fields.js";

const f = (key, label, extra = {}) => ({ key, label, required: true, max: 120, type: "text", ...extra });
const opt = (...pairs) => pairs.map((p) => (Array.isArray(p) ? { value: p[0], label: p[1] } : { value: p, label: p }));
const CCY = (list = CURRENCIES) => ({ type: "select", options: opt(...list) });

const HOLDER = (group = "Account holder") => [
  f("account_name", "Account holder name", { group, max: 80, help: "Exactly as it appears on the account." }),
  f("holder_country", "Country of residence", { group, type: "country", max: 2 })
];
const STABLES = ["trc20", "erc20", "bep20", "polygon", "solana", "arbitrum", "base"];
const cryptoFields = (nets, asset) => [
  ...(asset ? [] : [f("asset", "Coin or token", { group: "Wallet", type: "select", options: opt(["usdt", "USDT (Tether)"], ["usdc", "USDC"], ["btc", "Bitcoin (BTC)"], ["eth", "Ether (ETH)"], ["ltc", "Litecoin (LTC)"], ["xrp", "XRP"], ["sol", "Solana (SOL)"]) })]),
  f("network", "Network", { group: "Wallet", type: "select", options: networkOptions(nets), help: "Pick the network your wallet or exchange deposits on. Sending on the wrong network can lose the funds." }),
  f("address", "Wallet address", { group: "Wallet", type: "crypto_address", network_field: "network", max: 120, help: "Copy and paste it. Do not type it." }),
  f("memo", "Memo or destination tag", { group: "Wallet", required: false, max: 40, help: "Only if your exchange asks for one (required by some exchanges for XRP, TON, Solana and others)." })
];

export const KIND_LABEL = { bank: "Bank transfer", mobile_money: "Mobile money", wallet: "Online wallet", crypto: "Cryptocurrency", other: "Other" };

export const TEMPLATES = [
  // ---------------- bank
  {
    id: "bank_wire_international", code: "bank_wire", name: "Bank transfer (international wire, SWIFT)", kind: "bank", region: "Worldwide",
    summary: "Any bank in any country. Asks for everything an international wire needs.",
    instructions: "Enter the bank details exactly as they appear on your bank statement. Your bank may charge a fee to receive an international transfer.",
    fee_note: "Your bank, and any intermediary bank, may deduct fees from the amount received.",
    fields: [
      ...HOLDER("Account holder"),
      f("holder_address", "Street address", { group: "Account holder", max: 100 }),
      f("holder_city", "City", { group: "Account holder", max: 60 }),
      f("holder_postal", "Postal code", { group: "Account holder", required: false, max: 20 }),
      f("bank_name", "Bank name", { group: "Bank", max: 80 }),
      f("bank_country", "Bank country", { group: "Bank", type: "country", max: 2 }),
      f("swift", "SWIFT / BIC code", { group: "Bank", type: "swift", max: 11, placeholder: "DEUTDEFF", help: "8 or 11 characters. Find it on your bank statement or online banking." }),
      f("account", "IBAN or account number", { group: "Bank", type: "account_number", max: 34, help: "Use your IBAN if your country has one." }),
      f("currency", "Currency of the account", { group: "Bank", ...CCY(["USD", "EUR", "GBP", "AED", "AUD", "CAD", "CHF", "INR", "SGD", "ZAR"]), help: "Payments are sent in US dollars unless staff say otherwise; your bank converts." }),
      f("intermediary_swift", "Intermediary bank SWIFT", { group: "Only if your bank requires it", type: "swift", required: false, max: 11 }),
      f("payment_reference", "Reference your bank needs", { group: "Only if your bank requires it", required: false, max: 60 })
    ]
  },
  {
    id: "bank_sepa", code: "bank_sepa", name: "Bank transfer (Europe, SEPA)", kind: "bank", region: "Europe (EUR)",
    summary: "Euro transfers to a bank in the SEPA area. Checks the IBAN check digits.",
    instructions: "Use an IBAN for a euro account. Transfers usually arrive within 1 to 2 business days.", fee_note: "SEPA transfers are normally free to receive.",
    fields: [
      f("account_name", "Account holder name", { group: "Account holder", max: 80 }),
      f("iban", "IBAN", { group: "Bank", type: "iban", max: 34, placeholder: "DE89 3704 0044 0532 0130 00" }),
      f("bic", "BIC / SWIFT", { group: "Bank", type: "swift", required: false, max: 11, help: "Only needed by a few banks." }),
      f("holder_country", "Country of residence", { group: "Account holder", type: "country", max: 2 })
    ]
  },
  {
    id: "bank_us_ach", code: "bank_us", name: "Bank transfer (United States, ACH)", kind: "bank", region: "United States (USD)",
    summary: "US bank accounts: routing number with check-digit validation.",
    instructions: "Use the routing number for ACH or direct deposit, which can differ from the wire routing number.", fee_note: "ACH transfers are normally free to receive.",
    fields: [
      f("account_name", "Account holder name", { group: "Account holder", max: 80 }),
      f("bank_name", "Bank name", { group: "Bank", max: 80 }),
      f("routing", "Routing number (ABA)", { group: "Bank", type: "aba", max: 9, placeholder: "9 digits" }),
      f("account", "Account number", { group: "Bank", type: "account_number", max: 17 }),
      f("account_type", "Account type", { group: "Bank", type: "select", options: opt(["checking", "Checking"], ["savings", "Savings"]) })
    ]
  },
  {
    id: "bank_uk", code: "bank_uk", name: "Bank transfer (United Kingdom, Faster Payments)", kind: "bank", region: "United Kingdom (GBP)",
    summary: "UK accounts: sort code and account number.", instructions: "Enter the sort code and 8-digit account number of a UK account in your name.", fee_note: "Faster Payments are normally free to receive.",
    fields: [
      f("account_name", "Account holder name", { group: "Account holder", max: 80 }),
      f("sort_code", "Sort code", { group: "Bank", type: "sort_code", max: 8, placeholder: "20-00-00" }),
      f("account", "Account number", { group: "Bank", type: "account_number", max: 8, placeholder: "8 digits" }),
      f("bank_name", "Bank name", { group: "Bank", required: false, max: 80 })
    ]
  },
  {
    id: "bank_india", code: "bank_in", name: "Bank transfer (India, NEFT / IMPS)", kind: "bank", region: "India (INR)",
    summary: "Indian accounts with IFSC validation.", instructions: "Use the account number and IFSC printed on your cheque book or in your banking app.", fee_note: "Your bank may charge a small fee.",
    fields: [
      f("account_name", "Account holder name", { group: "Account holder", max: 80 }),
      f("bank_name", "Bank name", { group: "Bank", max: 80 }),
      f("ifsc", "IFSC code", { group: "Bank", type: "ifsc", max: 11, placeholder: "HDFC0001234" }),
      f("account", "Account number", { group: "Bank", type: "account_number", max: 20 }),
      f("account_type", "Account type", { group: "Bank", type: "select", options: opt(["savings", "Savings"], ["current", "Current"]) }),
      f("pan", "PAN (tax ID)", { group: "Tax", required: false, max: 10, help: "Only if our team asks for it." })
    ]
  },
  {
    id: "bank_local", code: "bank_local", name: "Bank transfer (local account)", kind: "bank", region: "Other countries",
    summary: "A flexible local-bank form for countries without their own template.",
    instructions: "Enter the details your local bank uses for domestic transfers. Include the branch or national bank code if your bank uses one.", fee_note: "Your bank may charge a fee.",
    fields: [
      ...HOLDER(),
      f("bank_name", "Bank name", { group: "Bank", max: 80 }),
      f("branch", "Branch name or code", { group: "Bank", required: false, max: 60 }),
      f("national_code", "National bank or clearing code", { group: "Bank", required: false, max: 20, help: "For example CLABE in Mexico, BSB in Australia, transit number in Canada." }),
      f("account", "Account number or IBAN", { group: "Bank", type: "account_number", max: 34 }),
      f("currency", "Currency of the account", { group: "Bank", ...CCY() })
    ]
  },
  // ---------------- mobile money
  {
    id: "mobile_money_africa", code: "momo_africa", name: "Mobile money (Africa)", kind: "mobile_money", region: "Africa",
    summary: "M-Pesa, MTN MoMo, Airtel Money, Orange Money and others.",
    instructions: "Use the number registered in your own name. The name must match the name on the mobile money account.", fee_note: "The mobile operator may charge a cash-in fee.",
    fields: [
      f("account_name", "Name registered on the account", { group: "Account", max: 80 }),
      f("operator", "Mobile money provider", { group: "Account", type: "select", options: opt("M-Pesa", "MTN MoMo", "Airtel Money", "Orange Money", "Vodacom", "Tigo Pesa", "Wave", "Moov Money", "Other") }),
      f("phone", "Mobile number", { group: "Account", type: "phone", max: 20, placeholder: "+254 712 345 678", help: "Include the country code." }),
      f("country", "Country", { group: "Account", type: "country", max: 2 })
    ]
  },
  {
    id: "mobile_money_asia", code: "momo_asia", name: "Mobile wallet (Asia)", kind: "mobile_money", region: "Asia",
    summary: "bKash, Nagad, GCash, Maya, Dana, GoPay, Paytm, UPI and others.",
    instructions: "Use the number or ID registered in your own name.", fee_note: "The provider may charge a fee.",
    fields: [
      f("account_name", "Name registered on the account", { group: "Account", max: 80 }),
      f("operator", "Provider", { group: "Account", type: "select", options: opt("bKash", "Nagad", "GCash", "Maya", "Dana", "GoPay", "OVO", "Paytm", "PhonePe", "UPI", "Easypaisa", "JazzCash", "Momo (Vietnam)", "Other") }),
      f("phone", "Mobile number", { group: "Account", type: "phone", max: 20, placeholder: "+880 17 1234 5678" }),
      f("upi_id", "UPI ID", { group: "Account", required: false, max: 60, help: "Only for UPI or PhonePe, for example name@bank." }),
      f("country", "Country", { group: "Account", type: "country", max: 2 })
    ]
  },
  {
    id: "mobile_money_latam", code: "pix_latam", name: "Instant payment (Brazil PIX and Latin America)", kind: "mobile_money", region: "Latin America",
    summary: "PIX keys and similar instant-payment IDs.", instructions: "Enter the PIX key registered in your own name, exactly as saved in your bank app.", fee_note: "Instant payments are normally free.",
    fields: [
      f("account_name", "Name on the account", { group: "Account", max: 80 }),
      f("key_type", "Key type", { group: "Account", type: "select", options: opt(["cpf", "CPF / CNPJ"], ["email", "Email"], ["phone", "Phone"], ["random", "Random key"]) }),
      f("pix_key", "PIX key", { group: "Account", max: 80 }),
      f("country", "Country", { group: "Account", type: "country", max: 2 })
    ]
  },
  // ---------------- wallets
  {
    id: "wallet_paypal", code: "paypal", name: "PayPal", kind: "wallet", region: "Worldwide", summary: "Pay to a PayPal email address.", instructions: "Use the email address of your PayPal account. It must be able to receive payments in US dollars.", fee_note: "PayPal may charge a fee to receive or convert.",
    fields: [f("email", "PayPal email", { type: "email", max: 120 }), f("account_name", "Name on the PayPal account", { max: 80 }), f("country", "Country", { type: "country", max: 2 })]
  },
  {
    id: "wallet_wise", code: "wise", name: "Wise", kind: "wallet", region: "Worldwide", summary: "Pay to a Wise account by email.", instructions: "Use the email of your Wise account. Wise converts to your local currency at the mid-market rate.", fee_note: "Wise charges a small conversion fee.",
    fields: [f("email", "Wise email", { type: "email", max: 120 }), f("account_name", "Name on the Wise account", { max: 80 }), f("currency", "Preferred currency", { ...CCY(["USD", "EUR", "GBP", "AUD", "CAD", "INR", "SGD", "BRL", "MXN", "PHP", "PLN", "NGN", "KES"]), required: false })]
  },
  {
    id: "wallet_payoneer", code: "payoneer", name: "Payoneer", kind: "wallet", region: "Worldwide", summary: "Pay to a Payoneer account.", instructions: "Use the email of your Payoneer account, and your Payoneer ID if you have it.", fee_note: "Payoneer may charge a fee.",
    fields: [f("email", "Payoneer email", { type: "email", max: 120 }), f("payoneer_id", "Payoneer ID", { required: false, max: 30 }), f("account_name", "Name on the account", { max: 80 })]
  },
  {
    id: "wallet_skrill", code: "skrill", name: "Skrill / Neteller", kind: "wallet", region: "Worldwide", summary: "Pay to a Skrill or Neteller account.", instructions: "Use the email address of your account.", fee_note: "The provider may charge a fee.",
    fields: [f("provider", "Provider", { type: "select", options: opt("Skrill", "Neteller") }), f("email", "Account email", { type: "email", max: 120 }), f("account_name", "Name on the account", { max: 80 })]
  },
  {
    id: "wallet_generic", code: "wallet_other", name: "Other online wallet", kind: "wallet", region: "Worldwide", summary: "Any other wallet that pays by email, phone or account ID.", instructions: "Enter the wallet name and the ID or email it uses to receive payments.", fee_note: "",
    fields: [f("provider", "Wallet name", { max: 60 }), f("wallet_id", "Wallet ID, email or phone", { max: 120 }), f("account_name", "Name on the wallet", { max: 80 }), f("country", "Country", { type: "country", max: 2 })]
  },
  // ---------------- crypto
  {
    id: "crypto_usdt", code: "usdt", name: "USDT (Tether)", kind: "crypto", region: "Worldwide", summary: "Stablecoin payout. Validates the address for the network you choose.", instructions: "Choose the network first, then paste your deposit address. Double-check the network: a transfer on the wrong network is usually lost.", fee_note: "Network fees are paid by the sender unless staff say otherwise.",
    fields: cryptoFields(STABLES, "usdt")
  },
  {
    id: "crypto_usdc", code: "usdc", name: "USDC", kind: "crypto", region: "Worldwide", summary: "Stablecoin payout on common networks.", instructions: "Choose the network first, then paste your deposit address. USDC addresses on EVM networks look the same, so the network matters.", fee_note: "Network fees are paid by the sender unless staff say otherwise.",
    fields: cryptoFields(["erc20", "polygon", "solana", "arbitrum", "base", "bep20"], "usdc")
  },
  {
    id: "crypto_bitcoin", code: "btc", name: "Bitcoin (BTC)", kind: "crypto", region: "Worldwide", summary: "Bitcoin to a wallet or exchange address.", instructions: "Paste a Bitcoin address that starts with 1, 3 or bc1.", fee_note: "Network fees apply.",
    fields: [f("address", "Bitcoin address", { group: "Wallet", type: "crypto_address", network: "bitcoin", max: 100, help: "Copy and paste it. Do not type it." }), f("memo", "Exchange note (optional)", { group: "Wallet", required: false, max: 40 })]
  },
  {
    id: "crypto_multi", code: "crypto", name: "Cryptocurrency (choose coin and network)", kind: "crypto", region: "Worldwide", summary: "One method for several coins: partner picks the coin, the network and pastes the address.", instructions: "Choose the coin and its network, then paste your address. Check the network twice.", fee_note: "Network fees apply.",
    fields: cryptoFields(["trc20", "erc20", "bep20", "polygon", "solana", "bitcoin", "litecoin", "xrp", "ton", "doge", "arbitrum", "base"])
  },
  // ---------------- other
  {
    id: "other_cheque", code: "cheque", name: "Cheque or other (by post)", kind: "other", region: "Special cases", summary: "A payee name and postal address, for the rare partner who cannot use anything else.", instructions: "Use only if staff have agreed it with you. Delivery times vary by country.", fee_note: "Postal delivery can take several weeks.",
    fields: [f("payee_name", "Payee name", { max: 80 }), f("address1", "Address line 1", { max: 100 }), f("address2", "Address line 2", { required: false, max: 100 }), f("city", "City", { max: 60 }), f("region", "State, province or region", { required: false, max: 60 }), f("postal", "Postal code", { required: false, max: 20 }), f("country", "Country", { type: "country", max: 2 }), f("notes", "Notes for the payments team", { type: "textarea", required: false, max: 300 })]
  }
];

/** The set "Install recommended" adds: one good option per kind that covers most of the world. */
export const RECOMMENDED = ["bank_wire_international", "bank_sepa", "bank_us_ach", "mobile_money_africa", "wallet_paypal", "wallet_wise", "crypto_usdt"];

export const getTemplate = (id) => TEMPLATES.find((t) => t.id === id) || null;

/** The values to create a method from a template (the field list is validated here, the same way a hand-written one is). */
export function templateToMethod(t, overrides = {}) {
  const checked = validateFieldList(t.fields);
  if (!checked.ok) return { ok: false, error: checked.error };
  return { ok: true, method: { code: overrides.code || t.code, name: overrides.name || t.name, kind: t.kind, fields: checked.fields, feeNote: overrides.feeNote ?? t.fee_note ?? "", instructions: overrides.instructions ?? t.instructions ?? "" } };
}

/** Templates grouped by kind, in the order staff expect to read them. */
export function templatesByKind() {
  return ["bank", "mobile_money", "wallet", "crypto", "other"].map((kind) => ({ kind, label: KIND_LABEL[kind], items: TEMPLATES.filter((t) => t.kind === kind) })).filter((g) => g.items.length);
}
