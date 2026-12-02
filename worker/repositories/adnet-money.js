// Partner Ads, phase 4: SQL for tiers, rates, agreements, budgets, earnings and the ledger (all in ADS_DB).
// The money-moving statements are written as guarded batches: every statement re-checks the state it expects, so two requests that arrive
// together cannot both succeed, and a statement that no longer applies does nothing. A D1 batch is one transaction.
import { auditStatement } from "./adnet.js";

const rows = async (stmt) => (await stmt.all()).results || [];
const uid = () => crypto.randomUUID();
const changed = (r) => Number(r?.meta?.changes || 0);

// ---------- tiers and country assignments
export const listTiers = (db) => rows(db.prepare(`SELECT * FROM adnet_tiers ORDER BY sort, id`));
/** Which tiers partners may see (display only). Before the migration is applied every tier shows. */
export const tierVisibility = async (db) => { try { return new Map((await rows(db.prepare(`SELECT id, partner_visible FROM adnet_tiers`))).map((t) => [t.id, Number(t.partner_visible) !== 0])); } catch (_) { return new Map(); } };
export async function setTierVisible(db, { id, visible }, a) {
  const old = (await tierVisibility(db)).get(id);
  if (old === undefined) return false;
  await db.batch([
    db.prepare(`UPDATE adnet_tiers SET partner_visible = ? WHERE id = ?`).bind(visible ? 1 : 0, id),
    auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "tier.visibility", entityType: "tier", entityId: id, oldValue: old ? "shown" : "hidden", newValue: visible ? "shown" : "hidden", requestId: a.requestId })
  ]);
  return true;
}
export const listCountryTiers = (db) => rows(db.prepare(`SELECT country, tier_id FROM adnet_country_tiers ORDER BY tier_id, country`));
export const getCountryTier = async (db, country) => (await db.prepare(`SELECT tier_id FROM adnet_country_tiers WHERE country = ?`).bind(country).first())?.tier_id || null;
export async function setCountryTier(db, { country, tierId }, a) {
  const old = await getCountryTier(db, country);
  await db.batch([
    db.prepare(`INSERT INTO adnet_country_tiers (country, tier_id) VALUES (?, ?) ON CONFLICT(country) DO UPDATE SET tier_id = excluded.tier_id`).bind(country, tierId),
    auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "country_tier.set", entityType: "country_tier", entityId: country, oldValue: old, newValue: tierId, requestId: a.requestId })
  ]);
}
export async function removeCountryTier(db, country, a) {
  const old = await getCountryTier(db, country); if (!old) return false;
  await db.batch([db.prepare(`DELETE FROM adnet_country_tiers WHERE country = ?`).bind(country), auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "country_tier.remove", entityType: "country_tier", entityId: country, oldValue: old, requestId: a.requestId })]);
  return true;
}

