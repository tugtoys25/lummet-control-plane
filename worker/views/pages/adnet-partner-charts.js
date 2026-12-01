// Partner Ads: KPI cards and charts for the partner reports. Server-rendered inline SVG, no scripts, so it works under the
// strict page policy, prints, and follows the portal's light/dark colours through CSS variables (set in classes, because
// var() is not reliable inside SVG presentation attributes). Everything from data goes through h().
const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nf = new Intl.NumberFormat("en-US");
export const fmt = (n) => nf.format(Math.round(Number(n) || 0));

export const CHART_CSS = `<style>
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin:16px 0}
.kpi{padding:14px 16px;border:1px solid var(--border);border-radius:var(--radius-md,12px);background:var(--surface,transparent)}
.kpi .k-label{font-size:12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--text-dim)}
.kpi .k-value{font-size:28px;font-weight:800;line-height:1.2;margin-top:4px;font-variant-numeric:tabular-nums}
.kpi .k-delta{font-size:12px;margin-top:2px;color:var(--text-dim)}.kpi .k-good{color:var(--ok,#1f9d55)}.kpi .k-bad{color:var(--danger,#d64545)}
.chart{margin:12px 0 20px;border:1px solid var(--border);border-radius:var(--radius-md,12px);padding:12px 14px 8px;background:var(--surface,transparent)}
.chart h3{margin:0 0 6px;font-size:15px}.chart svg{display:block;width:100%;height:auto}
.chart .ax{stroke:var(--border);stroke-width:1}.chart .gl{stroke:var(--border);stroke-width:1;stroke-dasharray:3 4;opacity:.7}
.chart .tx{fill:var(--text-dim);font-size:12px;font-family:inherit}.chart-scroll{overflow-x:auto;direction:rtl}.chart-scroll svg{min-width:560px;direction:ltr}
.chart .l-clicks{fill:none;stroke:var(--accent,#3b6ef6);stroke-width:2;stroke-linejoin:round;stroke-linecap:round}
.chart .a-clicks{fill:var(--accent,#3b6ef6);opacity:.12}.chart .l-ok{fill:none;stroke:var(--ok,#1f9d55);stroke-width:2.5;stroke-linejoin:round;stroke-linecap:round}
.chart .b-ok{fill:var(--ok,#1f9d55)}.chart .b-review{fill:#d99a1c}.chart .b-bad{fill:var(--danger,#d64545)}.chart .hit{fill:transparent}.chart .hit:hover{fill:var(--accent,#3b6ef6);opacity:.08}
.legend{display:flex;gap:14px;flex-wrap:wrap;font-size:12px;color:var(--text-dim);margin:2px 0 4px}.legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:5px;vertical-align:-1px}
.legend .s-clicks{background:var(--accent,#3b6ef6)}.legend .s-ok{background:var(--ok,#1f9d55)}.legend .s-review{background:#d99a1c}.legend .s-bad{background:var(--danger,#d64545)}
.range-bar{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0}.range-bar a{padding:5px 12px;border:1px solid var(--border);border-radius:999px;font-size:13px;text-decoration:none;color:inherit}
.range-bar a[aria-current=true]{background:var(--accent,#3b6ef6);border-color:var(--accent,#3b6ef6);color:#fff;font-weight:700}
.range-custom{display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin:6px 0 12px}.range-custom label{margin:0 0 2px;font-size:12px}.range-custom input{width:auto!important}
.export-row{display:flex;gap:6px 18px;flex-wrap:wrap;margin:6px 0 14px;align-items:center}.export-row span{white-space:nowrap;font-size:13px}.pa table.nw td:first-child{white-space:nowrap}
.empty{padding:22px;border:1px dashed var(--border);border-radius:var(--radius-md,12px);text-align:center;color:var(--text-dim)}
</style>`;

/** A round upper bound for the y axis and four even ticks. */
export function niceScale(max) {
  const m = Math.max(1, Number(max) || 0);
  const pow = 10 ** Math.floor(Math.log10(m)), f = m / pow;
  const top = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * pow;
  return { top, ticks: [0, top / 4, top / 2, (top * 3) / 4, top] };
}

