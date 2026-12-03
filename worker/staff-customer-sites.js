// =====================================================
// STAFF: CREATE A SITE FOR A CUSTOMER, AND ASSIGN A SITE TO ANOTHER CUSTOMER  (migration 0117)
//
// Both operations REUSE the code customers already use, so staff get exactly the same behaviour (wizard presets, clone, platform
// domain and address label rules, custom hosting, status events, webhooks):
//   create  -> sites.createSite() with an explicit `staff` marker (audited as the staff member, optional billing-gate bypass)
//   assign  -> one atomic batch that changes sites.organization_id (nothing else about the site is touched: same id, slug, tenant,
//              Cloudflare resources, hostnames and host bindings), moves the site's stored backups, revokes API keys scoped to just
//              this site, and records a site_assignments row. A site belongs to an ORGANIZATION; "assign to a person" means the
//              organization that person owns (or one the staff member names).
//
// Nothing here runs unless a staff member with the permission calls it. Customers never reach it.
// Permission: area "platform", resource "customer_sites": "read" searches and previews, "create" creates a site for a customer,
// "update" assigns. Super admins pass every check (rbac.js).
// =====================================================
import * as repo from "./repositories/staff-customer-sites.js";
import * as sites from "./sites.js";
import * as entitlements from "./entitlements.js";
import * as platformDomains from "./platform-domains.js";
import * as plans from "./plans.js";
import { evaluateWriteGate } from "./access.js";
import { enqueueSiteAccessPush } from "./site-access.js";
import { isCustomHosted } from "./custom-hosting.js";
import * as siteOverrides from "./staff-site-overrides.js";

export const PERMISSION = { area: "platform", resource: "customer_sites", read: "read", create: "create", update: "update" };
export const REASON_MIN = 5;
export const REASON_MAX = 500;
const NOT_ASSIGNABLE = ["deleting", "deleted"];

const cleanReason = (v) => (typeof v === "string" ? v.trim() : "");
const asId = (v) => (typeof v === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(v) ? v : null);

/**
 * Who a site is created for / assigned to. Accepts an organizationId, a userId, or both.
 *   organizationId only  the organization must be active.
 *   userId only          the person's single active owned organization; several -> 409 organization_required with the list; none -> 409.
 *   both                 the person must be a member of the organization.
 */
export async function resolveTarget(env, { organizationId, userId } = {}) {
  const orgId = asId(organizationId), uid = asId(userId);
  if (!orgId && !uid) return { ok: false, status: 422, error: "target_required" };
  let user = null;
  if (uid) {
    user = await repo.getUser(env, uid);
    if (!user) return { ok: false, status: 404, error: "user_not_found" };
    if (user.status === "disabled") return { ok: false, status: 409, error: "user_disabled" };
  }
  let organization = null; let role = null;
  if (orgId) {
    organization = await repo.getOrganization(env, orgId);
    if (!organization) return { ok: false, status: 404, error: "organization_not_found" };
    if (user) {
      const m = await repo.getMembership(env, orgId, uid);
      if (!m) return { ok: false, status: 422, error: "user_not_in_organization" };
      role = m.role;
    }
  } else {
    const owned = await repo.listOwnedActiveOrganizations(env, uid);
    if (owned.length === 0) return { ok: false, status: 409, error: "user_has_no_organization" };
    if (owned.length > 1) return { ok: false, status: 409, error: "organization_required", organizations: owned };
    organization = await repo.getOrganization(env, owned[0].id);
    role = "owner";
  }
  if (organization.status !== "active") return { ok: false, status: 409, error: "organization_not_active" };
  return { ok: true, organization, user, role };
}

export async function searchCustomers(env, q) {
  const term = cleanReason(q);
  if (term.length < 2 || term.length > 100) return { ok: false, status: 422, error: "query_too_short" };
  return { ok: true, users: await repo.searchUsers(env, term), organizations: await repo.searchOrganizations(env, term) };
}

export async function searchSites(env, q) {
  const term = cleanReason(q);
  if (term.length < 2 || term.length > 100) return { ok: false, status: 422, error: "query_too_short" };
  return { ok: true, sites: await repo.searchSites(env, term) };
}

