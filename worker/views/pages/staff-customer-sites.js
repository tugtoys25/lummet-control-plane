// Staff console: Customer sites (migration 0117 API). Create a site for any customer with the same choices the customer gets, and move a
// site to another customer's organization. Server-rendered shell plus one script; everything that comes from data is escaped with h() on
// the server or inserted with textContent in the browser, and no request is made until a person presses a button.
import { renderShell, escapeHtml as h } from "../layout.js";
import { nonceToken, onClick, onInput, onChange, onSubmit } from "../../csp.js";
import { hasPermission } from "../../rbac.js";

const API = "/api/platform/customer-sites";

// Plain-language text for every code the API can return. Unknown codes fall back to a generic line that still shows the code.
const TEXT = {
  errors: {
    forbidden: "You do not have permission for that.",
    reason_required: "Write a reason of at least 5 characters. It is saved with the audit record.",
    target_required: "Choose the customer first.",
    user_not_found: "That person no longer exists.",
    user_disabled: "That person's account is disabled.",
    organization_not_found: "That organization no longer exists.",
    user_not_in_organization: "That person is not a member of that organization.",
    user_has_no_organization: "That person does not own an organization yet.",
    organization_required: "That person owns several organizations. Pick the one to use.",
    organization_not_active: "That organization is not active.",
    site_limit_reached: "The organization has reached its plan's site limit. Tick the override to go beyond it.",
    name_required: "Enter a site name.",
    product_required: "Choose a product.",
    invalid_product: "That product is not available.",
    invalid_platform_domain: "That domain is not available to this organization.",
    invalid_subdomain: "That address cannot be used.",
    site_required: "Choose the site first.",
    site_not_found: "That site no longer exists.",
    confirm_name_mismatch: "The typed name does not match the site's name.",
    assignment_blocked: "Something blocks this move. See the list above.",
    site_changed: "The site changed while you were working. Run the preview again.",
    query_too_short: "Type at least 2 letters.",
    account_required: "Choose the Cloudflare account first.",
    billing_access_restricted: "The organization's billing currently blocks creating sites. Tick the billing override to continue.",
    hostname_taken: "That address is already taken. Pick another.",
    subdomain_taken: "That address is already taken. Pick another or use a suggestion.",
    subdomain_reserved: "That address is reserved. Pick another.",
    hosting_account_required: "Choose one of the customer's connected Cloudflare accounts.",
    hosting_account_not_verified: "That Cloudflare account has not passed its permission check yet. The customer must check it from their Cloudflare hosting page.",
    workers_subdomain_missing: "That Cloudflare account has no workers.dev subdomain yet. The customer must claim one first.",
    hosting_zone_required: "Choose the domain the site should use.",
    zone_not_in_account: "That domain is not in the chosen Cloudflare account.",
    zone_not_active: "That domain is not active in Cloudflare yet.",
    zone_permission_missing: "The customer's API token may not attach Workers to that domain.",
    zones_permission_missing: "The customer's API token may not list domains in that Cloudflare account.",
    cloudflare_error: "Cloudflare did not answer as expected. Try again in a moment.",
    account_not_found: "That Cloudflare account no longer exists.",
    custom_hosting_not_available: "Own-Cloudflare hosting is not enabled for this organization.",
    not_available: "Support sessions are switched off on this platform (STAFF_VIEW_AS). An owner must set it to shadow or on.",
    sensitive_not_permitted: "You do not have the separate permission for sensitive actions. Untick that box.",
    too_many_open_sessions: "You already have the maximum number of open support sessions. End one below first.",
    organization_has_no_owner: "That organization has no owner to open it as. Pick one of its members instead.",
    session_not_found: "That support session no longer exists.",
    invalid_id: "That session id is not valid.",
    support_session_ended: "That support session has already ended.",
    site_not_provisionable: "That site is not waiting to be set up. Open Sites and status to see where it is.",
    site_not_failed: "That site has not failed, so there is nothing to retry.",
    site_not_deployable: "That site cannot be deployed in its current state.",
    site_not_registered: "That site has no tenant yet. Set it up first.",
    site_suspended: "That site is suspended, so it cannot be set up or deployed.",
    no_release_published: "No release is published for this site's product yet. Publish one first.",
    no_provisioning_job_found: "There is no setup job to retry for this site. Ask engineering to look at it.",
    script_content_required: "The published release has no code in it. Publish a complete release first.",
    version_required: "The published release has no version. Publish a complete release first.",
    site_not_active: "That site is not live, so it cannot be redeployed this way.",
    release_not_found: "No release is published for this site's product yet. Publish one first.",
    notice_required: "Customers are always emailed about support sessions, so the email cannot be switched off. An owner can change this in Platform settings.",
    silence_not_permitted: "Switching the customer email off needs update access to Customer access.",
    silence_reason_required: "Write why the customer is not being emailed (at least 5 characters).",
    site_not_probeable: "Only sites that are live or set up can be checked.",
    no_address: "This site has no public address yet.",
    address_not_probeable: "This site's address cannot be checked from here.",
    not_found: "Not found."
  },
  status: {
    pending: "Waiting to be set up", provisioning: "Being set up", configuring: "Being configured", deploying: "Deploying", provisioned: "Set up, not live yet",
    active: "Live", failed: "Failed", suspended: "Suspended", deleting: "Being deleted"
  },
  next: {
    provision: "Next: press Set up now to build the site's resources and put it live.",
    retry: "Next: it failed. Check the failed step below, fix the cause if it is listed, then press Retry.",
    contact_engineering: "It failed and no setup job exists to retry. Ask engineering to look at it.",
    deploy: "Next: the resources exist. Press Deploy release to put the published release live.",
    wait: "Working on it. This page refreshes by itself.",
    live: "The site is live.",
    suspended: "The site is suspended. Lift the suspension from the site's own page first.",
    none: ""
  },
  notice: {
    queued: "The customer was emailed that this session opened.",
    queued_unconfigured: "The customer email is queued, but email sending is not configured yet, so it cannot be delivered until it is.",
    silenced: "The customer was not emailed, as you chose. Your reason is recorded.",
    off: "The customer is not emailed about support sessions (a Platform setting).",
    no_recipient: "Nobody could be emailed: no owner or user has a verified address.",
    failed: "The email could not be queued. The session is open and this is recorded.",
    dry_run: ""
  },
  health: {
    healthy: "Answering normally", held: "Answering, but the platform is holding it (maintenance gate)", degraded: "Reachable, but its health page returned an error", down: "Not answering"
  },
  attn: {
    failed: "Failed", stuck: "Taking too long", not_live: "Set up, not live", waiting: "Never set up",
    failed_detail: "Failed", stuck_detail: "Has been {status} for {age}.", not_live_detail: "Set up {age} ago but never put live.", waiting_detail: "Created {age} ago and nobody has pressed Set up.",
    none: "Nothing needs attention. Every site is live or still within its normal time."
  },
  lifeBlockers: {
    billing_restricted: "The organization's billing blocks changes. Tick the billing override to go ahead for this site.",
    site_limit: "The organization is past its plan's site limit. Tick the site limit override to go ahead for this site.",
    suspended: "The site is suspended."
  },
  steps: {
    validate_entitlement: "Check the plan allows the site", generate_identifiers: "Choose resource names", create_database: "Create the database", create_kv_namespace: "Create the key-value store",
    create_r2_bucket: "Create the media storage", register_tenant: "Register the site", validate_site_state: "Check the site can be deployed", run_migrations: "Update the database",
    deploy_worker_script: "Upload the site's code", health_check: "Check the site answers"
  },
  blockers: {
    site_deleting: "The site is being deleted.",
    already_in_organization: "The site already belongs to that organization.",
    custom_hosted: "The site runs in its owner's own Cloudflare account, which cannot be moved.",
    site_busy: "The site has setup or deployment jobs running. Wait for them to finish.",
    domain_move_open: "A domain move is still in progress for this site.",
    hosting_transfer_open: "A hosting transfer is still in progress for this site.",
    target_site_limit: "The target organization is at its plan's site limit."
  },
  warnings: {
    target_site_limit_overridden: "The target organization will go past its plan's site limit.",
    api_keys_revoked: "API keys that belong only to this site will be revoked.",
    backups_move_with_site: "The site's stored backups move with it.",
    host_bindings_stay: "Host bindings stay as they are: same names, same site.",
    billing_follows_new_organization: "From now on the new organization's plan and billing apply to this site.",
    user_role_cannot_manage_sites: "That person is not an owner or admin there, so they can see but not manage sites.",
    domain_not_choosable_by_target: "The site's current platform domain is not one the target could pick itself. It keeps working.",
    target_billing_restricted: "The target organization's billing currently restricts writes."
  }
};

