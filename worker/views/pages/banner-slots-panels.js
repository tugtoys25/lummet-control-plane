// The two staff cards for banner slots (the editors themselves are in banner-slots-client.js):
//   adSlotsPanel(env, ad)           "Where it shows" on an advertisement's edit page
//   sectionBannersPanel(env, row)   "Banners around this section" on a homepage section's edit page
import { escapeHtml } from "../layout.js";
import { nonceToken } from "../../csp.js";
import { AD_SLOTS_CLIENT, SECTION_BANNERS_CLIENT } from "./banner-slots-client.js";
import { PANEL_STYLE } from "./ad-slider-panel.js";
import * as repo from "../../repositories/banner-slots.js";
import { LOCATIONS, SCOPES, WIDTHS, PAGE_LOCATION_LABELS, pagePathFor } from "../../banner-slots.js";

const json = (v) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
const MISSING = (what) => `<section class="card adx"><h2>${what}</h2><p class="hint">The banner placement tables are missing. Run the latest database migration (0114_banner_slots), then reload this page.</p></section>`;

export async function adSlotsPanel(env, ad) {
  let slots, sections;
  try { [slots, sections] = await Promise.all([repo.slotsOfAd(env, ad.id), repo.homepageSectionChoices(env)]); } catch (_) { return MISSING("Where it shows"); }
  const data = { adId: ad.id, slots, sections: sections.map((s) => ({ key: s.section_key, title: s.title })), locations: LOCATIONS, scopes: SCOPES, widths: WIDTHS, legacy: ad.placement === "homepage_banner" };
  return `<section class="card adx" aria-labelledby="adsTitle">
  <h2 id="adsTitle">Where it shows</h2>
  <p class="hint">A banner can be shown in several places, and the same banner can be reused anywhere: above or below the header, above the footer, behind the homepage hero, above, below or behind any homepage section, on one kind of page (insights, brands, updates…) or on an exact path. ${ad.status === "active" ? "" : `<strong>This banner is “${escapeHtml(ad.status || "draft")}”: it is not shown anywhere until its status is active.</strong>`}</p>
  <div id="adSlotsStatus" role="status" hidden></div>
  <div id="adSlotsList"></div>
  <div class="adx-actions"><button type="button" class="btn btn-secondary" id="adSlotsAdd">+ Add a place</button><button type="button" class="btn btn-primary" id="adSlotsSave">Save places</button></div>
  <script type="application/json" id="adSlotsData">${json(data)}</script>
  <style>${PANEL_STYLE}.adx-place{margin-bottom:10px}.adx-place .adx-body{padding-top:12px}</style>
  <script nonce="${nonceToken()}">${AD_SLOTS_CLIENT}</script>
</section>`;
}

export async function sectionBannersPanel(env, section, { postBase = "/cms/homepage_sections", noun = "section" } = {}) {
  const key = String(section.section_key || "");
  if (!section.id || !key) return `<section class="card adx"><h2>Banners around this ${noun}</h2><p class="hint">Save the ${noun} first (it needs a key), then come back to place banners above, below or behind it.</p></section>`;
  let picks, banners;
  try { [picks, banners] = await Promise.all([repo.slotsOfSection(env, key), repo.bannerChoices(env)]); } catch (_) { return MISSING(`Banners around this ${noun}`); }
  const data = { sectionId: section.id, sectionKey: key, picks, banners, postBase };
  return `<section class="card adx" aria-labelledby="sbTitle">
  <h2 id="sbTitle">Banners around this ${noun}</h2>
  <p class="hint">Pick a banner you already made, or create a new one, to show above, below or behind this ${noun}. The same banner can be used on many sections and pages. Banners are managed under Content &rarr; Advertisements; only active banners are shown. The banners follow the ${noun} if you rename its key.</p>
  <div id="sectionBannersStatus" role="status" hidden></div>
  <div id="sectionBannersGrid" class="adx-grid"></div>
  <div class="adx-actions"><button type="button" class="btn btn-primary" id="sectionBannersSave">Save banners for this ${noun}</button></div>
  <script type="application/json" id="sectionBannersData">${json(data)}</script>
  <style>${PANEL_STYLE}</style>
  <script nonce="${nonceToken()}">${SECTION_BANNERS_CLIENT}</script>
</section>`;
}

/** "Banners on this page" on the editor of a page, insight, update, brand or author: banner above the header, below it, above the footer, for exactly this page. */
export async function pageBannersPanel(env, resourceKey, record) {
  const path = pagePathFor(resourceKey, record.slug);
  if (!record.id || !path) return `<section class="card adx"><h2>Banners on this page</h2><p class="hint">Save the page with a slug first, then come back to place banners on it.</p></section>`;
  let picks, banners;
  try { [picks, banners] = await Promise.all([repo.slotsOfPath(env, path), repo.bannerChoices(env)]); } catch (_) { return MISSING("Banners on this page"); }
  const places = Object.entries(PAGE_LOCATION_LABELS);
  const data = { sectionId: record.id, sectionKey: path, label: record.slug, picks, banners, postBase: `/cms/${resourceKey}`, places };
  return `<section class="card adx" aria-labelledby="pbTitle">
  <h2 id="pbTitle">Banners on this page</h2>
  <p class="hint">Pick a banner you already made, or create a new one, to show on <strong>${escapeHtml(path)}</strong> only. The same banner can be used on many pages. Banners are managed under Content &rarr; Advertisements; only active banners are shown. To show a banner on every page of one kind (all insights, for example) use that banner's own &ldquo;Where it shows&rdquo; card. The banners follow the page if its slug changes.</p>
  <div id="sectionBannersStatus" role="status" hidden></div>
  <div id="sectionBannersGrid" class="adx-grid"></div>
  <div class="adx-actions"><button type="button" class="btn btn-primary" id="sectionBannersSave">Save banners for this page</button></div>
  <script type="application/json" id="sectionBannersData">${json(data)}</script>
  <style>${PANEL_STYLE}</style>
  <script nonce="${nonceToken()}">${SECTION_BANNERS_CLIENT}</script>
</section>`;
}
