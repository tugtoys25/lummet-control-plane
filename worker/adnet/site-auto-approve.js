// Partner Ads: optional automatic approval of a site whose owner proved control (setting site_auto_approve, off by default).
// It is the same decision staff make by hand, taken by the system only when every condition holds: the site is one we do not host, it is still waiting, the proof that
// passed counts under the chosen policy, and the owner consent (recorded by that proof) exists. A disabled site is never approved this way, so a site that was switched off
// (by staff, or because its proof was lost) stays off until a person decides.
import * as repo from "../repositories/adnet-site-proof.js";
import { countsAsProof, METHODS } from "./site-proof.js";
import { ensureBrowserKey } from "./site-connect.js";
import { notify } from "./staff-notice-write.js";

/** Call after a proof passed. Records the owner consent when the proof counts, then approves when allowed. Returns { consent, approved }. */
export async function afterProofPassed(env, db, settings, siteId, method, { a0 = {} } = {}) {
  const out = { consent: false, approved: false };
  const site = await repo.getSiteRow(db, siteId);
  if (!site || site.tenant_id || !countsAsProof(settings.site_proof_policy, method)) return out;
  if (!site.proof_verified_at) await repo.stampVerified(db, siteId, method);
  if (!site.owner_consent_at) out.consent = await repo.recordProofConsent(db, siteId, method);
  if (settings.site_auto_approve !== "on" || site.status !== "pending") return out;
  out.approved = await repo.autoApprove(db, siteId, method);
  if (!out.approved) return out;
  if (settings.outside_site_tracking !== "off") await ensureBrowserKey(env, db, siteId, { a0 }).catch(() => {});
  if (site.owner_partner_id) await repo.notifyPartner(db, { id: `site-decision:${siteId}:approved:auto`, partnerId: site.owner_partner_id, kind: "site.decision", title: `Your site was approved: ${site.host}`, body: "Ownership was confirmed, so it was approved automatically. Partners can now promote the pages you listed in My sites." }).catch(() => {});
  await notify(db, settings, { id: `site-auto:${siteId}`, kind: "feed.site_auto_approved", token: "sites", title: `Site approved automatically: ${site.name}`, body: `${site.host} proved ownership (${method}) and was approved because site_auto_approve is on.`, link: `/platform/ads/sites/${siteId}` });
  return out;
}

/**
 * The tick's catch-up: any pending site that already has a passing proof (for example the live snippet, which reports from the public Worker and cannot do this itself) gets its
 * owner consent recorded and, with site_auto_approve on, is approved. A few sites per tick. A failure for one site never stops the others.
 */
export async function settleProvenSites(env, db, settings, { limit = 20 } = {}) {
  const methods = METHODS.filter((m) => countsAsProof(settings.site_proof_policy, m));
  const out = { consent: 0, approved: 0 };
  for (const row of await repo.provenPendingSites(db, methods, limit)) {
    const r = await afterProofPassed(env, db, settings, row.id, row.method, { a0: { actorId: "site-proof" } }).catch(() => null);
    if (r?.consent) out.consent += 1;
    if (r?.approved) out.approved += 1;
  }
  return out;
}
