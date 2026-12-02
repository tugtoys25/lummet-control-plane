// Partner Ads: connecting an ads site to its Lummet site so it works with no manual steps.
// The ads "key" is the site's password to lummet-ads: every click and page-load report the site sends is signed with it, which is what
// stops anyone from faking traffic. Each site has its own key; the secret half is stored encrypted and shown once. When the ads site is
// linked to a Lummet site, the key is put on that site's running Worker for you (site-push.js). This module decides WHEN to make and apply
// a key by itself, and describes the setup as a short checklist for the staff page.
//
// Rule that keeps staff from being stuck: a key is only made automatically when it can be applied right away. A key whose secret nobody
// saw and that never reached the site would be useless, so if applying fails the new key is revoked again and the reason is reported.
import { encryptSecret, aadFor, generateSecret } from "../crypto.js";
import { adsKeyEnv } from "./key.js";
import { syncAdsKeyToTenant, describePush } from "./site-push.js";
import { platformSiteByTenant } from "../repositories/adnet-pickers.js";
import * as repo from "../repositories/adnet-ads.js";

/** Makes a key (secret returned once, never stored readable). Returns { ok, id, secret, keyVersion } or { ok:false, error }. */
export async function createKey(env, db, siteId, a0) {
  const secret = generateSecret(); const id = crypto.randomUUID(); const keyVersion = await repo.nextKeyVersion(db, siteId);
  let enc; try { enc = await encryptSecret(adsKeyEnv(env), secret, aadFor("adnet_site_integrations", id, "secret_enc")); } catch (_) { return { ok: false, error: "encryption_key_not_configured" }; }
  await repo.createIntegration(db, { id, siteId, keyVersion, secretEnc: enc.encryptedSecret, secretIv: enc.secretIv }, a0);
  return { ok: true, id, secret, keyVersion };
}

/**
 * A site we do not host cannot hold a secret, so its key lives only inside lummet-ads: made here, never shown, used to sign the visit tokens of links that send
 * visitors to it (the reserved redirect domains) and to read the snippet's reports. Does nothing for a hosted site, an unapproved site, or one that already has a key.
 */
export async function ensureBrowserKey(env, db, siteId, { a0 } = {}) {
  try {
    const site = await repo.getSite(db, siteId);
    if (!site || site.status !== "approved" || site.tenant_id) return { done: false, reason: "not_applicable" };
    // Only a site that went the outside-site way (added by its owner, or one that proved control) gets the hidden browser key. A site staff set up by hand keeps its manual key and nothing else.
    if (!site.owner_partner_id && !site.proof_verified_at) return { done: false, reason: "not_an_outside_site" };
    const keys = await repo.listIntegrations(db, siteId);
    if (keys.some((i) => i.status === "active")) return { done: true, made: false };
    // A site staff added by hand that has ever had a key (even a revoked one) is on the manual-key flow: a hidden second key would sit beside the manual key staff make next.
    if (!site.owner_partner_id && keys.length) return { done: false, reason: "has_manual_key_history" };
    const key = await createKey(env, db, siteId, a0 || {});
    return key.ok ? { done: true, made: true, integrationId: key.id } : { done: false, reason: key.error };
  } catch (e) { return { done: false, reason: String(e?.message || e).slice(0, 120) }; }
}

const WHY = {
  site_not_found: "That site was not found.",
  site_not_approved: "Approve the site first (it needs the owner's consent).",
  not_linked: "Link it to a Lummet site first.",
  site_not_deployed: "The Lummet site is not deployed yet. Its first deployment will carry the key; press Connect again then.",
  ads_base_url_not_set: "Set ads_base_url on the Partner Ads Overview page first (the public address of lummet-ads).",
  encryption_key_not_configured: "The Partner Ads encryption key is not configured on the control plane.",
  could_not_apply: "The key could not be applied to the site's Worker, so no key was kept."
};
export const describeConnect = (r) => (r.done ? (r.made ? "A key was made and applied to the site's Worker. Nothing else to do." : "The site's existing key was applied to its Worker.") : `${WHY[r.reason] || r.reason}${r.detail ? ` (${r.detail})` : ""}`);

/**
 * Makes sure an approved, linked, deployed ads site has an active key on its Worker. Returns { done, made?, reason?, detail? }; never throws.
 * Does nothing (and creates nothing) unless every precondition holds, so it is safe to call after any change.
 */
