import { spreadsheet } from "./xlsx.js";
// Partner-facing payout routes (called by partner-routes.js once a partner is signed in). A partner sees only their own money.
//   GET  /partner-ads/payments[?method=]              balances, eligibility, payment details, payouts
//   POST /partner-ads/payments/profiles               add payment details (two-factor code or password)
//   POST /partner-ads/payments/profiles/:id/retire    remove payment details (same confirmation)
//   POST /partner-ads/payments/request                request a payout
//   GET  /partner-ads/payments/:id  ·  POST /partner-ads/payments/:id/cancel
//   GET  /partner-ads/security  ·  POST /partner-ads/security/2fa/start | confirm | disable
//   GET  /partner-ads/statements[?month=YYYY-MM]  ·  GET /partner-ads/statements.csv?month=
import * as repo from "../repositories/adnet-payouts.js";
import * as svc from "./payout-service.js";
import { currentMonth, readFields } from "./payouts.js";
import { renderPayments, renderPayout, renderSecurity, renderStatement, PAYOUT_ERRORS } from "../views/pages/adnet-partner-payouts.js";

const NO_STORE = { "cache-control": "no-store" };
const page = (html, status = 200) => new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", ...NO_STORE } });
const go = (to, message, type = "success") => new Response(null, { status: 302, headers: { Location: message ? `${to}${to.includes("?") ? "&" : "?"}flash=${encodeURIComponent(message)}&flash_type=${type}` : to, ...NO_STORE } });
const flashOf = (url) => { const m = url.searchParams.get("flash"); return m ? { message: m.slice(0, 200), type: url.searchParams.get("flash_type") === "error" ? "error" : "success" } : null; };
const ID = /^[A-Za-z0-9-]{8,64}$/;
const sentence = (code) => PAYOUT_ERRORS[code] || "That did not work.";
const shiftMonth = (m, d) => { const [y, mo] = m.split("-").map(Number); const t = new Date(Date.UTC(y, mo - 1 + d, 1)); return t.toISOString().slice(0, 7); };

export async function handlePartnerPayoutRoute({ env, db, request, url, method, path, partner, requestId }) {
  const form = async () => { try { return Object.fromEntries([...(await request.formData()).entries()].map(([k, v]) => [k, typeof v === "string" ? v : ""])); } catch (_) { return {}; } };
  const flashMessage = flashOf(url);

  if (path === "/partner-ads/payments" && method === "GET") {
    const o = await svc.payoutOverview(db, partner);
    const chosen = url.searchParams.get("method"); const m = chosen && ID.test(chosen) ? o.methods.find((x) => x.id === chosen) : null;
    return page(renderPayments(o, { method: m, flashMessage, tab: url.searchParams.get("tab") }));
  }
  if (path === "/partner-ads/payments/profiles" && method === "POST") {
    const body = await form();
    const r = await svc.addProfile(env, db, partner, body, { requestId });
    if (r.ok) return go("/partner-ads/payments?tab=methods", "Payment details saved. They can be used after the waiting period shown below.");
    if (r.errors) { const o = await svc.payoutOverview(db, partner); const m = o.methods.find((x) => x.id === body.method_id) || null; return page(renderPayments(o, { method: m, errors: r.errors, values: { ...body, code: "", password: "" }, flashMessage: { message: sentence(r.error), type: "error" } }), 422); }
    return go(`/partner-ads/payments${body.method_id && ID.test(body.method_id) ? `?method=${body.method_id}` : "?tab=methods"}`, sentence(r.error), "error");
  }
  let m = /^\/partner-ads\/payments\/profiles\/([A-Za-z0-9-]{8,64})\/retire$/.exec(path);
  if (m && method === "POST") { const r = await svc.retireProfile(env, db, partner, m[1], await form(), { requestId }); return go("/partner-ads/payments?tab=methods", r.ok ? "Payment details removed" : sentence(r.error), r.ok ? "success" : "error"); }
  if (path === "/partner-ads/payments/request" && method === "POST") {
    const r = await svc.requestPayout(env, db, partner, await form(), { requestId });
    return r.ok ? go(`/partner-ads/payments/${r.id}`, "Payout requested") : go("/partner-ads/payments?tab=request", sentence(r.error), "error");
  }
  m = /^\/partner-ads\/payments\/([A-Za-z0-9-]{8,64})(?:\/(cancel))?$/.exec(path);
  if (m) {
    if (!m[2] && method === "GET") { const p = await repo.getPartnerPayout(db, m[1], partner.id); return p ? page(renderPayout(p, { flashMessage })) : page("Not found", 404); }
    if (m[2] === "cancel" && method === "POST") { const r = await svc.cancelPayout(db, partner, m[1], { requestId }); return go(`/partner-ads/payments/${m[1]}`, r.ok ? "Payout cancelled" : sentence(r.error), r.ok ? "success" : "error"); }
  }

  if (path === "/partner-ads/security" && method === "GET") { const mfa = await repo.getMfa(db, partner.id); const required = (await svc.payoutOverview(db, partner)).settings.payout_require_mfa === "on"; return page(renderSecurity({ enabled: !!mfa && !mfa.pending, pending: !!mfa && !!mfa.pending, flashMessage, required })); }
  if (path === "/partner-ads/security/2fa/start" && method === "POST") {
    const r = await svc.startMfa(env, db, partner, { requestId });
    return r.ok ? page(renderSecurity({ enabled: false, pending: true, setup: r })) : go("/partner-ads/security", sentence(r.error), "error");
  }
  if (path === "/partner-ads/security/2fa/confirm" && method === "POST") { const r = await svc.confirmMfa(env, db, partner, (await form()).code, { requestId }); return go("/partner-ads/security", r.ok ? "Two-factor protection is on" : sentence(r.error), r.ok ? "success" : "error"); }
  if (path === "/partner-ads/security/2fa/disable" && method === "POST") { const r = await svc.disableMfa(env, db, partner, await form(), { requestId }); return go("/partner-ads/security", r.ok ? "Two-factor protection is off" : sentence(r.error), r.ok ? "success" : "error"); }

  if ((path === "/partner-ads/statements" || path === "/partner-ads/statements.csv") && method === "GET") {
    const month = url.searchParams.get("month") || currentMonth();
    const st = await svc.partnerStatement(db, partner.id, month);
    if (!st) return go("/partner-ads/statements", "Choose a month like 2026-11.", "error");
    if (path.endsWith(".csv")) return spreadsheet(url, new Response(svc.statementCsv(partner, st), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="statement-${month}.csv"`, ...NO_STORE } }));
    return page(renderStatement(st, { month, prev: shiftMonth(month, -1), next: shiftMonth(month, 1), flashMessage }));
  }
  return null;
}
