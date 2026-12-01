// Partner Ads: storage for the IP-data verdict cache. Keyed by the hashed address, never the address itself.
// Times arrive as 'YYYY-MM-DD HH:MM:SS' text from the caller (repositories import no business modules).

export const getCachedSignals = (db, ipHash, provider, nowSql) => db.prepare(`SELECT signals FROM adnet_ipintel_cache WHERE ip_hash = ? AND provider = ? AND expires_at > ?`).bind(ipHash, provider, nowSql).first();

export const putCachedSignals = (db, ipHash, provider, signals, expiresSql) => db.prepare(`INSERT OR REPLACE INTO adnet_ipintel_cache (ip_hash, provider, signals, expires_at) VALUES (?, ?, ?, ?)`).bind(ipHash, provider, signals, expiresSql).run();

/** Deletes up to `limit` expired rows; returns how many went. */
export const pruneCachedSignals = async (db, nowSql, limit = 500) => Number((await db.prepare(`DELETE FROM adnet_ipintel_cache WHERE ip_hash IN (SELECT ip_hash FROM adnet_ipintel_cache WHERE expires_at <= ? LIMIT ?)`).bind(nowSql, limit).run())?.meta?.changes || 0);
