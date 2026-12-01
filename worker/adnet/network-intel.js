// Partner Ads: what Lummet can say about a visitor's network without paying an outside IP-data service.
// This is a short list of well-known HOSTING networks (cloud and VPS providers). Real people almost never browse from them, so a visit
// from one is a datacenter visit. It does NOT find residential proxies or most consumer VPNs: dependable VPN and proxy detection needs an
// outside IP-intelligence source (open decision 6). Staff can add networks of any kind, and can mark a built-in one 'allowed'.
export const HOSTING_NETWORKS = {
  16509: "Amazon AWS", 14618: "Amazon AWS", 8075: "Microsoft Azure", 15169: "Google (Cloud)", 396982: "Google Cloud", 14061: "DigitalOcean",
  16276: "OVHcloud", 24940: "Hetzner", 63949: "Linode / Akamai Connected Cloud", 20473: "Vultr", 31898: "Oracle Cloud", 45102: "Alibaba Cloud",
  51167: "Contabo", 60781: "Leaseweb", 12876: "Scaleway", 9009: "M247 (VPN hosting)", 212238: "Datacamp (VPN hosting)"
};
export const NETWORK_KINDS = ["blocked", "datacenter", "vpn", "proxy", "allowed"];

/** The kind of a network: the staff entry wins, then the built-in hosting list, else null. `staffKind` is the stored kind or null. */
export function networkKind(asn, staffKind) {
  if (staffKind) return staffKind === "allowed" ? null : staffKind;
  return asn != null && Object.prototype.hasOwnProperty.call(HOSTING_NETWORKS, asn) ? "datacenter" : null;
}
