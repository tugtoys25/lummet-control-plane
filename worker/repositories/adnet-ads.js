// Partner Ads, phase 2: SQL for sites, integrations, pages, banners, reserved domains, campaigns, links and visits (all in ADS_DB).
import { auditStatement } from "./adnet.js";

const rows = async (stmt) => (await stmt.all()).results || [];
const uid = () => crypto.randomUUID();

// ---------- sites
export async function createSite(db, { id, tenantId, name, host }, a) {
  try {
    await db.batch([
      db.prepare(`INSERT INTO adnet_sites (id, tenant_id, name, host) VALUES (?, ?, ?, ?)`).bind(id, tenantId || null, name, host),
      auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "site.create", entityType: "site", entityId: id, newValue: host, requestId: a.requestId })
    ]);
    return true;
  } catch (e) { if (/unique|constraint/i.test(String(e?.message))) return false; throw e; }
}
export const getSite = (db, id) => db.prepare(`SELECT * FROM adnet_sites WHERE id = ?`).bind(id).first();
export const listSites = (db) => rows(db.prepare(`SELECT s.*, (SELECT COUNT(*) FROM adnet_site_integrations i WHERE i.site_id = s.id AND i.status = 'active') AS active_keys, (SELECT display_name FROM adnet_partners p WHERE p.id = s.owner_partner_id) AS owner_name, (SELECT COALESCE(SUM(l.hits), 0) FROM adnet_site_landings l WHERE l.site_id = s.id AND l.day >= date('now', '-7 days')) AS landings_7d FROM adnet_sites s ORDER BY s.created_at DESC`));
export const listApprovedSites = (db) => rows(db.prepare(`SELECT id, name, host FROM adnet_sites WHERE status = 'approved' ORDER BY name`));

