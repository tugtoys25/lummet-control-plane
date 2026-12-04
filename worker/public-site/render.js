// =====================================================
// PUBLIC SITE — PAGE RENDERER
// One place that turns (page template + data) into a full HTML
// response through the shared layout:
//
//   templates/layout/base.html   <- <head>, header, {{{content}}}, footer, scripts
//     templates/layout/header.html
//     templates/layout/footer.html
//   templates/pages/<name>.html  <- rendered first, injected as {{{content}}}
//
// Mirrors the tenant's Renderer (base + header + footer + page), so the
// two projects are organised the same way.
// =====================================================

import { renderTemplate } from "./template.js";
import { ASSET_VERSION } from "../perf/asset-version.js";
import { renderCookieBanner } from "../cookie-consent.js";
import { loadPageBanners, decorateSections, NO_BANNERS } from "../banner-slots.js";

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-src https:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'"
].join("; ");

export const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "content-security-policy": CSP
};

// Short shared-cache lifetime: a dashboard edit is live within about a minute.
export const PAGE_CACHE_CONTROL = "public, max-age=30, s-maxage=60, stale-while-revalidate=300";

/** /static/css|js/x.ext -> /static/css|js/x.ext?v=TOKEN, so those files can be cached forever (see asset-version.js). */
export function versionStaticUrls(html) {
  return String(html).replace(/((?:href|src)=")(\/static\/(?:css|js)\/[^"?#]+)(")/g, `$1$2?v=${ASSET_VERSION}$3`);
}

export function textResponse(body, contentType, { status = 200, cacheControl = PAGE_CACHE_CONTROL } = {}) {
  return new Response(body, {
    status,
    headers: { "content-type": contentType, "cache-control": cacheControl, ...SECURITY_HEADERS }
  });
}

export async function renderPage(ctx, { template, data = {}, head = "", status = 200, bodyClass = "", cacheControl = null, form = false }) {
  const { env, siteCtx, url } = ctx;
  // Banners staff placed on this page (above / below the header, above the footer, behind the hero, around homepage sections).
  // One fail-soft read with a short timeout: a page always renders, with or without them.
  const banners = status === 200
    ? await Promise.race([loadPageBanners(env, { template, path: url.pathname, geo: siteCtx.geo }), new Promise((resolve) => setTimeout(() => resolve(NO_BANNERS), 1500))])
    : NO_BANNERS;
  const pageData = template === "home" && Array.isArray(data.sections) ? { ...data, sections: decorateSections(data.sections, banners), hero_bg: banners.hero_background, hero_bg_class: banners.hero_tone } : data;
  const view = { ...pageData, site: siteCtx.site, icons: siteCtx.icons, ui: siteCtx.ui };
  const content = await renderTemplate(env, `pages/${template}`, view);
  const rendered = await renderTemplate(env, "layout/base", {
    site: siteCtx.site,
    icons: siteCtx.icons,
    ui: siteCtx.ui,
    head_html: head,
    cookie_banner_html: renderCookieBanner(env, siteCtx.ui),
    content,
    banner_above_header: banners.page.above_header,
    banner_below_header: banners.page.below_header,
    banner_above_footer: banners.page.above_footer,
    preview_notice: data.preview_notice || "",
    has_banners: banners.has || Boolean(data.banner),
    has_rails: template === "home" && Array.isArray(data.sections) && data.sections.some((s) => s.is_rail),
    body_class: bodyClass,
    show_brand_strip: bodyClass === "page-home",
    current_path: url.pathname
  });
  const html = versionStaticUrls(rendered);
  const response = textResponse(html, "text/html; charset=utf-8", {
    status,
    cacheControl: cacheControl || (status === 200 ? PAGE_CACHE_CONTROL : "public, max-age=30")
  });
  // Cloudflare turns Link: rel=preload headers into Early Hints (103): the browser starts on the stylesheets and the two
  // preloaded fonts while the page itself is still on its way. Built from the page's own tags, so it cannot drift from them.
  if (status === 200) {
    const hints = [...html.matchAll(/<link rel="stylesheet" href="(\/static\/css\/[^"]+)">/g)].map((m) => `<${m[1]}>; rel=preload; as=style`);
    for (const m of html.matchAll(/<link rel="preload" href="(\/static\/fonts\/[^"]+)" as="font" type="([^"]+)" crossorigin>/g)) hints.push(`<${m[1]}>; rel=preload; as=font; type="${m[2]}"; crossorigin`);
    if (hints.length) response.headers.set("link", hints.join(", "));
  }
  const formPath = url.pathname.replace(/\/+$/, "") || "/";
  // The form pages: /contact, /demo, /contact-sales and the custom forms at /forms/:key (they all show the Turnstile widget when it is on).
  // `form` is set by the form renderer itself, so every page that shows the widget (including a for-sale domain served at the domain's own
  // address) gets the CSP it needs; the paths stay as a second net.
  const isPublicForm = form || ["/contact", "/demo", "/contact-sales"].includes(formPath) || /^\/(forms|aftermarket\/(domains|domain-acquisition))\/[^/]+$|^\/aftermarket\/(domain-acquisition|sell-your-domain)$/.test(formPath);
  const turnstileEnabled = isPublicForm && String(env.PUBLIC_FORMS_TURNSTILE_REQUIRED || "off").toLowerCase() === "on" && Boolean(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY);
  if (!turnstileEnabled) return response;
  const headers = new Headers(response.headers);
  const policy = headers.get("content-security-policy") || CSP;
  headers.set("content-security-policy", policy
    .replace("script-src 'self'", "script-src 'self' https://challenges.cloudflare.com")
    .replace("connect-src 'self'", "connect-src 'self' https://challenges.cloudflare.com")
    .replace("frame-src https:", "frame-src https://challenges.cloudflare.com"));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
