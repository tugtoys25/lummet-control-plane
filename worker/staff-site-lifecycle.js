// =====================================================
// STAFF: SITE LIFECYCLE  (migration 0120)
//
// Creating a site (staff-customer-sites.js) only writes a "pending" row, exactly as it does for a customer. A customer then presses
// "Provision" on their dashboard, and "Retry provisioning" if it fails. Staff had no equivalent: the only ways to carry a site they
// created to "live" were to open the customer's dashboard (view as customer, off by default) or to retry an already failed job.
//
// This service gives staff the SAME three actions through the SAME code the customer buttons call, plus a status view that says why a
// site is not live:
//   provision   pending  -> provisioning   (provisioning.startProvisioning, what the customer's Provision button calls)
//   retry       failed   -> provisioning   (provisioning.retryProvisioning, what Retry provisioning calls; also gives a dead-lettered job a fresh set of automatic retries)
//   deploy      provisioned | active -> deploys the published release (what the customer's deploy calls)
//
// Staff may lift the plan's site limit and the billing restriction for ONE site, with a written reason (staff-site-overrides.js). The
// customer's own checks in provisioning.js and deployments.js honour that record, so a site staff created for an organization with no
// plan, or at its limit, no longer fails at "validate entitlement" or stops short of live after provisioning.
//
// Permission: area "platform", resource "customer_sites": read shows the status, create runs the three actions. Super admins pass.
// Nothing runs unless a staff member with the permission calls it; the customer's flow is unchanged.
// =====================================================
import * as sites from "./sites.js";
import * as entitlements from "./entitlements.js";
import * as overrides from "./staff-site-overrides.js";
import * as tenantTemplate from "./tenant-template.js";
import * as repo from "./repositories/staff-site-lifecycle.js";
import { evaluateWriteGate } from "./access.js";
import { isCustomHosted } from "./custom-hosting.js";
import { requeueDeadLetter } from "./job-runner.js";
import { provisioning as realProvisioning } from "./provisioning.js";
import { deployments as realDeployments } from "./deployments.js";

export const PERMISSION = { area: "platform", resource: "customer_sites", read: "read", create: "create" };
export const REASON_MIN = 5;
export const REASON_MAX = 500;
export const PROVISIONING_JOB = "tenant_provisioning";
export const DEPLOYMENT_JOB = "site_deployment";

const cleanReason = (v) => (typeof v === "string" ? v.trim() : "");
const asId = (v) => (typeof v === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(v) ? v : null);
const reasonOk = (r) => r.length >= REASON_MIN && r.length <= REASON_MAX;

async function jobView(env, job) {
  if (!job) return null;
  const steps = await repo.jobSteps(env, job.id);
  const failed = steps.find((s) => s.status === "failed");
  return {
    id: job.id, type: job.type, status: job.status, progress: job.progress, error: job.error_message || null,
    autoRetries: job.auto_retries || 0, deadLettered: !!job.dead_lettered_at, deadReason: job.dead_reason || null,
    createdAt: job.created_at, completedAt: job.completed_at || null, failedStep: failed ? failed.step_key : null,
    steps: steps.map((s) => ({ key: s.step_key, status: s.status, error: s.error_message || null }))
  };
}

/** Why a site is not live and what staff can do about it. Read-only. */
export async function describeSite(env, site) {
  const override = await overrides.getOverride(env, site.id);
  const [provJob, depJob, events, customHosted] = await Promise.all([
    repo.latestJob(env, site.id, PROVISIONING_JOB), repo.latestJob(env, site.id, DEPLOYMENT_JOB),
    repo.recentStatusEvents(env, site.id, 5), isCustomHosted(env, site.id).catch(() => false)
  ]);
  const provisioningJob = await jobView(env, provJob);
  const deploymentJob = await jobView(env, depJob);

  const blockers = [];
  if (["pending", "failed", "provisioned", "active"].includes(site.status)) {
    try {
      const gate = await evaluateWriteGate(env, { organizationId: site.organization_id, method: "POST", subPath: `/sites/${site.id}/provision` });
      if (gate.blocked && !(override && override.bypassBilling)) blockers.push({ code: "billing_restricted" });
    } catch (_) { /* informational only */ }
  }
  if (["pending", "failed"].includes(site.status)) {
    const max = await entitlements.checkEntitlement(env, site.organization_id, "sites.max").catch(() => undefined);
    const count = await sites.countActiveSitesForOrganization(env, site.organization_id);
    if (typeof max === "number" && count > max && !(override && override.overrideLimit)) blockers.push({ code: "site_limit", limit: max, current: count });
  }
  if (site.status === "suspended") blockers.push({ code: "suspended" });

  const actions = {
    provision: site.status === "pending",
    retry: site.status === "failed" && !!provJob,
    deploy: ["provisioned", "active"].includes(site.status) && !!site.tenant_id
  };
  // The one thing to do next, as a stable code the screen turns into words.
  let next = "none";
  if (site.status === "pending") next = "provision";
  else if (site.status === "failed") next = provJob ? "retry" : "contact_engineering";
  else if (site.status === "provisioned") next = "deploy";
  else if (["provisioning", "configuring", "deploying"].includes(site.status)) next = "wait";
  else if (site.status === "active") next = "live";
  else if (site.status === "suspended") next = "suspended";

  return {
    id: site.id, name: site.name, status: site.status, organizationId: site.organization_id, organizationName: site.organization_name || null,
    product: site.product_name || null, templateLine: site.template_line || "casino", host: site.primary_domain || null, hasTenant: !!site.tenant_id,
    customHosted: !!customHosted, appVersion: site.app_version || null, createdAt: site.created_at,
    override: override ? { overrideLimit: override.overrideLimit, bypassBilling: override.bypassBilling, reason: override.reason, setBy: override.setBy } : null,
    provisioningJob, deploymentJob, events, blockers, actions, next
  };
}