/** Guarded status change with its history row. `from` is the status the caller read. */
export async function changeSiteStatus(db, { id, from, to, reason, actorId, requestId }) {
  const guard = `(SELECT status FROM adnet_sites WHERE id = ?) = ?`;
  const r = await db.batch([
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, reason, request_id) SELECT 'staff', ?, ?, 'site', ?, ?, ?, ?, ? WHERE ${guard}`).bind(String(actorId), `site.${to}`, id, from, to, reason || null, requestId || null, id, from),
    db.prepare(`UPDATE adnet_sites SET status = ? WHERE id = ? AND status = ?`).bind(to, id, from)
  ]);
  return Number(r[1]?.meta?.changes || 0) === 1;
}
export async function recordConsent(db, { id, note, actorId, requestId }) {
  await db.batch([
    db.prepare(`UPDATE adnet_sites SET owner_consent_at = CURRENT_TIMESTAMP, owner_consent_note = ? WHERE id = ?`).bind(note, id),
    auditStatement(db, { actorType: "staff", actorId, action: "site.consent", entityType: "site", entityId: id, newValue: "recorded", reason: note, requestId })
  ]);
}

// ---------- integrations
export const nextKeyVersion = async (db, siteId) => Number((await db.prepare(`SELECT COALESCE(MAX(key_version), 0) + 1 AS n FROM adnet_site_integrations WHERE site_id = ?`).bind(siteId).first()).n);
export async function createIntegration(db, { id, siteId, keyVersion, secretEnc, secretIv }, a) {
  await db.batch([
    db.prepare(`INSERT INTO adnet_site_integrations (id, site_id, key_version, secret_enc, secret_iv) VALUES (?, ?, ?, ?, ?)`).bind(id, siteId, keyVersion, secretEnc, secretIv),
    auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "integration.create", entityType: "site", entityId: siteId, newValue: `v${keyVersion}`, requestId: a.requestId })
  ]);
}
export const listIntegrations = (db, siteId) => rows(db.prepare(`SELECT id, key_version, status, template_version, last_seen_at, last_error, created_at, revoked_at FROM adnet_site_integrations WHERE site_id = ? ORDER BY key_version DESC`).bind(siteId));
/** Every active key with its site, for health views and alerts. Approved sites only. */
export const activeKeyHealth = (db) => rows(db.prepare(`SELECT i.id, i.site_id, i.key_version, i.status, i.template_version, i.last_seen_at, i.last_error, s.name AS site_name, s.host AS site_host FROM adnet_site_integrations i JOIN adnet_sites s ON s.id = i.site_id WHERE i.status = 'active' AND s.status = 'approved' ORDER BY s.name, i.key_version DESC`));
export const getIntegration = (db, id) => db.prepare(`SELECT i.*, s.status AS site_status, s.host AS site_host FROM adnet_site_integrations i JOIN adnet_sites s ON s.id = i.site_id WHERE i.id = ?`).bind(id).first();
export async function revokeIntegration(db, { id, siteId, actorId, requestId }) {
  const r = await db.batch([
    db.prepare(`UPDATE adnet_site_integrations SET status = 'revoked', revoked_at = CURRENT_TIMESTAMP WHERE id = ? AND site_id = ? AND status = 'active'`).bind(id, siteId),
    auditStatement(db, { actorType: "staff", actorId, action: "integration.revoke", entityType: "site", entityId: siteId, oldValue: id.slice(0, 8), newValue: "revoked", requestId })
  ]);
  return Number(r[0]?.meta?.changes || 0) === 1;
}
/** The live snippet is alive: keeps the site's key looking connected (at most one write every ten minutes per site). */
export const touchSnippetSeen = (db, siteId) => db.prepare(`UPDATE adnet_site_integrations SET last_seen_at = CURRENT_TIMESTAMP, last_error = NULL WHERE site_id = ? AND status = 'active' AND (last_seen_at IS NULL OR last_seen_at < datetime('now', '-10 minutes'))`).bind(siteId).run();
export const touchIntegration = (db, id, templateVersion, error) => db.prepare(`UPDATE adnet_site_integrations SET last_seen_at = CURRENT_TIMESTAMP, template_version = COALESCE(?, template_version), last_error = ? WHERE id = ?`).bind(templateVersion || null, error || null, id).run();

// ---------- pages
export async function addPage(db, { siteId, path, title, kind }, a) {
  const id = uid();
  try {
    await db.batch([
      db.prepare(`INSERT INTO adnet_site_pages (id, site_id, path, title, kind) VALUES (?, ?, ?, ?, ?)`).bind(id, siteId, path, title, kind),
      auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "page.add", entityType: "site", entityId: siteId, newValue: path, requestId: a.requestId })
    ]);
    return id;
  } catch (e) { if (/unique|constraint/i.test(String(e?.message))) return null; throw e; }
}
export const listPages = (db, siteId, activeOnly = false) => rows(db.prepare(`SELECT * FROM adnet_site_pages WHERE site_id = ? ${activeOnly ? "AND status = 'active'" : ""} ORDER BY path`).bind(siteId));
export const getPage = (db, id) => db.prepare(`SELECT * FROM adnet_site_pages WHERE id = ?`).bind(id).first();
export const setPageStatus = (db, { id, siteId, status }) => db.prepare(`UPDATE adnet_site_pages SET status = ? WHERE id = ? AND site_id = ?`).bind(status, id, siteId).run();

// ---------- banners
const CREATIVE_COLS = `id, site_id, name, width, height, image_url, alt, status, created_at, image_type, image_bytes, image_sha, source, stored_error, (image_data IS NOT NULL) AS has_copy`;
/** `image` is { type, bytes (base64), size, sha } when a copy of the picture is kept here, else null (the address is all there is). */
export async function addCreative(db, { id: givenId, siteId, name, width, height, imageUrl, alt, image = null, source = "url", storedError = null }, a) {
  const id = givenId || uid();
  await db.batch([
    db.prepare(`INSERT INTO adnet_creatives (id, site_id, name, width, height, image_url, alt, image_type, image_data, image_bytes, image_sha, source, stored_error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, siteId, name, width, height, imageUrl, alt, image?.type || null, image?.b64 || null, image?.size || null, image?.sha || null, source, storedError),
    auditStatement(db, { actorType: "staff", actorId: a.actorId, action: source === "upload" ? "creative.upload" : "creative.add", entityType: "site", entityId: siteId, newValue: name, requestId: a.requestId })
  ]);
  return id;
}
/** Keeps (or replaces) the stored copy of one banner's picture, and clears the stored_error. */
export const storeCreativeImage = (db, { id, siteId, image }) => db.prepare(`UPDATE adnet_creatives SET image_type = ?, image_data = ?, image_bytes = ?, image_sha = ?, stored_error = NULL WHERE id = ? AND site_id = ?`).bind(image.type, image.b64, image.size, image.sha, id, siteId).run();
export const setCreativeError = (db, { id, siteId, error }) => db.prepare(`UPDATE adnet_creatives SET stored_error = ? WHERE id = ? AND site_id = ?`).bind(error, id, siteId).run();
/** Without the picture itself (it can be 1 MB): lists stay small. */
export const listCreatives = (db, siteId, activeOnly = false) => rows(db.prepare(`SELECT ${CREATIVE_COLS} FROM adnet_creatives WHERE site_id = ? ${activeOnly ? "AND status = 'active'" : ""} ORDER BY created_at DESC`).bind(siteId));
export const setCreativeStatus = (db, { id, siteId, status }) => db.prepare(`UPDATE adnet_creatives SET status = ? WHERE id = ? AND site_id = ?`).bind(status, id, siteId).run();

