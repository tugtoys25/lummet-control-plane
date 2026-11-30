// Lists behind the Partner Ads drop-downs, and the lookups that hand a managed site its ads key.
const all = async (db, sql, ...a) => (await db.prepare(sql).bind(...a).all()).results || [];
const LIMIT = 500;

export async function adsOptions(db) {
  const [partners, sites, campaigns, versions, earnings] = await Promise.all([
    all(db, `SELECT id, display_name, email, status FROM adnet_partners ORDER BY display_name COLLATE NOCASE LIMIT ${LIMIT}`),
    all(db, `SELECT id, name, host FROM adnet_sites ORDER BY name COLLATE NOCASE LIMIT ${LIMIT}`),
    all(db, `SELECT c.id, c.name, p.display_name AS partner FROM adnet_campaigns c JOIN adnet_partners p ON p.id = c.partner_id ORDER BY c.created_at DESC LIMIT ${LIMIT}`),
    all(db, `SELECT v.id, v.version, v.status, a.name FROM adnet_agreement_versions v JOIN adnet_agreements a ON a.id = v.agreement_id ORDER BY a.name, v.version DESC LIMIT ${LIMIT}`),
    all(db, `SELECT e.visit_id, e.amount_micro, e.state, e.created_at, p.display_name AS partner, c.name AS campaign FROM adnet_earnings e
      JOIN adnet_partners p ON p.id = e.partner_id JOIN adnet_campaigns c ON c.id = e.campaign_id
      WHERE e.state NOT IN ('none', 'reversed') ORDER BY e.created_at DESC LIMIT 200`)
  ]);
  return { partners, sites, campaigns, versions, earnings };
}

const PLATFORM_SITE = `SELECT tenant_id, name, COALESCE(NULLIF(primary_domain, ''), (SELECT d.hostname FROM domains d WHERE d.site_id = sites.id AND d.is_primary = 1 AND d.removed_at IS NULL LIMIT 1)) AS host
  FROM sites WHERE tenant_id IS NOT NULL AND deleted_at IS NULL`;
export const platformSites = (env) => all(env.LUMMET_DB, `${PLATFORM_SITE} ORDER BY name COLLATE NOCASE LIMIT ${LIMIT}`);
export const platformSite = (env, tenantId) => env.LUMMET_DB.prepare(`${PLATFORM_SITE} AND tenant_id = ?`).bind(tenantId).first();
/** The Lummet site row behind a tenant id, whole: the key push needs its status, domain and hosting. */
export const platformSiteByTenant = (env, tenantId) => env.LUMMET_DB.prepare(`SELECT * FROM sites WHERE tenant_id = ? AND deleted_at IS NULL LIMIT 1`).bind(tenantId).first();
/** Lummet sites whose primary domain, or any live domain, is this host (with or without www.). More than one match means staff must choose. */
export const platformSitesByHost = (env, host) => {
  const h = String(host || "").trim().toLowerCase().replace(/^www\./, "");
  if (!h) return Promise.resolve([]);
  return all(env.LUMMET_DB, `SELECT tenant_id, name, host FROM (${PLATFORM_SITE}) WHERE lower(host) IN (?, ?) OR tenant_id IN (
      SELECT s2.tenant_id FROM sites s2 JOIN domains d ON d.site_id = s2.id WHERE s2.tenant_id IS NOT NULL AND s2.deleted_at IS NULL AND d.removed_at IS NULL AND lower(d.hostname) IN (?, ?))
    ORDER BY name COLLATE NOCASE LIMIT 10`, h, `www.${h}`, h, `www.${h}`);
};
/** Other ads sites already linked to this Lummet site: a key would be ambiguous between them, so staff are told. */
export const adsSitesForTenant = (db, tenantId, exceptId) => all(db, `SELECT id, name, host FROM adnet_sites WHERE tenant_id = ? AND id != ? ORDER BY name COLLATE NOCASE LIMIT 5`, tenantId, exceptId || "");
export const linkAdsSite = (db, id, tenantId) => db.prepare(`UPDATE adnet_sites SET tenant_id = ? WHERE id = ?`).bind(tenantId, id).run();

/** The newest active key of an approved ads site linked to this tenant, plus the lummet-ads address. */
export async function siteIntegration(db, tenantId, host) {
  const key = await db.prepare(`SELECT i.id, i.secret_enc, i.secret_iv FROM adnet_site_integrations i JOIN adnet_sites s ON s.id = i.site_id
    WHERE s.tenant_id = ? AND s.status = 'approved' AND i.status = 'active' ORDER BY (lower(s.host) = lower(?)) DESC, i.key_version DESC LIMIT 1`).bind(tenantId, host || "").first();
  if (!key) return null;
  const base = await db.prepare(`SELECT value FROM adnet_settings WHERE key = 'ads_base_url'`).first();
  return base?.value ? { ...key, baseUrl: base.value } : null;
}
