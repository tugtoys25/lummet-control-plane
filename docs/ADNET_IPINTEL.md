# Partner Ads: VPN and proxy detection (IP-data service)

Lummet has no built-in list of VPN or proxy addresses. This feature asks an outside IP-data service about the visitor's address, once, at click time, and turns the answer into a signal the verification engine already understands.

## How it works
1. The site's signed HTTPS call to `lummet-ads` (`POST /v1/clicks`) now carries the visitor's address in `ip` (the casino and Luminous templates do this; reserved redirect domains use `CF-Connecting-IP`).
2. `lummet-ads` looks the address up with the provider (`worker/adnet/ipintel.js`, a small adapter; only IPQualityScore today) and gets a verdict.
3. The verdict is stored as signals on the visit (`vpn`, `proxy`, `tor`). With `verify_reject_vpn_proxy` on, a visit with `vpn` or `proxy` is rejected as `vpn_proxy`; `tor` follows the existing Tor rule.
4. **The raw address is never stored or logged.** Only the verdict is kept, in `adnet_ipintel_cache`, keyed by the daily-rotating `ip_hash`.

## Mapping (deliberately conservative)
| Provider says | Signal |
|---|---|
| `active_vpn` | `vpn` |
| `tor` or `active_tor` | `tor` |
| `proxy` (and not VPN/Tor) | `proxy` |
| `vpn` only ("suspected") | nothing |

If the provider fails, times out (1.2 s), returns `success:false` or a bad key, the visit simply gets no signal (fail open) and nothing is cached.

## Turn it on
1. `cd lummet-ads && wrangler secret put IPINTEL_API_KEY` (the IPQualityScore key; it sits in the request URL, so it is never logged).
2. In Staff → Partner Ads → Settings → Verification, set **ipintel_provider** to `ipqualityscore`.
3. Make sure both site lines run the updated template (the casino `en/worker/ads/integration.js` and Luminous `src/ads/integration.ts`) and that the sites were redeployed. Until then no address is sent and nothing is looked up.

## Cost controls
- `ipintel_cache_hours` (default 24): a looked-up address is not asked about again within this time.
- `ipintel_daily_cap` (default 20000): lookups per UTC day; over the cap, visits go through with no signal.
- Expired cache rows are pruned by the existing sweep.

## Privacy and opt-out
A site that does not want to forward the address sets `ADS_FORWARD_IP=off`; the click call then omits `ip` and no lookup happens for that site. Update your privacy policy to say addresses are sent to an IP-reputation provider for fraud checks.

## Limits
Detection is only as good as the provider's data: residential proxies and some consumer VPNs will pass. The datacenter ASN list (`network-intel.js`) still works without any provider.
