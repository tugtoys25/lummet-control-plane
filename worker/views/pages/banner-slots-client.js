// Browser-side editors for banner slots. Two of them, shipped as strings inside <script nonce> (see worker/csp.js):
//   AD_SLOTS_CLIENT       "Where it shows" on a banner's edit page: any location, kind of page or path.
//   SECTION_BANNERS_CLIENT  "Banners around this section" on a homepage section's edit page: pick or create the banner above, below, behind.
// Same rules as ad-slider-client.js: addEventListener only, textContent only (nothing from the server is parsed as HTML),
// no template literals and no dollar-brace sequences.

export const COMMON_CLIENT = String.raw`
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') n.textContent = attrs[k]; else if (k === 'class') n.className = attrs[k]; else if (attrs[k] !== false && attrs[k] !== null && attrs[k] !== undefined) n.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c) n.appendChild(c); });
    return n;
  }
  function say(box, msg, bad, list) {
    box.textContent = ''; box.className = 'flash ' + (bad ? 'flash-error' : 'flash-success'); box.hidden = false;
    box.appendChild(el('strong', { text: msg }));
    if (list && list.length) { var ul = el('ul', {}); list.forEach(function (m) { ul.appendChild(el('li', { text: m })); }); box.appendChild(ul); }
  }
  function post(path, body) {
    return fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, body: j }; }); });
  }
`;

export const AD_SLOTS_CLIENT = String.raw`
(function () {
  'use strict';
  var data = JSON.parse(document.getElementById('adSlotsData').textContent);
  var state = data.slots;
  var status = document.getElementById('adSlotsStatus');
  var list = document.getElementById('adSlotsList');
` + COMMON_CLIENT + String.raw`
  var HOME_ONLY = ['hero_background', 'section_before', 'section_after', 'section_background'];
  function select(obj, key, map, onchange) {
    var s = el('select', {});
    Object.keys(map).forEach(function (v) { var o = el('option', { value: v, text: map[v] }); if (obj[key] === v) o.selected = true; s.appendChild(o); });
    s.addEventListener('change', function () { obj[key] = s.value; if (onchange) onchange(); });
    return s;
  }
  function field(label, input) { return el('label', { class: 'adx-f' }, [el('span', { text: label }), input]); }
  function row(s, i) {
    var box = el('div', { class: 'adx-slide adx-place' });
    var sections = { '': 'Choose a section…' }; data.sections.forEach(function (x) { sections[x.key] = x.title + ' (' + x.key + ')'; });
    var body = el('div', { class: 'adx-body' });
    var where = field('Where on the page', select(s, 'location', data.locations, draw));
    body.appendChild(where);
    if (s.location.indexOf('section_') === 0) body.appendChild(field('Which homepage section', select(s, 'target', sections)));
    if (HOME_ONLY.indexOf(s.location) < 0) {
      body.appendChild(field('On which pages', select(s, 'scope', data.scopes, draw)));
      if (s.scope === 'path') {
        var p = el('input', { type: 'text', maxlength: 170, placeholder: '/insights/*  or  /pricing' }); p.value = s.scope_value || '';
        p.addEventListener('input', function () { s.scope_value = p.value; });
        body.appendChild(field('Path (end with * for everything below it)', p));
      }
    } else body.appendChild(el('p', { class: 'hint', text: 'Shown on the homepage.' }));
    if (s.location.indexOf('background') < 0) body.appendChild(field('Width', select(s, 'width', data.widths)));
    var order = el('input', { type: 'number', min: -999, max: 999 }); order.value = s.sort_order || 0; order.addEventListener('input', function () { s.sort_order = Number(order.value) || 0; });
    body.appendChild(field('Order (lower shows first)', order));
    var rm = el('button', { type: 'button', class: 'btn btn-secondary adx-danger', text: 'Remove this place' });
    rm.addEventListener('click', function () { state.splice(i, 1); draw(); });
    body.appendChild(el('div', { class: 'adx-tools' }, [rm]));
    box.appendChild(body);
    return box;
  }
  function draw() {
    list.textContent = '';
    if (data.legacy) list.appendChild(el('p', { class: 'hint', text: 'Classic placement: this banner also shows on the homepage under the hero, because its Placement above is “homepage_banner”.' }));
    state.forEach(function (s, i) { list.appendChild(row(s, i)); });
    if (!state.length) list.appendChild(el('p', { class: 'adx-empty', text: 'No places yet. Add one to show this banner on the site. Only banners with status “active” (and inside their dates) are shown.' }));
  }
  draw();
  document.getElementById('adSlotsAdd').addEventListener('click', function () {
    if (state.length >= 40) { say(status, 'At most 40 places per banner.', true); return; }
    state.push({ location: 'below_header', target: '', scope: 'all', scope_value: '', width: 'contained', sort_order: 0 }); draw();
  });
  document.getElementById('adSlotsSave').addEventListener('click', function () {
    post('/cms/advertisements/' + data.adId + '/slots', { slots: state }).then(function (r) {
      if (r.body && r.body.success) say(status, 'Saved. The site shows the change within a minute.', false);
      else say(status, 'Not saved.', true, (r.body && r.body.errors) || [(r.body && r.body.error) || 'Unknown error']);
    }).catch(function () { say(status, 'Network error. Nothing was saved.', true); });
  });
})();
`;

