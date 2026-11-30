// Partner Ads: put a site's ads key on the site's Worker the moment staff make, revoke or relink it, instead of waiting for the next deployment.
//
// A deployment already carries ADS_BASE_URL, ADS_INTEGRATION_ID and ADS_SECRET (site-bindings.js). This module applies the same three values to
// the RUNNING Worker through Cloudflare's secrets endpoint, in the account the site runs on (Lummet's, or the customer's own for custom hosting).
// Nothing here can block or undo the staff action: the key is already saved, and a failure is reported so staff know to redeploy instead.
//
// Only sites linked to a Lummet site can be reached. A site hosted elsewhere has no credentials here; it gets the manual instructions.
import * as cloudflare from "../infra-cloudflare.js";
import * as customHosting from "../custom-hosting.js";
import { resolveResourceNames } from "../provisioning.js";
import { partnerAdsBindings } from "../site-bindings.js";
import { platformSiteByTenant } from "../repositories/adnet-pickers.js";

export const ADS_SECRET_NAMES = ["ADS_BASE_URL", "ADS_INTEGRATION_ID", "ADS_SECRET"];
const ref = { infra: cloudflare };
/** Tests only: swap Cloudflare for a recorder. Called with nothing it restores the real one. */
export function __setPushInfraForTests(infra) { ref.infra = infra || cloudflare; }

/**
 * Makes the site's Worker match what the next deployment would give it: the newest active key of its approved ads site, or no ads secrets at all.
 * Returns { applied, action?, workerName?, reason? }. Never throws.
 */
export async function syncAdsKeyToTenant(env, tenantId) {
  try {
    if (!tenantId) return { applied: false, reason: "not_linked" };
    if (!env.ADS_DB) return { applied: false, reason: "ads_not_configured" };
    const site = await platformSiteByTenant(env, tenantId);
    if (!site) return { applied: false, reason: "not_linked" };
    // A site that has never been deployed has no Worker yet; its first deployment carries the key.
    if (site.status !== "active") return { applied: false, reason: "site_not_deployed" };
    let hosting = null;
    try { hosting = await customHosting.contextForSite(env, site); } catch (e) { return { applied: false, reason: `hosting_unavailable: ${String(e?.message || e).slice(0, 120)}` }; }
    const cfEnv = hosting ? hosting.cfEnv : env;
    const names = await resolveResourceNames(env, site);
    const wanted = await partnerAdsBindings(env, site, hosting ? names.host : (site.primary_domain || names.host));
    const infra = ref.infra;
    if (wanted.length) {
      for (const b of wanted) await infra.putWorkerSecret(cfEnv, { workerName: names.workerName, name: b.name, text: b.text });
      return { applied: true, action: "set", workerName: names.workerName };
    }
    for (const name of ADS_SECRET_NAMES) await infra.deleteWorkerSecret(cfEnv, { workerName: names.workerName, name });
    return { applied: true, action: "removed", workerName: names.workerName };
  } catch (e) {
    return { applied: false, reason: `failed: ${String(e?.message || e).slice(0, 160)}` };
  }
}

/** One line for staff. */
export function describePush(r) {
  if (r.applied) return r.action === "set" ? "Applied to the site's Worker now. No redeploy needed." : "Removed from the site's Worker.";
  if (r.reason === "not_linked") return "Not linked to a Lummet site: set the key on the site by hand.";
  if (r.reason === "site_not_deployed") return "The site is not deployed yet; its first deployment carries the key.";
  if (r.reason === "ads_not_configured") return "Partner Ads is not bound on the control plane; redeploy the site to apply the key.";
  return `Saved, but could not be applied to the site's Worker automatically (${r.reason}). Redeploy the site to apply it.`;
}