// ---------- rate rules (never edited: retire and add)
export async function addRateRule(db, r, a) {
  const id = uid();
  try {
    await db.batch([
      db.prepare(`INSERT INTO adnet_rate_rules (id, scope, scope_id, target_kind, target_value, amount_micro, effective_from, effective_to, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, r.scope, r.scopeId || "", r.kind, r.value || "", r.amountMicro, r.from, r.to || null, String(a.actorId)),
      auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "rate.add", entityType: "rate_rule", entityId: id, newValue: `${r.scope}${r.scopeId ? `:${r.scopeId}` : ""} ${r.kind}${r.value ? ` ${r.value}` : ""} = ${r.amountMicro} from ${r.from}`, requestId: a.requestId })
    ]);
    return id;
  } catch (e) { throw e; }
}
export async function retireRateRule(db, id, a) {
  const r = await db.batch([
    db.prepare(`UPDATE adnet_rate_rules SET status = 'retired', retired_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'active'`).bind(id),
    auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "rate.retire", entityType: "rate_rule", entityId: id, newValue: "retired", requestId: a.requestId })
  ]);
  return changed(r[0]) === 1;
}
export const listRateRules = (db, { activeOnly = false } = {}) => rows(db.prepare(`SELECT * FROM adnet_rate_rules ${activeOnly ? "WHERE status = 'active'" : ""} ORDER BY scope, scope_id, target_kind, target_value, effective_from DESC`));
/** Active rules in force at `at` (a 'YYYY-MM-DD' day) for this campaign, this agreement version and the global list, newest first. */
export const rulesInForce = (db, { campaignId, versionId, at }) => rows(db.prepare(
  `SELECT * FROM adnet_rate_rules WHERE status = 'active' AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?)
   AND ((scope = 'campaign' AND scope_id = ?) OR (scope = 'agreement' AND scope_id = ?) OR scope = 'global') ORDER BY effective_from DESC, created_at DESC, id`).bind(at, at, campaignId, versionId || "-"));
export const agreementTierFor = async (db, versionId, country) => (versionId ? (await db.prepare(`SELECT tier_id FROM adnet_agreement_tiers WHERE version_id = ? AND country = ?`).bind(versionId, country).first())?.tier_id : null) || null;
export const setAgreementTier = (db, { versionId, country, tierId }) => db.prepare(`INSERT INTO adnet_agreement_tiers (version_id, country, tier_id) VALUES (?, ?, ?) ON CONFLICT(version_id, country) DO UPDATE SET tier_id = excluded.tier_id`).bind(versionId, country, tierId).run();
export const listAgreementTiers = (db, versionId) => rows(db.prepare(`SELECT country, tier_id FROM adnet_agreement_tiers WHERE version_id = ? ORDER BY country`).bind(versionId));

// ---------- agreements
export async function createAgreement(db, { id, name, partnerId }, a) {
  await db.batch([db.prepare(`INSERT INTO adnet_agreements (id, name, partner_id) VALUES (?, ?, ?)`).bind(id, name, partnerId || null), auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "agreement.create", entityType: "agreement", entityId: id, newValue: partnerId ? `custom for ${partnerId}` : "standard", requestId: a.requestId })]);
}
export const getAgreement = (db, id) => db.prepare(`SELECT * FROM adnet_agreements WHERE id = ?`).bind(id).first();
export const standardAgreement = (db) => db.prepare(`SELECT * FROM adnet_agreements WHERE partner_id IS NULL ORDER BY created_at LIMIT 1`).first();
export const listAgreements = (db) => rows(db.prepare(`SELECT a.*, p.display_name AS partner_name, (SELECT MAX(version) FROM adnet_agreement_versions v WHERE v.agreement_id = a.id) AS latest_version FROM adnet_agreements a LEFT JOIN adnet_partners p ON p.id = a.partner_id ORDER BY a.created_at DESC`));
export const listVersions = (db, agreementId) => rows(db.prepare(`SELECT v.*, (SELECT COUNT(*) FROM adnet_partner_agreements pa WHERE pa.version_id = v.id) AS accepted_by FROM adnet_agreement_versions v WHERE v.agreement_id = ? ORDER BY v.version DESC`).bind(agreementId));
export const getVersion = (db, id) => db.prepare(`SELECT v.*, a.partner_id AS agreement_partner_id, a.name AS agreement_name FROM adnet_agreement_versions v JOIN adnet_agreements a ON a.id = v.agreement_id WHERE v.id = ?`).bind(id).first();
export async function addDraftVersion(db, { agreementId, title, body }, a) {
  const id = uid();
  await db.batch([
    db.prepare(`INSERT INTO adnet_agreement_versions (id, agreement_id, version, title, body) SELECT ?, ?, COALESCE(MAX(version), 0) + 1, ?, ? FROM adnet_agreement_versions WHERE agreement_id = ?`).bind(id, agreementId, title, body, agreementId),
    auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "agreement.draft", entityType: "agreement", entityId: agreementId, newValue: id, requestId: a.requestId })
  ]);
  return id;
}
export const updateDraft = async (db, { id, title, body }) => changed(await db.prepare(`UPDATE adnet_agreement_versions SET title = ?, body = ? WHERE id = ? AND status = 'draft'`).bind(title, body, id).run()) === 1;
/** Publishes a draft and retires the previously published version of the same agreement, in one batch. */
export async function publishVersion(db, { id, agreementId }, a) {
  const r = await db.batch([
    db.prepare(`UPDATE adnet_agreement_versions SET status = 'retired' WHERE agreement_id = ? AND status = 'published' AND EXISTS (SELECT 1 FROM adnet_agreement_versions WHERE id = ? AND status = 'draft')`).bind(agreementId, id),
    db.prepare(`UPDATE adnet_agreement_versions SET status = 'published', published_at = CURRENT_TIMESTAMP, published_by = ? WHERE id = ? AND status = 'draft'`).bind(String(a.actorId), id),
    auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "agreement.publish", entityType: "agreement", entityId: agreementId, newValue: id, requestId: a.requestId })
  ]);
  return changed(r[1]) === 1;
}
export const currentStandardVersion = (db) => db.prepare(`SELECT v.* FROM adnet_agreement_versions v JOIN adnet_agreements a ON a.id = v.agreement_id WHERE a.partner_id IS NULL AND v.status = 'published' ORDER BY v.version DESC LIMIT 1`).first();
export const hasAccepted = async (db, partnerId, versionId) => !!(await db.prepare(`SELECT 1 AS x FROM adnet_partner_agreements WHERE partner_id = ? AND version_id = ?`).bind(partnerId, versionId).first());
export async function acceptVersion(db, { partnerId, versionId, ipHash, requestId }) {
  const r = await db.batch([
    db.prepare(`INSERT OR IGNORE INTO adnet_partner_agreements (partner_id, version_id, ip_hash) SELECT ?, id, ? FROM adnet_agreement_versions WHERE id = ? AND status = 'published'`).bind(partnerId, ipHash || null, versionId),
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, new_value, request_id) SELECT 'partner', ?, 'agreement.accept', 'agreement_version', ?, ?, ? WHERE EXISTS (SELECT 1 FROM adnet_partner_agreements WHERE partner_id = ? AND version_id = ?) AND (SELECT changes()) = 1`).bind(partnerId, versionId, partnerId, requestId || null, partnerId, versionId)
  ]);
  return changed(r[0]) === 1;
}
/** The version whose rates apply to this partner: a custom deal they accepted, else the standard terms they accepted. */
export const acceptedVersionForRates = (db, partnerId) => db.prepare(
  `SELECT v.id FROM adnet_partner_agreements pa JOIN adnet_agreement_versions v ON v.id = pa.version_id JOIN adnet_agreements a ON a.id = v.agreement_id
   WHERE pa.partner_id = ? AND v.status != 'draft' AND (a.partner_id = ? OR a.partner_id IS NULL) ORDER BY (a.partner_id IS NULL), pa.accepted_at DESC, v.version DESC LIMIT 1`).bind(partnerId, partnerId).first();
