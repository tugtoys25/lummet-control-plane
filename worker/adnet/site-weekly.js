// Partner Ads: the weekly summary for the owner of a site we do not host (setting site_landings_weekly, on by default).
// Every Monday (UTC) each owner of an approved partner-added site that had snippet landings or promoter clicks in the last 7 days gets one notice
// (in their notices, and by e-mail when notify_email_enabled is on and they have not opted out). The notice id carries the Monday, so a repeat run writes nothing.
// It never names a promoter. A failure for one site never stops the others.
import * as ownerRepo from "../repositories/adnet-site-owner-tools.js";
import * as proofRepo from "../repositories/adnet-site-proof.js";
import { throttleHit } from "../repositories/adnet.js";

export const WEEKLY_DAY = 1; // Monday, UTC
const MAX_PAGES = 5;
const n = (v) => Number(v || 0).toLocaleString("en-US");
export const weekKey = (now) => new Date(now).toISOString().slice(0, 10);

export function weeklyBody(a) {
  const parts = [];
  if (a.landings > 0) parts.push(`${n(a.landings)} landing${a.landings === 1 ? "" : "s"} on ${n(a.paths)} page${a.paths === 1 ? "" : "s"} reported by your snippet`);
  if (a.clicks > 0) parts.push(`${n(a.clicks)} click${a.clicks === 1 ? "" : "s"} sent by promoters, ${n(a.qualified)} counted so far`);
  return `Last 7 days on ${a.host}: ${parts.join("; ")}. Open My sites for the pages and the CSV of daily landings.`;
}

export async function sendWeeklyLandings(db, settings, { now = Date.now() } = {}) {
  const out = { sent: 0 };
  if (settings.partner_sites_enabled !== "on" || settings.site_landings_weekly === "off") return out;
  if (new Date(now).getUTCDay() !== WEEKLY_DAY) return out;
  // Once an hour at most, so the tick does not look every five minutes on a Monday. The notice id is what makes a repeat harmless.
  if ((await throttleHit(db, "site-weekly-run", 3600, Math.floor(now / 1000))) > 1) return out;
  const week = weekKey(now);
  let after = "";
  for (let page = 0; page < MAX_PAGES; page++) {
    const batch = await ownerRepo.weeklyOwnerActivity(db, { afterId: after, limit: 100 });
    if (!batch.length) break;
    for (const a of batch) {
      after = a.id;
      if (!(Number(a.landings) > 0 || Number(a.clicks) > 0)) continue;
      const r = await proofRepo.notifyPartner(db, { id: `site-weekly:${week}:${a.id}`, partnerId: a.owner_partner_id, kind: "site.landings_weekly", title: `Last week on ${a.host}`, body: weeklyBody({ host: a.host, landings: Number(a.landings), paths: Number(a.paths), clicks: Number(a.clicks), qualified: Number(a.qualified) }) }).catch(() => null);
      if (Number(r?.meta?.changes || 0) === 1) out.sent += 1;
    }
    if (batch.length < 100) break;
  }
  return out;
}
