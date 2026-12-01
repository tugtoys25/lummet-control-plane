// Partner Ads: every SQL statement for ADS_DB lives here (the repository boundary, see scripts/sql-ratchet.mjs).
// All functions take the ADS_DB binding as `db`. Money, rates and visits arrive in later phases.

/** A ready-to-batch history row. Exported so the other adnet repositories write history the same way. */
export const auditStatement = (db, e) => db.prepare(`${AUDIT_SQL} VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(e.actorType, e.actorId == null ? null : String(e.actorId), e.action, e.entityType, String(e.entityId), e.oldValue ?? null, e.newValue ?? null, e.reason ?? null, e.requestId ?? null);

const AUDIT_SQL = `INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, reason, request_id)`;

/** `defaults` is { key: value } from adnet/config.js (repositories import only each other, so the caller passes it). */
export async function getSettings(db, defaults) {
  const out = { ...defaults };
  try {
    const rows = (await db.prepare(`SELECT key, value FROM adnet_settings`).all()).results || [];
    for (const r of rows) if (r.key in out) out[r.key] = r.value;
  } catch (_) { /* migration not applied yet: defaults, which keep everything off */ }
  return out;
}

/** Writes one setting and its audit row together; the audit row records the value it replaced. */
export async function setSetting(db, key, value, { actorId, requestId, secret = false }) {
  // A secret (a webhook address) is never copied into the history: only whether it was set.
  const shown = secret ? (value ? "(set)" : "(cleared)") : value;
  await db.batch([
    db.prepare(`${AUDIT_SQL} VALUES ('staff', ?, 'setting.update', 'setting', ?, ${secret ? `CASE WHEN COALESCE((SELECT value FROM adnet_settings WHERE key = ?), '') = '' THEN '(empty)' ELSE '(set)' END` : `(SELECT value FROM adnet_settings WHERE key = ?)`}, ?, NULL, ?)`).bind(String(actorId), key, key, shown, requestId || null),
    db.prepare(`INSERT INTO adnet_settings (key, value, updated_by) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP, updated_by = excluded.updated_by`).bind(key, value, String(actorId))
  ]);
}

/** Fixed-window counter. Returns the count inside the current window (this call included). */
export async function throttleHit(db, bucket, windowSec, nowSec) {
  await db.prepare(
    `INSERT INTO adnet_throttle (bucket, window_start, count) VALUES (?, ?, 1)
     ON CONFLICT(bucket) DO UPDATE SET
       count = CASE WHEN window_start <= ? THEN 1 ELSE count + 1 END,
       window_start = CASE WHEN window_start <= ? THEN ? ELSE window_start END`
  ).bind(bucket, nowSec, nowSec - windowSec, nowSec - windowSec, nowSec).run();
  const row = await db.prepare(`SELECT count FROM adnet_throttle WHERE bucket = ?`).bind(bucket).first();
  return row ? Number(row.count) : 1;
}

export async function pruneExpired(db, nowSec) {
  await db.prepare(`DELETE FROM adnet_sessions WHERE expires_at < strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`).run();
  await db.prepare(`DELETE FROM adnet_throttle WHERE window_start < ?`).bind(nowSec - 86400).run();
  await db.prepare(`DELETE FROM adnet_password_resets WHERE expires_at < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-1 day')`).run();
}

export const findPartnerByEmail = (db, email) => db.prepare(`SELECT * FROM adnet_partners WHERE email = ?`).bind(email).first();
export const getPartner = (db, id) => db.prepare(`SELECT * FROM adnet_partners WHERE id = ?`).bind(id).first();
export const listChannels = async (db, partnerId) => (await db.prepare(`SELECT id, kind, url, audience_size FROM adnet_channels WHERE partner_id = ? ORDER BY created_at, id`).bind(partnerId).all()).results || [];