export const listAcceptances = (db, versionId) => rows(db.prepare(`SELECT pa.accepted_at, p.id AS partner_id, p.display_name FROM adnet_partner_agreements pa JOIN adnet_partners p ON p.id = pa.partner_id WHERE pa.version_id = ? ORDER BY pa.accepted_at DESC LIMIT 100`).bind(versionId));
/** Published versions a partner could still accept: the current standard one, and any custom one made for them. */
export const offeredVersions = (db, partnerId) => rows(db.prepare(
  `SELECT v.*, a.name AS agreement_name, a.partner_id AS agreement_partner_id, EXISTS (SELECT 1 FROM adnet_partner_agreements pa WHERE pa.partner_id = ? AND pa.version_id = v.id) AS accepted
   FROM adnet_agreement_versions v JOIN adnet_agreements a ON a.id = v.agreement_id WHERE v.status = 'published' AND (a.partner_id IS NULL OR a.partner_id = ?) ORDER BY a.partner_id IS NULL DESC, v.version DESC`).bind(partnerId, partnerId));

// ---------- budgets and limits
export const listBudgets = (db) => rows(db.prepare(`SELECT b.*, (SELECT COALESCE(SUM(c.spent_micro), 0) FROM adnet_limit_counters c WHERE c.counter_key LIKE b.scope || ':' || b.scope_id || ':' || b.period || ':%' AND b.scope_id != '*') AS spent_micro FROM adnet_budgets b WHERE b.status = 'active' ORDER BY b.scope, b.scope_id, b.period`));
export async function addBudget(db, b, a) {
  const id = uid();
  try {
    await db.batch([db.prepare(`INSERT INTO adnet_budgets (id, scope, scope_id, period, cap_micro, cap_visits, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(id, b.scope, b.scopeId, b.period, b.capMicro ?? null, b.capVisits ?? null, String(a.actorId)),
      auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "budget.add", entityType: "budget", entityId: id, newValue: `${b.scope}:${b.scopeId} ${b.period} money=${b.capMicro ?? "-"} visits=${b.capVisits ?? "-"}`, requestId: a.requestId })]);
    return id;
  } catch (e) { if (/unique|constraint/i.test(String(e?.message))) return null; throw e; }
}
export async function retireBudget(db, id, a) {
  const r = await db.batch([db.prepare(`UPDATE adnet_budgets SET status = 'retired' WHERE id = ? AND status = 'active'`).bind(id), auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "budget.retire", entityType: "budget", entityId: id, newValue: "retired", requestId: a.requestId })]);
  return changed(r[0]) === 1;
}
export const campaignHasBudget = async (db, campaignId) => !!(await db.prepare(`SELECT 1 AS x FROM adnet_budgets WHERE scope = 'campaign' AND scope_id = ? AND status = 'active'`).bind(campaignId).first());
export const applicableBudgets = (db, { campaignId, siteId, partnerId }) => rows(db.prepare(
  `SELECT * FROM adnet_budgets WHERE status = 'active' AND ((scope = 'campaign' AND scope_id = ?) OR (scope = 'site' AND scope_id IN (?, '*')) OR (scope = 'partner' AND scope_id IN (?, '*')) OR (scope = 'global' AND scope_id = '*'))`).bind(campaignId, siteId, partnerId));
export const getCounters = async (db, keys) => {
  if (!keys.length) return new Map();
  const r = await rows(db.prepare(`SELECT counter_key, spent_micro, visits FROM adnet_limit_counters WHERE counter_key IN (${keys.map(() => "?").join(",")})`).bind(...keys));
  return new Map(r.map((x) => [x.counter_key, { spent: Number(x.spent_micro), visits: Number(x.visits) }]));
};

// ---------- earnings
export const getEarning = (db, visitId) => db.prepare(`SELECT * FROM adnet_earnings WHERE visit_id = ?`).bind(visitId).first();
export const recordNoEarning = (db, e) => db.prepare(`INSERT OR IGNORE INTO adnet_earnings (visit_id, partner_id, campaign_id, site_id, amount_micro, rate_rule, state, reason) VALUES (?, ?, ?, ?, 0, ?, 'none', ?)`).bind(e.visitId, e.partnerId, e.campaignId, e.siteId, e.rateRule || null, e.reason).run();

/**
 * Reserves the budget and records the pending earning in ONE batch, only if every applicable cap still has room at that moment:
 *   counters rows exist -> earning row (only if no earning exists for the visit AND all caps hold) -> ledger row and counter updates (only if THIS batch created the earning).
 * The earning row's primary key makes "a visit is paid once" a database rule. Returns true when the earning was created.
 */
export async function reserveEarning(db, e) {
  const batchId = uid();
  const keys = e.budgets.map((b) => b.key);
  const caps = []; const capArgs = [];
  for (const b of e.budgets) {
    if (b.capMicro != null) { caps.push(`COALESCE((SELECT spent_micro FROM adnet_limit_counters WHERE counter_key = ?), 0) + ? <= ?`); capArgs.push(b.key, e.amountMicro, b.capMicro); }
    if (b.capVisits != null) { caps.push(`COALESCE((SELECT visits FROM adnet_limit_counters WHERE counter_key = ?), 0) + 1 <= ?`); capArgs.push(b.key, b.capVisits); }
  }
  const mine = `EXISTS (SELECT 1 FROM adnet_earnings WHERE visit_id = ? AND batch_id = ?)`;
  const stmts = [
    ...keys.map((k) => db.prepare(`INSERT OR IGNORE INTO adnet_limit_counters (counter_key) VALUES (?)`).bind(k)),
    db.prepare(`INSERT OR IGNORE INTO adnet_earnings (visit_id, partner_id, campaign_id, site_id, amount_micro, rate_rule, state, hold_until, batch_id, counter_keys)
      SELECT ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM adnet_earnings WHERE visit_id = ?)${caps.length ? ` AND ${caps.join(" AND ")}` : ""}`)
      .bind(e.visitId, e.partnerId, e.campaignId, e.siteId, e.amountMicro, e.rateRule, e.holdUntil, batchId, keys.join(","), e.visitId, ...capArgs),
    db.prepare(`INSERT INTO adnet_ledger (partner_id, bucket, amount_micro, kind, visit_id, campaign_id, ref, actor) SELECT ?, 'pending', ?, 'earn', ?, ?, ?, 'system' WHERE ${mine}`).bind(e.partnerId, e.amountMicro, e.visitId, e.campaignId, batchId, e.visitId, batchId),
    ...keys.map((k) => db.prepare(`UPDATE adnet_limit_counters SET spent_micro = spent_micro + ?, visits = visits + 1 WHERE counter_key = ? AND ${mine}`).bind(e.amountMicro, k, e.visitId, batchId))
  ];
  const r = await db.batch(stmts);
  return changed(r[keys.length]) === 1;
}

/** Pending -> available. Both ledger rows and the state change only happen if the earning is still pending. */
export async function releaseHold(db, e) {
  const still = `(SELECT state FROM adnet_earnings WHERE visit_id = ?) = 'pending'`;
  const r = await db.batch([
    db.prepare(`INSERT INTO adnet_ledger (partner_id, bucket, amount_micro, kind, visit_id, campaign_id, ref, actor) SELECT ?, 'pending', ?, 'hold_release', ?, ?, ?, 'system' WHERE ${still}`).bind(e.partner_id, -e.amount_micro, e.visit_id, e.campaign_id, e.visit_id, e.visit_id),
    db.prepare(`INSERT INTO adnet_ledger (partner_id, bucket, amount_micro, kind, visit_id, campaign_id, ref, actor) SELECT ?, 'available', ?, 'hold_release', ?, ?, ?, 'system' WHERE ${still}`).bind(e.partner_id, e.amount_micro, e.visit_id, e.campaign_id, e.visit_id, e.visit_id),
    db.prepare(`UPDATE adnet_earnings SET state = 'approved', released_at = CURRENT_TIMESTAMP WHERE visit_id = ? AND state = 'pending'`).bind(e.visit_id)
  ]);
  return changed(r[2]) === 1;
}

/** Reverses an earning that sits in `from` ('pending' or 'approved'): gives the budget back, takes the money out of the bucket it is in. */
export async function reverseEarning(db, e, { reason, actor, requestId }) {
  // payout_id IS NULL: money that is part of a payout is settled through the payout (reject it) or an adjustment (if already paid), never silently reversed.
  const guard = `(SELECT state FROM adnet_earnings WHERE visit_id = ? AND payout_id IS NULL) = ?`;
  const keys = String(e.counter_keys || "").split(",").filter(Boolean);
  const bucket = e.from === "pending" ? "pending" : "available";
  const r = await db.batch([
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, reason, request_id) SELECT ?, ?, 'earning.reverse', 'visit', ?, ?, 'reversed', ?, ? WHERE ${guard}`).bind(actor.type, String(actor.id), e.visit_id, e.from, reason || null, requestId || null, e.visit_id, e.from),
    ...keys.map((k) => db.prepare(`UPDATE adnet_limit_counters SET spent_micro = MAX(spent_micro - ?, 0), visits = MAX(visits - 1, 0) WHERE counter_key = ? AND ${guard}`).bind(e.amount_micro, k, e.visit_id, e.from)),
    db.prepare(`INSERT INTO adnet_ledger (partner_id, bucket, amount_micro, kind, visit_id, campaign_id, ref, reason, actor) SELECT ?, ?, ?, 'reversal', ?, ?, ?, ?, ? WHERE ${guard}`).bind(e.partner_id, bucket, -e.amount_micro, e.visit_id, e.campaign_id, e.visit_id, reason || null, `${actor.type}:${actor.id}`, e.visit_id, e.from),
    db.prepare(`UPDATE adnet_earnings SET state = 'reversed', reversed_at = CURRENT_TIMESTAMP, reason = ? WHERE visit_id = ? AND state = ? AND payout_id IS NULL`).bind(reason || null, e.visit_id, e.from),
    db.prepare(`UPDATE adnet_visits SET status = 'reversed', reason = ? WHERE id = ? AND EXISTS (SELECT 1 FROM adnet_earnings WHERE visit_id = ? AND state = 'reversed')`).bind(reason || "reversed", e.visit_id, e.visit_id)
  ]);
  return changed(r[keys.length + 2]) === 1;
}