// ---------- reserved domains
export async function addDomain(db, { hostname }, a) {
  const id = uid();
  try {
    await db.batch([
      db.prepare(`INSERT INTO adnet_domains (id, hostname) VALUES (?, ?)`).bind(id, hostname),
      auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "domain.add", entityType: "domain", entityId: id, newValue: hostname, requestId: a.requestId })
    ]);
    return id;
  } catch (e) { if (/unique|constraint/i.test(String(e?.message))) return null; throw e; }
}
export const listDomains = (db, activeOnly = false) => rows(db.prepare(`SELECT * FROM adnet_domains ${activeOnly ? "WHERE status = 'active'" : ""} ORDER BY hostname`));
export const getDomain = (db, id) => db.prepare(`SELECT * FROM adnet_domains WHERE id = ?`).bind(id).first();
export const getActiveDomainByHost = (db, host) => db.prepare(`SELECT * FROM adnet_domains WHERE hostname = ? AND status = 'active'`).bind(host).first();
export async function setDomainStatus(db, { id, from, to, actorId, requestId }) {
  const r = await db.batch([
    db.prepare(`UPDATE adnet_domains SET status = ? WHERE id = ? AND status = ?`).bind(to, id, from),
    auditStatement(db, { actorType: "staff", actorId, action: `domain.${to}`, entityType: "domain", entityId: id, oldValue: from, newValue: to, requestId })
  ]);
  return Number(r[0]?.meta?.changes || 0) === 1;
}