const W = 720, H = 240, L = 44, R = 12, T = 12, B = 28;
const px = (i, n) => (n <= 1 ? L + (W - L - R) / 2 : L + (i * (W - L - R)) / (n - 1));
const bx = (i, n) => L + (i * (W - L - R)) / n;
const py = (v, top) => T + (H - T - B) * (1 - v / top);

function axes(scale, labels, slot, fmtTick = fmt) {
  const grid = scale.ticks.map((t) => `<line class="gl" x1="${L}" x2="${W - R}" y1="${py(t, scale.top).toFixed(1)}" y2="${py(t, scale.top).toFixed(1)}"/><text class="tx" x="${L - 6}" y="${(py(t, scale.top) + 4).toFixed(1)}" text-anchor="end">${h(fmtTick(t))}</text>`).join("");
  const n = labels.length, step = Math.max(1, Math.ceil(n / 6));
  const xs = labels.map((l, i) => { if (i % step !== 0 && i !== n - 1) return ""; const x = slot(i, n); return `<text class="tx" x="${x.toFixed(1)}" y="${H - 8}" text-anchor="${x > W - 24 ? "end" : "middle"}">${h(l.slice(5))}</text>`; }).join("");
  return `${grid}<line class="ax" x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}"/>${xs}`;
}

/** Clicks and verified visits per day: an area plus a line, with a hover title on every day. */
export function trendChart(days, { title = "Clicks and verified visits per day" } = {}) {
  if (!days.length || days.every((d) => d.clicks === 0)) return `<div class="empty">No clicks in this period yet. Your daily chart appears here as soon as visits arrive.</div>`;
  const scale = niceScale(Math.max(...days.map((d) => d.clicks)));
  const pts = (key) => days.map((d, i) => `${px(i, days.length).toFixed(1)},${py(d[key], scale.top).toFixed(1)}`);
  const clicks = pts("clicks"), ok = pts("qualified");
  const area = `${px(0, days.length).toFixed(1)},${(H - B)} ${clicks.join(" ")} ${px(days.length - 1, days.length).toFixed(1)},${H - B}`;
  const slotW = (W - L - R) / Math.max(1, days.length);
  const hits = days.map((d, i) => `<rect class="hit" x="${(px(i, days.length) - slotW / 2).toFixed(1)}" y="${T}" width="${slotW.toFixed(1)}" height="${H - T - B}"><title>${h(d.k)}: ${fmt(d.clicks)} clicks, ${fmt(d.qualified)} verified</title></rect>`).join("");
  const desc = `${title}. ${days.length} days, ${fmt(days.reduce((a, d) => a + d.clicks, 0))} clicks and ${fmt(days.reduce((a, d) => a + d.qualified, 0))} verified visits in total.`;
  return `<div class="chart"><h3>${h(title)}</h3><div class="legend"><span><i class="s-clicks"></i>Clicks</span><span><i class="s-ok"></i>Verified visits</span></div>
  <div class="chart-scroll"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${h(desc)}">${axes(scale, days.map((d) => d.k), px)}<polygon class="a-clicks" points="${area}"/><polyline class="l-clicks" points="${clicks.join(" ")}"/><polyline class="l-ok" points="${ok.join(" ")}"/>${hits}</svg></div></div>`;
}

