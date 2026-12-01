// Partner Ads: the "next best action" shown at the top of the partner pages. Pure: plain numbers in, plain text and an
// internal address out, so it is easy to test and never touches the database. Detection rules are never named here.
import { formatMoney } from "./money.js";
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "no hold", "6 hours", "3 days": how long new earnings are held, from the hold_hours setting. */
export function holdText(hours) {
  const n = Math.max(0, Number(hours) || 0);
  if (n === 0) return "no hold";
  if (n < 48) return plural(n, "hour");
  return n % 24 === 0 ? plural(n / 24, "day") : plural(Math.round(n / 24), "day");
}

/** Counts a partner's campaigns by what matters for guidance. */
export function campaignStats(list = []) {
  const s = { total: list.length, active: 0, pending: 0, paused: 0, firstActiveId: "" };
  for (const c of list) {
    if (c.status === "active") { s.active += 1; if (!s.firstActiveId) s.firstActiveId = c.id; }
    else if (c.status === "pending_approval") s.pending += 1;
    else if (c.status === "paused") s.paused += 1;
  }
  return s;
}

/** Open claims and declined claims that can still be appealed (one appeal, within `appealDays` of the first answer). */
export function claimStats(list = [], appealDays = 30, now = Date.now()) {
  let open = 0, appealable = 0;
  for (const c of list) {
    if (c.status === "open") open += 1;
    const decided = Date.parse(`${String(c.decided_at || "").replace(" ", "T")}Z`);
    if (c.status === "declined" && !c.appeal_of && !c.appeal_id && Number.isFinite(decided) && now - decided <= appealDays * 86400000) appealable += 1;
  }
  return { open, appealable };
}

function gate(status) {
  if (status === "approved") return null;
  if (status === "pending") return { tone: "info", title: "Your application is being reviewed", note: "You can look around now. Campaigns and links unlock when staff approve you, and you will get a notice.", href: "/partner-ads/help", cta: "How Partner Ads works" };
  if (status === "rejected") return { tone: "warn", title: "Your application was not approved", note: "The message from staff is on your Overview.", href: "/partner-ads", cta: "See the message" };
  if (status === "suspended") return { tone: "warn", title: "Your account is suspended", note: "Campaigns and links are paused until staff reactivate it. The message from staff is on your Overview.", href: "/partner-ads", cta: "See the message" };
  return { tone: "warn", title: "This account is closed", note: "If you think this is a mistake, see the Help center.", href: "/partner-ads/help", cta: "Get help" };
}

const START = { tone: "go", title: "Start your first campaign", note: "Choose a website and a page to promote. Staff approve it, then you can make tracking links.", href: "/partner-ads/campaigns/new", cta: "Start a campaign" };

/**
 * page: "campaigns" | "campaign" | "overview" | "earnings" | "reports" | "claims" | "links".
 * c: { status, total, active, pending, paused, firstActiveId, clicks, qualified, notCounted, from, to, links, open, appealable }.
 * Returns { tone: "info"|"go"|"ok"|"warn", title, note, href?, cta? }.
 */
