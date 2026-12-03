# Staff: create a site for a customer, assign a site to another customer (migration 0117)

Entirely additive. One new table (`site_assignments`), one small optional parameter on `createSite` (`staff`), and a new route group.
Customers never reach any of it, and with no staff calls every existing code path behaves exactly as before.

## Permission
Area `platform`, resource `customer_sites`. Super admins pass every check; anyone else needs a grant on the Permissions page.

| Action   | Allows                                                                  |
|----------|-------------------------------------------------------------------------|
| `read`   | search customers, organizations and sites; previews; assignment history |
| `create` | create a site for a customer                                            |
| `update` | assign a site to another customer                                       |

## Create a site for a customer
`POST /api/platform/customer-sites` `{ organizationId | userId, name, productId, reason, overrideLimit?, bypassBilling?, preset?, cloneFromSiteId?, cloneFromTenantId?, sections?, platformDomainId?, subdomain?, hosting? }`

It calls the same `createSite()` the customer's form calls, so presets, clone, address-label rules, platform-domain choices and custom hosting are identical.
The platform domain and address are still limited to what that organization could pick itself.
- A written `reason` (5-500 characters) is required; the status event and the setup request name the staff member.
- `overrideLimit` lifts the plan's `sites.max` for this one site; `bypassBilling` lifts the billing write gate. Both are written to the audit row.
- `userId` alone resolves to that person's single active owned organization (several: `409 organization_required` with the list).

## Assign a site to another customer
`GET /api/platform/customer-sites/assign/preview?siteId=&organizationId=|userId=` then
`POST /api/platform/customer-sites/assign` `{ siteId, organizationId | userId, reason, confirmSiteName, overrideLimit? }`

A site belongs to an organization, so "assign to a person" moves it to the organization that person owns (or the one named).
One atomic batch changes `sites.organization_id`, moves the site's stored backups, revokes API keys scoped to just this site, and writes the `site_assignments` row.
The site's id, slug, tenant, Cloudflare resources, hostnames and host bindings are not touched.
Afterwards a site-access push is queued so the tenant follows the new organization's state (a failure is reported as `accessPush: "failed"` and never undoes the move).

Blockers (nothing is written): site deleting, already in that organization, custom-hosted (its Cloudflare account belongs to the old organization), an open job, an open domain move or hosting transfer, target organization not active, target at its site limit (unless `overrideLimit`).
Warnings: site-scoped keys revoked, backups move, host bindings stay, billing follows the new organization, the person's role cannot manage sites, the site's platform domain is not one the target could pick, target billing restricted.

Past usage, invoices and the AI credit ledger stay with the previous organization (financial retention); new usage counts for the new one.
`GET /api/platform/customer-sites/assignments?siteId=` lists the history.

## Search helpers (for the staff page)
`GET .../customers?q=` (people with their organizations, and organizations), `GET .../sites?q=`, `GET .../options?organizationId=|userId=` (products and platform domains that organization may pick).
