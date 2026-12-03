// A very small DOM, just enough to run a staff page's browser script against the real route handlers in tests
// (no browser, no extra dependency). Elements are made from the ids in the rendered page HTML; the script builds the rest.
import vm from 'node:vm';

export class El {
  constructor(tag, id = '') {
    this.tagName = tag; this.id = id; this.children = []; this.parent = null; this._text = ''; this._value = '';
    this.checked = false; this.disabled = false; this.style = {}; this.className = ''; this.attrs = {}; this.listeners = {}; this._sel = -1; this.classes = new Set();
    const self = this;
    this.classList = { toggle(c, on) { if (on) self.classes.add(c); else self.classes.delete(c); }, add(c) { self.classes.add(c); } };
  }
  get firstChild() { return this.children[0] || null; }
  appendChild(c) { c.parent = this; this.children.push(c); if (this.tagName === 'select' && this._sel < 0) this._sel = 0; return c; }
  removeChild(c) { this.children = this.children.filter((x) => x !== c); if (this.tagName === 'select') this._sel = this.children.length ? Math.min(Math.max(this._sel, 0), this.children.length - 1) : -1; }
  get options() { return this.children.filter((c) => c.tagName === 'option'); }
  get selectedIndex() { return this._sel; }
  set selected(v) { if (v && this.parent) this.parent._sel = this.parent.children.indexOf(this); }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); }
  get value() { if (this.tagName === 'select') { const o = this.children[this._sel]; return o ? o._value : ''; } return this._value; }
  set value(v) { if (this.tagName === 'select') this._sel = this.children.findIndex((o) => o._value === String(v)); else this._value = String(v); }
  setAttribute(k, v) { this.attrs[k] = v; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
  click() { (this.listeners.click || []).forEach((f) => f()); }
  focus() {}
  tree() { return [this, ...this.children.flatMap((c) => c.tree())]; }
  texts() { return this.tree().map((e) => e.textContent).filter(Boolean); }
  buttons() { return this.tree().filter((e) => e.tagName === 'button'); }
}

/** Runs the page script found in `html` with a fake document and a fetch you provide. Returns { el, fn, sleep }. */
export function mountPage(html, fetchImpl, marker = 'var CS =', extraGlobals = {}) {
  const byId = {};
  for (const m of html.matchAll(/<(select|input|textarea|button|div|span|dl|p|section|strong|form|label)\b([^>]*?)\sid="([^"]+)"([^>]*)>/g)) {
    byId[m[3]] = new El(m[1], m[3]);
    if (/\bdisabled\b/.test(m[2] + m[4])) byId[m[3]].disabled = true;
  }
  const src = [...html.matchAll(/<script nonce="[^"]*">([\s\S]*?)<\/script>/g)].map((x) => x[1]).find((x) => x.includes(marker));
  const document = { getElementById: (i) => byId[i] || null, createElement: (t) => new El(t) };
  const ctx = vm.createContext({ document, fetch: fetchImpl, setTimeout, clearTimeout, encodeURIComponent, console, Promise, ...extraGlobals });
  vm.runInContext(src, ctx);
  return { el: (id) => byId[id], fn: (n) => ctx[n], sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
}