export const listQualifiedWithoutEarning = (db, limit) => rows(db.prepare(`SELECT v.id FROM adnet_visits v LEFT JOIN adnet_earnings e ON e.visit_id = v.id WHERE v.status = 'qualified' AND e.visit_id IS NULL ORDER BY v.rowid LIMIT ?`).bind(limit));
export const listDueHolds = (db, nowStr, limit) => rows(db.prepare(
  `SELECT e.* FROM adnet_earnings e JOIN adnet_visits v ON v.id = e.visit_id JOIN adnet_partners p ON p.id = e.partner_id WHERE e.state = 'pending' AND e.hold_until <= ? AND v.status = 'qualified' AND p.status = 'approved' ORDER BY e.hold_until LIMIT ?`).bind(nowStr, limit));
export const listPartnerEarnings = (db, partnerId, states) => rows(db.prepare(`SELECT * FROM adnet_earnings WHERE partner_id = ? AND state IN (${states.map(() => "?").join(",")})`).bind(partnerId, ...states));
/** Other partners' earnings for the same network on the same site since `since` that arrived earlier than this visit. */
export const earlierEarningsFromNetwork = (db, v, sinceStr) => rows(db.prepare(
  `SELECT e.visit_id, e.state, e.partner_id, e.amount_micro, e.counter_keys, e.campaign_id FROM adnet_earnings e JOIN adnet_visits o ON o.id = e.visit_id
   WHERE o.site_id = ? AND (o.ip_hash = ? OR o.ip_hash = ?) AND e.partner_id != ? AND e.state IN ('pending', 'approved') AND e.amount_micro > 0 AND o.clicked_at >= ? AND o.rowid < (SELECT rowid FROM adnet_visits WHERE id = ?)`).bind(v.site_id, v.ip_hash, v.ip_hash_prev || v.ip_hash, v.partner_id, sinceStr, v.id));

