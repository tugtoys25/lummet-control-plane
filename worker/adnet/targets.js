// One drop-down can answer two fields ("campaign:<id>"). Splits it into the names the routes already check, so the JSON API is unchanged.
const PAIRS = { scope_target: ["scope", "scope_id"], applies: ["kind", "value"], place: ["kind", "value"] };
export function expandTargets(body) {
  const out = { ...(body || {}) };
  for (const [field, [first, second]] of Object.entries(PAIRS)) {
    if (typeof out[field] !== "string" || !out[field]) continue;
    const i = out[field].indexOf(":");
    if (i < 0) continue;
    out[first] = out[field].slice(0, i);
    out[second] = out[field].slice(i + 1);
  }
  return out;
}