export const SECTION_BANNERS_CLIENT = String.raw`
(function () {
  'use strict';
  var data = JSON.parse(document.getElementById('sectionBannersData').textContent);
  var status = document.getElementById('sectionBannersStatus');
` + COMMON_CLIENT + String.raw`
  var PLACES = data.places || [['section_before', 'Above this section'], ['section_after', 'Below this section'], ['section_background', 'Behind this section (background)']];
  var picks = {}; var selects = {};
  function label(b) { return b.name + (b.status === 'active' ? '' : ' — ' + b.status + ', not shown until active'); }
  function option(b) { return el('option', { value: String(b.id), text: label(b) }); }
  function editLink(box, id) { box.textContent = ''; if (id) box.appendChild(el('a', { href: '/cms/advertisements/' + id + '/edit', text: 'Edit this banner’s slides and settings' })); }
  var grid = document.getElementById('sectionBannersGrid');
  PLACES.forEach(function (p) {
    var key = p[0], current = data.picks[key] || '';
    var s = el('select', {}); s.appendChild(el('option', { value: '', text: '— no banner —' }));
    data.banners.forEach(function (b) { var o = option(b); if (String(b.id) === String(current)) o.selected = true; s.appendChild(o); });
    s.appendChild(el('option', { value: '__new', text: '➕ Create a new banner…' }));
    var link = el('span', { class: 'hint' }); editLink(link, current);
    s.addEventListener('change', function () {
      if (s.value === '__new') {
        var name = window.prompt('Name of the new banner (staff only, not shown to visitors):', 'Banner ' + (data.sectionKey || data.label || ''));
        if (!name || !name.trim()) { s.value = picks[key] || ''; return; }
        post('/cms/advertisements/quick', { name: name.trim() }).then(function (r) {
          if (r.body && r.body.success) {
            var b = { id: r.body.id, name: name.trim(), status: 'draft' }; PLACES.forEach(function (q) { var o = option(b); selects[q[0]].insertBefore(o, selects[q[0]].lastChild); });
            s.value = String(b.id); picks[key] = String(b.id); editLink(link, b.id);
            say(status, 'Banner created as a draft. Open “Edit this banner”, add a picture, set it to active, then save here.', false);
          } else { s.value = picks[key] || ''; say(status, 'Could not create the banner.', true, [(r.body && r.body.error) || 'Unknown error']); }
        }).catch(function () { s.value = picks[key] || ''; say(status, 'Network error.', true); });
        return;
      }
      picks[key] = s.value; editLink(link, s.value);
    });
    picks[key] = String(current || ''); selects[key] = s;
    grid.appendChild(el('div', { class: 'adx-f' }, [el('span', { text: p[1] }), s, link]));
  });
  document.getElementById('sectionBannersSave').addEventListener('click', function () {
    var body = {}; PLACES.forEach(function (p) { body[p[0]] = picks[p[0]] ? Number(picks[p[0]]) : null; });
    post((data.postBase || '/cms/homepage_sections') + '/' + data.sectionId + '/banners', body).then(function (r) {
      if (r.body && r.body.success) say(status, 'Saved. The homepage shows the change within a minute.', false);
      else say(status, 'Not saved.', true, (r.body && r.body.errors) || [(r.body && r.body.error) || 'Unknown error']);
    }).catch(function () { say(status, 'Network error. Nothing was saved.', true); });
  });
})();
`;