export async function ensureKeyApplied(env, db, siteId, { settings, a0, audit } = {}) {
  try {
    const site = await repo.getSite(db, siteId);
    if (!site) return { done: false, reason: "site_not_found" };
    if (site.status !== "approved") return { done: false, reason: "site_not_approved" };
    if (!site.tenant_id) return { done: false, reason: "not_linked" };
    if (!settings?.ads_base_url) return { done: false, reason: "ads_base_url_not_set" };
    const lummet = await platformSiteByTenant(env, site.tenant_id);
    if (!lummet) return { done: false, reason: "not_linked" };
    if (lummet.status !== "active") return { done: false, reason: "site_not_deployed" };
    const hasKey = (await repo.listIntegrations(db, siteId)).some((i) => i.status === "active");
    if (hasKey) { const push = await syncAdsKeyToTenant(env, site.tenant_id); return push.applied ? { done: true, made: false } : { done: false, reason: "could_not_apply", detail: describePush(push) }; }
    const key = await createKey(env, db, siteId, a0 || {});
    if (!key.ok) return { done: false, reason: key.error };
    if (audit) await audit("adnet_site", siteId, "integration_create_auto", true, 200);
    const push = await syncAdsKeyToTenant(env, site.tenant_id);
    if (push.applied) { if (audit) await audit("adnet_site", siteId, "key_applied_to_site", true, 200); return { done: true, made: true, integrationId: key.id }; }
    // Nobody saw the secret and the site did not get it: take the key back so the page does not claim a working setup.
    await repo.revokeIntegration(db, { id: key.id, siteId, actorId: a0?.actorId, requestId: a0?.requestId });
    await syncAdsKeyToTenant(env, site.tenant_id);               // put back whatever was there before (or nothing)
    if (audit) await audit("adnet_site", siteId, "key_not_applied_to_site", false, 202);
    return { done: false, reason: "could_not_apply", detail: describePush(push) };
  } catch (e) {
    return { done: false, reason: "could_not_apply", detail: String(e?.message || e).slice(0, 120) };
  }
}

/** The setup as a checklist: [{ label, state: done | todo | na, hint }] plus the one thing to do next. Pure, so the page and the tests agree. */
export function connectionSteps({ site, integrations, baseUrl, lummetSite, match }) {
  const active = integrations.filter((i) => i.status === "active");
  const reporting = active.find((i) => i.last_seen_at);
  const linked = !!site.tenant_id;
  const outside = !linked && !!(site.owner_partner_id || site.proof_token);
  const steps = [
    ...(outside ? [{ label: "Ownership proven (DNS, file, meta tag or live snippet)", state: site.proof_verified_at && !site.proof_lost_at ? "done" : "todo", hint: site.proof_lost_at ? "The proof is gone: the owner must put it back." : "The owner (or staff) runs a check on the proof card below." }] : []),
    { label: "Owner consent recorded", state: site.owner_consent_at ? "done" : "todo", hint: "Write down who agreed and how." },
    { label: "Site approved", state: site.status === "approved" ? "done" : "todo", hint: site.owner_consent_at ? "Press Approve." : "Needs the owner's consent first." },
    { label: "Linked to a Lummet site", state: linked ? "done" : "todo", hint: linked ? "" : match?.length === 1 ? `We found ${match[0].name} with the same address.` : "Choose the Lummet site that hosts this address, or use the manual steps if it is hosted elsewhere." },
    { label: "lummet-ads address set", state: baseUrl ? "done" : "todo", hint: "Set ads_base_url on the Partner Ads Overview page." },
    { label: "Key made and applied", state: active.length ? "done" : "todo", hint: linked ? "Connect makes it and puts it on the site's Worker for you." : outside ? "Made automatically when the site is approved. It stays inside lummet-ads; the site only needs the one-line snippet." : "Make a key and set it on the site by hand." },
    { label: "Site is reporting", state: reporting ? "done" : "todo", hint: reporting ? `Last report ${reporting.last_seen_at} (UTC).` : "Appears here within an hour of the site running the key." }
  ];
  const first = steps.find((s) => s.state === "todo");
  return { steps, next: first ? first.label : null, canAuto: !!(site.status === "approved" && baseUrl && (linked || match?.length === 1) && (!active.length || !reporting)) };
}
