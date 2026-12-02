# Partner Ads: notification events

Partners get an in-app notice for each event below, and an email too when `notify_email_enabled` is on and they have not opted out. Staff alerts go to Slack, a webhook and email, whichever are set up, and do not depend on that switch.

The list is `NOTIFICATION_EVENTS` in `worker/adnet/notify.js`; a test keeps this page and the code in step.

| Event | Who | Channel | When |
|---|---|---|---|
| `partner.application_received` | partner | in-app + email | A partner sends an application. |
| `partner.approved` | partner | in-app + email | Staff approve the application. |
| `partner.rejected` | partner | in-app + email | Staff reject the application. |
| `partner.suspended` | partner | in-app + email | Staff suspend the account. |
| `partner.disabled` | partner | in-app + email | Staff close the account. |
| `partner.profile_updated` | partner | in-app + email | The partner changes their details. |
| `partner.password_changed` | partner | in-app + email | The partner changes their password. |
| `campaign.decision` | partner | in-app + email | Staff approve, reject, pause, resume or complete a campaign. |
| `agreement.published` | partner | in-app + email | New standard partner terms are published and the partner has not accepted them. |
| `earnings.digest` | partner | in-app + email | Daily, when visits earned money the day before. |
| `traffic.not_counted` | partner | in-app + email | Daily, when visits were not counted the day before. |
| `claim.answered` | partner | in-app + email | Staff answer a claim or an appeal. |
| `referral.partner_approved` | partner | in-app + email | A partner who joined through your referral link is approved (referral_notify on). |
| `referral.commission` | partner | in-app + email | Daily, when referral commission was added to your balance the day before (referral_notify on). |
| `site.decision` | partner | in-app + email | Staff approve or pause a site the partner added in My sites. |
| `site.proof_passed` | partner | in-app + email | A site the partner added in My sites passes an ownership check. |
| `site.proof_reminder` | partner | in-app + email | Weekly, while a site the partner added in My sites still has no passing ownership proof (site_proof_reminders on; starts after three days, stops after two months). |
| `site.landings_weekly` | partner | in-app + email | Every Monday, when the site a partner added in My sites had snippet landings or promoter clicks in the last 7 days (site_landings_weekly on). |
| `site.proof_lost` | partner | in-app + email | A site the partner added in My sites failed its daily ownership re-check three times in a row. |
| `payout.threshold` | partner | in-app + email | The available balance reaches the payout minimum. |
| `payout.decision` | partner | in-app + email | A payout is approved, paid or declined. |
| `staff.integration_health` | staff | Slack, webhook, email | A site integration is erroring or disconnected (once per site, state and day). |
| `staff.suspicious_traffic` | staff | Slack, webhook, email | Visits from the last 24 hours wait in the review queue (daily). |
| `staff.applications_waiting` | staff | Slack, webhook, email | Partner applications wait for a decision (daily). |
| `staff.referrals_waiting` | staff | Slack, webhook, email | Referral sign-ups wait for review or commissions wait to be settled (daily). |
| `staff.claims_waiting` | staff | Slack, webhook, email | Claims wait for an answer (daily). |
| `feed.partner_application` | staff | Alerts page + email | A partner application arrives. |
| `feed.site_waiting` | staff | Alerts page + email | A site waits for approval. |
| `feed.campaign_waiting` | staff | Alerts page + email | A campaign waits for approval. |
| `feed.payout_requested` | staff | Alerts page + email | A partner requests a payout. |
| `feed.claim_opened` | staff | Alerts page + email | A partner opens a claim or appeal. |
| `feed.visits_in_review` | staff | Alerts page + email | Visits wait in the review queue (once a day). |
| `feed.proof_passed` | staff | Alerts page + email | A site ownership proof passes (DNS record, file, meta tag or live snippet). |
| `feed.proof_failed` | staff | Alerts page + email | Staff run a proof check and it fails. |
| `feed.proof_overridden` | staff | Alerts page + email | A site is approved without a passing proof (with the reason). |
| `feed.site_auto_approved` | staff | Alerts page + email | A site is approved automatically because its owner proved control (site_auto_approve on). |
| `feed.proof_lost` | staff | Alerts page + email | A site we do not host failed its daily ownership re-check three times in a row. |
| `feed.integration_unhealthy` | staff | Alerts page + email | A site integration is erroring or disconnected (once per site, state and day). |
| `feed.referral_held` | staff | Alerts page + email | A referral sign-up is held for review (same network as the referrer). |
| `feed.referral_clawback` | staff | Alerts page + email | A referral commission must be settled because its earning was reversed after payout. |
| `feed.referral_budget_used` | staff | Alerts page + email | The monthly referral budget is used up. |

The original list of ten events was not in the repository. If it differs from this one, send it and the missing events can be added here.
