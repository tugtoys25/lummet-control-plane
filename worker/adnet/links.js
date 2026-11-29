// Partner Ads: the public address of a tracking link. Three formats (see docs/ADNET_PHASE2.md):
//   site_long   https://<site>/<page>/~CODE      the site's own Worker sees the ~ marker, registers the click, redirects to the clean page
//   site_short  https://<site>/~CODE
//   reserved    https://<reserved domain>/CODE   handled by lummet-ads
// The "~" marker is deliberate: a bare last path segment could clash with a real page address.
export function linkUrl(link, { siteHost, pagePath, domainHost }) {
  if (link.kind === "reserved") return `https://${domainHost}/${link.code}`;
  if (link.kind === "site_short") return `https://${siteHost}/~${link.code}`;
  const base = pagePath === "/" ? "" : String(pagePath).replace(/\/$/, "");
  return `https://${siteHost}${base}/~${link.code}`;
}
export const LINK_KIND_LABEL = { site_long: "Long link (site address)", site_short: "Short link (site address)", reserved: "Reserved domain link" };
