// Partner Ads: CSV for referrals (partners and staff). Same rules as the other exports: formula-safe cells (csvCell), plain-dollar money, one header row.
// The partner files carry the same shortened names the partner page shows; staff files carry names and emails like the staff pages do.
import { csvRow, csvMoney } from "./payouts.js";
import { percentText } from "./referrals.js";
import { maskName } from "../views/pages/adnet-partner-referrals.js";

export const EXPORT_MAX = 5000;
const day = (t) => String(t || "").slice(0, 10);
const build = (head, rows) => `\uFEFF${csvRow(head)}${rows.map(csvRow).join("")}`;
const COMM = { credited: "paid", clawed_back: "taken back", clawback_review: "taken back (being settled)" };

export const partnerReferredCsv = (rows) => build(["Partner", "Joined (UTC)", "Status", "Being checked", "Your commission (USD)"],
  rows.map((r) => [maskName(r.display_name), day(r.referred_at), r.status, r.referral_review ? "yes" : "no", csvMoney(r.commission_micro)]));

export const partnerCommissionsCsv = (rows) => build(["Date (UTC)", "Partner", "Their earning (USD)", "Rate", "Commission (USD)", "Status"],
  rows.map((c) => [day(c.created_at), maskName(c.referred_name), csvMoney(c.base_micro), percentText(c.rate_bps), c.status === "credited" ? csvMoney(c.amount_micro) : `-${csvMoney(c.amount_micro)}`, COMM[c.status] || c.status]));

export const staffReferrersCsv = (rows) => build(["Referrer", "Email", "Code", "Referred partners", "Active partners", "Link visits (30 days)", "Commission earned (USD)", "Own rate", "Own tiers", "Blocked"],
  rows.map((r) => [r.display_name, r.email, r.referral_code || "", r.referred, r.active, r.visits30, csvMoney(r.earned), r.referral_rate_bps === null || r.referral_rate_bps === undefined ? "" : percentText(r.referral_rate_bps), r.referral_tiers || "", r.referral_blocked ? "yes" : "no"]));

export const staffRelationshipsCsv = (rows) => build(["Partner", "Email", "Status", "Referred by", "Joined (UTC)", "Held for review", "Commission so far (USD)"],
  rows.map((r) => [r.display_name, r.email, r.status, r.referrer_name || "", day(r.referred_at), r.referral_review ? "yes" : "no", csvMoney(r.commission_micro)]));

export const staffCommissionsCsv = (rows) => build(["Date (UTC)", "Referrer", "Referred partner", "Their earning (USD)", "Rate", "Commission (USD)", "Status", "Earning id"],
  rows.map((c) => [day(c.created_at), c.referrer_name || c.referrer_id, c.referred_name || c.referred_id, csvMoney(c.base_micro), percentText(c.rate_bps), csvMoney(c.amount_micro), COMM[c.status] || c.status, c.visit_id]));