export function nextAction(page, c = {}) {
  const blocked = gate(c.status); if (blocked) return blocked;
  const n = (k) => Number(c[k]) || 0;
  const noCampaignYet = n("total") === 0;
  const startOrWait = () => {
    if (noCampaignYet) return START;
    if (n("pending") > 0 && n("active") === 0) return { tone: "info", title: `${plural(n("pending"), "campaign")} waiting for approval`, note: "Staff review every campaign. You will get a notice as soon as it is decided.", href: "/partner-ads/notifications", cta: "See notifications" };
    if (n("paused") > 0 && n("active") === 0) return { tone: "warn", title: "Your campaign is paused", note: "Visits on a paused campaign are not counted. Open it and resume when you are ready.", href: "/partner-ads/campaigns?status=paused", cta: "Show paused campaigns" };
    return { ...START, title: "Start a new campaign", note: "None of your campaigns is active. Start one to get tracking links again." };
  };

  if (page === "campaigns") {
    if (n("active") === 0) return startOrWait();
    if (n("clicks") === 0) return { tone: "go", title: "Share your link to get your first visit", note: "Your campaign is live. Copy a tracking link or banner and put it where your audience will see it.", href: "/partner-ads/links", cta: "Open links & banners" };
    if (n("qualified") > 0) return { tone: "ok", title: `${plural(n("qualified"), "verified visit")} in the last 30 days`, note: "Verified visits are the ones that earn money. See where they came from.", href: "/partner-ads/reports", cta: "See the report" };
    return { tone: "info", title: "Your visits are being checked", note: "Visits appear as verified once they pass our checks. This can take a little while.", href: "/partner-ads/help?topic=faq", cta: "How visits are counted" };
  }

  if (page === "links") {
    if (n("active") === 0) return noCampaignYet ? START : startOrWait();
    if (n("links") === 0) return { tone: "go", title: "Make your first tracking link", note: "Open your active campaign and choose a link type. It will appear here with its QR code.", href: /^[A-Za-z0-9-]{8,64}$/.test(String(c.firstActiveId || "")) ? `/partner-ads/campaigns/${encodeURIComponent(c.firstActiveId)}` : "/partner-ads/campaigns", cta: "Open your campaign" };
    if (n("clicks") === 0) return { tone: "info", title: "No visits yet in this period", note: "Copy a link below and share it. Using a different link for each place you post shows you what works.", href: "/partner-ads/help?topic=campaigns", cta: "Tips for sharing" };
    return { tone: "ok", title: "Your links are getting visits", note: "See which countries and sources bring verified visits.", href: "/partner-ads/reports", cta: "See the report" };
  }

  if (page === "reports") {
    if (n("clicks") === 0) {
      if (n("active") > 0) return { tone: "go", title: "No visits in this period yet", note: "Share your tracking link, or pick a longer period above.", href: "/partner-ads/links", cta: "Open links & banners" };
      return startOrWait();
    }
    if (n("notCounted") > 0 && n("notCounted") * 4 >= n("clicks") && DAY.test(c.from || "") && DAY.test(c.to || "")) return { tone: "warn", title: "A lot of visits were not counted", note: "The table below says why. If you believe they were genuine visitors, tell staff.", href: `/partner-ads/claims?from=${c.from}&to=${c.to}`, cta: "Send a claim" };
    if (n("qualified") > 0) return { tone: "ok", title: `${plural(n("qualified"), "verified visit")} in this period`, note: "Verified visits earn money. See what they earned and when it becomes available.", href: "/partner-ads/earnings", cta: "See earnings" };
    return { tone: "info", title: "Your visits are being checked", note: "Verified visits appear here once they pass our checks.", href: "/partner-ads/help?topic=faq", cta: "How visits are counted" };
  }

  if (page === "campaign") {
    const id = /^[A-Za-z0-9-]{8,64}$/.test(String(c.id || "")) ? encodeURIComponent(c.id) : "";
    const at = (tab) => (id ? `/partner-ads/campaigns/${id}${tab ? `?tab=${tab}` : ""}` : "/partner-ads/campaigns");
    const cs = String(c.cstatus || "");
    if (cs === "pending_approval") return { tone: "info", title: "Waiting for staff approval", note: "Staff review every campaign. You will get a notice as soon as it is decided, and links unlock then.", href: "/partner-ads/notifications", cta: "See notifications" };
    if (cs === "rejected") return { tone: "warn", title: "This campaign was not approved", note: "The message from staff is in Settings. You can start a new campaign with changes.", href: at("settings"), cta: "Read the message" };
    if (cs === "completed") return { tone: "info", title: "This campaign has finished", note: "Its results stay here. Open the report for the full picture.", href: id ? `/partner-ads/reports?campaign=${id}` : "/partner-ads/reports", cta: "See the report" };
    if (cs === "paused") return c.canResume ? { tone: "warn", title: "You paused this campaign", note: "Visits are not counted while it is paused. Resume it in Settings when you are ready.", href: at("settings"), cta: "Open settings" } : { tone: "warn", title: "This campaign is paused", note: "It was paused by staff or by a budget limit, so you cannot resume it yourself. See Settings for the reason.", href: at("settings"), cta: "See the reason" };
    if (cs !== "active") return { tone: "info", title: "Need a hand?", note: "Answers to common questions are in the Help center.", href: "/partner-ads/help", cta: "Open Help center" };
    if (n("links") === 0) return { tone: "go", title: "Make your first tracking link", note: "Choose a link type on the Links tab. Every visit through it counts for this campaign.", href: at("links"), cta: "Make a link" };
    if (n("clicks") === 0) return { tone: "go", title: "Share your link to get your first visit", note: "Copy a link or paste a banner where your audience will see it.", href: at("links"), cta: "Copy your link" };
    if (n("qualified") > 0) return { tone: "ok", title: `${plural(n("qualified"), "verified visit")} on this campaign`, note: "Verified visits earn money. See which countries and sources bring them.", href: id ? `/partner-ads/reports?campaign=${id}` : "/partner-ads/reports", cta: "See the report" };
    return { tone: "info", title: "Your visits are being checked", note: "Visits appear as verified once they pass our checks. This can take a little while.", href: "/partner-ads/help?topic=faq", cta: "How visits are counted" };
  }

  if (page === "overview") {
    const avail = n("available"), pend = n("pending");
    if (avail > 0 && avail >= Math.max(n("minMicro"), 1)) return nextAction("earnings", c);
    if (n("active") === 0) return startOrWait();
    if (n("clicks") === 0) return { tone: "go", title: "Share your link to get your first visit", note: "Your campaign is live. Copy a tracking link or banner and put it where your audience will see it.", href: "/partner-ads/links", cta: "Open links & banners" };
    if (avail > 0 || pend > 0) return nextAction("earnings", c);
    if (n("qualified") > 0) return { tone: "ok", title: "Everything is running", note: "Your visits are being counted. The report shows where they come from.", href: "/partner-ads/reports", cta: "See the report" };
    return { tone: "info", title: "Your visits are being checked", note: "Visits appear as verified once they pass our checks. This can take a little while.", href: "/partner-ads/help?topic=faq", cta: "How visits are counted" };
  }

  if (page === "earnings") {
    const avail = n("available"), pend = n("pending"), min = n("minMicro"), money = (m) => formatMoney(m);
    const scopedId = /^[A-Za-z0-9-]{8,64}$/.test(String(c.id || "")) ? encodeURIComponent(c.id) : "";
    if (avail > 0 && avail >= Math.max(min, 1)) return { tone: "ok", title: `${money(avail)} is available to pay out`, note: "You can ask for a payout now. You will confirm with your code or password.", href: "/partner-ads/payments?tab=request", cta: "Request a payout" };
    if (avail > 0) return { tone: "info", title: `${money(avail)} available, ${money(min)} needed for a payout`, note: "Keep sharing your links. Once your available balance reaches the minimum you can request a payout.", href: "/partner-ads/links", cta: "Open links & banners" };
    if (pend > 0) return { tone: "info", title: `${money(pend)} is being held`, note: `New earnings are held for ${holdText(c.holdHours)} before they become available, in case a visit turns out not to be genuine.`, href: "/partner-ads/help?topic=earnings", cta: "How the hold works" };
    if (c.scoped && n("earned") === 0) return { tone: "info", title: "This campaign earned nothing in these dates", note: "Pick a longer period, or open the report to see how its visits were counted.", href: scopedId ? `/partner-ads/reports?campaign=${scopedId}` : "/partner-ads/reports", cta: "See the report" };
    if (n("active") === 0) return noCampaignYet ? START : startOrWait();
    return { tone: "go", title: "Nothing earned yet", note: "Verified visits earn money. Share a tracking link or banner to get your first one.", href: "/partner-ads/links", cta: "Open links & banners" };
  }

  if (page === "claims") {
    if (n("open") > 0) return { tone: "info", title: `Staff are looking at ${plural(n("open"), "claim")}`, note: "You will get a notice with the answer. You do not need to send it again.", href: "#your-claims", cta: "See your claims" };
    if (n("appealable") > 0) return { tone: "go", title: `You can appeal ${plural(n("appealable"), "answer")}`, note: "Each declined claim can be appealed once. Add anything new that staff should look at.", href: "#your-claims", cta: "Open your claims" };
    if (n("notCounted") > 0) return { tone: "go", title: "Some visits in these dates were not counted", note: "Check the report to see why. If they look genuine, describe what happened below.", href: DAY.test(c.from || "") && DAY.test(c.to || "") ? `/partner-ads/reports?range=custom&from=${c.from}&to=${c.to}` : "/partner-ads/reports", cta: "See the report" };
    return { tone: "ok", title: "Nothing to claim right now", note: "Claims are for genuine visits that were flagged or not counted. Everything in these dates was counted.", href: "/partner-ads/reports", cta: "Open reports" };
  }
  return { tone: "info", title: "Need a hand?", note: "Answers to common questions are in the Help center.", href: "/partner-ads/help", cta: "Open Help center" };
}

