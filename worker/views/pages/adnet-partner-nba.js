// Partner Ads: the "next step" strip. Kept in its own file (no imports from the other partner views) so every partner page can use it.
// Everything that comes from data goes through h(); only addresses inside the portal are linked.
const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const NBA_CSS = `<style>
.pa .nba{display:flex;gap:14px;align-items:center;justify-content:space-between;flex-wrap:wrap;padding:14px 18px;margin:10px 0 16px;border:1px solid var(--border);border-left:4px solid var(--accent,#3b6ef6);border-radius:var(--radius-md,12px);background:var(--accent-soft,rgba(59,110,246,.07))}
.pa .nba.is-ok{border-left-color:var(--ok,#1f9d55)}.pa .nba.is-warn{border-left-color:#d99a1c;background:rgba(217,154,28,.07)}
.pa .nba .nb-t{flex:1 1 280px;min-width:0}.pa .nba .nb-k{display:block;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--text-dim)}
.pa .nba strong{display:block;font-size:15px;margin-top:2px}.pa .nba p{margin:3px 0 0;color:var(--text-dim)}.pa .nba .btn{margin:0}
</style>`;

const inside = (href) => typeof href === "string" && /^(\/(?!\/)|#)/.test(href);
/** `action` comes from nextAction(). Returns "" when there is none, so a page without guidance renders exactly as before. */
export function nbaStrip(action) {
  if (!action || !action.title) return "";
  const tone = action.tone === "ok" || action.tone === "warn" ? ` is-${action.tone}` : "";
  const button = inside(action.href) && action.cta ? `<a class="btn" href="${h(action.href)}">${h(action.cta)} &rarr;</a>` : "";
  return `${NBA_CSS}<aside class="nba${tone}" aria-label="Suggested next step"><div class="nb-t"><span class="nb-k">Next step</span><strong>${h(action.title)}</strong>${action.note ? `<p>${h(action.note)}</p>` : ""}</div>${button}</aside>`;
}
