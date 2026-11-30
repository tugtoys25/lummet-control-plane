// Partner Ads: report date ranges. Pure functions, no database, so the clock can be fixed in tests.
// All days are UTC calendar days. A range is { from, to } as YYYY-MM-DD, both inclusive; the database query uses
// since (from 00:00:00) and until (the start of the day AFTER `to`, exclusive), which matches how visits store clicked_at.
const DAY = 86400000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_RANGE_DAYS = 366;

export const PRESETS = [
  { id: "today", label: "Today" }, { id: "yesterday", label: "Yesterday" }, { id: "7d", label: "Last 7 days" }, { id: "30d", label: "Last 30 days" },
  { id: "90d", label: "Last 90 days" }, { id: "this_month", label: "This month" }, { id: "last_month", label: "Last month" }, { id: "this_year", label: "This year" }
];
export const DEFAULT_PRESET = "30d";

const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const startOf = (ms) => Date.parse(`${day(ms)}T00:00:00Z`);
const parseDay = (s) => {
  if (!DATE.test(String(s || ""))) return null;
  const ms = Date.parse(`${s}T00:00:00Z`);
  return Number.isNaN(ms) || day(ms) !== s ? null : ms; // NaN for month 13; day() mismatch for Feb 30
};
const monthStart = (ms) => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); };
export const sqlStamp = (dayStr) => `${dayStr} 00:00:00`;
const countDays = (fromMs, toMs) => Math.round((toMs - fromMs) / DAY) + 1;

function windowOf(fromMs, toMs) {
  return { from: day(fromMs), to: day(toMs), days: countDays(fromMs, toMs), since: sqlStamp(day(fromMs)), until: sqlStamp(day(toMs + DAY)) };
}

/** The range for a preset, relative to `now`. Returns null for an unknown preset. */
export function presetWindow(id, now = Date.now()) {
  const today = startOf(now);
  switch (id) {
    case "today": return windowOf(today, today);
    case "yesterday": return windowOf(today - DAY, today - DAY);
    case "7d": return windowOf(today - 6 * DAY, today);
    case "30d": return windowOf(today - 29 * DAY, today);
    case "90d": return windowOf(today - 89 * DAY, today);
    case "this_month": return windowOf(monthStart(today), today);
    case "last_month": { const start = monthStart(monthStart(today) - DAY); return windowOf(start, monthStart(today) - DAY); }
    case "this_year": return windowOf(Date.UTC(new Date(today).getUTCFullYear(), 0, 1), today);
    default: return null;
  }
}

/**
 * Reads the range from the address. Accepts ?range=<preset>, ?range=custom&from=&to=, and the older ?days=1|7|30|90.
 * Anything invalid falls back to the default preset with `error` set, so a bad address never breaks the page.
 * `prev` is the window of the same length directly before, used for the comparison.
 */
export function resolveRange(params, now = Date.now()) {
  const get = (k) => (params && typeof params.get === "function" ? params.get(k) : params?.[k]) || "";
  const legacy = { 1: "today", 7: "7d", 30: "30d", 90: "90d" }[Number(get("days"))];
  const wanted = get("range") || legacy || DEFAULT_PRESET;
  let id = wanted, win = null, error = null;
  if (wanted === "custom") {
    const f = parseDay(get("from")), t = parseDay(get("to")), today = startOf(now);
    if (f == null || t == null) error = "Enter both dates.";
    else if (t < f) error = "The end date cannot be before the start date.";
    else if (f > today) error = "The start date is in the future.";
    else if (countDays(f, Math.min(t, today)) > MAX_RANGE_DAYS) error = `Choose at most ${MAX_RANGE_DAYS} days.`;
    else win = windowOf(f, Math.min(t, today));
  } else win = presetWindow(wanted, now);
  if (!win) { id = DEFAULT_PRESET; win = presetWindow(DEFAULT_PRESET, now); if (!error && wanted !== DEFAULT_PRESET) error = "That period is not available."; }
  const fromMs = Date.parse(`${win.from}T00:00:00Z`);
  const prev = windowOf(fromMs - win.days * DAY, fromMs - DAY);
  const preset = PRESETS.find((p) => p.id === id);
  return { id, label: preset ? preset.label : `${win.from} to ${win.to}`, ...win, prev, error };
}

/** One row per calendar day from `from` to `to`, oldest first; days with no visits are zero rows. */
export function fillDays(rows, from, to) {
  const have = new Map(rows.map((r) => [r.k, r]));
  const out = [];
  for (let ms = Date.parse(`${from}T00:00:00Z`); ms <= Date.parse(`${to}T00:00:00Z`); ms += DAY) {
    const k = day(ms), r = have.get(k);
    out.push({ k, clicks: r?.clicks || 0, landed: r?.landed || 0, qualified: r?.qualified || 0, in_review: r?.in_review || 0, rejected: r?.rejected || 0, abandoned: r?.abandoned || 0 });
  }
  return out;
}

export const sumRows = (rows) => rows.reduce((a, r) => ({ clicks: a.clicks + r.clicks, landed: a.landed + (r.landed || 0), qualified: a.qualified + r.qualified, in_review: a.in_review + r.in_review, rejected: a.rejected + r.rejected, abandoned: a.abandoned + r.abandoned }), { clicks: 0, landed: 0, qualified: 0, in_review: 0, rejected: 0, abandoned: 0 });

/** Change against the previous period. null when there is nothing to compare with. */
export function delta(now, before) {
  if (!before) return null;
  return { pct: Math.round(((now - before) / before) * 1000) / 10, diff: now - before };
}
