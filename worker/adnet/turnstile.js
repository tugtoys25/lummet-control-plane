// Turnstile for the partner sign-up and sign-in forms. Staff switch each one under Partner Ads > Overview (default on).
// Same rules as the staff sign-in: missing keys never lock anyone out (the check stays off), and once the check is on a
// missing or failed answer is refused.
import { staffTurnstileSiteKey, verifyStaffTurnstile } from "../staff-turnstile.js";

/** @param form "register" or "login" */
export function partnerTurnstile(env, settings, form) {
  const config = {
    STAFF_TURNSTILE_REQUIRED: settings[`turnstile_${form}`] === "off" ? "off" : "on",
    TURNSTILE_SITE_KEY: env.TURNSTILE_SITE_KEY,
    TURNSTILE_SECRET_KEY: env.TURNSTILE_SECRET_KEY
  };
  return {
    siteKey: staffTurnstileSiteKey(config),
    verify: (request, data) => verifyStaffTurnstile(request, config, data?.get("cf-turnstile-response"))
  };
}