export async function listForOrganization(env, { organizationId } = {}) {
  const oid = asId(organizationId);
  if (!oid) return { ok: false, status: 422, error: "target_required" };
  const organization = await repo.getOrganization(env, oid);
  if (!organization) return { ok: false, status: 404, error: "organization_not_found" };
  const rows = await repo.listSiteRows(env, oid);
  const list = [];
  for (const r of rows) list.push(await describeSite(env, r));
  return { ok: true, organization: { id: organization.id, name: organization.name }, sites: list };
}

export async function siteStatus(env, { siteId } = {}) {
  const sid = asId(siteId);
  if (!sid) return { ok: false, status: 422, error: "site_required" };
  const row = await repo.getSiteRow(env, sid);
  if (!row) return { ok: false, status: 404, error: "site_not_found" };
  return { ok: true, site: await describeSite(env, row) };
}

/** Shared front of provision / retry / deploy: reason, site, and recording an override the staff member chose. */
async function begin(env, input, allowedStatuses, notAllowedError) {
  const reason = cleanReason(input.reason);
  if (!reasonOk(reason)) return { ok: false, status: 422, error: "reason_required" };
  const sid = asId(input.siteId);
  if (!sid) return { ok: false, status: 422, error: "site_required" };
  const site = await repo.getSiteRow(env, sid);
  if (!site) return { ok: false, status: 404, error: "site_not_found" };
  if (!allowedStatuses.includes(site.status)) return { ok: false, status: 409, error: notAllowedError, currentStatus: site.status };
  const organization = await repo.getOrganization(env, site.organization_id);
  if (organization && organization.status !== "active") return { ok: false, status: 409, error: "organization_not_active" };
  const wantsOverride = !!input.overrideLimit || !!input.bypassBilling;
  if (wantsOverride) {
    const set = await overrides.setOverride(env, { siteId: sid, overrideLimit: !!input.overrideLimit, bypassBilling: !!input.bypassBilling, reason, adminId: input.adminId });
    if (!set.ok) return set;
  }
  return { ok: true, site, reason, organization, actor: String(input.adminId) };
}

export async function provision(env, input = {}, deps = {}) {
  const b = await begin(env, input, ["pending"], "site_not_provisionable");
  if (!b.ok) return b;
  const service = deps.provisioning || realProvisioning;
  const r = await service.startProvisioning(env, b.site.id, { actorUserId: b.actor, actorType: "lummet_admin" });
  if (!r.ok) return r;
  return { ok: true, jobId: r.jobId, site: { id: b.site.id, name: b.site.name }, organization: b.organization ? { id: b.organization.id, name: b.organization.name } : null };
}

export async function retry(env, input = {}, deps = {}) {
  const b = await begin(env, input, ["failed"], "site_not_failed");
  if (!b.ok) return b;
  const service = deps.provisioning || realProvisioning;
  const r = await service.retryProvisioning(env, b.site.id, { actorUserId: b.actor, actorType: "lummet_admin" });
  if (!r.ok) return r;
  // A job the sweep gave up on (dead-lettered) gets a fresh set of automatic retries, exactly as the staff "Retry" on the jobs screen does.
  try { await (deps.requeueDeadLetter || requeueDeadLetter)(env, r.jobId); } catch (_) { /* the manual retry already started */ }
  return { ok: true, jobId: r.jobId, site: { id: b.site.id, name: b.site.name }, organization: b.organization ? { id: b.organization.id, name: b.organization.name } : null };
}

/** Deploys the PUBLISHED release only (never anything staff type), the same as the customer's own deploy. */
export async function deploy(env, input = {}, deps = {}) {
  const b = await begin(env, input, ["provisioned", "active"], "site_not_deployable");
  if (!b.ok) return b;
  if (!b.site.tenant_id) return { ok: false, status: 409, error: "site_not_registered" };
  const template = deps.templateService || tenantTemplate;
  const release = await template.getCurrentReleaseForSite(env, b.site.id);
  if (!release.ok) return { ok: false, status: release.status || 409, error: release.error };
  const service = deps.deployments || realDeployments;
  const r = await service.startDeployment(env, {
    siteId: b.site.id, version: release.version, migrations: release.migrations, scriptContent: release.scriptContent,
    actorUserId: b.actor, actorType: "lummet_admin"
  });
  if (!r.ok) return r;
  return { ok: true, jobId: r.jobId, deploymentId: r.deploymentId, site: { id: b.site.id, name: b.site.name }, organization: b.organization ? { id: b.organization.id, name: b.organization.name } : null };
}

/** Removes the per-site override (the plan limit and billing checks apply again). */
export async function clearOverride(env, input = {}) {
  const reason = cleanReason(input.reason);
  if (!reasonOk(reason)) return { ok: false, status: 422, error: "reason_required" };
  const sid = asId(input.siteId);
  if (!sid) return { ok: false, status: 422, error: "site_required" };
  const site = await repo.getSiteRow(env, sid);
  if (!site) return { ok: false, status: 404, error: "site_not_found" };
  await overrides.clearOverride(env, sid);
  return { ok: true, site: { id: site.id, name: site.name }, organization: { id: site.organization_id } };
}