/** Stacked bars per day: verified, under review and not counted. */
export function outcomeChart(days, { title = "Verified, under review and not counted" } = {}) {
  if (!days.length || days.every((d) => d.clicks === 0)) return "";
  const rows = days.map((d) => ({ ...d, bad: d.rejected + d.abandoned }));
  const scale = niceScale(Math.max(...rows.map((d) => d.qualified + d.in_review + d.bad)));
  const slot = (W - L - R) / rows.length, bw = Math.max(1, Math.min(28, slot * 0.7));
  const bars = rows.map((d, i) => {
    const x = (bx(i, rows.length) + (slot - bw) / 2).toFixed(1);
    let y = H - B; const seg = (v, cls) => { if (!v) return ""; const hh = (v / scale.top) * (H - T - B); y -= hh; return `<rect class="${cls}" x="${x}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${hh.toFixed(1)}"/>`; };
    return `<g>${seg(d.qualified, "b-ok")}${seg(d.in_review, "b-review")}${seg(d.bad, "b-bad")}<rect class="hit" x="${bx(i, rows.length).toFixed(1)}" y="${T}" width="${slot.toFixed(1)}" height="${H - T - B}"><title>${h(d.k)}: ${fmt(d.qualified)} verified, ${fmt(d.in_review)} under review, ${fmt(d.bad)} not counted</title></rect></g>`;
  }).join("");
  const desc = `${title} per day, ${rows.length} days.`;
  return `<div class="chart"><h3>${h(title)}</h3><div class="legend"><span><i class="s-ok"></i>Verified</span><span><i class="s-review"></i>Under review</span><span><i class="s-bad"></i>Not counted</span></div>
  <div class="chart-scroll"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${h(desc)}">${axes(scale, rows.map((d) => d.k), (i, n) => bx(i, n) + (W - L - R) / n / 2)}${bars}</svg></div></div>`;
}

/** Dollars earned per day, as bars. `days` is [{ k: "YYYY-MM-DD", micro, visits }], one row per calendar day (empty days are zero). */
export function earningsChart(days, { title = "Earned per day" } = {}) {
  const usd = (micro) => `$${(micro / 1e6).toFixed(micro / 1e6 >= 10 ? 0 : 2)}`;
  if (!days.length || days.every((d) => !d.micro)) return `<div class="empty">Nothing earned in this period yet. Your daily earnings chart appears here once verified visits start earning.</div>`;
  const scale = niceScale(Math.max(...days.map((d) => d.micro)) / 1e6);
  const slot = (W - L - R) / days.length, bw = Math.max(1, Math.min(28, slot * 0.7));
  const bars = days.map((d, i) => {
    const hh = Math.max(d.micro > 0 ? 1 : 0, (d.micro / 1e6 / scale.top) * (H - T - B)), x = (bx(i, days.length) + (slot - bw) / 2).toFixed(1);
    return `<g>${d.micro > 0 ? `<rect class="b-ok" x="${x}" y="${(H - B - hh).toFixed(1)}" width="${bw.toFixed(1)}" height="${hh.toFixed(1)}"/>` : ""}<rect class="hit" x="${bx(i, days.length).toFixed(1)}" y="${T}" width="${slot.toFixed(1)}" height="${H - T - B}"><title>${h(d.k)}: ${h(usd(d.micro))} from ${fmt(d.visits)} visit${d.visits === 1 ? "" : "s"}</title></rect></g>`;
  }).join("");
  const total = days.reduce((a, d) => a + d.micro, 0);
  return `<div class="chart"><h3>${h(title)}</h3><div class="legend"><span><i class="s-ok"></i>Earned (USD)</span></div>
  <div class="chart-scroll"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${h(`${title}. ${days.length} days, $${(total / 1e6).toFixed(2)} in total.`)}">${axes(scale, days.map((d) => d.k), (i, n) => bx(i, n) + (W - L - R) / n / 2, (t) => usd(t * 1e6))}${bars}</svg></div></div>`;
}

const arrow = (d, goodWhenUp) => {
  if (!d) return `<div class="k-delta">No earlier data</div>`;
  if (d.diff === 0) return `<div class="k-delta">No change vs previous period</div>`;
  const up = d.diff > 0, good = up === goodWhenUp;
  const pct = d.pct == null || !Number.isFinite(d.pct) ? "" : ` (${up ? "+" : ""}${d.pct}%)`;
  return `<div class="k-delta ${good ? "k-good" : "k-bad"}">${up ? "▲" : "▼"} ${up ? "+" : ""}${fmt(d.diff)}${pct} vs previous period</div>`;
};

/** Cards: [{ label, value, delta, goodWhenUp, text }]. `text` replaces the formatted number (for percentages). */
export function kpiCards(cards) {
  return `<div class="kpis">${cards.map((c) => `<div class="kpi"><div class="k-label">${h(c.label)}</div><div class="k-value">${h(c.text ?? fmt(c.value))}</div>${c.delta === false ? "" : arrow(c.delta, c.goodWhenUp !== false)}</div>`).join("")}</div>`;
}