// ---------- balances and ledger views
export async function balances(db, partnerId) {
  const out = { pending: 0, available: 0, in_payout: 0, paid: 0 };
  for (const r of await rows(db.prepare(`SELECT bucket, COALESCE(SUM(amount_micro), 0) AS s FROM adnet_ledger WHERE partner_id = ? GROUP BY bucket`).bind(partnerId))) out[r.bucket] = Number(r.s);
  return out;
}
export async function allBalances(db, { limit, offset }) {
  const total = Number((await db.prepare(`SELECT COUNT(DISTINCT partner_id) AS n FROM adnet_ledger`).first()).n);
  return { total, rows: await rows(db.prepare(`SELECT l.partner_id, p.display_name, p.email,
      COALESCE(SUM(CASE WHEN l.bucket = 'pending' THEN l.amount_micro END), 0) AS pending, COALESCE(SUM(CASE WHEN l.bucket = 'available' THEN l.amount_micro END), 0) AS available,
      COALESCE(SUM(CASE WHEN l.bucket = 'in_payout' THEN l.amount_micro END), 0) AS in_payout, COALESCE(SUM(CASE WHEN l.bucket = 'paid' THEN l.amount_micro END), 0) AS paid
    FROM adnet_ledger l LEFT JOIN adnet_partners p ON p.id = l.partner_id GROUP BY l.partner_id ORDER BY available DESC, pending DESC LIMIT ? OFFSET ?`).bind(limit, offset)) };
}
export const listLedger = (db, { partnerId, limit, offset }) => rows(db.prepare(`SELECT id, at, partner_id, bucket, amount_micro, kind, visit_id, campaign_id, reason FROM adnet_ledger ${partnerId ? "WHERE partner_id = ?" : ""} ORDER BY id DESC LIMIT ? OFFSET ?`).bind(...(partnerId ? [partnerId] : []), limit, offset));
export async function campaignEarned(db, campaignId) {
  const r = await db.prepare(`SELECT COALESCE(SUM(CASE WHEN state = 'pending' THEN amount_micro END), 0) AS pending, COALESCE(SUM(CASE WHEN state = 'approved' THEN amount_micro END), 0) AS approved FROM adnet_earnings WHERE campaign_id = ?`).bind(campaignId).first();
  return { pending: Number(r.pending), approved: Number(r.approved) };
}
export async function partnerEarnedByCampaign(db, partnerId) {
  return rows(db.prepare(`SELECT e.campaign_id, c.name, COALESCE(SUM(CASE WHEN e.state = 'pending' THEN e.amount_micro END), 0) AS pending, COALESCE(SUM(CASE WHEN e.state = 'approved' THEN e.amount_micro END), 0) AS approved, COUNT(CASE WHEN e.amount_micro > 0 AND e.state IN ('pending','approved') THEN 1 END) AS visits
    FROM adnet_earnings e JOIN adnet_campaigns c ON c.id = e.campaign_id WHERE e.partner_id = ? GROUP BY e.campaign_id ORDER BY approved DESC, pending DESC LIMIT 100`).bind(partnerId));
}
export const earningReasons = (db, partnerId) => rows(db.prepare(`SELECT reason, COUNT(*) AS n FROM adnet_earnings WHERE partner_id = ? AND state = 'none' GROUP BY reason ORDER BY n DESC`).bind(partnerId));

