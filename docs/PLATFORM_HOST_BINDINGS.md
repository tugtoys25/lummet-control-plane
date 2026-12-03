# Platform host bindings (staff only)

Customers can never connect a platform domain, a name under one, or the portal host as their own custom domain
(`zone-domains.js`, unchanged). **Host bindings** are the separate, staff-only way to serve a site from such a name:

* the root of a platform domain: `lummet.app`, `www.lummet.app`
* a name in the portal's own zone: `shop.lummet.com` (the portal host `lummet.com` itself is always refused)

Migration `0116_platform_host_bindings.sql` adds one table. With no rows nothing behaves differently.

## What a binding does, and does not do

Does: adds a Worker route `<host>/*` to the site's Worker, in the Cloudflare zone that already holds the name, and a proxied
DNS record when nothing covers it. Optionally makes the host the site's primary address and redeploys the site.

Does not: change the site's platform address, `tenants.host`, `platform_domain_id`, `host_label`, any customer custom domain,
or any customer rule. It **never** takes over a route that points at another Worker, never edits or deletes a DNS record it
did not create, never overwrites a primary custom domain, and refuses the portal host, the CNAME fallback origin
(`customers.<platform domain>`), another site's address, a customer's domain, and an old address still reserved by a move.

## Permission

Area `platform`, resource `platform_host_bindings`: action **read** views and previews; action **update** (manage) binds,
verifies and removes. Super admins have both. It is deliberately separate from `platform_domains`: holding that permission
does not grant this one. Every write is audited (`platform_host_binding`: bind / verify / remove).

## Staff page

**Platform domains → Host bindings** (`/platform/host-bindings`), shown to staff with `platform_host_bindings` read. Lists live bindings with status and
last error. Staff with manage can **Preview** (site id, hostname, make-primary; changes nothing, shows effects, warnings and
blockers), then **Bind** (type the hostname to confirm), and per row **Verify** (pending/failed) and **Remove** (type the hostname).
It calls the API below; nothing else is added.

## API

| | |
|---|---|
| `GET /api/platform/host-bindings?siteId=` | list (add `includeRemoved=1`) |
| `GET /api/platform/host-bindings/preview?siteId=&hostname=&makePrimary=` | effects, warnings and every blocker; changes nothing |
| `POST /api/platform/host-bindings` `{ siteId, hostname, makePrimary?, confirmHostname }` | bind; `confirmHostname` must equal the host |
| `POST /api/platform/host-bindings/:id/verify` | retry the remaining steps after `pending` or `failed` |
| `DELETE /api/platform/host-bindings/:id` `{ confirmHostname }` | remove |

`makePrimary` defaults to true only when the site's primary address is still its platform address. A site with a primary
custom domain keeps it (a warning says so).

States: `active`; `pending` (route in place, the host does not answer yet: DNS and the certificate can take minutes, run
**verify**); `failed` (a step failed: the response names it, run **verify** after fixing it).

## Cloudflare requirements

The zone must be in the platform account and **Active**, and `CF_API_TOKEN` needs *Workers Routes: Edit* and *DNS: Edit* on it
(the preview reports exactly what is missing). Universal SSL covers the apex and one level below it. A name two levels down
(`a.b.lummet.com`) needs its own certificate and is not covered.

## Removing

Remove restores the site's earlier primary address first (and redeploys), then deletes only the route and DNS record this
feature created. A route or record that existed before the binding is left alone.

## Safeguards added later

* **Removing a platform domain is refused** (`domain_has_host_bindings`, 409) while a live binding sits on its root or any name under it. Remove the bindings first.
* **Deleting a site releases its bindings.** The existing `stop_routing` teardown step deletes the route and DNS record a binding created (never ones that
  existed before), marks the binding `removed`, and does not redeploy or restore the primary address. A provider failure fails the step, so the durable job retries it.
* **Cookie warning.** Previewing the root of a platform domain (or its `www`) warns that a site served there can set cookies for every customer site on the domain.
* **Page:** a site picker (live sites with a Worker), 50 bindings per page, and a "Show removed" toggle.

## Operations on an existing binding

Added on top of bind / verify / remove, which are unchanged. No migration: they use the table from 0116 and the existing audit log.
Each change has a **preview** that changes nothing and lists every blocker, then a typed confirmation. Reads need `read`; every POST needs `update`.

| | |
|---|---|
| `GET /api/platform/host-bindings/:id/transfer/preview?toSiteId=&makePrimary=` | what a transfer would do, and what blocks it |
| `POST /api/platform/host-bindings/:id/transfer` `{ toSiteId, makePrimary?, confirmHostname }` | move the binding to another site |
| `GET /api/platform/host-bindings/:id/primary/preview?primary=1\|0` | preview making the host primary (1) or giving the platform address back (0) |
| `POST /api/platform/host-bindings/:id/primary` `{ primary, confirmHostname }` | change the primary address; the binding stays |
| `GET /api/platform/host-bindings/:id/check` | re-check one binding (reads only) |
| `GET /api/platform/host-bindings/check?offset=` | re-check all live bindings, 20 per call; `hasMore` / `nextOffset` say when to ask again |
| `GET /api/platform/host-bindings/:id/history` | who bound, verified, removed, transferred or re-primaried it, and when |
| `GET /api/platform/host-bindings/bulk/preview?action=bind\|remove&siteId=&hostnames=&primaryHost=` | preview several hosts at once |
| `POST /api/platform/host-bindings/bulk/bind` `{ siteId, hostnames, primaryHost?, confirmPhrase }` | bind up to 10 hosts to one site |
| `POST /api/platform/host-bindings/bulk/remove` `{ hostnames, confirmPhrase }` | remove up to 10 bindings |

