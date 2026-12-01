// Partner Ads: is a site's integration working? Four states, as the blueprint asks:
//   active        reported within the window, no failed calls
//   erroring      reported within the window, but the site says calls to lummet-ads failed
//   disconnected  reported before, but not within the window
//   inactive      key issued, never reported (or revoked)
// `row` needs status, last_seen_at, last_error ("YYYY-MM-DD HH:MM:SS" UTC).
export const HEALTH_LABEL = { active: "Active", erroring: "Erroring", disconnected: "Disconnected", inactive: "Inactive" };
export function integrationHealth(row, nowMs = Date.now(), staleHours = 24) {
  if (row.status !== "active" || !row.last_seen_at) return "inactive";
  const seen = Date.parse(`${String(row.last_seen_at).replace(" ", "T")}Z`);
  if (!Number.isFinite(seen) || nowMs - seen > staleHours * 3600000) return "disconnected";
  return row.last_error ? "erroring" : "active";
}
/** Worst state of a set of keys for one site: erroring > disconnected > active; inactive only when nothing else is there. */
export function siteHealth(rows, nowMs, staleHours) {
  const states = rows.filter((r) => r.status === "active").map((r) => integrationHealth(r, nowMs, staleHours));
  if (!states.length) return "inactive";
  for (const s of ["erroring", "disconnected", "active"]) if (states.includes(s)) return s;
  return "inactive";
}
