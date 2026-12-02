// Phase 6: notices, email delivery state and period reports. Times are UTC "YYYY-MM-DD HH:MM:SS".
const all = async (db, sql, ...a) => (await db.prepare(sql).bind(...a).all()).results || [];
const run = (db, sql, ...a) => db.prepare(sql).bind(...a).run();

// Plain ? placeholders on purpose (no ?1/?2): numbering differs between SQLite builds, so `day` is bound once per use.
/** One "earnings update" notice per partner per finished UTC day. The fixed id makes repeats harmless. */
export const createEarningDigests = (db, day, nextDay) => run(db, `INSERT OR IGNORE INTO adnet_notifications (id, partner_id, kind, title, body)
  SELECT 'digest:' || partner_id || ':' || ?, partner_id, 'earnings.digest', 'Earnings update',
    printf('%d qualified visit(s) earned $%.4f on %s.', COUNT(*), SUM(amount_micro) / 1000000.0, ?)
  FROM adnet_earnings WHERE state IN ('pending', 'approved') AND amount_micro > 0 AND campaign_id != 'referral' AND created_at >= ? AND created_at < ? GROUP BY partner_id`, day, day, day, nextDay);

/** "You can request a payout": once per payout cycle (the id carries how many payouts have been paid). */
export const createThresholdNotices = (db, minMicro) => run(db, `INSERT OR IGNORE INTO adnet_notifications (id, partner_id, kind, title, body)
  SELECT 'threshold:' || p.id || ':' || (SELECT COUNT(*) FROM adnet_payout_requests r WHERE r.partner_id = p.id AND r.status = 'paid'), p.id,
    'payout.threshold', 'Payout threshold reached', 'Your available balance has reached the minimum. You can request a payout under Payments.'
  FROM adnet_partners p WHERE p.status = 'approved'
    AND (SELECT COALESCE(SUM(l.amount_micro), 0) FROM adnet_ledger l WHERE l.partner_id = p.id AND l.bucket = 'available') >= ?
    AND NOT EXISTS (SELECT 1 FROM adnet_payout_requests o WHERE o.partner_id = p.id AND o.status IN ('requested', 'approved', 'processing'))`, minMicro);

/** "Visits not counted": one notice per partner per finished UTC day, so a partner hears about rejected traffic without opening Reports. */
export const createNotCountedDigests = (db, day, nextDay) => run(db, `INSERT OR IGNORE INTO adnet_notifications (id, partner_id, kind, title, body)
  SELECT 'notcounted:' || partner_id || ':' || ?, partner_id, 'traffic.not_counted', 'Visits that were not counted',
    printf('%d visit(s) on %s were not counted. Open Reports to see the reasons, or send a claim if you think they were genuine.', COUNT(*), ?)
  FROM adnet_visits WHERE status IN ('rejected', 'abandoned') AND clicked_at >= ? AND clicked_at < ? GROUP BY partner_id`, day, day, day, nextDay);

/** "New terms": every approved partner who has not accepted the standard agreement version, once per version. */
export const createAgreementNotices = (db, versionId) => run(db, `INSERT OR IGNORE INTO adnet_notifications (id, partner_id, kind, title, body)
  SELECT 'agreement:' || ? || ':' || p.id, p.id, 'agreement.published', 'New partner terms to accept', 'New partner terms were published. Open Terms to read and accept them; until you do, your visits may not earn.'
  FROM adnet_partners p WHERE p.status = 'approved' AND NOT EXISTS (SELECT 1 FROM adnet_partner_agreements x WHERE x.partner_id = p.id AND x.version_id = ?)`, versionId, versionId);

export const countPendingPartners = async (db) => (await db.prepare(`SELECT COUNT(*) AS n FROM adnet_partners WHERE status = 'pending'`).first())?.n || 0;

export const countInReview = async (db, since) => (await db.prepare(`SELECT COUNT(*) AS n FROM adnet_visits WHERE status = 'in_review' AND clicked_at >= ?`).bind(since).first())?.n || 0;
export const unsentNotices = (db, limit) => all(db, `SELECT n.id, n.title, n.body, p.email, p.email_notices FROM adnet_notifications n JOIN adnet_partners p ON p.id = n.partner_id
  WHERE n.emailed_at IS NULL ORDER BY n.created_at, n.id LIMIT ?`, limit);
export const markNoticeHandled = (db, id) => run(db, `UPDATE adnet_notifications SET emailed_at = CURRENT_TIMESTAMP WHERE id = ?`, id);
export const skipAllNotices = (db) => run(db, `UPDATE adnet_notifications SET emailed_at = CURRENT_TIMESTAMP WHERE emailed_at IS NULL`);
export const setEmailNotices = (db, partnerId, value) => run(db, `UPDATE adnet_partners SET email_notices = ? WHERE id = ?`, value, partnerId);

export const PERIODS = {
  day: `substr(v.clicked_at, 1, 10)`,
  week: `date(v.clicked_at, '-' || ((CAST(strftime('%w', v.clicked_at) AS INTEGER) + 6) % 7) || ' days')`, // the Monday
  month: `substr(v.clicked_at, 1, 7)`,
  year: `substr(v.clicked_at, 1, 4)`
};
export const DIMENSIONS = {
  none: `''`,
  partner: `COALESCE((SELECT display_name FROM adnet_partners x WHERE x.id = v.partner_id), v.partner_id)`,
  campaign: `COALESCE((SELECT name FROM adnet_campaigns x WHERE x.id = v.campaign_id), v.campaign_id)`,
  site: `COALESCE((SELECT host FROM adnet_sites x WHERE x.id = v.site_id), v.site_id)`,
  page: `COALESCE((SELECT host FROM adnet_sites x WHERE x.id = v.site_id), '') || COALESCE(v.destination_path, '')`,
  country: `COALESCE(v.country, '')`
};

export function periodReport(db, { period, by, from, to, siteId, partnerId, campaignId, limit }) {
  if (!PERIODS[period] || !DIMENSIONS[by]) throw new Error("bad_report_shape");
  const where = [`v.clicked_at >= ?`, `v.clicked_at < date(?, '+1 day')`];
  const args = [from, to];
  for (const [column, value] of [["site_id", siteId], ["partner_id", partnerId], ["campaign_id", campaignId]]) if (value) { where.push(`v.${column} = ?`); args.push(value); }
  const count = (condition) => `COALESCE(SUM(CASE WHEN ${condition} THEN 1 ELSE 0 END), 0)`;
  return all(db, `SELECT ${PERIODS[period]} AS period, ${DIMENSIONS[by]} AS name, COUNT(*) AS clicks, ${count("v.landed_at IS NOT NULL")} AS landed,
      ${count("v.status = 'qualified'")} AS qualified, ${count("v.status = 'in_review'")} AS in_review, ${count("v.status IN ('rejected', 'reversed')")} AS rejected,
      ${count("v.status = 'abandoned'")} AS abandoned, COALESCE(SUM(e.amount_micro), 0) AS earned_micro
    FROM adnet_visits v LEFT JOIN adnet_earnings e ON e.visit_id = v.id AND e.state IN ('pending', 'approved')
    WHERE ${where.join(" AND ")} GROUP BY period, name ORDER BY period DESC, clicks DESC, name LIMIT ?`, ...args, limit);
}