/** Creates the partner, its channels and its audit row in one batch. Returns false when the email is already taken. */
export async function createPartner(db, p, { requestId }) {
  const stmts = [
    db.prepare(`INSERT INTO adnet_partners (id, email, password_hash, display_name, business_name, country, strategy, traffic_sources, declared_accurate_at, phone, contact_channel, contact_value, terms_accepted_at, terms_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?, ?, ?, CURRENT_TIMESTAMP, ?)`)
      .bind(p.id, p.email, p.passwordHash, p.displayName, p.businessName || null, p.country, p.strategy, p.trafficSources || null, p.phone, p.contactChannel, p.contactValue, p.termsVersion),
    ...p.channels.map((c) => db.prepare(`INSERT INTO adnet_channels (id, partner_id, kind, url, audience_size) VALUES (?, ?, ?, ?, ?)`).bind(c.id, p.id, c.kind, c.url, c.audienceSize ?? null)),
    db.prepare(`${AUDIT_SQL} VALUES ('partner', ?, 'partner.apply', 'partner', ?, NULL, 'pending', NULL, ?)`).bind(p.id, p.id, requestId || null),
    db.prepare(`INSERT INTO adnet_notifications (id, partner_id, kind, title, body) VALUES (?, ?, 'partner.application_received', 'Application received', 'Staff review every application. You will get a notice here when there is a decision.')`).bind(crypto.randomUUID(), p.id)
  ];
  try { await db.batch(stmts); return true; } catch (e) {
    if (/unique|constraint/i.test(String(e && e.message))) return false;
    throw e;
  }
}

/**
 * Saves a partner's own edits with the new channel list, an audit row (which fields changed, not their values) and a notice, in
 * one batch. `changed` is a list of field names; nothing is written when it is empty.
 */