/** What the create form needs for one organization: only what that organization could pick itself. */
export async function createOptions(env, { organizationId, userId } = {}) {
  const t = await resolveTarget(env, { organizationId, userId });
  if (!t.ok) return t;
  const products = (await plans.listProducts(env)).map((p) => ({ id: p.id, name: p.name, slug: p.slug, templateLine: p.template_line || "casino" }));
  const domains = await platformDomains.customerDomainOptions(env, { organizationId: t.organization.id });
  return { ok: true, organization: { id: t.organization.id, name: t.organization.name }, products, domains };
}

/** A site for a customer. Same rules as the customer's own form; the staff member adds a written reason and may lift two gates. */
export async function createForCustomer(env, input = {}) {
  const { adminId, reason: rawReason, overrideLimit = false, bypassBilling = false } = input;
  const reason = cleanReason(rawReason);
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) return { ok: false, status: 422, error: "reason_required" };
  const t = await resolveTarget(env, input);
  if (!t.ok) return t;
  const organizationId = t.organization.id;

  const maxSites = await entitlements.checkEntitlement(env, organizationId, "sites.max");
  const current = await sites.countActiveSitesForOrganization(env, organizationId);
  const overLimit = typeof maxSites === "number" && current >= maxSites;
  if (overLimit && !overrideLimit) return { ok: false, status: 403, error: "site_limit_reached", limit: maxSites, current };

  const result = await sites.createSite(env, {
    organizationId, name: input.name, productId: input.productId, actorUserId: null,
    preset: input.preset, cloneFromSiteId: input.cloneFromSiteId, cloneFromTenantId: input.cloneFromTenantId, sections: input.sections,
    platformDomainId: input.platformDomainId, subdomain: input.subdomain,
    hosting: input.hosting && typeof input.hosting === "object" && input.hosting.mode === "custom" ? input.hosting : null,
    hostingInfra: input.hostingInfra,
    staff: { adminId, bypassWriteGate: !!bypassBilling }
  });
  if (!result.ok) return result;
  // The decision to lift the site limit and/or the billing restriction must follow the site through provisioning and its first deploy
  // (staff-site-overrides.js), otherwise it is created and then refused at the next step. A failure to record it never loses the site: it is reported.
  let overrideRecorded = true;
  if (overLimit || bypassBilling) {
    try { overrideRecorded = !!(await siteOverrides.setOverride(env, { siteId: result.siteId, overrideLimit: overLimit, bypassBilling: !!bypassBilling, reason, adminId })).ok; }
    catch (_) { overrideRecorded = false; }
  }
  return { ...result, organization: { id: organizationId, name: t.organization.name }, overrodeLimit: overLimit, bypassedBilling: !!bypassBilling, overrideRecorded };
}

/** What an assignment would do and what stops it. Writes nothing. */
export async function previewAssignment(env, { siteId, organizationId, userId, overrideLimit = false } = {}) {
  const sid = asId(siteId);
  if (!sid) return { ok: false, status: 422, error: "site_required" };
  const site = await repo.getSite(env, sid);
  if (!site) return { ok: false, status: 404, error: "site_not_found" };
  const t = await resolveTarget(env, { organizationId, userId });
  if (!t.ok) return t;

  const blockers = []; const warnings = [];
  if (NOT_ASSIGNABLE.includes(site.status)) blockers.push({ code: "site_deleting" });
  if (site.organization_id === t.organization.id) blockers.push({ code: "already_in_organization" });
  if (await isCustomHosted(env, sid)) blockers.push({ code: "custom_hosted" });
  const openJobs = await repo.countOpenJobs(env, sid);
  if (openJobs > 0) blockers.push({ code: "site_busy", openJobs });
  if (await repo.hasOpenDomainMove(env, sid)) blockers.push({ code: "domain_move_open" });
  if (await repo.hasOpenHostingTransfer(env, sid)) blockers.push({ code: "hosting_transfer_open" });

  const maxSites = await entitlements.checkEntitlement(env, t.organization.id, "sites.max");
  const current = await sites.countActiveSitesForOrganization(env, t.organization.id);
  if (typeof maxSites === "number" && current >= maxSites) {
    if (overrideLimit) warnings.push({ code: "target_site_limit_overridden", limit: maxSites, current });
    else blockers.push({ code: "target_site_limit", limit: maxSites, current });
  }

  const apiKeys = await repo.countSiteApiKeys(env, sid);
  const backups = await repo.countSiteBackups(env, sid);
  const bindings = await repo.countActiveHostBindings(env, sid);
  if (apiKeys > 0) warnings.push({ code: "api_keys_revoked", count: apiKeys });
  if (backups > 0) warnings.push({ code: "backups_move_with_site", count: backups });
  if (bindings > 0) warnings.push({ code: "host_bindings_stay", count: bindings });
  warnings.push({ code: "billing_follows_new_organization" });
  if (t.user && !["owner", "admin"].includes(t.role)) warnings.push({ code: "user_role_cannot_manage_sites", role: t.role });
  if (site.platform_domain_id) {
    const choosable = await platformDomains.listChoosableDomains(env, { organizationId: t.organization.id });
    if (!choosable.some((d) => d.id === site.platform_domain_id)) warnings.push({ code: "domain_not_choosable_by_target" });
  }
  try {
    const gate = await evaluateWriteGate(env, { organizationId: t.organization.id, method: "POST", subPath: "/sites" });
    if (gate.blocked) warnings.push({ code: "target_billing_restricted" });
  } catch (_) { /* informational only */ }

  const from = await repo.getOrganization(env, site.organization_id);
  return {
    ok: true, blockers, warnings,
    site: { id: site.id, name: site.name, slug: site.slug, status: site.status },
    from: from ? { id: from.id, name: from.name } : { id: site.organization_id, name: null },
    to: { id: t.organization.id, name: t.organization.name, userId: t.user ? t.user.id : null }
  };
}

