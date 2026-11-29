// Browser-side editors for homepage rails (shipped as strings inside <script nonce>, same rules as banner-slots-client.js):
//   RAIL_ITEMS_CLIENT    "Sections in this rail" on a rail's edit page: choose sections, order them.
//   SECTION_RAIL_CLIENT  "Horizontal rail" on a homepage section's edit page: put this section in a rail (or take it out).
import { COMMON_CLIENT } from "./banner-slots-client.js";

export const RAIL_ITEMS_CLIENT = String.raw`
(function () {
  'use strict';
  var data = JSON.parse(document.getElementById('railItemsData').textContent);
  var status = document.getElementById('railItemsStatus');
  var list = document.getElementById('railItemsList');
  var picker = document.getElementById('railItemsPick');
  var items = data.items.slice();
` + COMMON_CLIENT + String.raw`
  var info = {}; data.sections.forEach(function (s) { info[s.key] = s; });
  function describe(k) { var s = info[k] || { title: k }; return (s.title || k) + '  ·  ' + (s.kind || '') + (s.status && s.status !== 'published' ? '  ·  ' + s.status + ' (not shown until published)' : ''); }
  function swap(i, to) { if (to < 0 || to >= items.length) return; items.splice(to, 0, items.splice(i, 1)[0]); draw(); }
  function btn(label, fn, cls) { var b = el('button', { type: 'button', class: 'btn btn-secondary ' + (cls || ''), text: label }); b.addEventListener('click', fn); return b; }
  function draw() {
    list.textContent = '';
    if (!items.length) list.appendChild(el('p', { class: 'adx-empty', text: 'No sections in this rail yet. Add some below. Until the rail is published and has sections, the homepage is unchanged.' }));
    items.forEach(function (k, i) {
      list.appendChild(el('div', { class: 'adx-slide', role: 'group', 'aria-label': 'Panel ' + (i + 1) }, [el('div', { class: 'adx-body' }, [
        el('div', { class: 'adx-f' }, [el('strong', { text: (i + 1) + '. ' + describe(k) })]),
        el('div', { class: 'adx-tools' }, [btn('↑ Earlier', function () { swap(i, i - 1); }), btn('↓ Later', function () { swap(i, i + 1); }), btn('Remove from the rail', function () { items.splice(i, 1); draw(); }, 'adx-danger')])
      ])]));
    });
    picker.textContent = '';
    var left = data.sections.filter(function (s) { return items.indexOf(s.key) < 0; });
    picker.appendChild(el('option', { value: '', text: left.length ? 'Choose a section to add…' : 'Every section is already in a rail' }));
    left.forEach(function (s) {
      var other = s.rail_id && s.rail_id !== data.railId;
      picker.appendChild(el('option', { value: s.key, text: describe(s.key) + (other ? '  (moves here from the rail “' + s.rail_title + '”)' : '') }));
    });
  }
  draw();
  document.getElementById('railItemsAdd').addEventListener('click', function () {
    if (!picker.value) return; if (items.length >= 24) { say(status, 'At most 24 sections in one rail.', true); return; }
    items.push(picker.value); draw();
  });
  document.getElementById('railItemsSave').addEventListener('click', function () {
    post('/cms/homepage_rails/' + data.railId + '/items', { items: items }).then(function (r) {
      if (r.body && r.body.success) say(status, 'Saved. The homepage shows the change within a minute' + (data.railStatus === 'published' ? '.' : ' once the rail is published.'), false);
      else say(status, 'Not saved.', true, (r.body && r.body.errors) || [(r.body && r.body.error) || 'Unknown error']);
    }).catch(function () { say(status, 'Network error. Nothing was saved.', true); });
  });
})();
`;

export const SECTION_RAIL_CLIENT = String.raw`
(function () {
  'use strict';
  var data = JSON.parse(document.getElementById('sectionRailData').textContent);
  var status = document.getElementById('sectionRailStatus');
  var sel = document.getElementById('sectionRailSelect');
` + COMMON_CLIENT + String.raw`
  sel.appendChild(el('option', { value: '', text: '— No: this section stays in the normal vertical list —' }));
  data.rails.forEach(function (r) { var o = el('option', { value: String(r.id), text: r.title + (r.status === 'published' ? '' : '  (draft: nothing moves until it is published)') }); if (r.id === data.railId) o.selected = true; sel.appendChild(o); });
  document.getElementById('sectionRailSave').addEventListener('click', function () {
    post('/cms/homepage_sections/' + data.sectionId + '/rail', { rail_id: sel.value ? Number(sel.value) : null }).then(function (r) {
      if (r.body && r.body.success) say(status, sel.value ? 'Saved: this section is the last panel of that rail.' : 'Saved: this section is back in the normal vertical list.', false);
      else say(status, 'Not saved.', true, (r.body && r.body.errors) || [(r.body && r.body.error) || 'Unknown error']);
    }).catch(function () { say(status, 'Network error. Nothing was saved.', true); });
  });
})();
`;
