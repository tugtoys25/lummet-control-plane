# Sites as the hub (customer portal)

Additive: every existing page, route, API and table keeps working. Nothing was removed.

## What changed
- **Site cards** at the top of Dashboard > Sites: name, status pill, address, product and version, and the buttons people use most (*Open dashboard*, *View site*, *Manage*). A site paused because the free trial ended or a payment is due says so and links to Billing. The original table (provision, retry, pause, resume, delete, setup status) is unchanged, and the site name in it now links to the site page.
- **Single-site page** `GET /app/sites/:id`: details, Contents & passwords (open the dashboard, set the dashboard password), domains, latest releases, backups (when the plan includes them), and links to Analytics, Reports, Campaigns and Alerts. Admins can pause or resume the site there. The id is looked up among the signed-in organization's sites, so another organization's site id answers 404.
- **Content is now "Contents & passwords"**: label and heading only. The page `/app/content`, its route, form and API (`/sites/:id/dashboard-admin`) are unchanged. The logic moved into a shared helper (`siteAccessCell` in `customer-pages/insights.js`) so the site page and the old page render the same thing.

## Code
`worker/views/customer-pages/site-hub.js` (cards, site page), `insights.js` (shared helper + script), `sites.js` (cards, name link), route in `worker/index.js`, tests `test/site-hub.test.js`.

## Create-site wizard
The Create a site form is now three steps: **1 Start** (product and starting point or copy of an existing site), **2 Name & address** (name, domain, address with the live availability check), **3 Review** (a summary, then Create site). It is the same form with the same field ids and the same submit and address-check code, enhanced with a few lines of script: Continue/Back, Enter moves to the next step instead of submitting early, and an empty name or a taken address blocks Continue. Without JavaScript all three steps show on one page. Above the form: "N of M sites used on your plan" (from the `sites.max` entitlement; informational, the create API still enforces the limit). At the limit the form is hidden and Billing is offered.