// ---------- campaigns
export async function createCampaign(db, c, a) {
  await db.batch([
    db.prepare(`INSERT INTO adnet_campaigns (id, partner_id, site_id, page_id, name, description, start_at, end_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(c.id, c.partnerId, c.siteId, c.pageId, c.name, c.description || null, c.startAt || null, c.endAt || null),
    auditStatement(db, { actorType: "partner", actorId: c.partnerId, action: "campaign.create", entityType: "campaign", entityId: c.id, newValue: "pending_approval", requestId: a.requestId })
  ]);
}
const CAMPAIGN_JOIN = `SELECT c.*, s.name AS site_name, s.host AS site_host, s.status AS site_status, pg.path AS page_path, pg.title AS page_title, p.display_name AS partner_name, p.status AS partner_status
  FROM adnet_campaigns c JOIN adnet_sites s ON s.id = c.site_id JOIN adnet_site_pages pg ON pg.id = c.page_id JOIN adnet_partners p ON p.id = c.partner_id`;
export const getCampaign = (db, id) => db.prepare(`${CAMPAIGN_JOIN} WHERE c.id = ?`).bind(id).first();
export const listPartnerCampaigns = (db, partnerId) => rows(db.prepare(`${CAMPAIGN_JOIN} WHERE c.partner_id = ? ORDER BY c.created_at DESC LIMIT 100`).bind(partnerId));
export async function listCampaigns(db, { status, limit, offset }) {
  const w = status ? `WHERE c.status = ?` : ""; const args = status ? [status] : [];
  const total = Number((await db.prepare(`SELECT COUNT(*) AS n FROM adnet_campaigns c ${w}`).bind(...args).first()).n);
  return { total, rows: await rows(db.prepare(`${CAMPAIGN_JOIN} ${w} ORDER BY c.created_at DESC, c.id DESC LIMIT ? OFFSET ?`).bind(...args, limit, offset)) };
}
export async function countCampaignsByStatus(db) { return Object.fromEntries((await rows(db.prepare(`SELECT status, COUNT(*) AS n FROM adnet_campaigns GROUP BY status`))).map((r) => [r.status, Number(r.n)])); }

/** Guarded campaign status change (history + partner notice + update in one batch). actor is staff or the partner who owns it. */
export async function changeCampaignStatus(db, { id, partnerId, from, to, action, reason, actor, requestId, notice }) {
  const guard = `(SELECT status FROM adnet_campaigns WHERE id = ?) = ?`;
  const stmts = [
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, reason, request_id) SELECT ?, ?, ?, 'campaign', ?, ?, ?, ?, ? WHERE ${guard}`).bind(actor.type, String(actor.id), action, id, from, to, reason || null, requestId || null, id, from)
  ];
  if (notice) stmts.push(db.prepare(`INSERT INTO adnet_notifications (id, partner_id, kind, title, body) SELECT ?, ?, ?, ?, ? WHERE ${guard}`).bind(uid(), partnerId, `campaign.${to}`, notice.title, notice.body || null, id, from));
  stmts.push(db.prepare(`UPDATE adnet_campaigns SET status = ?, status_reason = ?, decided_by = ?, decided_at = CURRENT_TIMESTAMP WHERE id = ? AND status = ?`).bind(to, reason || null, `${actor.type}:${actor.id}`, id, from));
  const r = await db.batch(stmts);
  return Number(r[r.length - 1]?.meta?.changes || 0) === 1;
}

// ---------- links
/** One link per (campaign, kind, domain). Returns the existing one when there is one. */
export async function getOrCreateLink(db, { partnerId, campaignId, siteId, pageId, kind, domainId, newCode }, a) {
  const found = await db.prepare(`SELECT * FROM adnet_links WHERE campaign_id = ? AND kind = ? AND domain_id = ?`).bind(campaignId, kind, domainId || "").first();
  if (found) return found;
  for (let i = 0; i < 5; i++) {
    const id = uid(); const code = newCode();
    try {
      await db.batch([
        db.prepare(`INSERT INTO adnet_links (id, code, partner_id, campaign_id, site_id, page_id, kind, domain_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, code, partnerId, campaignId, siteId, pageId, kind, domainId || ""),
        auditStatement(db, { actorType: "partner", actorId: partnerId, action: "link.create", entityType: "campaign", entityId: campaignId, newValue: kind, requestId: a?.requestId })
      ]);
      return await db.prepare(`SELECT * FROM adnet_links WHERE id = ?`).bind(id).first();
    } catch (e) {
      if (!/unique|constraint/i.test(String(e?.message))) throw e;
      const again = await db.prepare(`SELECT * FROM adnet_links WHERE campaign_id = ? AND kind = ? AND domain_id = ?`).bind(campaignId, kind, domainId || "").first();
      if (again) return again; // a parallel request made it; otherwise the code collided: try another
    }
  }
  throw new Error("link_code_unavailable");
}
/** Every link a partner has, with its campaign, site, page and reserved domain: the Links page and per-link results. */
export const listPartnerLinks = (db, partnerId) => rows(db.prepare(`SELECT l.id, l.code, l.kind, l.domain_id, l.created_at, l.campaign_id, c.name AS campaign_name, c.status AS campaign_status, c.page_id,
    s.name AS site_name, s.host AS site_host, p.path AS page_path, p.title AS page_title, d.hostname AS domain_host
  FROM adnet_links l JOIN adnet_campaigns c ON c.id = l.campaign_id JOIN adnet_sites s ON s.id = l.site_id JOIN adnet_site_pages p ON p.id = l.page_id
  LEFT JOIN adnet_domains d ON d.id = l.domain_id WHERE l.partner_id = ? ORDER BY l.created_at DESC LIMIT 300`).bind(partnerId));
export const getCreative = (db, id) => db.prepare(`SELECT ${CREATIVE_COLS} FROM adnet_creatives WHERE id = ?`).bind(id).first();
/** The stored picture (base64) of one banner, or null. */
export const getCreativeImage = (db, id) => db.prepare(`SELECT id, site_id, name, width, height, status, image_type, image_data FROM adnet_creatives WHERE id = ?`).bind(id).first();
export const listLinks = (db, campaignId) => rows(db.prepare(`SELECT l.*, d.hostname AS domain_host FROM adnet_links l LEFT JOIN adnet_domains d ON d.id = l.domain_id WHERE l.campaign_id = ? ORDER BY l.created_at`).bind(campaignId));

/** Everything the click check needs, in one read. */
export const getClickContext = (db, code) => db.prepare(
  `SELECT l.id AS link_id, l.code, l.kind, l.domain_id, l.partner_id, l.campaign_id, l.site_id, l.page_id,
          c.status AS campaign_status, c.start_at, c.end_at, p.status AS partner_status, s.status AS site_status, s.host AS site_host,
          pg.path AS page_path, pg.status AS page_status, d.hostname AS domain_host, d.status AS domain_status
   FROM adnet_links l JOIN adnet_campaigns c ON c.id = l.campaign_id JOIN adnet_partners p ON p.id = l.partner_id
   JOIN adnet_sites s ON s.id = l.site_id JOIN adnet_site_pages pg ON pg.id = l.page_id LEFT JOIN adnet_domains d ON d.id = l.domain_id
   WHERE l.code = ?`).bind(code).first();

// ---------- visits
export const insertVisit = (db, v) => db.prepare(`INSERT INTO adnet_visits (id, link_id, partner_id, campaign_id, site_id, destination_path, country, continent, referrer_host, device, ip_hash, asn, bot_score, signals, status, reason, rate_micro, rate_rule, rate_reason, ua_hash, ip_hash_prev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  .bind(v.id, v.linkId, v.partnerId, v.campaignId, v.siteId, v.destinationPath, v.country || null, v.continent || null, v.referrerHost || null, v.device || null, v.ipHash || null, v.asn ?? null, v.botScore ?? null, v.signals || null, v.status || "new", v.reason || null, v.rateMicro || 0, v.rateRule || null, v.rateReason || null, v.uaHash || null, v.ipHashPrev || null).run();
/** Marks a visit as reported by the live snippet (a site we do not host). Only ever moves server -> browser, once, before any verdict. */
export const setVisitSource = (db, id, source) => db.prepare(`UPDATE adnet_visits SET source = ? WHERE id = ? AND status IN ('new', 'landed')`).bind(source, id).run();
export const getVisit = (db, id) => db.prepare(`SELECT * FROM adnet_visits WHERE id = ?`).bind(id).first();
/** True only for the first landing of a visit; a replay changes nothing here (the load counter is raised separately). */
export async function markLanded(db, id, siteId) {
  const r = await db.prepare(`UPDATE adnet_visits SET landed_at = CURRENT_TIMESTAMP, status = 'landed', pages = MAX(pages, 1) WHERE id = ? AND site_id = ? AND landed_at IS NULL AND status = 'new'`).bind(id, siteId).run();
  return Number(r.meta?.changes || 0) === 1;
}
/** Counts every accepted page-load message, so a token used twice is visible. Only visits still waiting for a verdict change. */
export const addLoads = (db, id, n, loadIpHash) => db.prepare(`UPDATE adnet_visits SET load_count = load_count + ?, load_ip_hash = COALESCE(load_ip_hash, ?) WHERE id = ? AND status IN ('new', 'landed')`).bind(n, loadIpHash || null, id).run();
/** Engagement only ever goes up (so a repeated or reordered batch cannot lower it) and only after the page loaded. */
export const raiseEngagement = (db, id, e) => db.prepare(`UPDATE adnet_visits SET visible_ms = MAX(visible_ms, ?), scroll_pct = MAX(scroll_pct, ?), interactions = MAX(interactions, ?) WHERE id = ? AND status = 'landed'`).bind(e.visibleMs, e.scrollPct, e.interactions, id).run();
/** `cap` is how many pages the real time since landing allows; pages never go down and never above 50. */
export const addPageViews = (db, id, n, cap = 50) => db.prepare(`UPDATE adnet_visits SET pages = MAX(pages, MIN(pages + ?, ?, 50)) WHERE id = ? AND status = 'landed'`).bind(n, cap, id).run();

/** Records the verdict once. A visit that already has a final status is never changed by the engine. */
export async function setVerdict(db, { id, status, reason, flags }) {
  const r = await db.prepare(`UPDATE adnet_visits SET status = ?, reason = ?, flags = ?, verified_at = CURRENT_TIMESTAMP WHERE id = ? AND status IN ('new', 'landed')`).bind(status, reason || null, flags || null, id).run();
  return Number(r.meta?.changes || 0) === 1;
}
export async function visitCounts(db, { campaignId, partnerId }) {
  const [w, arg] = campaignId ? [`campaign_id = ?`, campaignId] : [`partner_id = ?`, partnerId];
  const r = await db.prepare(`SELECT COUNT(*) AS clicks, COALESCE(SUM(CASE WHEN landed_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS landed,
      COALESCE(SUM(CASE WHEN status = 'qualified' THEN 1 ELSE 0 END), 0) AS qualified, COALESCE(SUM(CASE WHEN status = 'in_review' THEN 1 ELSE 0 END), 0) AS in_review,
      COALESCE(SUM(CASE WHEN status IN ('rejected', 'reversed') THEN 1 ELSE 0 END), 0) AS rejected FROM adnet_visits WHERE ${w}`).bind(arg).first();
  return { clicks: Number(r.clicks), landed: Number(r.landed), qualified: Number(r.qualified), in_review: Number(r.in_review), rejected: Number(r.rejected) };
}
export const recentVisits = (db, campaignId) => rows(db.prepare(`SELECT clicked_at, landed_at, country, continent, device, referrer_host, status, reason, flags FROM adnet_visits WHERE campaign_id = ? ORDER BY clicked_at DESC, id DESC LIMIT 25`).bind(campaignId));

// ---------- replay protection and rate limits
export async function claimNonce(db, nonce, nowSec) {
  try { await db.prepare(`INSERT INTO adnet_nonces (nonce, seen_at) VALUES (?, ?)`).bind(nonce, nowSec).run(); return true; } catch (e) {
    if (/unique|constraint/i.test(String(e?.message))) return false;
    throw e;
  }
}
/** Hands a nonce back so the SAME signed request may be sent again. Used only when the Worker failed before it could finish the work. */
export const releaseNonce = (db, nonce) => db.prepare(`DELETE FROM adnet_nonces WHERE nonce = ?`).bind(nonce).run();
/**
 * Privacy retention: erases the network and browser hashes of visits clicked before `cutoff`, a batch at a time. Country, device, network number,
 * counts, status and money stay (reports and the ledger need them); what could point back at one visitor goes. Returns how many rows changed.
 */
export async function anonymiseOldVisits(db, cutoff, limit = 500) {
  const r = await db.prepare(`UPDATE adnet_visits SET ip_hash = NULL, ip_hash_prev = NULL, ua_hash = NULL, load_ip_hash = NULL
    WHERE id IN (SELECT id FROM adnet_visits WHERE clicked_at < ? AND (ip_hash IS NOT NULL OR ip_hash_prev IS NOT NULL OR ua_hash IS NOT NULL OR load_ip_hash IS NOT NULL) LIMIT ?)`).bind(cutoff, limit).run();
  return Number(r?.meta?.changes || 0);
}
export const pruneNonces = (db, olderThanSec) => db.prepare(`DELETE FROM adnet_nonces WHERE seen_at < ?`).bind(olderThanSec).run();

export const getActiveIntegrationForSite = (db, siteId) => db.prepare(`SELECT * FROM adnet_site_integrations WHERE site_id = ? AND status = 'active' ORDER BY key_version DESC LIMIT 1`).bind(siteId).first();


// ---------- phase 3: verification inputs
export const isBlockedNetwork = async (db, asn) => asn != null && !!(await db.prepare(`SELECT 1 AS x FROM adnet_blocked_networks WHERE asn = ? AND kind = 'blocked'`).bind(asn).first());
/** The kind staff gave this network (blocked, datacenter, vpn, proxy, allowed), or null when it is not listed. */
export const staffNetworkKind = async (db, asn) => (asn == null ? null : (await db.prepare(`SELECT kind FROM adnet_blocked_networks WHERE asn = ?`).bind(asn).first())?.kind || null);
export const addNetwork = async (db, { asn, label, kind = "blocked" }, a) => {
  try {
    await db.batch([db.prepare(`INSERT INTO adnet_blocked_networks (asn, label, kind) VALUES (?, ?, ?)`).bind(asn, label, kind), auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "network.block", entityType: "network", entityId: asn, newValue: `${kind}: ${label}`, requestId: a.requestId })]);
    return true;
  } catch (e) { if (/unique|constraint/i.test(String(e?.message))) return false; throw e; }
};
export const deleteNetwork = async (db, asn, a) => {
  const r = await db.batch([db.prepare(`DELETE FROM adnet_blocked_networks WHERE asn = ?`).bind(asn), auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "network.unblock", entityType: "network", entityId: asn, requestId: a.requestId })]);
  return Number(r[0]?.meta?.changes || 0) === 1;
};
export const listNetworks = (db) => rows(db.prepare(`SELECT asn, label, kind, created_at FROM adnet_blocked_networks ORDER BY asn`));

export const geoRulesFor = (db, siteId, campaignId) => rows(db.prepare(`SELECT scope, mode, kind, value FROM adnet_geo_rules WHERE scope = 'global' OR (scope = 'site' AND scope_id = ?) OR (scope = 'campaign' AND scope_id = ?)`).bind(siteId, campaignId));
export const listGeoRules = (db) => rows(db.prepare(`SELECT * FROM adnet_geo_rules ORDER BY scope, scope_id, mode, kind, value`));
export async function addGeoRule(db, r, a) {
  const id = uid();
  try {
    await db.batch([db.prepare(`INSERT INTO adnet_geo_rules (id, scope, scope_id, mode, kind, value) VALUES (?, ?, ?, ?, ?, ?)`).bind(id, r.scope, r.scopeId || "", r.mode, r.kind, r.value),
      auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "geo_rule.add", entityType: "geo_rule", entityId: id, newValue: `${r.scope}${r.scopeId ? `:${r.scopeId}` : ""} ${r.mode} ${r.kind} ${r.value}`, requestId: a.requestId })]);
    return id;
  } catch (e) { if (/unique|constraint/i.test(String(e?.message))) return null; throw e; }
}
export async function deleteGeoRule(db, id, a) {
  const old = await db.prepare(`SELECT * FROM adnet_geo_rules WHERE id = ?`).bind(id).first();
  if (!old) return false;
  await db.batch([db.prepare(`DELETE FROM adnet_geo_rules WHERE id = ?`).bind(id), auditStatement(db, { actorType: "staff", actorId: a.actorId, action: "geo_rule.remove", entityType: "geo_rule", entityId: id, oldValue: `${old.scope}${old.scope_id ? `:${old.scope_id}` : ""} ${old.mode} ${old.kind} ${old.value}`, requestId: a.requestId })]);
  return true;
}

/**
 * Visits that arrived earlier from the same network to the same campaign, still counting (not rejected, not abandoned).
 * The network hash is per UTC day, so a visit also carries yesterday's hash (ip_hash_prev) and matches both. With `requireBrowser` the browser string must
 * match too (a visit whose browser is unknown matches any). "Earlier" is insertion order (rowid), not the clock: two clicks in the same second must still be ordered, and a random id cannot do that.
 */
export const countEarlierFromNetwork = async (db, v, sinceStr, { requireBrowser = true } = {}) => Number((await db.prepare(
  `SELECT COUNT(*) AS n FROM adnet_visits WHERE campaign_id = ? AND (ip_hash = ? OR ip_hash = ?) AND id != ? AND status IN ('landed', 'qualified', 'in_review') AND clicked_at >= ? AND rowid < (SELECT rowid FROM adnet_visits WHERE id = ?)
     AND (? = 0 OR ua_hash IS NULL OR ? IS NULL OR ua_hash = ?)`
).bind(v.campaign_id, v.ip_hash, v.ip_hash_prev || v.ip_hash, v.id, sinceStr, v.id, requireBrowser ? 1 : 0, v.ua_hash || null, v.ua_hash || null).first()).n);
export const countPartnerClicksSince = async (db, partnerId, sinceStr) => Number((await db.prepare(`SELECT COUNT(*) AS n FROM adnet_visits WHERE partner_id = ? AND clicked_at >= ?`).bind(partnerId, sinceStr).first()).n);
export const networkShare = async (db, partnerId, asn, sinceStr) => {
  const r = await db.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN asn = ? THEN 1 ELSE 0 END), 0) AS same FROM adnet_visits WHERE partner_id = ? AND clicked_at >= ? AND status != 'abandoned'`).bind(asn, partnerId, sinceStr).first();
  return { total: Number(r.total), same: Number(r.same) };
};
export const countIdentical = async (db, v, sinceStr) => Number((await db.prepare(
  `SELECT COUNT(*) AS n FROM adnet_visits WHERE partner_id = ? AND clicked_at >= ? AND status IN ('landed', 'qualified', 'in_review') AND visible_ms / 1000 = ? AND scroll_pct = ? AND interactions = ? AND pages = ?`
).bind(v.partner_id, sinceStr, Math.floor(v.visible_ms / 1000), v.scroll_pct, v.interactions, v.pages).first()).n);
export const partnerHistory = async (db, partnerId) => {
  const r = await db.prepare(`SELECT COUNT(*) AS decided, COALESCE(SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END), 0) AS rejected FROM (SELECT status FROM adnet_visits WHERE partner_id = ? AND status IN ('rejected', 'qualified', 'in_review') ORDER BY clicked_at DESC, id DESC LIMIT 100)`).bind(partnerId).first();
  return { decided: Number(r.decided), rejected: Number(r.rejected) };
};

// ---------- sweep and review
export const listForSweep = (db, { clickedBefore, landedBefore, limit }) => rows(db.prepare(
  `SELECT id, status FROM adnet_visits WHERE (status = 'new' AND clicked_at < ?) OR (status = 'landed' AND landed_at < ?) ORDER BY clicked_at LIMIT ?`).bind(clickedBefore, landedBefore, limit));
export const markAbandoned = async (db, id) => Number((await db.prepare(`UPDATE adnet_visits SET status = 'abandoned', reason = 'no_arrival', verified_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'new'`).bind(id).run()).meta?.changes || 0) === 1;

export async function listReview(db, { limit, offset }) {
  const total = Number((await db.prepare(`SELECT COUNT(*) AS n FROM adnet_visits WHERE status = 'in_review'`).first()).n);
  return { total, rows: await rows(db.prepare(`SELECT v.id, v.clicked_at, v.country, v.device, v.flags, v.visible_ms, v.scroll_pct, v.interactions, v.pages, v.asn, v.campaign_id, c.name AS campaign_name, p.id AS partner_id, p.display_name AS partner_name
    FROM adnet_visits v JOIN adnet_campaigns c ON c.id = v.campaign_id JOIN adnet_partners p ON p.id = v.partner_id WHERE v.status = 'in_review' ORDER BY v.clicked_at, v.id LIMIT ? OFFSET ?`).bind(limit, offset)) };
}
export async function decideReview(db, { id, to, reason, actorId, requestId }) {
  const guard = `(SELECT status FROM adnet_visits WHERE id = ?) = 'in_review'`;
  const r = await db.batch([
    db.prepare(`INSERT INTO adnet_audit (actor_type, actor_id, action, entity_type, entity_id, old_value, new_value, reason, request_id) SELECT 'staff', ?, ?, 'visit', ?, 'in_review', ?, ?, ? WHERE ${guard}`).bind(String(actorId), `visit.review_${to === "qualified" ? "approve" : "reject"}`, id, to, reason || null, requestId || null, id),
    db.prepare(`UPDATE adnet_visits SET status = ?, reason = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'in_review'`).bind(to, to === "rejected" ? "staff_rejected" : null, String(actorId), id)
  ]);
  return Number(r[1]?.meta?.changes || 0) === 1;
}

// ---------- reports (computed on demand from visits; the daily totals table comes with the load test)
const GROUPS = { day: `substr(clicked_at, 1, 10)`, country: `COALESCE(country, '—')`, continent: `COALESCE(continent, '—')`, reason: `COALESCE(reason, '—')`, campaign: `campaign_id`, link: `link_id`, device: `COALESCE(device, '—')`, referrer: `COALESCE(referrer_host, '—')` };
export const REPORT_GROUPS = Object.keys(GROUPS);
export async function report(db, { by, since, until, siteId, partnerId, campaignId, limit = 50 }) {
  const g = GROUPS[by]; if (!g) throw new Error("bad_report_group");
  const w = [`clicked_at >= ?`]; const args = [since];
  if (until) { w.push(`clicked_at < ?`); args.push(until); } // exclusive upper bound (partner date ranges)
  if (siteId) { w.push(`site_id = ?`); args.push(siteId); }
  if (partnerId) { w.push(`partner_id = ?`); args.push(partnerId); }
  if (campaignId) { w.push(`campaign_id = ?`); args.push(campaignId); }
  const order = by === "day" ? `k DESC` : `clicks DESC, k`;
  return rows(db.prepare(`SELECT ${g} AS k, COUNT(*) AS clicks, COALESCE(SUM(CASE WHEN landed_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS landed,
      COALESCE(SUM(CASE WHEN status = 'qualified' THEN 1 ELSE 0 END), 0) AS qualified, COALESCE(SUM(CASE WHEN status = 'in_review' THEN 1 ELSE 0 END), 0) AS in_review,
      COALESCE(SUM(CASE WHEN status IN ('rejected', 'reversed') THEN 1 ELSE 0 END), 0) AS rejected, COALESCE(SUM(CASE WHEN status = 'abandoned' THEN 1 ELSE 0 END), 0) AS abandoned
    FROM adnet_visits WHERE ${w.join(" AND ")} GROUP BY k ORDER BY ${order} LIMIT ?`).bind(...args, limit));
}

// ---------- alert delivery log (one row per alert, channel and day; a site that stays broken alerts once per state, channel and day)
/** True when this call took the right to send (nobody sent this alert on this channel yet). */
export async function claimAlert(db, { key, kind, siteId, channel, detail }) {
  const r = await db.prepare(`INSERT OR IGNORE INTO adnet_alert_log (dedupe_key, kind, site_id, channel, detail) VALUES (?, ?, ?, ?, ?)`).bind(key, kind, siteId || null, channel, String(detail || "").slice(0, 300)).run();
  return Number(r?.meta?.changes || 0) === 1;
}
/** A send that failed gives the right back, so the next tick tries again. */
export const releaseAlert = (db, key) => db.prepare(`DELETE FROM adnet_alert_log WHERE dedupe_key = ?`).bind(key).run();
export const recentAlerts = (db, limit = 30) => rows(db.prepare(`SELECT a.dedupe_key, a.kind, a.site_id, a.channel, a.detail, a.created_at, s.name AS site_name FROM adnet_alert_log a LEFT JOIN adnet_sites s ON s.id = a.site_id ORDER BY a.created_at DESC, a.dedupe_key LIMIT ?`).bind(limit));
export const pruneAlerts = (db, days = 60) => db.prepare(`DELETE FROM adnet_alert_log WHERE created_at < datetime('now', ?)`).bind(`-${Math.max(1, Math.floor(days))} days`).run();
/** Every approved site with its active keys, for the health page. */
export const approvedSitesWithKeys = async (db) => {
  const sites = await rows(db.prepare(`SELECT id, name, host FROM adnet_sites WHERE status = 'approved' ORDER BY name`));
  const keys = await activeKeyHealth(db);
  return sites.map((s) => ({ ...s, keys: keys.filter((k) => k.site_id === s.id) }));
};
