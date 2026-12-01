// Partner Ads: the "next best action" shown at the top of the partner pages. Pure: plain numbers in, plain text and an
// internal address out, so it is easy to test and never touches the database. Detection rules are never named here.
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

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
 * page: "campaigns" | "campaign" | "reports" | "claims" | "links".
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

  if (page === "claims") {
    if (n("open") > 0) return { tone: "info", title: `Staff are looking at ${plural(n("open"), "claim")}`, note: "You will get a notice with the answer. You do not need to send it again.", href: "#your-claims", cta: "See your claims" };
    if (n("appealable") > 0) return { tone: "go", title: `You can appeal ${plural(n("appealable"), "answer")}`, note: "Each declined claim can be appealed once. Add anything new that staff should look at.", href: "#your-claims", cta: "Open your claims" };
    if (n("notCounted") > 0) return { tone: "go", title: "Some visits in these dates were not counted", note: "Check the report to see why. If they look genuine, describe what happened below.", href: DAY.test(c.from || "") && DAY.test(c.to || "") ? `/partner-ads/reports?range=custom&from=${c.from}&to=${c.to}` : "/partner-ads/reports", cta: "See the report" };
    return { tone: "ok", title: "Nothing to claim right now", note: "Claims are for genuine visits that were flagged or not counted. Everything in these dates was counted.", href: "/partner-ads/reports", cta: "Open reports" };
  }
  return { tone: "info", title: "Need a hand?", note: "Answers to common questions are in the Help center.", href: "/partner-ads/help", cta: "Open Help center" };
}
