// The two staff cards for homepage rails (the editors themselves are in rail-client.js):
//   railItemsPanel(env, rail)       "Sections in this rail" on a rail's edit page
//   sectionRailPanel(env, section)  "Horizontal rail" on a homepage section's edit page
import { nonceToken } from "../../csp.js";
import { RAIL_ITEMS_CLIENT, SECTION_RAIL_CLIENT } from "./rail-client.js";
import { PANEL_STYLE } from "./ad-slider-panel.js";
import * as repo from "../../repositories/home-rails.js";

const json = (v) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
const MISSING = (what) => `<section class="card adx"><h2>${what}</h2><p class="hint">The homepage rail tables are missing. Run the latest database migration (0115_homepage_rails), then reload this page.</p></section>`;

export async function railItemsPanel(env, rail) {
  let items, sections;
  try { [items, sections] = await Promise.all([repo.itemsOfRail(env, rail.id), repo.sectionsWithRail(env)]); } catch (_) { return MISSING("Sections in this rail"); }
  const data = { railId: rail.id, railStatus: rail.status, items, sections: sections.map((s) => ({ key: s.section_key, title: s.title, kind: s.kind, status: s.status, rail_id: s.rail_id || null, rail_title: s.rail_title || "" })) };
  return `<section class="card adx" aria-labelledby="riTitle">
  <h2 id="riTitle">Sections in this rail</h2>
  <p class="hint">Choose which homepage sections sit side by side in this horizontal strip and in what order (the first one is the first panel). Nothing on the homepage changes until this rail is <strong>published</strong>; use <em>Preview on the homepage</em> to see it first (saved changes only; visitors never see a preview). A section is in at most one rail; choosing one from another rail moves it here. Sections that are not shown on the homepage (unpublished, or with nothing to show) are simply left out of the strip. Panels in a strip share one height, so sections of a similar length look best side by side.</p>
  <div id="railItemsStatus" role="status" hidden></div>
  <div id="railItemsList"></div>
  <div class="adx-actions"><select id="railItemsPick" aria-label="Section to add"></select><button type="button" class="btn btn-secondary" id="railItemsAdd">+ Add to the rail</button></div>
  <div class="adx-actions"><button type="button" class="btn btn-primary" id="railItemsSave">Save sections</button><a class="btn btn-secondary" href="/?preview_rail=${rail.id}" target="_blank" rel="noopener">Preview on the homepage (staff only)</a></div>
  <script type="application/json" id="railItemsData">${json(data)}</script>
  <style>${PANEL_STYLE}</style>
  <script nonce="${nonceToken()}">${RAIL_ITEMS_CLIENT}</script>
</section>`;
}

export async function sectionRailPanel(env, section) {
  const key = String(section.section_key || "");
  if (!section.id || !key) return "";
  let rails, railId;
  try { [rails, railId] = await Promise.all([repo.railChoices(env), repo.railOfSection(env, key)]); } catch (_) { return MISSING("Horizontal rail"); }
  const data = { sectionId: section.id, sectionKey: key, railId, rails };
  return `<section class="card adx" aria-labelledby="srTitle">
  <h2 id="srTitle">Horizontal rail</h2>
  <p class="hint">${rails.length ? "Put this section in a horizontally scrolling rail instead of the vertical list, to shorten the homepage. It becomes the last panel of the rail you choose; arrange the order on the rail's own page (Content &rarr; Homepage rails). Nothing moves until that rail is published." : 'No rails yet. Create one under Content &rarr; Homepage rails, then come back here.'}</p>
  <div id="sectionRailStatus" role="status" hidden></div>
  <div class="adx-grid"><label class="adx-f"><span>Show this section in a rail</span><select id="sectionRailSelect"></select></label></div>
  <div class="adx-actions"><button type="button" class="btn btn-primary" id="sectionRailSave">Save</button></div>
  <script type="application/json" id="sectionRailData">${json(data)}</script>
  <style>${PANEL_STYLE}</style>
  <script nonce="${nonceToken()}">${SECTION_RAIL_CLIENT}</script>
</section>`;
}
