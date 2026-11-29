# Partner Ads, Phase 2: links and one site

Builds on Phase 1 (`docs/ADNET_PHASE1.md`). Still off by default, still no money: a click is recorded and the page load is recorded. Nothing is qualified, earned or paid.

## What is in this round
- **`lummet-ads`** (folder `lummet-ads/`): a separate public Worker. It answers the signed site protocol and the reserved redirect domains. It shares `ADS_DB` and `CREDENTIAL_KEK` with the control plane and nothing else.
- **Sites** (staff): add a site, record the owner's consent (required before approval), approve or disable, list the pages partners may promote, add banners, make and revoke integration keys.
- **Campaigns**: an approved partner picks an approved site and a listed page, names the campaign, optional UTC dates. Staff approve or reject; staff can pause, resume or complete. A partner can pause and resume their own (not a pause staff made).
- **Links**: made on demand by the partner for an active campaign, one per format, never duplicated. Banners show with ready-to-paste embed code.
- **Reserved domains** (staff): hostnames served by `lummet-ads`, pending until staff activate them.
- **Site side** (casino-line template, see its `docs/ADS_INTEGRATION.md`): the `~` link marker, `/ads/sdk.js`, `/ads/collect`.

## Link formats
| Format | Address | Handled by |
|---|---|---|
| Long, on the site | `https://site/page/~CODE` | the site's own Worker |
| Short, on the site | `https://site/~CODE` | the site's own Worker |
| Reserved domain | `https://reserved-domain/CODE` | `lummet-ads` |

The marker is `~` followed by 4 to 16 letters or digits at the end of the path. Codes are 8 random letters and digits (62^8 combinations), unique, never reused. The stored destination wins: the page in the address of a long link is only for show.

## What a click does
1. The visitor opens a link. The site Worker (or `lummet-ads` for a reserved domain) asks: is this link live? It must belong to the calling site, the campaign must be active and inside its dates, the partner and site approved, the page listed and active, the reserved domain active, and the module on.
2. If yes, a visit row is written (country, continent, device class, referring host, a daily-rotating hash of the address) and the visitor is redirected to the page with `?_lv=<token>`. The token is signed, expires in 15 minutes and names one visit.
3. If no, nothing is recorded and the visitor still lands on the site (the clean page for a long link, the home page otherwise).
4. The browser script removes `_lv` from the address bar and, when the page has fully loaded, posts `{token, event:"load"}` to the site. The site forwards it signed. The first one marks the visit as landed; a repeat is accepted and changes nothing.

## The signed protocol
`POST {ads}/v1/clicks | /v1/events | /v1/heartbeat`, JSON body up to 4 KB. Same canonical string as the tenant Super API:
`METHOD\nPATH\nTIMESTAMP_MS\nNONCE\nSHA256_HEX(BODY)` signed with HMAC-SHA256 using the integration's secret. Headers `X-Ads-Integration`, `X-Ads-Timestamp`, `X-Ads-Nonce`, `X-Ads-Signature`. Refused: wrong or missing headers, body over 4 KB, clock more than 5 minutes off, unknown or revoked key, bad signature, repeated nonce. Only a request with a valid signature can claim a nonce. A token only works from the site whose key issued it (or another key of the same site, so rotation overlaps safely).

Keys: the secret is shown once when made, stored encrypted with `CREDENTIAL_KEK` (bound to its row when `CREDENTIAL_ENCRYPTION_FORMAT=v2`), never returned by any page or API. Revoking stops that key at once, including tokens it signed.

## Turn it on for one site (staging first)
1. Deploy `lummet-ads/`: copy `wrangler.example.jsonc` to `wrangler.jsonc`, fill the database id, `wrangler secret put CREDENTIAL_KEK` (same value as the control plane), `wrangler deploy`.
2. `wrangler d1 migrations apply ADS_DB --remote` (adds `0002_adnet_sites_campaigns_links.sql`) and deploy the control plane.
3. Partner Ads > Overview: set `ads_base_url` to the `lummet-ads` address.
4. Partner Ads > Sites: add the site, record consent, approve, list pages, add a banner, **Make a new key**. Follow the commands shown on the key page on the site's Worker.
5. Optional: Partner Ads > Domains: add a reserved domain, give it a route to `lummet-ads` in Cloudflare, test it, then Activate.
6. Partner: apply, get approved, start a campaign, staff approve it, make links, click one.

## Permissions (area `platform`)
New: `adnet_sites`, `adnet_domains`, `adnet_campaigns`, each read / update.

## Not in this round
- Choosing promotable pages from the site itself (needs a Super API change on the tenant): staff list pages by hand.
- Checking a reserved domain's DNS and route before it can be activated (staff test it).
- Qualification, engagement events, earnings, payments: Phases 3 to 5.
- Queues and the full abuse limits: reserved-domain clicks write to the database directly with a per-address limit of 120 a minute.
- Distributing the three site settings (`ADS_BASE_URL`, `ADS_INTEGRATION_ID`, `ADS_SECRET`) to tenants automatically: set by hand for the first site.
- Updating pasted banner embed code when a banner changes.

## Files
New: `migrations-ads/0002_*.sql`, `lummet-ads/{worker.js,wrangler.example.jsonc}`, `worker/adnet/{protocol,ads-service,links,staff-ads-routes,partner-campaign-routes}.js`, `worker/repositories/adnet-ads.js`, `worker/views/pages/{adnet-staff-ads,adnet-partner-campaigns}.js`, `test/{adnet-links,adnet-interop}.test.js`, `test/support/ads-chain.js`.
Changed: `worker/adnet/{config,partner-routes}.js`, `worker/repositories/adnet.js`, `worker/index.js`, `worker/views/layout.js`, `worker/views/pages/adnet-partner.js`, `test/admin-shell.test.js`.
