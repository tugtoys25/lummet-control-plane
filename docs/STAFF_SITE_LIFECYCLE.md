# Staff site lifecycle (migration 0120)

Gap this closes: a site created by staff (or assigned) was only a `pending` row. Starting provisioning existed only as the customer's
dashboard button, and staff had no equivalent. Overrides chosen at create time (plan site limit, billing restriction) were not
remembered, so provisioning's `validate_entitlement` step and the first deploy refused the site again.

## What is added (nothing existing is removed)
- `migrations/0120_staff_site_overrides.sql`: one table, `staff_site_overrides` (site, two flags, reason, staff id).
- `worker/staff-site-overrides.js`: get / set / clear. No row, or no table, means the original checks apply unchanged.
- `worker/provisioning.js` (start + `validate_entitlement` step) and `worker/deployments.js` (`startDeployment`): each refusal now first asks whether staff lifted that one check for that one site.
- `worker/staff-site-lifecycle.js` + `-routes.js` + repository: status (why a site is not live, last job and steps, blockers, next step), and provision / retry / deploy using the same service calls as the customer buttons. Retry also gives a dead-lettered job a fresh set of automatic retries.
- `staff-customer-sites.js`: records the override when a site is created with the limit or billing override; clears it when a site is assigned elsewhere.
- `worker/index.js`: only passes `dispatchJob` to the staff platform routes.
- `worker/retention-policy.js`: registers the new table.

## API (permission platform / customer_sites; read = status, create = actions)
- GET  /api/platform/customer-sites/lifecycle?organizationId= | siteId=
- POST /api/platform/customer-sites/lifecycle/provision | retry | deploy   { siteId, reason, overrideLimit?, bypassBilling? }
- POST /api/platform/customer-sites/lifecycle/override/clear               { siteId, reason }
Every write is audited with the staff id, organization and reason.

## Not in this patch
The screen tab and a "Provision now" button on the create result, the permission-card wording, and tests for the new service.

## Screen

Customer sites > **Sites and status** (needs the `customer_sites` read grant; the action buttons need create). Pick an organization to see each site's state, the failed step with its error, what blocks it, any staff override, and the one next step. **Set up now**, **Retry setup**, **Deploy release** and **Remove override** each ask for a written reason. After **Create site** the screen offers **Set up now** straight away. While a site is being worked on the list refreshes by itself every few seconds.

## Needs attention (all organizations)

The top of **Sites and status** lists every site, in any organization, that is not where it should be, failed sites first:

| Reason | Meaning |
|---|---|
| Failed | The setup or deploy job failed. The failed step and its error are shown. |
| Taking too long | Provisioning, configuring or deploying for more than 30 minutes. |
| Set up, not live | Set up (provisioned) more than 30 minutes ago but never put live. |
| Never set up | Still `pending` after 24 hours: nobody pressed Set up. |

**Open this customer** loads that organization's sites below, where Set up now, Retry setup, Deploy release and Remove override work as before. The staff organization page also links to the tab ("See its sites and status").

`GET /api/platform/customer-sites/lifecycle/attention?stuckMinutes=&waitingHours=&limit=` (read permission) returns `counts`, `items` and `truncated`. `stuckMinutes` is clamped to 10-1440, `waitingHours` to 1-720 and `limit` to 1-100. Read-only: it changes nothing.

## Live health check ("is it answering right now?")

`worker/site-health.js` reports uptime from recorded status changes; it never contacts a site. **Check now** (on each live or set-up site in Sites and status) and **Check all live sites now** (per organization, at most 10 at a time) make one request to the site's own address and say what came back:

| Result | Meaning |
|---|---|
| Answering normally | 2xx or 3xx |
| Answering, but the platform is holding it | The site sent the maintenance header (`x-lummet-access`), for example a billing hold |
| Reachable, but its health page returned an error | 4xx |
| Not answering | 5xx, no answer within 8 seconds, or unreachable |

It probes the same address the deploy health step uses (primary domain, the platform address for hosts inside the control plane's zone, or the customer's own Cloudflare host) on the product line's health path (`/` for casino, `/healthz` for brokerage). Read-only: nothing is stored or audited, no response body is read, no redirect is followed, and only public https hostnames are requested (no IP addresses, `localhost` or internal names). Needs the customer-sites read permission.

`GET /api/platform/customer-sites/lifecycle/health?siteId=` or `?organizationId=`.

Not included: automatic or scheduled probing. A scheduled probe would need a table to keep results and a place to alert, so it is a separate, deliberate step.
