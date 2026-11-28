// =====================================================
// NEW ORGANIZATION: lets one account own more than one organization.
// Calls the existing POST /api/organizations, then switches to the new organization.
// Trial rules are unchanged: a free trial is once per owner (see the billing page).
// =====================================================
import { escapeHtml } from "../customer-layout.js";
import { nonceToken } from "../../csp.js";

export function renderNewOrganizationPage({ ownedCount = 0, limit = 10 } = {}) {
  const full = ownedCount >= limit;
  return `
    <h1>New organization</h1>
    <p class="subtitle">Each organization has its own sites, members and billing. You stay the owner of every organization you create.</p>
    <div class="card">
      ${full
        ? `<p>You already own ${escapeHtml(String(ownedCount))} organizations, which is the limit for one account. Delete one you no longer need from <a href="/app/account">Account</a>, or contact support.</p>`
        : `<form id="neworg-form">
        <label for="neworg-name">Organization name</label>
        <input id="neworg-name" name="name" type="text" maxlength="120" required autocomplete="off" style="max-width:420px;width:100%;">
        <p style="font-size:13px;color:var(--text-dim);">A free trial is available once per owner. If you have already used yours on another organization, choose a plan from Billing after creating this one.</p>
        <p id="neworg-msg" style="font-size:13px;min-height:1.2em;"></p>
        <button class="btn btn-primary" type="submit" id="neworg-btn">Create organization</button>
        <a class="btn" href="/app/overview">Cancel</a>
      </form>`}
    </div>
    <script nonce="${nonceToken()}">
      (function () {
        var form = document.getElementById('neworg-form');
        if (!form) return;
        var ERR = { name_required: 'Enter a name for the organization.', organization_limit_reached: 'You have reached the limit of organizations for one account.' };
        form.addEventListener('submit', function (e) {
          e.preventDefault();
          var msg = document.getElementById('neworg-msg'), btn = document.getElementById('neworg-btn');
          btn.disabled = true; msg.textContent = '';
          fetch('/api/organizations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: document.getElementById('neworg-name').value }) })
            .then(function (r) { return r.json(); })
            .then(function (d) {
              if (!d.success) { btn.disabled = false; msg.style.color = 'var(--danger, red)'; msg.textContent = ERR[d.error] || String(d.error || 'Could not create the organization').replace(/_/g, ' '); return; }
              fetch('/api/organizations/' + encodeURIComponent(d.organizationId) + '/switch', { method: 'POST' })
                .catch(function () {}).then(function () { location.href = '/app/overview?org=' + encodeURIComponent(d.organizationId); });
            })
            .catch(function () { btn.disabled = false; msg.textContent = 'Could not create the organization.'; });
        });
      })();
    </script>`;
}