/**
 * The next step for the pages that are not about traffic: notifications, terms, payments (request, methods, history),
 * statements, security and account. Pure, like nextAction(). Money amounts only; no detection rules are named.
 * page: "notifications" | "terms" | "payments" | "payout" | "statements" | "security" | "account".
 */
export function sectionAction(page, c = {}) {
  const n = (k) => Number(c[k]) || 0, money = (m) => formatMoney(m);
  if (page === "notifications") {
    if (n("unread") > 0 && c.filter === "unread") return { tone: "info", title: `${plural(n("unread"), "new notice")} to read`, note: "Mark them as seen when you have read them. Seen notices stay on the All and Seen tabs." };
    if (n("unread") > 0) return { tone: "go", title: `${plural(n("unread"), "notice")} you have not seen`, note: "New notices also show on your Overview until you mark them as seen.", href: "/partner-ads/notifications?filter=unread", cta: "Show new notices" };
    return { tone: "ok", title: "You are up to date", note: "New notices appear here and on your Overview. You can also get them by email below.", href: "/partner-ads", cta: "Back to Overview" };
  }
  if (page === "terms") {
    if (n("total") === 0) return { tone: "info", title: "No terms to accept right now", note: "When terms are published you will get a notice here.", href: "/partner-ads/help?topic=earnings", cta: "How earnings work" };
    if (n("pending") > 0) return { tone: "go", title: "Accept the current terms", note: "You need to accept them before you can request a payout.", href: "#accept-terms", cta: "Go to the terms" };
    return { tone: "ok", title: "You have accepted the current terms", note: "Nothing more to do here. Your payout settings are on the Payments page.", href: "/partner-ads/payments", cta: "Open Payments" };
  }
  if (page === "payments") {
    const blockers = Array.isArray(c.blockers) ? c.blockers : [];
    const has = (b) => blockers.includes(b), onTab = (t) => c.tab === t;
    if (c.live || has("payout_already_open")) return { tone: "info", title: "A payout is in progress", note: "You can follow it in your payout history. A request can be cancelled while it is still only requested.", href: onTab("history") ? "" : "/partner-ads/payments?tab=history", cta: "See your payouts" };
    if (has("account_not_approved")) return { tone: "info", title: "Your account must be approved first", note: "Payouts open once staff approve you.", href: "/partner-ads", cta: "See your status" };
    if (has("payouts_not_open")) return { tone: "info", title: "Payouts are not open yet", note: "You will get a notice as soon as they open. You can add payment details in the meantime." };
    if (has("two_factor_required")) return { tone: "warn", title: "Turn on two-factor first", note: "It is needed before you can add payment details or request a payout.", href: "/partner-ads/security", cta: "Turn on two-factor" };
    if (has("terms_not_accepted")) return { tone: "go", title: "Accept the current terms", note: "You need to accept them before your first payout.", href: "/partner-ads/terms", cta: "Read the terms" };
    if (has("no_payment_details")) return { tone: "go", title: "Add your payment details", note: "Tell us where to pay you. They are stored encrypted.", href: onTab("methods") ? "#add-details" : "/partner-ads/payments?tab=methods#add-details", cta: "Add payment details" };
    if (has("payment_details_not_usable")) return { tone: "warn", title: "Choose payment details you can use", note: "The ones you had can no longer be used. Add new ones.", href: onTab("methods") ? "#add-details" : "/partner-ads/payments?tab=methods#add-details", cta: "Choose payment details" };
    if (has("payment_details_waiting")) return { tone: "info", title: "Your new payment details are in their waiting period", note: "This short delay protects you if someone else gets into your account. You will be able to use them soon.", href: onTab("methods") ? "" : "/partner-ads/payments?tab=methods", cta: "See your details" };
    if (has("below_minimum")) return { tone: "info", title: `${money(n("available"))} available, ${money(n("minMicro"))} needed for a payout`, note: "Keep sharing your links. Once your available balance reaches the minimum you can request a payout.", href: "/partner-ads/links", cta: "Open links & banners" };
    if (n("available") > 0) return { tone: "ok", title: `${money(n("available"))} is ready to request`, note: "Nothing is blocking a payout. You confirm the request with your code or password.", href: onTab("request") ? "" : "/partner-ads/payments?tab=request", cta: "Request a payout" };
    return { tone: "info", title: "Nothing to pay out yet", note: "Verified visits earn money, and it becomes available after the hold.", href: "/partner-ads/earnings", cta: "Open Earnings" };
  }
  if (page === "payout") {
    const st = c.status, amount = n("amount");
    if (st === "requested") return { tone: "info", title: "Waiting for review", note: "Our payments team will look at it soon. You can cancel it below while it is only requested." };
    if (st === "approved" || st === "processing") return { tone: "info", title: "Your payout is being paid", note: "The reference appears here as soon as the payment is sent." };
    if (st === "paid") return { tone: "ok", title: amount > 0 ? `${money(amount)} has been paid` : "This payout has been paid", note: "Keep the reference for your records. Your monthly statement shows it too.", href: "/partner-ads/statements", cta: "Open statements" };
    if (st === "rejected" || st === "failed" || st === "cancelled") return { tone: "info", title: "This payout did not go through", note: "The money is back in your available balance. You can request it again when you are ready.", href: "/partner-ads/payments?tab=request", cta: "Request a payout" };
    return { tone: "info", title: "Back to your payouts", note: "Your payout history shows every request and its status.", href: "/partner-ads/payments?tab=history", cta: "See your payouts" };
  }
  if (page === "statements") {
    if (n("paid") > 0) return { tone: "ok", title: `You were paid ${money(n("paid"))} this month`, note: "Open your payout history for the status and reference of each one.", href: "/partner-ads/payments?tab=history", cta: "See payout history" };
    if (n("payouts") > 0) return { tone: "ok", title: `${plural(n("payouts"), "payout")} this month`, note: "Open your payout history for the status and reference of each one.", href: "/partner-ads/payments?tab=history", cta: "See payout history" };
    if (n("earned") > 0) return { tone: "info", title: `You earned ${money(n("earned"))} this month`, note: "No payout was requested in it. The Payments page shows what is available now.", href: "/partner-ads/payments", cta: "Open Payments" };
    return { tone: "info", title: "Nothing earned or paid this month", note: "Try another month with the arrows below, or look at your Earnings.", href: "/partner-ads/earnings", cta: "Open Earnings" };
  }
  if (page === "security") {
    if (c.enabled) return { tone: "ok", title: "Two-factor protection is on", note: "A code is asked for before payment details change or a payout is requested.", href: "/partner-ads/payments?tab=methods", cta: "Open payment methods" };
    if (c.pending) return { tone: "info", title: "Finish turning it on", note: "Scan the QR code, then enter the first 6-digit code from your app to confirm." };
    if (c.required) return { tone: "warn", title: "Two-factor is required before payouts", note: "Turn it on from this page. It takes about a minute." };
    return { tone: "go", title: "Turn on two-factor protection", note: "It is recommended: it protects where your money goes." };
  }
  if (page === "account") {
    const none = n("channels") === 0, tab = c.tab || "profile";
    if (tab === "channels") return none ? { tone: "go", title: "Add your first channel", note: "Staff look at your channels when they review campaigns. Add where you promote below." } : { tone: "ok", title: "Your channels are on file", note: "Update them below if anything changes." };
    if (tab === "security") return { tone: "info", title: "Review your sign-in security", note: "Use a long, unique password, and turn on two-factor to protect payouts.", href: "/partner-ads/security", cta: "Manage two-factor" };
    if (tab === "application") return none ? { tone: "go", title: "Add your channels", note: "Applications with accurate channels are easier to review.", href: "/partner-ads/account?tab=channels", cta: "Add channels" } : { tone: "info", title: "Need to change something?", note: "Email and country are fixed. Contact us to change them, or edit your channels.", href: "/partner-ads/account?tab=channels", cta: "Edit channels" };
    return none ? { tone: "go", title: "Add where you promote", note: "Staff look at your channels when they review campaigns.", href: "/partner-ads/account?tab=channels", cta: "Add channels" } : { tone: "ok", title: "Your profile is in good shape", note: "Check the details below are current. Next, protect your payouts.", href: "/partner-ads/account?tab=security", cta: "Security settings" };
  }
  return { tone: "info", title: "Need a hand?", note: "Answers to common questions are in the Help center.", href: "/partner-ads/help", cta: "Open Help center" };
}
