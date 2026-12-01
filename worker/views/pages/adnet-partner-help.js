// Partner Ads: Help center. Static guidance written in code (no partner data), split into topics behind a tab bar.
import { wrap, guide } from "./adnet-partner-campaigns.js";
import { OVERVIEW_CSS } from "./adnet-partner-overview.js";
import { KIT_CSS, card, h } from "./adnet-ui-kit.js";

export const HELP_TOPICS = [
  ["start", "Getting started"],
  ["campaigns", "Campaigns & links"],
  ["earnings", "Earnings & payouts"],
  ["quality", "Quality & claims"],
  ["faq", "Glossary & FAQ"]
];
export const helpTopic = (t) => (HELP_TOPICS.some(([id]) => id === t) ? t : "start");

const steps = (items) => `<ol class="muted" style="margin:8px 0 0;padding-left:20px;display:grid;gap:6px">${items.map((i) => `<li>${i}</li>`).join("")}</ol>`;
const dl = (rows) => `<dl style="margin:8px 0 0;display:grid;gap:10px">${rows.map(([k, v]) => `<div><dt><strong>${k}</strong></dt><dd class="muted" style="margin:2px 0 0">${v}</dd></div>`).join("")}</dl>`;

// Live answers. `facts` and `payout` come from partner-help-facts.js (code-made text, still escaped); both are optional, and without
// them every topic shows the general wording it always had.
const yes = (v) => (v ? "Yes" : "No");
const liveNumbers = (f) => (f ? card(`<h2>Your numbers right now</h2>${dl([
  ["Hold time", `New earnings are held for <strong>${h(f.hold)}</strong> before they become available.`],
  ["Minimum payout", f.minimum ? `<strong>${h(f.minimum)}</strong> available, or more if your payment method asks for more.` : "Any available amount, unless your payment method asks for a minimum."],
  ["New payment details", f.detailsWait === "no waiting period" ? "Can be used straight away." : `Can be used after <strong>${h(f.detailsWait)}</strong>.`],
  ["Payouts open", f.payoutsOpen ? "Yes, you can request a payout." : "Not yet. You can prepare everything now."],
  ["Two-factor needed", yes(f.twoFactor)], ["Terms must be accepted", yes(f.terms)]])}`) : "");
const payoutList = (p) => {
  if (!p) return `<p class="muted">Your <a href="/partner-ads/payments">Payments summary</a> lists exactly what is left before you can request a payout.</p>`;
  if (!p.blockers.length) return `<p class="muted">Nothing is in your way. <a class="btn" href="/partner-ads/payments?tab=request">Request a payout</a></p>`;
  return `<ul class="muted" style="margin:8px 0 0;padding-left:20px;display:grid;gap:6px">${p.blockers.map((b) => `<li>${h(b.text)}${b.href ? ` <a href="${h(b.href)}">${h(b.cta)}</a>` : ""}</li>`).join("")}</ul>`;
};
const beforePayout = (p) => card(`<h2>Before your next payout</h2>${payoutList(p)}`);