const PAGE_STYLE = `
.csx{max-width:1040px}
.csx-hero{display:flex;gap:14px;align-items:flex-start;margin:0 0 16px}
.csx-hero-ic{flex:none;width:44px;height:44px;border-radius:12px;background:var(--accent-soft);color:var(--accent);display:flex;align-items:center;justify-content:center}
.csx-hero h1{margin:0 0 4px}.csx-hero p{margin:0;color:var(--text-dim);max-width:760px}
.csx-tabs{display:flex;gap:6px;flex-wrap:wrap;margin:0 0 14px;border-bottom:1px solid var(--panel-border);padding-bottom:8px}
.csx-tab{padding:8px 14px;border-radius:var(--radius-sm);border:1px solid var(--panel-border);background:var(--panel-2);color:var(--text);cursor:pointer;font:inherit}
.csx-tab.is-on{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}
.csx-panel{display:none}.csx-panel.is-on{display:block}
.csx-card{background:var(--panel);border:1px solid var(--panel-border);border-radius:var(--radius);padding:18px;margin:0 0 16px;box-shadow:var(--shadow)}
.csx-card h2{margin:0 0 4px;font-size:17px}.csx-sub{margin:0 0 14px;color:var(--text-dim);max-width:720px}
.csx-step{display:flex;gap:12px;margin:0 0 18px}
.csx-num{flex:none;width:26px;height:26px;border-radius:50%;background:var(--accent);color:var(--accent-ink);font-size:13px;font-weight:700;display:flex;align-items:center;justify-content:center;margin-top:1px}
.csx-body{flex:1;min-width:0}
.csx-label{display:block;font-weight:600;margin:10px 0 2px}.csx-body>.csx-label:first-child{margin-top:0}
.csx-hint{color:var(--text-dim);font-size:13px;margin:0 0 6px}
.csx-body input[type=text],.csx-body input[type=search],.csx-body select,.csx-body textarea{width:100%}
.csx-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.csx-row>*{flex:1;min-width:160px}
.csx-results{display:grid;gap:8px;margin-top:8px;max-height:340px;overflow:auto}
.csx-group{font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:var(--text-dim);margin:6px 0 0}
.csx-item{border:1px solid var(--panel-border);border-radius:var(--radius-sm);background:var(--panel-2);padding:10px 12px}
.csx-item strong{display:block;overflow:hidden;text-overflow:ellipsis}.csx-item small{color:var(--text-dim)}
.csx-opt{display:flex;gap:10px;align-items:center;text-align:left;width:100%;margin-top:6px;padding:8px 10px;border-radius:var(--radius-sm);border:1px solid var(--panel-border);background:var(--panel);color:var(--text);cursor:pointer;font:inherit}
.csx-opt:hover:not([disabled]){border-color:var(--accent)}.csx-opt[disabled]{opacity:.55;cursor:not-allowed}
.csx-picked{display:none;margin-top:8px;padding:8px 12px;border-radius:var(--radius-sm);background:var(--accent-soft);border:1px solid var(--accent);align-items:center;gap:10px;flex-wrap:wrap}
.csx-picked strong{flex:1;min-width:140px}
.csx-flash{margin:10px 0;padding:10px 12px;border-radius:var(--radius-sm);border:1px solid var(--panel-border);background:var(--panel-2)}
.csx-flash.bad{border-color:var(--danger);color:var(--danger)}.csx-flash.warn{border-color:var(--warn)}.csx-flash.ok{border-color:var(--ok)}
.csx-flash ul{margin:6px 0 0;padding-left:18px}
.csx-addr{display:flex;gap:6px;align-items:center;flex-wrap:wrap}.csx-addr input{flex:1;min-width:140px}
.csx-chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}
.csx-chip{padding:3px 10px;border-radius:999px;border:1px solid var(--panel-border);background:var(--panel-2);color:var(--text);cursor:pointer;font:inherit;font-size:13px}
.csx-check{display:flex;gap:8px;align-items:flex-start;margin:8px 0}.csx-check input{width:auto;margin-top:3px}
.csx-review{display:grid;grid-template-columns:max-content 1fr;gap:4px 14px;margin:6px 0 0;font-size:14px}.csx-review dt{color:var(--text-dim)}.csx-review dd{margin:0;overflow-wrap:anywhere}
.csx-actions{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:8px}
.csx-scroll{overflow-x:auto;border:1px solid var(--panel-border);border-radius:var(--radius)}.csx-scroll table{margin:0;min-width:640px}
.csx-empty{padding:24px 12px;text-align:center;color:var(--text-dim)}
.csx-badge{display:inline-block;padding:2px 10px;border-radius:999px;font-size:12px;font-weight:600;border:1px solid var(--panel-border);background:var(--panel-2)}
.csx-badge.ok{border-color:var(--ok);color:var(--ok)}.csx-badge.bad{border-color:var(--danger);color:var(--danger)}.csx-badge.warn{border-color:var(--warn)}
.csx-site{border:1px solid var(--panel-border);border-radius:var(--radius);background:var(--panel);padding:14px;margin:0 0 12px}
.csx-site-head{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:0 0 6px}.csx-site-head strong{flex:1;min-width:140px;overflow-wrap:anywhere}
.csx-steps{margin:8px 0;padding-left:0;list-style:none;display:grid;gap:4px;font-size:14px}.csx-steps li{display:flex;gap:8px;flex-wrap:wrap}.csx-steps .st{min-width:74px;color:var(--text-dim)}
.csx-steps li.is-failed{color:var(--danger)}.csx-steps li.is-done .st{color:var(--ok)}
@media (max-width:640px){.csx-hero-ic{display:none}.csx-review{grid-template-columns:1fr}}
`;