/** The move. Needs the written reason and the site's exact name typed back (the same safeguard as deleting a site). */
export async function assignSite(env, { siteId, organizationId, userId, reason: rawReason, confirmSiteName, overrideLimit = false, adminId } = {}) {
  const reason = cleanReason(rawReason);
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) return { ok: false, status: 422, error: "reason_required" };
  const preview = await previewAssignment(env, { siteId, organizationId, userId, overrideLimit });
  if (!preview.ok) return preview;
  if (typeof confirmSiteName !== "string" || confirmSiteName.trim() !== preview.site.name) return { ok: false, status: 422, error: "confirm_name_mismatch" };
  if (preview.blockers.length) return { ok: false, status: 409, error: "assignment_blocked", blockers: preview.blockers };

  const id = crypto.randomUUID();
  const summary = { warnings: preview.warnings.map((w) => w.code), siteName: preview.site.name };
  const applied = await repo.applyAssignment(env, {
    id, siteId: preview.site.id, fromOrganizationId: preview.from.id, toOrganizationId: preview.to.id,
    toUserId: preview.to.userId, reason, assignedBy: `staff:${adminId}`, summary
  });
  if (!applied) return { ok: false, status: 409, error: "site_changed" };

  // A per-site override staff set for the OLD organization does not carry to the new one; lifting the target's limit was a choice made now.
  try {
    await siteOverrides.clearOverride(env, preview.site.id);
    if (preview.warnings.some((w) => w.code === "target_site_limit_overridden")) await siteOverrides.setOverride(env, { siteId: preview.site.id, overrideLimit: true, reason, adminId });
  } catch (_) { /* never undoes the assignment */ }

  // The new organization decides whether the site serves: tell the tenant. A failure never undoes the assignment (staff can retry
  // the access push from the site's page); it is reported.
  let accessPush = "skipped";
  try {
    const site = await repo.getSite(env, preview.site.id);
    const state = site.status === "suspended" ? "suspended" : "serving";
    const r = await enqueueSiteAccessPush(env, site.id, state, "site_assigned_to_organization");
    accessPush = r && r.skipped ? "skipped" : "queued";
  } catch (e) {
    accessPush = "failed";
    console.error(JSON.stringify({ msg: "site_assignment_access_push_failed", siteId: preview.site.id, error: String(e && e.message ? e.message : e).slice(0, 200) }));
  }
  return { ok: true, assignmentId: id, site: preview.site, from: preview.from, to: preview.to, warnings: preview.warnings, accessPush };
}

export async function listAssignments(env, { siteId = null } = {}) {
  return repo.listAssignments(env, { siteId: siteId ? asId(siteId) : null });
}