**Transfer.** Repoints the one Cloudflare route the binding created from the old site's Worker to the new site's Worker: in place, so there is
no gap and no DNS change. Same blockers as bind for the receiving site (active, has a tenant and a Worker, not in a customer's own Cloudflare).
It refuses (and changes nothing) when the binding did not create its route (`route_not_owned`: remove and bind instead), when the route was
deleted or replaced in Cloudflare (`route_missing`, `route_changed_outside`), or when the binding is not `active`. If the old site had the host
as its primary address it gets its earlier address back and is redeployed; the new site becomes primary only under the same rules as bind. The
new route is checked before the new site is made primary; if the host does not answer yet the binding is `pending` and Verify finishes it.
A transfer that stopped half-way (route already repointed) is resumed by running it again.

**Change primary.** Sets or clears only `sites.primary_domain` (never a customer domain's `is_primary`) and redeploys the site. Refused while the
site has a primary custom domain, and for a binding that is not `active`. Moving primary from one bound host to another keeps the *original*
address, so removing either binding later still restores it. Reverting is only allowed for a primary address this binding set.

**Re-check.** Reads only, nothing is saved. Reports: route deleted or pointing at another Worker, DNS record missing or not proxied, the host not
answering, the site deleted or not active, the primary address no longer this host. Repair with Verify (it recreates a missing route or record).

**History.** Read from the audit log (`platform_host_binding` rows for this binding), so it also covers actions taken before this feature existed.

**Bulk.** Preflight is all-or-nothing: nothing is created unless every host passes its preview. Then each host is bound by the normal `bind`, one
at a time, and can be verified or removed on its own; a failure on one does not undo the others (the response lists each). Confirm by typing the
hosts exactly as the preview shows them. At most one host can be primary (`primaryHost`); the others are left unchanged.

**Infra.** One new provider function, `repointWorkerRoute(env, routeId, { pattern, workerName, zoneId })`: it reads the route by id, refuses unless
it still has exactly that pattern, then points it at the Worker. `ensureWorkerRoute` (which can take a route over) is not used for bindings.
Providers without it get the blocker `transfer_unsupported`; every other operation works without it.

## Hosts in the control plane's own zone (the 522 that was not a problem)

A name in the same Cloudflare zone as the portal (`reviews.lummet.com` while the portal is `lummet.com`) cannot be requested over HTTP *by the
control plane*: Cloudflare does not run Worker routes for a subrequest a Worker sends to its own zone, so the request skips the site's route and
reaches the proxied placeholder record, which answers **522**, while every visitor's browser gets the site. Verify, Transfer and Re-check therefore
prove such a host by **configuration** instead (`worker/platform-host-probe.js`): the route `<host>/*` exists and points at the site's Worker, and a
proxied DNS record covers the name. The binding becomes `active`, the page/response says so, and Re-check shows an `info` finding
(`verified_by_configuration`). Hosts in any other zone (for example the root of `lummet.app`) are still proven by a real request. A missing route or
DNS record is still reported as a problem. The deploy health check uses the platform address when the primary host is such a binding.

## Platform address switch (migration 0118)

A site served from a binding still answers on its platform address (`reviews.lummet.app`). **Host bindings > Platform address** (per binding row) turns that
address off and on, or removes its route, without touching the site, its binding or its data. A row exists in `site_platform_address` only while it is off.

| mode | what visitors get |
|---|---|
| `on` | normal |
| `redirect` | `302` (GET/HEAD) or `307` to the site's primary host, same path and query |
| `gone` | `410 Gone` |
| `removed` | the route is deleted; nothing answers until it is turned on (the route is recreated and re-recorded) |

The control plane manages every site with signed requests to `<platform address>/en/api/super/*`. Before the address goes off, a narrower route
`<platform address>/en/api/super/*` is kept on the site's own Worker (Cloudflare uses the most specific route), so management never stops. Only routes this feature
created are deleted. Turning off is refused while the platform address is the site's primary address, while a platform-domain move is unfinished, or when Cloudflare
no longer matches what was recorded. While it is off, removing the primary binding, reverting the primary address, transferring such a binding and moving the site
are refused (turn it on first). Deleting a site releases the row and the management route (existing `stop_routing` step).

| | |
|---|---|
| `GET /api/platform/host-bindings/address/:siteId` | the address and its state (`read`) |
| `GET /api/platform/host-bindings/address/:siteId/preview?mode=redirect\|gone\|removed\|on` | effects, warnings and every blocker; changes nothing (`read`) |
| `POST /api/platform/host-bindings/address/:siteId` `{ mode, confirmHostname }` | apply; `confirmHostname` must equal the platform address (not needed for `on`) (`update`, audited as `platform_host_binding` / `address`) |

Not verified against real Cloudflare: the fake provider models routes; stage it on one site first.

## Not covered / open

* A `www` to apex redirect is not created; bind both names, or add a redirect rule in Cloudflare.
* Tested with the fake infra provider; **not verified against real Cloudflare**.
