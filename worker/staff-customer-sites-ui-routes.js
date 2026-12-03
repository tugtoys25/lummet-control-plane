// Staff "Customer sites" screen: the page and the read endpoints it needs. Called from handleStaffCustomerSitesRoute
// (worker/staff-customer-sites-routes.js), which has already checked that the staff member may read customer sites, so nothing
// new is wired into index.js. Everything here only READS; the writes stay in the routes that migration 0117 added.
//
//   GET /platform/customer-sites                                           the page (tabs: Create, Assign, History)
//   GET /api/platform/customer-sites/setup-options?organizationId=|userId=&productId=   starting points, default and copy sources the customer would see
//   GET /api/platform/customer-sites/name-check?organizationId=|userId=&label=&platformDomainId=   is <label>.<domain> free? (same rules as the customer's form)
//   GET /api/platform/customer-sites/hosting?organizationId=|userId=       the organization's verified Cloudflare accounts (create permission)
//   GET /api/platform/customer-sites/zones?organizationId=|userId=&accountId=   active domains in one of those accounts (create permission)
import { hasPermission } from "./rbac.js";
import * as svc from "./staff-customer-sites.js";
import * as siteSetup from "./site-setup.js";
import * as platformDomains from "./platform-domains.js";
import * as siteLabels from "./site-labels.js";
import * as customHosting from "./custom-hosting.js";
import { hostingInfra as defaultHostingInfra } from "./custom-hosting-transfer.js";
import { renderStaffCustomerSitesPage } from "./views/pages/staff-customer-sites.js";
import * as viewAsRepo from "./repositories/staff-view-as.js";

const { PERMISSION } = svc;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,120}$/;

export const UI_PATHS = [
  "/api/platform/customer-sites/setup-options",
  "/api/platform/customer-sites/name-check",
  "/api/platform/customer-sites/hosting",
  "/api/platform/customer-sites/zones"
];

/** The hosting facts a screen may show: never a token, hint or secret flag. */
export const publicHostingAccount = (a) => ({
  id: a.id, label: a.label, status: a.status, workersSubdomain: a.workersSubdomain || null, usable: a.status === "verified" && !!a.workersSubdomain
});

export async function handleStaffCustomerSitesUiRoute(ctx, deps = {}) {
  const { env, url, method, path, admin, json, html } = ctx;
  const isPage = method === "GET" && path === "/platform/customer-sites";
  if (!isPage && !(method === "GET" && UI_PATHS.includes(path))) return null;
  const service = deps.staffCustomerSites || svc;
  const can = (action) => hasPermission(env, admin, PERMISSION.area, PERMISSION.resource, action);
  const q = (name) => url.searchParams.get(name) || "";
  const forbidden = () => json({ success: false, error: "forbidden" }, 403);
  const fail = (r) => json({ success: false, error: r.error, ...(r.organizations ? { organizations: r.organizations } : {}), ...(r.message ? { message: r.message } : {}) }, r.status || 400);

  if (isPage) {
    const [canRead, canCreate, canAssign, canViewAs] = await Promise.all([
      can(PERMISSION.read), can(PERMISSION.create), can(PERMISSION.update),
      hasPermission(env, admin, "platform", "customer_access", "read")
    ]);
    // A link from a staff organization page names the organization (?organizationId=). Only a real, existing id is carried into the page.
    const wantedOrg = q("organizationId");
    const org = SAFE_ID.test(wantedOrg) ? await viewAsRepo.getOrganization(env, wantedOrg).catch(() => null) : null;
    const prefill = org ? { organizationId: org.id, label: org.name } : null;
    return html(await renderStaffCustomerSitesPage(env, admin, { canRead, canCreate, canAssign, canViewAs, tab: url.searchParams.get("tab") || "", prefill }));
  }

  const target = { organizationId: q("organizationId"), userId: q("userId") };

  if (path === "/api/platform/customer-sites/setup-options") {
    const t = await service.resolveTarget(env, target);
    if (!t.ok) return fail(t);
    const rawProductId = q("productId");
    if (rawProductId && !SAFE_ID.test(rawProductId)) return json({ success: false, error: "invalid_product" }, 422);
    const options = await siteSetup.getSetupOptions(env, { organizationId: t.organization.id, productId: rawProductId || null });
    return json({ success: true, data: { ...options, platformDomains: await platformDomains.customerDomainOptions(env, { organizationId: t.organization.id }) } });
  }

  if (path === "/api/platform/customer-sites/name-check") {
    const t = await service.resolveTarget(env, target);
    if (!t.ok) return fail(t);
    const raw = String(url.searchParams.get("label") ?? url.searchParams.get("name") ?? "");
    if (raw.length > 200) return json({ success: false, error: "invalid_subdomain" }, 422);
    const chosen = await platformDomains.resolveCustomerChoice(env, { organizationId: t.organization.id, platformDomainId: q("platformDomainId") });
    if (!chosen.ok) return json({ success: false, error: chosen.error }, 422);
    const label = url.searchParams.has("label") ? siteLabels.normalizeLabel(raw) : siteLabels.slugifyLabel(raw);
    const check = await siteLabels.checkLabel(env, { label, domain: chosen.domain });
    let extra = { suggestions: [], otherDomains: [] };
    if (!check.available && (check.reason === "taken" || check.reason === "reserved")) {
      extra = await siteLabels.suggestLabels(env, { label, domain: chosen.domain, otherDomains: await platformDomains.listChoosableDomains(env, { organizationId: t.organization.id }) });
    }
    return json({ success: true, data: { available: check.available, label: check.label, host: check.host, reason: check.reason || null, message: check.reason ? siteLabels.REASON_TEXT[check.reason] : null, ...extra } });
  }

  // Customer credentials stay behind the create permission: listing a customer's Cloudflare accounts and domains is part of creating a site there.
  if (!(await can(PERMISSION.create))) return forbidden();

  if (path === "/api/platform/customer-sites/hosting") {
    const t = await service.resolveTarget(env, target);
    if (!t.ok) return fail(t);
    const form = await (deps.customHosting || customHosting).createFormData(env, t.organization.id).catch(() => null);
    return json({ success: true, data: form ? { enabled: true, accounts: form.accounts.map(publicHostingAccount) } : { enabled: false, accounts: [] } });
  }

  if (path === "/api/platform/customer-sites/zones") {
    const t = await service.resolveTarget(env, target);
    if (!t.ok) return fail(t);
    const accountId = q("accountId");
    if (!SAFE_ID.test(accountId)) return json({ success: false, error: "account_required" }, 422);
    const r = await (deps.customHosting || customHosting).listZones(env, { organizationId: t.organization.id, id: accountId, infra: deps.hostingInfra || defaultHostingInfra });
    return r.ok ? json({ success: true, data: r.zones.filter((z) => z.active).map((z) => ({ id: z.id, name: z.name })) }) : fail(r);
  }
  return null;
}