// ---------- partner exports and period totals (all scoped by partner id; times are UTC "YYYY-MM-DD HH:MM:SS")
export const EXPORT_MAX = 20000;
/** One row per earning decision made in the period: what each visit earned (or why it earned nothing). */
export const exportEarnings = (db, { partnerId, since, until, campaignId = "", limit = EXPORT_MAX }) => rows(db.prepare(
  `SELECT e.visit_id, e.created_at, e.state, e.amount_micro, e.reason, e.hold_until, e.released_at, e.reversed_at, c.name AS campaign_name, v.country, v.clicked_at
   FROM adnet_earnings e LEFT JOIN adnet_campaigns c ON c.id = e.campaign_id LEFT JOIN adnet_visits v ON v.id = e.visit_id
   WHERE e.partner_id = ? AND e.created_at >= ? AND e.created_at < ?${campaignId ? " AND e.campaign_id = ?" : ""} ORDER BY e.created_at, e.visit_id LIMIT ?`).bind(partnerId, since, until, ...(campaignId ? [campaignId] : []), limit));
/** Every ledger movement of the partner in the period (add-only history of the balance). */
export const exportLedger = (db, { partnerId, since, until, campaignId = "", limit = EXPORT_MAX }) => rows(db.prepare(
  `SELECT l.id, l.at, l.bucket, l.amount_micro, l.kind, l.visit_id, l.reason, c.name AS campaign_name
   FROM adnet_ledger l LEFT JOIN adnet_campaigns c ON c.id = l.campaign_id WHERE l.partner_id = ? AND l.at >= ? AND l.at < ?${campaignId ? " AND l.campaign_id = ?" : ""} ORDER BY l.id LIMIT ?`).bind(partnerId, since, until, ...(campaignId ? [campaignId] : []), limit));