const ICON = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="14" rx="2"/><path d="M8 21h8M12 18v3"/><path d="M12 8v6M9 11h6"/></svg>`;

/** The customer picker used by both tabs: search, pick an organization (as a person or directly), show the choice. */
function customerPicker(panel, hint) {
  return `
    <label class="csx-label" for="cs-q-${panel}">Customer</label>
    <p class="csx-hint">${h(hint)}</p>
    <input id="cs-q-${panel}" type="search" autocomplete="off" placeholder="Search by email, name or organization (2 letters or more)"${onInput("csSearch", ["$el", panel])} />
    <div class="csx-results" id="cs-results-${panel}" aria-live="polite"></div>
    <div class="csx-picked" id="cs-picked-${panel}"></div>`;
}

function createPanel(on) {
  return `
  <section class="csx-panel${on ? " is-on" : ""}" id="cs-panel-create" role="tabpanel">
  <div class="csx-card">
    <h2>Create a site for a customer</h2>
    <p class="csx-sub">The same choices the customer has in their own dashboard: product, starting point or copy, domain and address, and their own Cloudflare account if they use one. The customer sees the site as soon as it starts. Everything is recorded as you.</p>
    <form id="cs-create-form"${onSubmit("csCreate", ["$el"], { prevent: true })}>
      <div class="csx-step"><span class="csx-num">1</span><div class="csx-body">${customerPicker("create", "Pick the organization the site will belong to. Searching by a person lists the organizations they are in.")}<div id="cs-pick-err-create"></div></div></div>
      <div id="cs-create-rest" style="display:none">
      <div class="csx-step"><span class="csx-num">2</span><div class="csx-body">
        <label class="csx-label" for="cs-product">Product</label>
        <select id="cs-product" required${onChange("csProductChanged", [])}></select>
        <label class="csx-label" for="cs-preset">How should the site start?</label>
        <select id="cs-preset"${onChange("csPresetChanged", [])}></select>
        <div id="cs-clone-box" style="display:none">
          <label class="csx-label" for="cs-clone">Or copy one of the customer's sites</label>
          <select id="cs-clone"${onChange("csCloneChanged", [])}></select>
        </div>
        <p class="csx-hint">A starting point decides which parts of the site are switched on. A copy and a starting point exclude each other.</p>
      </div></div>
      <div class="csx-step"><span class="csx-num">3</span><div class="csx-body">
        <label class="csx-label" for="cs-name">Site name</label>
        <input id="cs-name" type="text" autocomplete="off" maxlength="120" required${onInput("csNameInput", [])} />
        <div id="cs-where-box" style="display:none">
          <label class="csx-label" for="cs-where">Where to host</label>
          <select id="cs-where"${onChange("csWhereChanged", [])}></select>
        </div>
        <div id="cs-domain-box" style="display:none">
          <label class="csx-label" for="cs-domain">Domain</label>
          <select id="cs-domain"${onChange("csDomainChanged", [])}></select>
        </div>
        <div id="cs-addr-box">
          <label class="csx-label" for="cs-label">Site address</label>
          <div class="csx-addr"><input id="cs-label" type="text" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="40"${onInput("csLabelInput", [])} /><span id="cs-suffix" class="mono"></span></div>
          <p class="csx-hint" id="cs-addr-status" aria-live="polite"></p>
          <div class="csx-chips" id="cs-suggest"></div>
        </div>
        <div id="cs-ch-box" style="display:none">
          <label class="csx-label" for="cs-ch-account">Customer's Cloudflare account</label>
          <select id="cs-ch-account"${onChange("csAccountChanged", [])}></select>
          <label class="csx-label" for="cs-ch-landing">Where the site answers</label>
          <select id="cs-ch-landing"${onChange("csLandingChanged", [])}><option value="workers_dev">Cloudflare workers.dev address (no domain needed)</option><option value="custom_domain">A domain in that Cloudflare account</option></select>
          <div id="cs-ch-domain" style="display:none">
            <label class="csx-label" for="cs-ch-zone">Domain</label><select id="cs-ch-zone"${onChange("csReview", [])}></select>
            <label class="csx-label" for="cs-ch-sub">Subdomain (empty = the domain itself)</label><input id="cs-ch-sub" type="text" maxlength="63" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="www"${onInput("csReview", [])} />
          </div>
          <p class="csx-hint">Staff cannot add or change a customer's Cloudflare token here. Only accounts the customer has already connected and verified can be used.</p>
        </div>
      </div></div>
      <div class="csx-step"><span class="csx-num">4</span><div class="csx-body">
        <label class="csx-label" for="cs-reason">Reason (saved in the audit log)</label>
        <textarea id="cs-reason" rows="2" maxlength="500" required placeholder="For example: customer asked support to set this site up"${onInput("csReview", [])}></textarea>
        <label class="csx-check"><input type="checkbox" id="cs-over-limit"${onChange("csReview", [])} /><span><strong>Go beyond the plan's site limit</strong><br /><small class="csx-hint">Only needed when the organization has no plan, or has used all its sites. Recorded in the audit log.</small></span></label>
        <label class="csx-check"><input type="checkbox" id="cs-bypass-billing"${onChange("csReview", [])} /><span><strong>Skip the billing restriction</strong><br /><small class="csx-hint">Only needed when billing currently blocks the customer from creating sites. Recorded in the audit log.</small></span></label>
        <p class="csx-label">Review</p>
        <dl class="csx-review" id="cs-review"></dl>
        <div class="csx-actions"><button class="btn" type="submit" id="cs-create-btn">Create site</button><span class="csx-hint" style="margin:0" id="cs-create-note"></span></div>
        <div id="cs-create-out"></div>
      </div></div>
      </div>
    </form>
  </div></section>`;
}

function assignPanel(on) {
  return `
  <section class="csx-panel${on ? " is-on" : ""}" id="cs-panel-assign" role="tabpanel">
  <div class="csx-card">
    <h2>Assign a site to a customer</h2>
    <p class="csx-sub">A site belongs to an organization. Assigning it moves the site to the organization you choose; the site itself, its address and its host bindings stay as they are. Preview first: it changes nothing and lists everything that blocks or changes.</p>
    <div class="csx-step"><span class="csx-num">1</span><div class="csx-body">
      <label class="csx-label" for="cs-site-q">Site</label>
      <p class="csx-hint">Search by name, address word or site id.</p>
      <input id="cs-site-q" type="search" autocomplete="off" placeholder="Search sites (2 letters or more)"${onInput("csSiteSearch", ["$el"])} />
      <div class="csx-results" id="cs-site-results" aria-live="polite"></div>
      <div class="csx-picked" id="cs-site-picked"></div>
    </div></div>
    <div class="csx-step"><span class="csx-num">2</span><div class="csx-body">${customerPicker("assign", "Choose the organization that should own the site.")}</div></div>
    <div class="csx-step"><span class="csx-num">3</span><div class="csx-body">
      <label class="csx-check"><input type="checkbox" id="cs-as-over"${onChange("csAssignOptionChanged", [])} /><span><strong>Allow the target to go past its plan's site limit</strong></span></label>
      <div class="csx-actions"><button class="btn btn-secondary" type="button" id="cs-preview-btn"${onClick("csPreview", [])}>Preview the move</button></div>
      <div id="cs-preview-out"></div>
    </div></div>
    <div class="csx-step" id="cs-confirm-step" style="display:none"><span class="csx-num">4</span><div class="csx-body">
      <label class="csx-label" for="cs-as-reason">Reason (saved in the audit log)</label>
      <textarea id="cs-as-reason" rows="2" maxlength="500" placeholder="For example: customer asked to transfer the site to their new company"${onInput("csAssignGate", [])}></textarea>
      <label class="csx-label" for="cs-as-confirm">Type the site's name to confirm: <strong id="cs-as-name"></strong></label>
      <input id="cs-as-confirm" type="text" autocomplete="off" spellcheck="false"${onInput("csAssignGate", [])} />
      <div class="csx-actions"><button class="btn" type="button" id="cs-assign-btn" disabled${onClick("csAssign", [])}>Move the site</button></div>
      <div id="cs-assign-out"></div>
    </div></div>
  </div></section>`;
}

function historyPanel(on) {
  return `
  <section class="csx-panel${on ? " is-on" : ""}" id="cs-panel-history" role="tabpanel">
  <div class="csx-card">
    <h2>Assignment history</h2>
    <p class="csx-sub">Every move: which site, from which organization to which, who did it and why. The newest 50 are shown; filter to one site by choosing it on the Assign tab.</p>
    <div class="csx-actions"><button class="btn btn-secondary" type="button"${onClick("csHistory", [""])}>All sites</button><button class="btn btn-secondary" type="button" id="cs-hist-site-btn" style="display:none"${onClick("csHistoryForPicked", [])}>Chosen site only</button></div>
    <div id="cs-history-out" style="margin-top:10px"></div>
  </div></section>`;
}


function statusPanel(on, canAct) {
  return `
  <section class="csx-panel${on ? " is-on" : ""}" id="cs-panel-status" role="tabpanel">
  <div class="csx-card">
    <h2>Needs attention</h2>
    <p class="csx-sub">Every site, in any organization, that failed, is taking too long, was set up but never went live, or was created and never set up. Failed sites come first.</p>
    <div class="csx-actions"><button class="btn btn-secondary" type="button" id="cs-attn-refresh"${onClick("csAttentionLoad", [])}>Refresh the list</button><span class="csx-hint" style="margin:0" id="cs-attn-note"></span></div>
    <div id="cs-attn-out" aria-live="polite" style="margin-top:10px"></div>
  </div>
  <div class="csx-card">
    <h2>Sites and status</h2>
    <p class="csx-sub">See where each of a customer's sites is, why one is not live, and carry it forward${canAct ? " with the same Set up, Retry and Deploy actions the customer has" : ""}. ${canAct ? "Every action needs a written reason and is recorded under your name." : "You can look, but running an action needs the create permission."}</p>
    <div class="csx-step"><span class="csx-num">1</span><div class="csx-body">${customerPicker("status", "Pick the organization whose sites you want to see.")}<div id="cs-pick-err-status"></div></div></div>
    <div class="csx-actions"><button class="btn btn-secondary" type="button" id="cs-st-refresh" style="display:none"${onClick("csStatusLoad", [])}>Refresh</button><button class="btn btn-secondary" type="button" id="cs-st-health-all" style="display:none"${onClick("csHealthAll", [])}>Check all live sites now</button><span class="csx-hint" style="margin:0" id="cs-st-note"></span></div>
    <div id="cs-st-health-out" aria-live="polite" style="margin-top:10px"></div>
    <div id="cs-st-out" aria-live="polite" style="margin-top:10px"></div>
  </div></section>`;
}

function viewAsPanel(on) {
  return `
  <section class="csx-panel${on ? " is-on" : ""}" id="cs-panel-viewas" role="tabpanel">
  <div class="csx-card">
    <h2>View as a customer</h2>
    <p class="csx-sub">Open a customer's real dashboard as them, to help or investigate. It is the same dashboard and the same actions the customer has. The session is short, a red banner is always visible, and every request is recorded under your name with your reason. A few actions (passwords, two-factor, account deletion, ownership, security settings, API keys) stay blocked.</p>
    <div id="cs-va-status" aria-live="polite"></div>
    <div class="csx-step"><span class="csx-num">1</span><div class="csx-body">${customerPicker("viewas", "Pick the person, or an organization (its owner is used). Searching by a person lists the organizations they are in.")}<div id="cs-pick-err-viewas"></div></div></div>
    <div id="cs-va-rest" style="display:none">
      <div class="csx-step"><span class="csx-num">2</span><div class="csx-body">
        <label class="csx-label" for="cs-va-reason">Reason</label>
        <p class="csx-hint">At least 5 characters, for example the ticket number and what you are checking. It is shown to the customer in the banner and saved with the audit record.</p>
        <textarea id="cs-va-reason" rows="2" maxlength="500"${onInput("csVaGate", [])}></textarea>
        <div class="csx-check" id="cs-va-sensitive-wrap" style="display:none"><input type="checkbox" id="cs-va-sensitive" /><label for="cs-va-sensitive">Also allow the blocked sensitive actions in this session (needs the separate sensitive-actions permission).</label></div>
        <div id="cs-va-notice" style="display:none;margin-top:12px">
          <p class="csx-hint" id="cs-va-notice-text"></p>
          <div class="csx-check" id="cs-va-silence-wrap" style="display:none"><input type="checkbox" id="cs-va-silence"${onChange("csVaGate", [])} /><label for="cs-va-silence">Do not email the customer about this session</label></div>
          <div id="cs-va-silence-reason-wrap" style="display:none"><label class="csx-label" for="cs-va-silence-reason">Why the customer is not being told</label><textarea id="cs-va-silence-reason" rows="2" maxlength="300"${onInput("csVaGate", [])}></textarea></div>
        </div>
      </div></div>
      <div class="csx-actions"><button class="btn btn-primary" type="button" id="cs-va-btn" disabled${onClick("csVaStart", [])}>Open the dashboard as this customer</button></div>
    </div>
    <div id="cs-va-out"></div>
  </div>
  <div class="csx-card">
    <h2>Support sessions</h2>
    <p class="csx-sub">Who opened whose dashboard, when, why and how it ended. You see your own; staff with update access see everyone's.</p>
    <div class="csx-actions"><button class="btn btn-secondary" type="button"${onClick("csVaSessions", [])}>Refresh</button></div>
    <div id="cs-va-list" style="margin-top:10px"></div>
  </div></section>`;
}

const SCRIPT = `
var CS = '${API}';
var CS_TEXT = __TEXT__;
var CA = '/api/platform/customer-access';
var CS_CAN = __CAN__;
var cs = { create: { t: null }, assign: { t: null }, viewas: { t: null }, status: { t: null, poll: 0, last: null, draft: {} }, created: null, va: { info: null }, site: null, products: [], hosting: { enabled: false, accounts: [] }, labelTouched: false, labelOk: null, seq: 0, timers: {}, previewOk: false };
function csCall(method, url, body) {
  return fetch(url, { method: method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    .then(function (r) { return r.json().catch(function () { return { success: false, error: 'bad_response' }; }); });
}
function csId(id) { return document.getElementById(id); }
function csEl(parent, tag, text, cls) { var e = document.createElement(tag); if (text !== undefined && text !== null) e.textContent = text; if (cls) e.className = cls; parent.appendChild(e); return e; }
function csClear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
function csErr(d) { var c = d && d.error; return (CS_TEXT.errors[c] || ('Something went wrong' + (c ? ' (' + c + ')' : '') + '.')) + (d && d.message && !CS_TEXT.errors[c] ? ' ' + d.message : ''); }
function csFlash(box, kind, title, items) {
  csClear(box); var f = csEl(box, 'div', null, 'csx-flash ' + kind);
  csEl(f, 'strong', title);
  if (items && items.length) { var ul = csEl(f, 'ul'); items.forEach(function (i) { csEl(ul, 'li', i); }); }
}
function csTab(name) {
  ['create', 'assign', 'status', 'history', 'viewas'].forEach(function (n) {
    var p = csId('cs-panel-' + n), b = csId('cs-tab-' + n);
    if (p) p.classList.toggle('is-on', n === name);
    if (b) { b.classList.toggle('is-on', n === name); b.setAttribute('aria-selected', n === name ? 'true' : 'false'); }
  });
  if (name === 'history') csHistory('');
  if (name === 'viewas') csVaLoad();
  if (name !== 'status') clearTimeout(cs.timers.poll);
  if (name === 'status') { csAttentionLoad(); if (cs.status.t) csStatusLoad(); }
}

/* ---------- customer picker (both tabs) ---------- */
function csSearch(input, panel) {
  clearTimeout(cs.timers[panel]);
  var box = csId('cs-results-' + panel), term = (input.value || '').trim();
  if (term.length < 2) { csClear(box); return; }
  cs.timers[panel] = setTimeout(function () {
    csCall('GET', (panel === 'viewas' ? CA : CS) + '/customers?q=' + encodeURIComponent(term)).then(function (d) {
      if ((input.value || '').trim() !== term) return;
      csClear(box);
      if (!d.success) { csEl(box, 'div', csErr(d), 'csx-hint'); return; }
      csRenderCustomers(panel, box, d.data);
    });
  }, 300);
}
function csOptButton(parent, panel, title, sub, target, disabled) {
  var b = csEl(parent, 'button', null, 'csx-opt'); b.type = 'button';
  csEl(b, 'strong', title); if (sub) csEl(b, 'small', sub);
  if (disabled) b.disabled = true; else b.addEventListener('click', function () { csPick(panel, target); });
  return b;
}
function csRenderCustomers(panel, box, data) {
  var users = data.users || [], orgs = data.organizations || [];
  if (!users.length && !orgs.length) { csEl(box, 'div', 'No customer matches that search.', 'csx-hint'); return; }
  if (users.length) csEl(box, 'div', 'People', 'csx-group');
  users.forEach(function (u) {
    var card = csEl(box, 'div', null, 'csx-item');
    csEl(card, 'strong', u.full_name ? u.full_name + ' - ' + u.email : u.email);
    if (u.status === 'disabled') csEl(card, 'small', 'Account disabled');
    var list = u.organizations || [];
    if (!list.length) csEl(card, 'small', 'Not in any organization yet.');
    list.forEach(function (o) {
      var ok = u.status !== 'disabled' && (o.status === 'active' || panel === 'viewas');
      csOptButton(card, panel, o.name, o.role + (o.status !== 'active' ? ' - ' + o.status : ''), { organizationId: o.id, userId: u.id, label: o.name + ' (' + (u.full_name || u.email) + ', ' + o.role + ')' }, !ok);
    });
  });
  if (orgs.length) csEl(box, 'div', 'Organizations', 'csx-group');
  orgs.forEach(function (o) {
    var sub = (o.owner_email ? 'Owner: ' + o.owner_email + ' - ' : '') + o.site_count + ' site' + (o.site_count === 1 ? '' : 's') + (o.status !== 'active' ? ' - ' + o.status : '');
    csOptButton(box, panel, o.name, sub, { organizationId: o.id, userId: '', label: o.name }, o.status !== 'active' && panel !== 'viewas');
  });
}
function csPick(panel, target) {
  cs[panel].t = target;
  csClear(csId('cs-results-' + panel)); csId('cs-q-' + panel).value = '';
  var chip = csId('cs-picked-' + panel); csClear(chip); chip.style.display = 'flex';
  csEl(chip, 'strong', target.label);
  var b = csEl(chip, 'button', 'Change', 'btn btn-secondary'); b.type = 'button'; b.addEventListener('click', function () { csUnpick(panel); });
  if (panel === 'create') csLoadCreate();
  if (panel === 'assign') csAssignOptionChanged();
  if (panel === 'viewas') csVaPicked();
  if (panel === 'status') csStatusLoad();
}
function csUnpick(panel) {
  cs[panel].t = null; csId('cs-picked-' + panel).style.display = 'none';
  if (panel === 'create') csId('cs-create-rest').style.display = 'none';
  if (panel === 'assign') csAssignOptionChanged();
  if (panel === 'viewas') { csId('cs-va-rest').style.display = 'none'; csClear(csId('cs-va-out')); }
  if (panel === 'status') { clearTimeout(cs.timers.poll); csClear(csId('cs-st-out')); csClear(csId('cs-st-health-out')); csId('cs-st-refresh').style.display = 'none'; csId('cs-st-health-all').style.display = 'none'; }
}
function csQuery(panel) {
  var t = cs[panel].t; if (!t) return '';
  return 'organizationId=' + encodeURIComponent(t.organizationId) + (t.userId ? '&userId=' + encodeURIComponent(t.userId) : '');
}

/* ---------- create ---------- */
function csFill(sel, items, valueOf, textOf, firstValue, firstText) {
  csClear(sel);
  if (firstText !== undefined) { var o0 = csEl(sel, 'option', firstText); o0.value = firstValue; }
  items.forEach(function (i) { var o = csEl(sel, 'option', textOf(i)); o.value = valueOf(i); });
}
function csLoadCreate() {
  var rest = csId('cs-create-rest'), out = csId('cs-create-out'); csClear(out); csClear(csId('cs-pick-err-create'));
  var q = csQuery('create');
  Promise.all([csCall('GET', CS + '/options?' + q), csCall('GET', CS + '/setup-options?' + q), csCall('GET', CS + '/hosting?' + q)]).then(function (r) {
    var opt = r[0], setup = r[1], host = r[2];
    if (!opt.success) { rest.style.display = 'none'; csFlash(csId('cs-pick-err-create'), 'bad', csErr(opt)); return; }
    cs.products = opt.data.products || [];
    csFill(csId('cs-product'), cs.products, function (p) { return p.id; }, function (p) { return p.name; });
    cs.hosting = host && host.success ? host.data : { enabled: false, accounts: [] };
    csApplySetup(setup);
    var domains = (setup.success && setup.data.platformDomains) || opt.data.domains || [];
    csFill(csId('cs-domain'), domains, function (d) { return d.id; }, function (d) { return d.label + ' (.' + d.hostname + ')'; });
    domains.forEach(function (d, i) { var o = csId('cs-domain').options[i]; o.setAttribute('data-host', d.hostname); if (d.isDefault) o.selected = true; });
    var where = csId('cs-where'), wb = csId('cs-where-box'); csClear(where);
    if (cs.hosting.enabled) {
      var ol = csEl(where, 'option', 'Lummet hosting'); ol.value = 'lummet';
      var oc = csEl(where, 'option', "The customer's own Cloudflare account"); oc.value = 'custom';
      wb.style.display = '';
      var acc = csId('cs-ch-account'); csClear(acc);
      var a0 = csEl(acc, 'option', 'Choose an account...'); a0.value = '';
      cs.hosting.accounts.forEach(function (a) { var o = csEl(acc, 'option', a.label + (a.usable ? '' : ' (not verified)')); o.value = a.id; o.disabled = !a.usable; });
    } else { wb.style.display = 'none'; }
    cs.labelTouched = false; csId('cs-name').value = ''; csId('cs-label').value = ''; csId('cs-reason').value = '';
    csId('cs-over-limit').checked = false; csId('cs-bypass-billing').checked = false;
    csWhereChanged(); rest.style.display = '';
  });
}
function csApplySetup(setup) {
  var preset = csId('cs-preset'), cloneBox = csId('cs-clone-box'), clone = csId('cs-clone');
  if (!setup.success) { csFill(preset, [], function () { return ''; }, function () { return ''; }, '', 'Default'); cloneBox.style.display = 'none'; return; }
  var d = setup.data, def = d.default && d.default.label ? 'Recommended: ' + d.default.label : 'Default';
  csFill(preset, d.presets || [], function (p) { return p.id; }, function (p) { return p.label; }, '', def);
  var sources = d.cloneSources || [];
  csFill(clone, sources, function (c) { return c.id; }, function (c) { return c.name + (c.productName ? ' (' + c.productName + ')' : ''); }, '', 'Do not copy');
  cloneBox.style.display = sources.length ? '' : 'none';
}
function csProductChanged() {
  csCall('GET', CS + '/setup-options?' + csQuery('create') + '&productId=' + encodeURIComponent(csId('cs-product').value)).then(function (s) { csApplySetup(s); csReview(); });
}
function csPresetChanged() { if (csId('cs-preset').value) csId('cs-clone').value = ''; csReview(); }
function csCloneChanged() { if (csId('cs-clone').value) csId('cs-preset').value = ''; csReview(); }
function csSlug(n) { return String(n || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, ''); }
function csIsCustom() { var w = csId('cs-where'); return !!(cs.hosting.enabled && w && w.value === 'custom'); }
function csDomainHost() { var d = csId('cs-domain'), o = d.options[d.selectedIndex]; return o ? (o.getAttribute('data-host') || '') : ''; }
function csNameInput() { if (!cs.labelTouched) { csId('cs-label').value = csSlug(csId('cs-name').value); csCheckSoon(); } csReview(); }
function csLabelInput() { var e = csId('cs-label'); cs.labelTouched = true; e.value = e.value.toLowerCase().replace(/ +/g, '-'); csCheckSoon(); }
function csDomainChanged() { csCheckSoon(); }
function csWhereChanged() {
  var custom = csIsCustom();
  csId('cs-addr-box').style.display = custom ? 'none' : ''; csId('cs-ch-box').style.display = custom ? '' : 'none';
  csId('cs-domain-box').style.display = !custom && csId('cs-domain').options.length > 1 ? '' : 'none';
  csCheckSoon();
}
function csCheckSoon() { clearTimeout(cs.timers.addr); cs.labelOk = null; cs.timers.addr = setTimeout(csCheck, 300); csReview(); }
function csAddrStatus(text, kind) { var o = csId('cs-addr-status'); o.textContent = text || ''; o.style.color = kind === 'bad' ? 'var(--danger)' : kind === 'good' ? 'var(--ok)' : ''; }
function csCheck() {
  var host = csDomainHost(); csId('cs-suffix').textContent = host ? '.' + host : '';
  var label = csId('cs-label').value, sug = csId('cs-suggest'); csClear(sug);
  if (csIsCustom() || !label || !cs.create.t) { cs.labelOk = null; csAddrStatus(''); return; }
  var seq = ++cs.seq; csAddrStatus('Checking...');
  var d = csId('cs-domain');
  csCall('GET', CS + '/name-check?' + csQuery('create') + '&label=' + encodeURIComponent(label) + (d.value ? '&platformDomainId=' + encodeURIComponent(d.value) : '')).then(function (r) {
    if (seq !== cs.seq) return;
    if (!r.success) { cs.labelOk = null; csAddrStatus(csErr(r), 'bad'); return; }
    var x = r.data; cs.labelOk = !!x.available;
    csAddrStatus(x.available ? 'Available: ' + x.host : (x.message || 'That address cannot be used.'), x.available ? 'good' : 'bad');
    (x.suggestions || []).forEach(function (s) {
      var label = typeof s === 'string' ? s : (s.label || s.host || '');
      if (!label) return;
      var b = csEl(sug, 'button', label, 'csx-chip'); b.type = 'button';
      b.addEventListener('click', function () { csId('cs-label').value = label.split('.')[0]; cs.labelTouched = true; csCheckSoon(); });
    });
    csReview();
  }).catch(function () { if (seq === cs.seq) { cs.labelOk = null; csAddrStatus(''); } });
}
function csAccountChanged() {
  var id = csId('cs-ch-account').value, zone = csId('cs-ch-zone'); csClear(zone); csReview();
  if (!id) return;
  csCall('GET', CS + '/zones?' + csQuery('create') + '&accountId=' + encodeURIComponent(id)).then(function (r) {
    var z0 = csEl(zone, 'option', r.success ? 'Choose a domain...' : csErr(r)); z0.value = '';
    if (r.success) (r.data || []).forEach(function (z) { var o = csEl(zone, 'option', z.name); o.value = z.id; });
  });
}
function csLandingChanged() { csId('cs-ch-domain').style.display = csId('cs-ch-landing').value === 'custom_domain' ? '' : 'none'; csReview(); }
function csSel(id) { var s = csId(id), o = s && s.options[s.selectedIndex]; return o ? o.textContent : ''; }
function csReview() {
  var dl = csId('cs-review'); if (!dl || !cs.create.t) return; csClear(dl);
  function row(k, v) { csEl(dl, 'dt', k); csEl(dl, 'dd', v || '-'); }
  row('Customer', cs.create.t.label); row('Product', csSel('cs-product'));
  row('Starts as', csId('cs-clone').value ? 'Copy of ' + csSel('cs-clone') : csSel('cs-preset'));
  row('Name', csId('cs-name').value.trim());
  if (csIsCustom()) row('Hosting', "Customer's Cloudflare: " + csSel('cs-ch-account') + (csId('cs-ch-landing').value === 'custom_domain' ? ', domain ' + csSel('cs-ch-zone') : ', workers.dev'));
  else row('Address', csId('cs-label').value ? csId('cs-label').value + '.' + csDomainHost() : 'Chosen automatically');
  var lim = csId('cs-over-limit').checked, bill = csId('cs-bypass-billing').checked;
  row('Overrides', (lim ? 'Site limit' : '') + (lim && bill ? ', ' : '') + (bill ? 'Billing restriction' : '') || 'None');
}
function csCreate(form) {
  var out = csId('cs-create-out'), t = cs.create.t; csClear(out);
  if (!t) return csFlash(out, 'bad', 'Choose the customer first.');
  var name = csId('cs-name').value.trim(), reason = csId('cs-reason').value.trim();
  if (!name) return csFlash(out, 'bad', CS_TEXT.errors.name_required);
  if (reason.length < 5) return csFlash(out, 'bad', CS_TEXT.errors.reason_required);
  var custom = csIsCustom();
  if (!custom && cs.labelOk === false) { csId('cs-label').focus(); return csFlash(out, 'bad', 'Pick an address that is available.'); }
  var body = { organizationId: t.organizationId, name: name, productId: csId('cs-product').value, reason: reason, overrideLimit: csId('cs-over-limit').checked, bypassBilling: csId('cs-bypass-billing').checked };
  if (t.userId) body.userId = t.userId;
  if (csId('cs-clone').value) body.cloneFromSiteId = csId('cs-clone').value; else if (csId('cs-preset').value) body.preset = csId('cs-preset').value;
  if (custom) {
    var landing = csId('cs-ch-landing').value, acct = csId('cs-ch-account').value;
    if (!acct) return csFlash(out, 'bad', CS_TEXT.errors.account_required);
    body.hosting = { mode: 'custom', accountId: acct, landing: landing };
    if (landing === 'custom_domain') { body.hosting.zoneId = csId('cs-ch-zone').value; body.hosting.subdomain = csId('cs-ch-sub').value.trim().toLowerCase(); if (!body.hosting.zoneId) return csFlash(out, 'bad', 'Choose the domain the site should use.'); }
  } else {
    if (csId('cs-domain').value) body.platformDomainId = csId('cs-domain').value;
    if (csId('cs-label').value) body.subdomain = csId('cs-label').value;
  }
  var btn = csId('cs-create-btn'); btn.disabled = true; csId('cs-create-note').textContent = 'Creating...';
  csCall('POST', CS, body).then(function (d) {
    btn.disabled = false; csId('cs-create-note').textContent = '';
    if (!d.success) {
      var items = [];
      if (d.error === 'organization_required' && d.organizations) items = d.organizations.map(function (o) { return o.name; });
      if (d.suggestions && d.suggestions.length) items = d.suggestions.map(function (s) { return typeof s === 'string' ? s : (s.host || s.label || ''); }).filter(Boolean);
      return csFlash(out, 'bad', csErr(d), items);
    }
    var items2 = ['Organization: ' + (d.organization ? d.organization.name : t.label), 'Address: ' + (d.host || 'being set up'), 'Site id: ' + d.siteId];
    if (d.overrodeLimit) items2.push('The plan limit was overridden.');
    if (d.setup && d.setup.status) items2.push('First setup: ' + d.setup.status);
    csFlash(out, 'ok', 'Site created: ' + name, items2);
    csAfterCreate(out, d, name, reason, t);
    csId('cs-name').value = ''; csId('cs-label').value = ''; csId('cs-reason').value = ''; csId('cs-suggest').textContent = '';
    cs.labelTouched = false; cs.labelOk = null; csAddrStatus(''); csReview();
  });
}

/* ---------- after create: carry the new site forward ---------- */
function csAfterCreate(out, d, name, reason, t) {
  cs.created = { siteId: d.siteId, name: name, reason: reason, org: t, overrideLimit: !!d.overrodeLimit, bypassBilling: !!d.bypassedBilling };
  var box = csEl(out, 'div', null, 'csx-flash');
  csEl(box, 'strong', 'The site is created but not set up yet.');
  csEl(box, 'div', 'Nothing is deployed until it is set up. The customer would press Set up on their dashboard; you can do it for them.', 'csx-hint');
  var row = csEl(box, 'div', null, 'csx-actions'), res = csEl(box, 'div');
  if (CS_CAN.create) {
    var go = csEl(row, 'button', 'Set up now', 'btn'); go.type = 'button';
    go.addEventListener('click', function () {
      go.disabled = true; csClear(res);
      csLifeCall('provision', { siteId: d.siteId, reason: reason, overrideLimit: cs.created.overrideLimit, bypassBilling: cs.created.bypassBilling }).then(function (r) {
        if (!r.success) { go.disabled = false; return csFlash(res, 'bad', csErr(r)); }
        csFlash(res, 'ok', 'Setup started.', ['It takes a few minutes. Open Sites and status to follow it.']);
      });
    });
  }
  var see = csEl(row, 'button', 'Open Sites and status', 'btn btn-secondary'); see.type = 'button';
  see.addEventListener('click', function () { csTab('status'); csPick('status', t); });
}

/* ---------- needs attention (all organizations) ---------- */
function csAge(minutes) {
  if (minutes === null || minutes === undefined) return 'a while';
  if (minutes < 90) return minutes + ' minutes';
  if (minutes < 2880) return Math.round(minutes / 60) + ' hours';
  return Math.round(minutes / 1440) + ' days';
}
function csAttentionLoad() {
  var out = csId('cs-attn-out'), note = csId('cs-attn-note');
  csClear(out); csEl(out, 'div', 'Loading...', 'csx-hint'); note.textContent = '';
  csCall('GET', CS + '/lifecycle/attention').then(function (d) {
    csClear(out);
    if (!d.success) return csFlash(out, 'bad', csErr(d));
    var c = d.data.counts, list = d.data.items || [];
    if (!list.length) return csEl(out, 'div', CS_TEXT.attn.none, 'csx-empty');
    note.textContent = [c.failed ? c.failed + ' failed' : '', c.stuck ? c.stuck + ' taking too long' : '', c.not_live ? c.not_live + ' not live' : '', c.waiting ? c.waiting + ' never set up' : ''].filter(Boolean).join(', ') + (d.data.truncated ? ' (showing the first ' + list.length + ')' : '');
    list.forEach(function (x) {
      var card = csEl(out, 'div', null, 'csx-site'), head = csEl(card, 'div', null, 'csx-site-head');
      csEl(head, 'strong', x.name + ' - ' + (x.organizationName || x.organizationId));
      csEl(head, 'span', CS_TEXT.attn[x.reason] || x.reason, 'csx-badge ' + (x.reason === 'failed' ? 'bad' : 'warn'));
      var detail = x.reason === 'failed'
        ? 'Failed' + (x.failedStep ? ' at "' + (CS_TEXT.steps[x.failedStep] || x.failedStep) + '"' : '') + (x.error ? ': ' + x.error : '') + '.'
        : (CS_TEXT.attn[x.reason + '_detail'] || '').replace('{status}', (CS_TEXT.status[x.status] || x.status).toLowerCase()).replace('{age}', csAge(x.minutesInStatus));
      csEl(card, 'div', detail, 'csx-hint');
      var row = csEl(card, 'div', null, 'csx-actions'), open = csEl(row, 'button', 'Open this customer', 'btn'); open.type = 'button';
      open.addEventListener('click', function () { csPick('status', { organizationId: x.organizationId, userId: '', label: x.organizationName || x.organizationId }); });
    });
  });
}

/* ---------- live health check ---------- */
function csHealthText(r) {
  if (!r.ok) return (r.name ? r.name + ': ' : '') + (CS_TEXT.errors[r.error] || r.error);
  return (r.name ? r.name + ': ' : '') + (CS_TEXT.health[r.state] || r.state) + ' - ' + (r.statusCode ? 'HTTP ' + r.statusCode : 'no answer') + ' in ' + r.latencyMs + ' ms (' + r.url + ')';
}
function csHealthShow(box, r) {
  csFlash(box, r.ok && r.state === 'healthy' ? 'ok' : r.ok && r.state === 'held' ? 'warn' : 'bad', csHealthText(r));
}
function csHealthOne(site, box, btn) {
  btn.disabled = true; csClear(box); csEl(box, 'div', 'Checking...', 'csx-hint');
  csCall('GET', CS + '/lifecycle/health?siteId=' + encodeURIComponent(site.id)).then(function (d) {
    btn.disabled = false; csClear(box);
    if (!d.success) return csFlash(box, 'bad', csErr(d));
    csHealthShow(box, d.data.results[0]);
  });
}
function csHealthAll() {
  var t = cs.status.t, box = csId('cs-st-health-out'); if (!t) return;
  csClear(box); csEl(box, 'div', 'Checking every live site of this organization...', 'csx-hint');
  csCall('GET', CS + '/lifecycle/health?organizationId=' + encodeURIComponent(t.organizationId)).then(function (d) {
    csClear(box);
    if (!d.success) return csFlash(box, 'bad', csErr(d));
    if (!d.data.results.length) return csEl(box, 'div', 'This organization has no live sites to check.', 'csx-empty');
    d.data.results.forEach(function (r) { csHealthShow(csEl(box, 'div'), r); });
    if (d.data.skipped) csEl(box, 'div', d.data.skipped + ' more live sites were not checked. Use Check now on each.', 'csx-hint');
  });
}

/* ---------- sites and status ---------- */
function csLifeCall(action, body) { return csCall('POST', CS + '/lifecycle/' + action, body); }
function csStatusLoad() {
  var out = csId('cs-st-out'), t = cs.status.t; clearTimeout(cs.timers.poll);
  if (!t) { csClear(out); return; }
  csId('cs-st-refresh').style.display = ''; csId('cs-st-health-all').style.display = ''; csClear(csId('cs-pick-err-status'));
  var first = !cs.status.last || cs.status.last !== t.organizationId;
  if (first) { csClear(out); csEl(out, 'div', 'Loading...', 'csx-hint'); }
  csCall('GET', CS + '/lifecycle?organizationId=' + encodeURIComponent(t.organizationId)).then(function (d) {
    if (!cs.status.t || cs.status.t.organizationId !== t.organizationId) return;
    cs.status.last = t.organizationId;
    if (!d.success) { csClear(out); csFlash(out, 'bad', csErr(d)); return; }
    csRenderStatus(out, d.data.sites || []);
    var busy = (d.data.sites || []).some(function (x) { return x.next === 'wait'; });
    csId('cs-st-note').textContent = busy ? 'Refreshing every few seconds while a site is being worked on.' : '';
    if (busy && cs.status.poll < 60) { cs.status.poll++; cs.timers.poll = setTimeout(csStatusLoad, 6000); } else if (!busy) cs.status.poll = 0;
  });
}
function csBadgeKind(s) { return s === 'active' ? 'ok' : s === 'failed' || s === 'suspended' ? 'bad' : 'warn'; }
function csRenderStatus(out, list) {
  csClear(out);
  if (!list.length) { csEl(out, 'div', 'This organization has no sites yet.', 'csx-empty'); return; }
  list.forEach(function (x) { csRenderSite(out, x); });
}
function csRenderSite(out, x) {
  var card = csEl(out, 'div', null, 'csx-site'), head = csEl(card, 'div', null, 'csx-site-head');
  csEl(head, 'strong', x.name); csEl(head, 'span', CS_TEXT.status[x.status] || x.status, 'csx-badge ' + csBadgeKind(x.status));
  var meta = [x.product || '', x.host || 'no address yet', x.customHosted ? "customer's own Cloudflare" : 'Lummet hosting', x.appVersion ? 'version ' + x.appVersion : ''].filter(Boolean).join(' - ');
  csEl(card, 'div', meta, 'csx-hint');
  var nextText = CS_TEXT.next[x.next]; if (nextText) csEl(card, 'div', nextText);
  (x.blockers || []).forEach(function (b) { csFlash(csEl(card, 'div'), 'warn', CS_TEXT.lifeBlockers[b.code] || b.code, b.code === 'site_limit' ? ['Plan allows ' + b.limit + ', the organization has ' + b.current + '.'] : null); });
  if (x.override) {
    var ov = []; if (x.override.overrideLimit) ov.push('plan site limit'); if (x.override.bypassBilling) ov.push('billing restriction');
    csFlash(csEl(card, 'div'), 'warn', 'Staff lifted for this site: ' + ov.join(' and ') + '.', ['Reason: ' + x.override.reason]);
  }
  [['Setup', x.provisioningJob], ['Deployment', x.deploymentJob]].forEach(function (pair) { if (pair[1]) csRenderJob(card, pair[0], pair[1]); });
  if (x.status === 'active' || x.status === 'provisioned') {
    var hrow = csEl(card, 'div', null, 'csx-actions'), hb = csEl(hrow, 'button', 'Check now', 'btn btn-secondary'), hout = csEl(card, 'div');
    hb.type = 'button'; hb.setAttribute('aria-label', 'Check whether ' + x.name + ' is answering'); hb.addEventListener('click', function () { csHealthOne(x, hout, hb); });
  }
  if (!CS_CAN.create) return;
  var acts = x.actions || {};
  if (!acts.provision && !acts.retry && !acts.deploy && !x.override) return;
  var form = csEl(card, 'div', null, 'csx-body');
  csEl(form, 'label', 'Reason (saved in the audit log)', 'csx-label');
  var reason = csEl(form, 'textarea'); reason.rows = 2; reason.maxLength = 500; reason.setAttribute('aria-label', 'Reason for ' + x.name);
  reason.value = cs.status.draft[x.id] || ''; reason.addEventListener('input', function () { cs.status.draft[x.id] = reason.value; });
  var lim = csCheckbox(form, 'Go beyond the plan site limit for this site', !!(x.override && x.override.overrideLimit) || (x.blockers || []).some(function (b) { return b.code === 'site_limit'; }));
  var bil = csCheckbox(form, 'Skip the billing restriction for this site', !!(x.override && x.override.bypassBilling) || (x.blockers || []).some(function (b) { return b.code === 'billing_restricted'; }));
  var res = csEl(form, 'div'), row = csEl(form, 'div', null, 'csx-actions');
  function run(action, label) {
    var b = csEl(row, 'button', label, action === 'override/clear' ? 'btn btn-secondary' : 'btn'); b.type = 'button';
    b.addEventListener('click', function () {
      var why = (reason.value || '').trim(); csClear(res);
      if (why.length < 5) return csFlash(res, 'bad', CS_TEXT.errors.reason_required);
      if (!csAsk(label + ' for ' + x.name + '?')) return;
      b.disabled = true;
      csLifeCall(action, { siteId: x.id, reason: why, overrideLimit: lim.checked, bypassBilling: bil.checked }).then(function (r) {
        b.disabled = false;
        if (!r.success) return csFlash(res, 'bad', csErr(r));
        cs.status.draft[x.id] = '';
        csFlash(res, 'ok', action === 'override/clear' ? 'The override is removed.' : 'Started. This page refreshes by itself.');
        cs.status.poll = 0; setTimeout(csStatusLoad, 800); setTimeout(csAttentionLoad, 1200);
      });
    });
  }
  if (acts.provision) run('provision', 'Set up now');
  if (acts.retry) run('retry', 'Retry setup');
  if (acts.deploy) run('deploy', 'Deploy release');
  if (x.override) run('override/clear', 'Remove override');
}
function csCheckbox(parent, text, on) {
  var l = csEl(parent, 'label', null, 'csx-check'), c = csEl(l, 'input'); c.type = 'checkbox'; c.checked = !!on; csEl(l, 'span', text); return c;
}
function csRenderJob(card, title, job) {
  var head = csEl(card, 'div', null, 'csx-hint'); csEl(head, 'strong', title + ': ');
  csEl(head, 'span', job.status + (job.deadLettered ? ' (automatic retries used up)' : '') + (job.error ? ' - ' + job.error : ''));
  var ul = csEl(card, 'ul', null, 'csx-steps');
  (job.steps || []).forEach(function (st) {
    var li = csEl(ul, 'li', null, st.status === 'failed' ? 'is-failed' : (st.status === 'success' || st.status === 'skipped' ? 'is-done' : ''));
    csEl(li, 'span', st.status, 'st'); csEl(li, 'span', (CS_TEXT.steps[st.key] || st.key) + (st.error ? ': ' + st.error : ''));
  });
}

/* ---------- assign ---------- */
function csSiteSearch(input) {
  clearTimeout(cs.timers.site);
  var box = csId('cs-site-results'), term = (input.value || '').trim();
  if (term.length < 2) { csClear(box); return; }
  cs.timers.site = setTimeout(function () {
    csCall('GET', CS + '/sites?q=' + encodeURIComponent(term)).then(function (d) {
      if ((input.value || '').trim() !== term) return;
      csClear(box);
      if (!d.success) { csEl(box, 'div', csErr(d), 'csx-hint'); return; }
      if (!d.data.length) { csEl(box, 'div', 'No site matches that search.', 'csx-hint'); return; }
      d.data.forEach(function (s) {
        var b = csEl(box, 'button', null, 'csx-opt'); b.type = 'button';
        csEl(b, 'strong', s.name); csEl(b, 'small', s.slug + ' - ' + s.status + ' - ' + (s.organization_name || s.organization_id));
        b.addEventListener('click', function () { csPickSite(s); });
      });
    });
  }, 300);
}
function csPickSite(s) {
  cs.site = s; csClear(csId('cs-site-results')); csId('cs-site-q').value = '';
  var chip = csId('cs-site-picked'); csClear(chip); chip.style.display = 'flex';
  csEl(chip, 'strong', s.name + ' - now in ' + (s.organization_name || s.organization_id));
  var b = csEl(chip, 'button', 'Change', 'btn btn-secondary'); b.type = 'button';
  b.addEventListener('click', function () { cs.site = null; chip.style.display = 'none'; csId('cs-hist-site-btn').style.display = 'none'; csAssignOptionChanged(); });
  csId('cs-hist-site-btn').style.display = '';
  csAssignOptionChanged();
}
function csAssignOptionChanged() { cs.previewOk = false; csId('cs-confirm-step').style.display = 'none'; csClear(csId('cs-preview-out')); csClear(csId('cs-assign-out')); csAssignGate(); }
function csList(box, kind, title, codes, textMap) {
  if (!codes.length) return;
  var f = csEl(box, 'div', null, 'csx-flash ' + kind); csEl(f, 'strong', title);
  var ul = csEl(f, 'ul'); codes.forEach(function (c) { csEl(ul, 'li', textMap[c.code] || c.code); });
}
function csPreview() {
  var out = csId('cs-preview-out'); csClear(out); csClear(csId('cs-assign-out'));
  if (!cs.site) return csFlash(out, 'bad', CS_TEXT.errors.site_required);
  if (!cs.assign.t) return csFlash(out, 'bad', CS_TEXT.errors.target_required);
  csFlash(out, 'warn', 'Checking...');
  csCall('GET', CS + '/assign/preview?siteId=' + encodeURIComponent(cs.site.id) + '&' + csQuery('assign') + (csId('cs-as-over').checked ? '&overrideLimit=1' : '')).then(function (d) {
    csClear(out);
    if (!d.success) return csFlash(out, 'bad', csErr(d), d.error === 'organization_required' && d.organizations ? d.organizations.map(function (o) { return o.name; }) : []);
    var p = d.data;
    var head = csEl(out, 'div', null, 'csx-flash ' + (p.blockers.length ? 'bad' : 'ok'));
    csEl(head, 'strong', p.site.name + ': ' + p.from.name + ' to ' + p.to.name);
    csList(out, 'bad', 'This cannot go ahead', p.blockers, CS_TEXT.blockers);
    csList(out, 'warn', 'Please note', p.warnings, CS_TEXT.warnings);
    cs.previewOk = p.blockers.length === 0;
    csId('cs-as-name').textContent = p.site.name; cs.siteName = p.site.name;
    csId('cs-confirm-step').style.display = cs.previewOk ? '' : 'none';
    csAssignGate();
  });
}
function csAssignGate() {
  var btn = csId('cs-assign-btn'); if (!btn) return;
  var okReason = (csId('cs-as-reason').value || '').trim().length >= 5, okName = cs.siteName && (csId('cs-as-confirm').value || '').trim() === cs.siteName;
  btn.disabled = !(cs.previewOk && okReason && okName);
}
function csAssign() {
  var out = csId('cs-assign-out'); csClear(out);
  var t = cs.assign.t, btn = csId('cs-assign-btn'); btn.disabled = true;
  var body = { siteId: cs.site.id, organizationId: t.organizationId, reason: csId('cs-as-reason').value.trim(), confirmSiteName: csId('cs-as-confirm').value.trim(), overrideLimit: csId('cs-as-over').checked };
  if (t.userId) body.userId = t.userId;
  csCall('POST', CS + '/assign', body).then(function (d) {
    if (!d.success) { csAssignGate(); return csFlash(out, 'bad', csErr(d), (d.blockers || []).map(function (b) { return CS_TEXT.blockers[b.code] || b.code; })); }
    var items = ['From ' + d.from.name + ' to ' + d.to.name];
    (d.warnings || []).forEach(function (w) { if (CS_TEXT.warnings[w.code]) items.push(CS_TEXT.warnings[w.code]); });
    if (d.accessPush === 'failed') items.push('The site could not be told about its new owner yet. It retries by itself; you can also retry it under Site access > Push failures.');
    csFlash(out, 'ok', 'The site now belongs to ' + d.to.name, items);
    cs.previewOk = false; cs.site.organization_id = d.to.id; cs.site.organization_name = d.to.name;
    csClear(csId('cs-preview-out')); csId('cs-confirm-step').style.display = 'none';
    csId('cs-as-reason').value = ''; csId('cs-as-confirm').value = '';
  });
}

/* ---------- view as customer (support access) ---------- */
function csGo(url) { window.location.assign(url); }
function csAsk(text) { return typeof confirm === 'function' ? confirm(text) : true; }
function csVaLoad() {
  var box = csId('cs-va-status');
  csCall('GET', CA + '/status').then(function (d) {
    csClear(box);
    if (!d.success) { csFlash(box, 'bad', csErr(d)); return; }
    cs.va.info = d.data; var i = d.data;
    if (!i.enabled) csFlash(box, 'warn', 'Support sessions are switched off.', ['An owner must set STAFF_VIEW_AS to shadow (dry run) or on. Nothing can be opened until then.']);
    else if (i.dryRun) csFlash(box, 'warn', 'Dry run (shadow mode).', ['Everything is checked and recorded, but no session is opened.']);
    else csFlash(box, 'ok', 'Support sessions are on.', ['A session lasts at most ' + i.ttlMinutes + ' minutes. Everything you do in it is recorded under your name and the customer sees a permanent banner on every page of it.']);
    var r = csEl(box, 'div', null, 'csx-hint'); csEl(r, 'strong', 'Always blocked in a support session: ');
    csEl(r, 'span', i.restrictions.map(function (x) { return x.text.replace(/ in a support session\.$/, ''); }).join('; ') + '.');
    csVaGate(); csVaSessions();
    if (cs.viewas.t) csVaPicked();   // a customer chosen by a link before the facts arrived
  });
}
function csVaPicked() {
  csId('cs-va-rest').style.display = ''; csClear(csId('cs-va-out'));
  var i = cs.va.info; csId('cs-va-sensitive-wrap').style.display = i && i.canSensitive ? '' : 'none';
  var n = i && i.notice, tip = csId('cs-va-notice-text');
  if (n) {
    csId('cs-va-notice').style.display = '';
    tip.textContent = (n.policy === 'always' ? 'The customer is always emailed when a support session opens. This cannot be switched off.'
      : n.policy === 'off' ? 'Customers are not emailed about support sessions (a Platform setting).'
      : 'The customer is emailed when this session opens.' + (n.canSilence ? ' You can switch that off for this session if you write why.' : '')) + ' The session also appears in their activity log with your reason.';
    csId('cs-va-silence-wrap').style.display = n.canSilence ? '' : 'none';
    if (!n.canSilence) { csId('cs-va-silence').checked = false; }
  }
  csVaGate();
}
function csVaGate() {
  var i = cs.va.info, reason = (csId('cs-va-reason').value || '').trim();
  var silent = !!(i && i.notice && i.notice.canSilence && csId('cs-va-silence').checked), why = (csId('cs-va-silence-reason').value || '').trim();
  csId('cs-va-silence-reason-wrap').style.display = silent ? '' : 'none';
  csId('cs-va-btn').disabled = !(i && i.enabled && i.canStart && cs.viewas.t && reason.length >= i.reasonMin && (!silent || why.length >= i.notice.reasonMin));
}
function csVaStart() {
  var t = cs.viewas.t, i = cs.va.info, out = csId('cs-va-out'); if (!t || !i) return;
  var reason = (csId('cs-va-reason').value || '').trim();
  var silent = !!(i.notice && i.notice.canSilence && csId('cs-va-silence').checked);
  if (!csAsk('Open ' + t.label + ' as this customer? Everything you do will be recorded under your name.' + (silent ? ' The customer will NOT be emailed.' : ''))) return;
  csId('cs-va-btn').disabled = true;
  csCall('POST', CA + '/start', { userId: t.userId || '', organizationId: t.organizationId, reason: reason, allowSensitive: !!csId('cs-va-sensitive').checked, notifyCustomer: !silent, silenceReason: silent ? (csId('cs-va-silence-reason').value || '').trim() : '' }).then(function (d) {
    if (!d.success) { csVaGate(); csFlash(out, 'bad', csErr(d)); return; }
    if (d.shadow) { csVaGate(); csFlash(out, 'ok', 'Dry run complete: nothing was opened.', ['It would have opened ' + (d.user ? d.user.email : 'the customer') + (d.organization ? ' in ' + d.organization.name : '') + '.']); csVaSessions(); return; }
    var items = ['Use "Exit support view" in the red banner to come back here.'], nt = d.notice && d.notice.status;
    if (nt) items.push((nt === 'queued' && d.notice.emailConfigured === false ? CS_TEXT.notice.queued_unconfigured : CS_TEXT.notice[nt]) || '');
    csFlash(out, 'ok', 'Opening the customer dashboard...', items.filter(Boolean));
    csGo(d.redirectTo || '/app/overview');
  });
}
function csVaSessions() {
  var out = csId('cs-va-list'); csClear(out); csEl(out, 'div', 'Loading...', 'csx-hint');
  csCall('GET', CA + '/sessions').then(function (d) {
    csClear(out);
    if (!d.success) return csFlash(out, 'bad', csErr(d));
    var rows = d.data || [];
    if (!rows.length) { csEl(out, 'div', 'No support session yet.', 'csx-empty'); return; }
    var wrap = csEl(out, 'div', null, 'csx-scroll'), tbl = csEl(wrap, 'table'), hr = csEl(csEl(tbl, 'thead'), 'tr');
    ['Started', 'Staff', 'Customer', 'Organization', 'Reason', 'State', ''].forEach(function (c) { csEl(hr, 'th', c); });
    var tb = csEl(tbl, 'tbody');
    rows.forEach(function (r) {
      var tr = csEl(tb, 'tr');
      csEl(tr, 'td', r.startedAt || ''); csEl(tr, 'td', r.staff || ''); csEl(tr, 'td', r.customer || ''); csEl(tr, 'td', r.organization || '');
      csEl(tr, 'td', r.reason + (r.sensitiveAllowed ? ' [sensitive allowed]' : ''));
      csEl(tr, 'td', r.state + (r.endedReason ? ' (' + r.endedReason + ')' : ''));
      var act = csEl(tr, 'td');
      if (r.state === 'active') { var b = csEl(act, 'button', 'End', 'btn btn-secondary'); b.type = 'button'; b.addEventListener('click', function () { csVaEnd(r.id); }); }
    });
  });
}
function csVaEnd(id) {
  if (!csAsk('End this support session now?')) return;
  csCall('POST', CA + '/sessions/' + encodeURIComponent(id) + '/end', {}).then(function (d) {
    if (!d.success) csFlash(csId('cs-va-out'), 'bad', csErr(d));
    csVaSessions();
  });
}

/* ---------- history ---------- */
function csHistoryForPicked() { csHistory(cs.site ? cs.site.id : ''); }
function csHistory(siteId) {
  var out = csId('cs-history-out'); csClear(out); csEl(out, 'div', 'Loading...', 'csx-hint');
  csCall('GET', CS + '/assignments' + (siteId ? '?siteId=' + encodeURIComponent(siteId) : '')).then(function (d) {
    csClear(out);
    var rows = d && d.success ? (d.data || []) : null;
    if (!rows) return csFlash(out, 'bad', csErr(d));
    if (!rows.length) { csEl(out, 'div', 'No site has been assigned yet.', 'csx-empty'); return; }
    var wrap = csEl(out, 'div', null, 'csx-scroll'), tbl = csEl(wrap, 'table'), thead = csEl(tbl, 'thead'), hr = csEl(thead, 'tr');
    ['When', 'Site', 'From', 'To', 'By', 'Reason'].forEach(function (c) { csEl(hr, 'th', c); });
    var tb = csEl(tbl, 'tbody');
    rows.forEach(function (r) {
      var tr = csEl(tb, 'tr');
      csEl(tr, 'td', r.created_at || ''); csEl(tr, 'td', r.site_name || r.site_id);
      csEl(tr, 'td', r.from_organization_name || r.from_organization_id); csEl(tr, 'td', r.to_organization_name || r.to_organization_id);
      csEl(tr, 'td', r.assigned_by || ''); csEl(tr, 'td', r.reason || '');
    });
  });
}
var CS_PREFILL = __PREFILL__;
(function () {
  var t = '__TAB__';
  if (t === 'history') csHistory('');
  if (t === 'viewas') csVaLoad();
  if (t === 'status') csAttentionLoad();
  // Opened from a staff organization page: the organization is already chosen (create, assign and view-as pick the same way a search result does).
  if (CS_PREFILL && (t === 'create' || t === 'assign' || t === 'viewas' || t === 'status') && csId('cs-picked-' + t)) csPick(t, { organizationId: CS_PREFILL.organizationId, userId: '', label: CS_PREFILL.label });
})();
`;

export async function renderStaffCustomerSitesPage(env, admin, { canRead = true, canCreate = false, canAssign = false, canViewAs = false, tab = "", prefill = null } = {}) {
  const wanted = ["create", "assign", "status", "history", "viewas"].includes(tab) ? tab : "";
  const available = [canCreate ? "create" : null, canAssign ? "assign" : null, canRead ? "history" : null, canRead ? "status" : null, canViewAs ? "viewas" : null].filter(Boolean);
  const first = available.includes(wanted) ? wanted : (available[0] || "history");
  const bindingsLink = (await hasPermission(env, admin, "platform", "platform_host_bindings", "read").catch(() => false))
    ? `<p class="csx-hint" style="margin:0 0 12px">Related: <a href="/platform/host-bindings">Host bindings</a> - serve a site from a platform domain.</p>` : "";
  const tabBtn = (id, label) => `<button type="button" role="tab" aria-selected="${id === first}" aria-controls="cs-panel-${id}" class="csx-tab${id === first ? " is-on" : ""}" id="cs-tab-${id}"${onClick("csTab", [id])}>${h(label)}</button>`;
  const tabs = [canCreate ? tabBtn("create", "Create a site") : "", canAssign ? tabBtn("assign", "Assign a site") : "", canRead ? tabBtn("status", "Sites and status") : "", canRead ? tabBtn("history", "History") : "", canViewAs ? tabBtn("viewas", "View as customer") : ""].join("");
  const note = !canCreate && !canAssign && !canViewAs ? `<div class="csx-flash">You have read-only access: you can see the assignment history and where each site stands. Creating sites needs the <code>customer_sites</code> create permission and assigning needs update.</div>` : "";
  const script = SCRIPT
    .replace("__TEXT__", () => JSON.stringify(TEXT))
    .replace("__PREFILL__", () => (prefill && prefill.organizationId ? JSON.stringify({ organizationId: String(prefill.organizationId), label: String(prefill.label || prefill.organizationId) }).replace(/</g, "\\u003c") : "null"))
    .replace("__CAN__", () => JSON.stringify({ create: !!canCreate }))
    .replace("__TAB__", () => first);
  return renderShell({
    title: "Customer sites", activeKey: "platform-customer-sites", admin, env,
    bodyHtml: `<style>${PAGE_STYLE}</style><div class="csx">
      <div class="csx-hero"><div class="csx-hero-ic">${ICON}</div><div><h1>Customer sites</h1>
      <p>Create a site for any customer with everything they get themselves, set it up and put it live, see why one is not live, and move a site to another customer's organization at any time. Every action asks for a written reason, is checked before anything changes, and is recorded in the audit log under your name.${canViewAs ? " You can also open a customer's dashboard as them for a short, audited support session." : ""}</p></div></div>
      ${bindingsLink}${note}
      <div class="csx-tabs" role="tablist">${tabs}</div>
      ${canCreate ? createPanel(first === "create") : ""}${canAssign ? assignPanel(first === "assign") : ""}${canRead ? statusPanel(first === "status", canCreate) : ""}${canRead ? historyPanel(first === "history") : ""}${canViewAs ? viewAsPanel(first === "viewas") : ""}
    </div><script nonce="${nonceToken()}">${script}</script>`
  });
}
