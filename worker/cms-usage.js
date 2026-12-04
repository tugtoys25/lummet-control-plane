// "Where is this used?" for the staff lists: adds a virtual `usage` value to each row of a few CMS resources, so staff can see at a
// glance which banners are placed where, which sections sit in a rail, and which pages carry banners. Read-only and fail-soft: if the
// extra tables cannot be read the lists are exactly what they were.
import * as slots from "./repositories/banner-slots.js";
import * as rails from "./repositories/home-rails.js";
import { pagePathFor, hasPageBanners } from "./banner-slots.js";

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export async function decorateUsage(env, resourceKey, rows) {
  if (!rows.length) return rows;
  try {
    if (resourceKey === "advertisements") {
      const places = await slots.placesPerAd(env);
      return rows.map((r) => ({ ...r, usage: r.placement === "homepage_banner" ? (places.get(r.id) ? `Classic + ${plural(places.get(r.id), "place")}` : "Classic (homepage, under the hero)") : places.get(r.id) ? plural(places.get(r.id), "place") : "Not placed yet" }));
    }
    if (resourceKey === "homepage_sections") {
      const [inRail, banners] = await Promise.all([rails.railTitlesBySection(env), slots.bannersPerTarget(env)]);
      return rows.map((r) => ({ ...r, usage: [inRail.has(r.section_key) ? `In rail: ${inRail.get(r.section_key)}` : "", banners.get(r.section_key) ? plural(banners.get(r.section_key), "banner") : ""].filter(Boolean).join(" · ") || "—" }));
    }
    if (resourceKey === "homepage_rails") {
      const counts = await rails.sectionCountPerRail(env);
      return rows.map((r) => ({ ...r, usage: counts.get(r.id) ? plural(counts.get(r.id), "section") : "No sections yet" }));
    }
    if (hasPageBanners(resourceKey)) {
      const byPath = await slots.bannersPerPath(env);
      return rows.map((r) => { const n = byPath.get(pagePathFor(resourceKey, r.slug)) || 0; return { ...r, usage: n ? plural(n, "banner") : "—" }; });
    }
  } catch (err) {
    console.error(JSON.stringify({ at: "cms-usage", resource: resourceKey, error: String(err?.message || err) }));
  }
  return rows;
}