/** What happened to the partner's money in the period: earned, reversed, released from hold, paid out. */
export async function periodTotals(db, { partnerId, since, until, campaignId = "" }) {
  const out = { earned: 0, reversed: 0, released: 0, paid: 0, visits: 0 };
  for (const r of await rows(db.prepare(`SELECT kind, bucket, COUNT(*) AS n, COALESCE(SUM(amount_micro), 0) AS s FROM adnet_ledger WHERE partner_id = ? AND at >= ? AND at < ?${campaignId ? " AND campaign_id = ?" : ""} GROUP BY kind, bucket`).bind(partnerId, since, until, ...(campaignId ? [campaignId] : [])))) {
    if (r.kind === "earn" && r.bucket === "pending") { out.earned += Number(r.s); out.visits += Number(r.n); }
    else if (r.kind === "reversal" && r.bucket === "pending") out.reversed += Number(r.s);
    else if (r.kind === "hold_release" && r.bucket === "available") out.released += Number(r.s);
    else if (r.kind === "payout_paid" && r.bucket === "paid") out.paid += Number(r.s);
  }
  return out;
}
/** The partner's earned amount for each day of the period (UTC), from the ledger's "earn" rows. */
export const earnedByDay = (db, { partnerId, since, until, campaignId = "" }) => rows(db.prepare(`SELECT substr(at, 1, 10) AS k, COALESCE(SUM(amount_micro), 0) AS micro, COUNT(*) AS visits FROM adnet_ledger WHERE partner_id = ? AND kind = 'earn' AND bucket = 'pending' AND at >= ? AND at < ?${campaignId ? " AND campaign_id = ?" : ""} GROUP BY k ORDER BY k`).bind(partnerId, since, until, ...(campaignId ? [campaignId] : [])));
/** By campaign, for earnings decided in the period. */
export const earnedByCampaignInRange = (db, { partnerId, since, until }) => rows(db.prepare(
  `SELECT e.campaign_id, c.name, COALESCE(SUM(CASE WHEN e.state = 'pending' THEN e.amount_micro END), 0) AS pending, COALESCE(SUM(CASE WHEN e.state = 'approved' THEN e.amount_micro END), 0) AS approved,
     COALESCE(SUM(CASE WHEN e.state = 'reversed' THEN e.amount_micro END), 0) AS reversed, COUNT(CASE WHEN e.amount_micro > 0 AND e.state IN ('pending','approved') THEN 1 END) AS visits
   FROM adnet_earnings e JOIN adnet_campaigns c ON c.id = e.campaign_id WHERE e.partner_id = ? AND e.created_at >= ? AND e.created_at < ? GROUP BY e.campaign_id ORDER BY approved DESC, pending DESC LIMIT 100`).bind(partnerId, since, until));
export const earningReasonsInRange = (db, { partnerId, since, until, campaignId = "" }) => rows(db.prepare(`SELECT reason, COUNT(*) AS n FROM adnet_earnings WHERE partner_id = ? AND state = 'none' AND created_at >= ? AND created_at < ?${campaignId ? " AND campaign_id = ?" : ""} GROUP BY reason ORDER BY n DESC`).bind(partnerId, since, until, ...(campaignId ? [campaignId] : [])));
