/* Homepage rails: arrows, jump buttons and the current-panel highlight for a horizontal strip of sections.
   Progressive enhancement: without this script the strip still scrolls (touch, trackpad, keyboard on the focused strip) and every
   panel is in the HTML. No dependencies, no inline handlers. */
(function () {
  "use strict";
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var all = function (root, sel) { return Array.prototype.slice.call(root.querySelectorAll(sel)); };

  function init(rail) {
    if (rail.getAttribute("data-rail-ready")) return; rail.setAttribute("data-rail-ready", "1");
    var track = rail.querySelector("[data-rail-track]"), panels = all(rail, "[data-rail-panel]"), chips = all(rail, "[data-rail-go]");
    var prev = rail.querySelector("[data-rail-prev]"), next = rail.querySelector("[data-rail-next]");
    if (!track || !panels.length) return;
    rail.classList.add("is-ready");
    var behavior = reduce ? "auto" : "smooth";
    function left(i) { return panels[i].offsetLeft - track.offsetLeft - parseFloat(getComputedStyle(track).paddingLeft || 0); }
    function go(i) { i = Math.max(0, Math.min(panels.length - 1, i)); track.scrollTo({ left: left(i), behavior: behavior }); }
    function current() {
      var x = track.scrollLeft + 4, best = 0;
      panels.forEach(function (p, i) { if (left(i) <= x) best = i; });
      if (track.scrollLeft + track.clientWidth >= track.scrollWidth - 2) best = panels.length - 1;
      return best;
    }
    var ticking = false;
    function paint() {
      ticking = false; var c = current();
      chips.forEach(function (b, i) { b.setAttribute("aria-current", i === c ? "true" : "false"); });
      if (prev) prev.disabled = track.scrollLeft <= 2;
      if (next) next.disabled = track.scrollLeft + track.clientWidth >= track.scrollWidth - 2;
    }
    track.addEventListener("scroll", function () { if (!ticking) { ticking = true; requestAnimationFrame(paint); } }, { passive: true });
    window.addEventListener("resize", paint);
    if (prev) prev.addEventListener("click", function () { go(current() - 1); });
    if (next) next.addEventListener("click", function () { go(current() + 1); });
    chips.forEach(function (b) { b.addEventListener("click", function () { go(Number(b.getAttribute("data-rail-go"))); }); });

    // a link like /#faq must bring the strip to the panel that holds that section
    function toHash() {
      if (!location.hash || location.hash.length < 2) return;
      var t; try { t = document.getElementById(decodeURIComponent(location.hash.slice(1))); } catch (e) { return; }
      if (!t) return;
      panels.forEach(function (p, i) { if (p.contains(t)) track.scrollTo({ left: left(i), behavior: "auto" }); });
    }
    window.addEventListener("hashchange", toHash); toHash(); paint();
  }
  all(document, "[data-rail]").forEach(init);
})();