const BODY = {
  start: () => `${card(`<h2>Your first week</h2>${steps([
    "Wait for your application to be approved. You will see a notice on your <a href=\"/partner-ads\">Overview</a> when it is.",
    "Read and accept the <a href=\"/partner-ads/terms\">partner terms</a>.",
    "<a href=\"/partner-ads/campaigns/new\">Start a campaign</a>: pick a website and a page you will promote.",
    "When staff approve it, make a tracking link or banner on <a href=\"/partner-ads/links\">Links &amp; banners</a> and share it.",
    "Turn on two-factor in <a href=\"/partner-ads/security\">Security</a> and add <a href=\"/partner-ads/payments?tab=methods\">payment details</a> so you are ready to be paid."])}`)}
    ${card(`<h2>Where things are</h2>${dl([["Overview", "Your status, checklist, balances and new notifications."], ["Promote", "Campaigns, and the links and banners that carry your traffic."], ["Performance", "Reports with date ranges and breakdowns, and claims for visits that were not counted."], ["Money", "Earnings, and Payments with methods, payout requests, history, statements and security."], ["Settings", "Your account, the terms, and this Help center."]])}`)}`,
  campaigns: () => `${card(`<h2>Campaigns</h2><p class="muted">A campaign says which website and page you promote and how. Staff review it before it starts. You can pause or follow it from its page. Results on the campaign list cover the last 30 days.</p>`)}
    ${card(`<h2>Links and banners</h2>${dl([["Tracking link", "A short address that counts every visit you send. Copy it, or download its QR code for print."], ["Banner", "A ready-made image with embed code. It uses the campaign's short link, so visits are counted for you."], ["Link types", "Different link types are listed when you make a link. Pick the one that fits where you will share it."], ["Best practice", "Use a different link for each place you share (for example a post, an email and a banner) so the report shows what works."]])}<p><a class="btn" href="/partner-ads/links">Open links &amp; banners</a></p>`)}`,
  earnings: (f, p) => `${liveNumbers(f)}${f ? beforePayout(p) : ""}${card(`<h2>From visit to payment</h2>${steps([
    "A visit comes through your link and passes our quality checks. It is <strong>verified</strong>.",
    "Verified visits earn money under your terms. New earnings are <strong>held</strong> for a short period.",
    "After the hold, earnings become <strong>available</strong>.",
    "When your available balance reaches the minimum, <a href=\"/partner-ads/payments?tab=request\">request a payout</a> and confirm with your code or password.",
    "Our payments team pays you. The reference appears in your <a href=\"/partner-ads/payments?tab=history\">payout history</a> and monthly <a href=\"/partner-ads/statements\">statements</a>."])}`)}
    ${card(`<h2>Good to know</h2>${dl([["Minimum payout", "Shown on the Payments summary. It can differ by payment method."], ["New payment details", "Can be used after a short waiting period, which protects you if someone else gets into your account."], ["Cancelling", "A payout you requested can be cancelled while it is still waiting for staff. The money returns to your available balance."]])}`)}`,
  quality: (f) => `${card(`<h2>What counts as a good visit</h2><p class="muted">We count real people who arrive through your links. Automatic checks flag traffic that looks automated. Repeat visits and other policy cases are not counted. Detection rules are not shared, so please do not try to work around them: it puts your account at risk.</p>`)}
    ${card(`<h2>If real visits were not counted</h2>${steps(["Open <a href=\"/partner-ads/reports\">Reports</a> and look at the dates in question.", "Go to <a href=\"/partner-ads/claims\">Traffic claims</a>, choose the dates and tell staff what you know about the traffic.", "Staff look at it and answer in the claim and in your notifications. Visits flagged by the automatic checks are counted again when staff agree."])}${f ? `<p class="muted">A declined claim can be appealed once, within <strong>${h(f.appealDays)} days</strong> of the answer.</p>` : ""}`)}`,
  faq: (f, p) => `${card(`<h2>Glossary</h2>${dl([["Click", "Any visit through one of your links."], ["Verified", "A visit that passed the quality checks and earns money."], ["Held", "Earnings waiting out a short period before they can be paid."], ["Available", "Earnings you can ask to be paid out."], ["Paid", "Earnings that are already in a completed payout."]])}`)}
    ${card(`<h2>Questions</h2>${dl([["Why is my balance still held?", f ? `New earnings are held for ${h(f.hold)} before they become available, in case a visit turns out not to be genuine. The Earnings page shows each visit's status.` : "New earnings are held for a short period before they become available. The Earnings page shows each visit's status."], ["Why can I not request a payout?", p ? (p.blockers.length ? `Right now: ${p.blockers.map((b) => h(b.text.replace(/\.$/, ""))).join("; ")}. The Payments summary shows the same list.` : "Nothing is in your way right now. Open the Payments page and request one.") : "The Payments summary lists exactly what is left: terms, two-factor, payment details, waiting period or the minimum."], ["Can I change my payment details?", "Yes. Add new ones on the Payment methods tab and remove old ones. A code from your authenticator app may be asked for."], ...(f ? [["How long before new payment details can be used?", f.detailsWait === "no waiting period" ? "There is no waiting period at the moment." : `${h(f.detailsWait)}. This protects you if someone else gets into your account.`], ["How long do I have to appeal a claim?", `${h(f.appealDays)} days from the answer, and each declined claim can be appealed once.`]] : []), ["Where are my old notices?", "On the Notifications page. Overview only shows the ones you have not marked as seen."]])}`)}`
};

export function renderHelp({ topic, facts = null, payout = null }) {
  const t = helpTopic(topic);
  const tabs = `${OVERVIEW_CSS}<nav class="tabs" aria-label="Help topics">${HELP_TOPICS.map(([id, label]) => `<a href="/partner-ads/help${id === "start" ? "" : `?topic=${id}`}"${id === t ? ' aria-current="page"' : ""}>${label.replace("&", "&amp;")}</a>`).join("")}</nav>`;
  return wrap("Help", `${KIT_CSS}<h1>Help center</h1><p class="muted">Short guides for earning with Partner Ads. Can not find an answer? Staff reply to claims and write to you in your <a href="/partner-ads/notifications">notifications</a>.</p>${tabs}${BODY[t](facts, payout)}${guide("Still stuck?", "Check your <strong>Overview</strong> checklist for the next step, or the <strong>Payments</strong> summary for what is blocking a payout.", [["/partner-ads", "Go to Overview", 1], ["/partner-ads/claims", "Open a claim", 1]])}`);
}
