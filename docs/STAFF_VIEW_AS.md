# Staff "view as customer" (support sessions)

Migration `0119`. Entirely additive: four nullable columns on `customer_sessions`, one history table (`staff_view_as_sessions`) and no change to how an ordinary customer signs in or is read.

A staff member opens a customer's real dashboard as that customer, for a short audited time. It is an ordinary customer session row, so every `/app` page and `/api/organizations` route works with no per-route change. Everything that makes it safe is applied on every request by `worker/staff-view-as-gate.js` and `worker/staff-view-as.js`.

## Rollout flag

| `STAFF_VIEW_AS` | Effect |
| --- | --- |
| `off` (default) | Nothing can be started. A support session that exists is ended on its next request (`flag_off`). The gate does no database work. This is the kill switch. |
| `shadow` | Starting is a dry run: everything is checked and audited, nothing is opened. |
| `on` | Support sessions can be started and are enforced and audited as below. |

`STAFF_VIEW_AS_TTL_MINUTES` (default 60, 5 to 240) is the hard lifetime. Both can be changed in the staff console (Security group) or in `wrangler.jsonc`. Recommended order: ship with `off`, grant the permission to one super admin, set `shadow` and try a start, then `on`.

## Permissions (area `platform`)

| Resource | Action | Meaning |
| --- | --- | --- |
| `customer_access` | read | See the screen, search customers, list your own sessions |
| `customer_access` | create | Start a support session |
| `customer_access` | update | List every staff member's sessions and end anyone's |
| `customer_access_sensitive` | create | May start a session in which the blocked actions below are allowed. Give this to very few people |

Super admins pass every check. Everyone else needs an explicit grant on the admin's page ("Platform access" card). Starting a session with sensitive actions needs both the grant and an explicit tick on the screen; asking without the grant is refused, never silently downgraded.

## What a support session does

- **Screen:** Platform domains > Customer sites > "View as customer". Pick a person (or an organization, which opens as its owner), write a reason (5 to 500 characters), open.
- **Banner:** a red banner on every HTML page names the customer, the staff member, the reason and the minutes left, with an "Exit support view" button. Support pages are never cached.
- **Audit:** every request writes one `view_as_request` row with the staff id and the customer id; blocked ones are `view_as_request_blocked` with the rule code. The request id is shared with the customer-side audit row of the same request. Start, refused starts and end are audited too. The session id (the login secret) is never written to history or audit.
- **Re-checked on every request:** the staff account is active, still holds `customer_access` create, the customer is active and the session has not expired. Removing a permission or disabling an account takes effect on the next click.
- **Ends:** Exit button or customer logout (`exit`), ended from the console (`staff_ended`), hard expiry (`expired`), permission removed, staff disabled, customer disabled, flag turned off. The history row keeps the first reason. A session deleted by the customer (for example a password change) shows as `revoked`.
- **Limit:** 5 open sessions per staff member.

## Blocked unless started with sensitive actions allowed

Passwords and email, two-factor and passkeys (changes), exporting or deleting the account, ownership transfer, deactivating or deleting the organization, security policy, IP allowlist, SSO requirement, SSO and SCIM, API keys (any change). Also blocked: adding, removing or changing members and sending invitations, exporting the organization's data, opening the billing portal, and creating or changing webhooks and integrations (anything that could keep access open after the session or move data out). Answers: JSON 403 `support_session_restricted` with `code` and `message` for `/api`, a plain page otherwise.

## Who did it

- A row the customer-side code writes during a support session (a site created, a setting changed) also carries the staff member's id and `initiated_by = support_session`, so it is never indistinguishable from the customer's own action.
- The per-request `view_as_request` rows are staff-side detail and are not shown in the customer's audit list, CSV or dashboard feed. `view_as_start`, `view_as_end` and refused starts are shown, with the reason.
- In the organization session list a support session carries `support: true` (the key is absent on ordinary sessions).
- The staff organization page has links that open the Customer sites screen with that organization already chosen (create, move a site here, view as).

## Decisions

- The organization 2FA policy is skipped for support sessions (the staff member passed their own staff sign-in).
- The organization's IP allowlist is **not** skipped; a customer's network restriction is theirs to lift.
- Starting a session replaces the staff member's own customer cookie in that browser, if they have one; Exit does not restore it.
- Housekeeping: the daily cron stamps expired history rows and deletes their session rows (`staff_view_as_sweep` log line). Expired sessions are already refused on every request.

## Erasure

`staff_view_as_sessions` is registered in `retention-policy.js` for organization and person erasure. The audit rows follow the existing audit retention.

## Telling the customer (STAFF_VIEW_AS_NOTIFY)

When a support session opens, the organization's owners and the person whose account was opened get one email: who (the support team, no staff name), when it started and ends, the reason staff wrote (the same one the customer's banner shows) and what staff cannot do in it. It goes only to verified, unsuppressed addresses, once per address per session. A missing email provider, no recipient or a queue error never stops the session: it is recorded and the session still opens.

`STAFF_VIEW_AS_NOTIFY` is a managed setting (staff console > Platform settings > Security, or wrangler):

| Value | Meaning |
|---|---|
| `on` (default; also for unset or invalid) | The customer is emailed. Staff with **update** access to Customer access, and super admins, may switch the email off for **one session** by ticking "Do not email the customer about this session" and writing why (5 to 300 characters). |
| `always` | The customer is always emailed. Nobody can switch it off, and the option is not offered. |
| `off` | The customer is never emailed. |

Every start is audited with one staff-only row (`view_as_request_notice_queued`, `_silenced`, `_skipped`, `_off` or `_failed`). A silenced session keeps its reason in that row. A refused switch-off (no permission, no reason, or policy `always`) opens nothing.

What the setting does not do: it does not hide the session from the customer. The start and end of every support session, with the staff reason, stay in the customer's activity log and the red banner is unchanged, whatever this setting says. Hiding those rows is a separate decision and is not implemented.