export async function updatePartnerProfile(db, partnerId, p, { changed, requestId }) {
  if (!changed.length) return false;
  await db.batch([
    db.prepare(`UPDATE adnet_partners SET display_name = ?, business_name = ?, phone = ?, contact_channel = ?, contact_value = ?, traffic_sources = ?, profile_updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(p.displayName, p.businessName || null, p.phone, p.contactChannel, p.contactValue, p.trafficSources || null, partnerId),
    db.prepare(`DELETE FROM adnet_channels WHERE partner_id = ?`).bind(partnerId),
    ...p.channels.map((c) => db.prepare(`INSERT INTO adnet_channels (id, partner_id, kind, url, audience_size) VALUES (?, ?, ?, ?, ?)`).bind(c.id, partnerId, c.kind, c.url, c.audienceSize ?? null)),
    db.prepare(`${AUDIT_SQL} VALUES ('partner', ?, 'partner.profile_update', 'partner', ?, NULL, ?, NULL, ?)`).bind(partnerId, partnerId, changed.join(",").slice(0, 200), requestId || null),
    db.prepare(`INSERT INTO adnet_notifications (id, partner_id, kind, title, body) VALUES (?, ?, 'partner.profile_updated', 'Your account details were updated', ?)`).bind(crypto.randomUUID(), partnerId, `Changed: ${changed.join(", ").replace(/_/g, " ")}. If this was not you, change your password and contact us.`)
  ]);
  return true;
}

/** New password hash, every other session ended (the current one stays), history row and a notice. */
export async function setPartnerPassword(db, partnerId, passwordHash, keepTokenHash, { requestId }) {
  await db.batch([
    db.prepare(`UPDATE adnet_partners SET password_hash = ?, profile_updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(passwordHash, partnerId),
    db.prepare(`DELETE FROM adnet_sessions WHERE partner_id = ? AND token_hash <> ?`).bind(partnerId, keepTokenHash),
    db.prepare(`${AUDIT_SQL} VALUES ('partner', ?, 'partner.password_change', 'partner', ?, NULL, NULL, NULL, ?)`).bind(partnerId, partnerId, requestId || null),
    db.prepare(`INSERT INTO adnet_notifications (id, partner_id, kind, title, body) VALUES (?, ?, 'partner.password_changed', 'Your password was changed', 'You were signed out on your other devices. If this was not you, contact us.')`).bind(crypto.randomUUID(), partnerId)
  ]);
}

// ---- password reset. Only the hash of the emailed token is stored. A new request replaces the partner's earlier links.
export async function createPasswordReset(db, { tokenHash, partnerId, expiresAt, ipHash }, { requestId }) {
  await db.batch([
    db.prepare(`DELETE FROM adnet_password_resets WHERE partner_id = ?`).bind(partnerId),
    db.prepare(`INSERT INTO adnet_password_resets (token_hash, partner_id, expires_at, ip_hash) VALUES (?, ?, ?, ?)`).bind(tokenHash, partnerId, expiresAt, ipHash || null),
    db.prepare(`${AUDIT_SQL} VALUES ('partner', ?, 'partner.password_reset_requested', 'partner', ?, NULL, NULL, NULL, ?)`).bind(partnerId, partnerId, requestId || null)
  ]);
}
/** The partner a live (unused, unexpired) link belongs to, or null. Does not use the link up. */
export const getPasswordReset = (db, tokenHash) => db.prepare(
  `SELECT r.token_hash, r.partner_id, p.email, p.status FROM adnet_password_resets r JOIN adnet_partners p ON p.id = r.partner_id
   WHERE r.token_hash = ? AND r.used_at IS NULL AND r.expires_at > strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`
).bind(tokenHash).first();
/** Uses the link up. True for exactly one caller, even when two requests arrive together. */
export async function claimPasswordReset(db, tokenHash) {
  const r = await db.prepare(
    `UPDATE adnet_password_resets SET used_at = CURRENT_TIMESTAMP
     WHERE token_hash = ? AND used_at IS NULL AND expires_at > strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`
  ).bind(tokenHash).run();
  return Number(r.meta?.changes || 0) === 1;
}
/** Sets the new password and signs the partner out everywhere (the person asking may not be the owner of any open session). */
export async function finishPasswordReset(db, partnerId, passwordHash, { requestId, throttleBucket }) {
  await db.batch([
    db.prepare(`UPDATE adnet_partners SET password_hash = ?, profile_updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(passwordHash, partnerId),
    db.prepare(`DELETE FROM adnet_sessions WHERE partner_id = ?`).bind(partnerId),
    db.prepare(`DELETE FROM adnet_password_resets WHERE partner_id = ?`).bind(partnerId),
    db.prepare(`DELETE FROM adnet_throttle WHERE bucket = ?`).bind(throttleBucket),
    db.prepare(`${AUDIT_SQL} VALUES ('partner', ?, 'partner.password_reset', 'partner', ?, NULL, NULL, NULL, ?)`).bind(partnerId, partnerId, requestId || null),
    db.prepare(`INSERT INTO adnet_notifications (id, partner_id, kind, title, body) VALUES (?, ?, 'partner.password_changed', 'Your password was reset', 'You used a reset link and were signed out everywhere. If this was not you, contact us.')`).bind(crypto.randomUUID(), partnerId)
  ]);
}

export async function createSession(db, { tokenHash, partnerId, expiresAt, ipHash }) {
  await db.batch([
    db.prepare(`INSERT INTO adnet_sessions (token_hash, partner_id, expires_at, ip_hash) VALUES (?, ?, ?, ?)`).bind(tokenHash, partnerId, expiresAt, ipHash || null),
    db.prepare(`UPDATE adnet_partners SET last_login_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(partnerId)
  ]);
}
export const getSessionPartner = (db, tokenHash) => db.prepare(
  `SELECT p.* FROM adnet_sessions s JOIN adnet_partners p ON p.id = s.partner_id WHERE s.token_hash = ? AND s.expires_at > strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`
).bind(tokenHash).first();
export const deleteSession = (db, tokenHash) => db.prepare(`DELETE FROM adnet_sessions WHERE token_hash = ?`).bind(tokenHash).run();
export const deletePartnerSessions = (db, partnerId) => db.prepare(`DELETE FROM adnet_sessions WHERE partner_id = ?`).bind(partnerId).run();

export async function listNotifications(db, partnerId) {
  return (await db.prepare(`SELECT id, kind, title, body, created_at, read_at FROM adnet_notifications WHERE partner_id = ? ORDER BY created_at DESC, id DESC LIMIT 20`).bind(partnerId).all()).results || [];
}
export const countUnreadNotifications = async (db, partnerId) => Number((await db.prepare(`SELECT COUNT(*) AS n FROM adnet_notifications WHERE partner_id = ? AND read_at IS NULL`).bind(partnerId).first())?.n || 0);
/** One page of a partner's notices. filter: all | unread | read. Asks for one row more than the page so the caller can tell whether there is a next page. */
export async function listNotificationsPage(db, partnerId, { filter = "all", limit = 25, offset = 0 } = {}) {
  const where = filter === "unread" ? " AND read_at IS NULL" : filter === "read" ? " AND read_at IS NOT NULL" : "";
  const rows = (await db.prepare(`SELECT id, kind, title, body, created_at, read_at FROM adnet_notifications WHERE partner_id = ?${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`).bind(partnerId, limit + 1, offset).all()).results || [];
  return { rows: rows.slice(0, limit), hasMore: rows.length > limit };
}
export const markNotificationRead = (db, partnerId, id) => db.prepare(`UPDATE adnet_notifications SET read_at = CURRENT_TIMESTAMP WHERE partner_id = ? AND id = ? AND read_at IS NULL`).bind(partnerId, id).run();
export const markNotificationsRead = (db, partnerId) => db.prepare(`UPDATE adnet_notifications SET read_at = CURRENT_TIMESTAMP WHERE partner_id = ? AND read_at IS NULL`).bind(partnerId).run();

export async function countByStatus(db) {
  const rows = (await db.prepare(`SELECT status, COUNT(*) AS n FROM adnet_partners GROUP BY status`).all()).results || [];
  return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
}

/** Search, status filter and paging for the staff partner list. */
export async function listPartners(db, { status, q, limit, offset }) {
  const where = []; const args = [];
  if (status) { where.push(`status = ?`); args.push(status); }
  if (q) { where.push(`(email LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\' OR business_name LIKE ? ESCAPE '\\')`); const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`; args.push(like, like, like); }
  const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const total = Number((await db.prepare(`SELECT COUNT(*) AS n FROM adnet_partners ${w}`).bind(...args).first()).n);
  const rows = (await db.prepare(`SELECT id, email, display_name, business_name, country, status, created_at, decided_at FROM adnet_partners ${w} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`).bind(...args, limit, offset).all()).results || [];
  return { total, rows };
}

/**
 * Moves a partner from one status to another, with its audit row and a notification, in one batch. Every statement checks that the
 * partner is still in the expected status, so two staff pressing at once cannot both win and cannot double-log.
 */
export async function changeStatus(db, { id, from, to, action, reason, actorId, requestId, notice }) {
  const guard = `(SELECT status FROM adnet_partners WHERE id = ?) = ?`;
  const results = await db.batch([
    db.prepare(`${AUDIT_SQL} SELECT 'staff', ?, ?, 'partner', ?, ?, ?, ?, ? WHERE ${guard}`).bind(String(actorId), action, id, from, to, reason || null, requestId || null, id, from),
    db.prepare(`INSERT INTO adnet_notifications (id, partner_id, kind, title, body) SELECT ?, ?, ?, ?, ? WHERE ${guard}`).bind(crypto.randomUUID(), id, `partner.${to}`, notice.title, notice.body || null, id, from),
    db.prepare(`UPDATE adnet_partners SET status = ?, status_reason = ?, decided_by = ?, decided_at = CURRENT_TIMESTAMP WHERE id = ? AND status = ?`).bind(to, reason || null, String(actorId), id, from)
  ]);
  const changed = Number(results[2]?.meta?.changes || 0) === 1;
  if (changed && (to === "suspended" || to === "disabled")) await deletePartnerSessions(db, id);
  return changed;
}

export async function listAudit(db, { entityType, entityId, limit, offset }) {
  const where = []; const args = [];
  if (entityType) { where.push(`entity_type = ?`); args.push(entityType); }
  if (entityId) { where.push(`entity_id = ?`); args.push(entityId); }
  const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
  return (await db.prepare(`SELECT id, at, actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, reason FROM adnet_audit ${w} ORDER BY id DESC LIMIT ? OFFSET ?`).bind(...args, limit, offset).all()).results || [];
}
