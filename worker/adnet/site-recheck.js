// Partner Ads: the daily re-check of sites we do not host. A proof that was true once can stop being true (the DNS record is removed, the site moves host), so each
// method that ever passed is looked at again about once a day, a few sites per tick. One failed look changes nothing (DNS has blips); three in a row with nothing else still
// passing means the proof is lost: staff are told once, and with site_proof_recheck_action = disable the site is switched off so no new visit counts until it proves itself again.
import * as repo from "../repositories/adnet-site-proof.js";
import { runProof } from "./site-proof.js";
import { notify } from "./staff-notice-write.js";

export async function recheckProofs(env, db, settings, { limit = 8 } = {}) {
  const out = { checked: 0, lost: 0, disabled: 0 };
  const due = await repo.recheckDue(db, limit);
  for (const row of due) {
    out.checked += 1;
    const site = { id: row.site_id, host: row.host, name: row.name };
    const r = await runProof(env, db, site, row.method, { baseUrl: settings.ads_base_url }).catch(() => null);
    if (!r || r.ok) continue;
    if (!(await repo.proofLost(db, row.site_id))) continue;
    if (await repo.markProofLost(db, row.site_id)) {
      out.lost += 1;
      const disable = settings.site_proof_recheck_action === "disable";
      const disabled = disable ? await repo.disableForLostProof(db, row.site_id) : false;
      if (disabled) out.disabled += 1;
      const owner = await repo.ownerOf(db, row.site_id).catch(() => null);
      if (owner?.owner_partner_id) await repo.notifyPartner(db, { id: `proof-lost:${row.site_id}:${new Date().toISOString().slice(0, 10)}`, partnerId: owner.owner_partner_id, kind: "site.proof_lost", title: `We can no longer find your ownership proof: ${row.host}`, body: `Put the DNS record, file or meta tag back and press Check now in My sites.${disabled ? " Promotion on this site is paused until then." : ""}` }).catch(() => {});
      await notify(db, settings, { id: `proof-lost:${row.site_id}:${new Date().toISOString().slice(0, 10)}`, kind: "feed.proof_lost", token: "sites", title: `Ownership proof is gone: ${row.name}`, body: `${row.host} failed three daily checks in a row.${disabled ? " The site was switched off." : " It keeps working until staff decide."}`, link: `/platform/ads/sites/${row.site_id}` });
    }
  }
  return out;
}

/** A weekly nudge to the partner who added a site and never proved control. One notice per site and week (the id carries the week, so a repeat tick writes nothing). */
export async function remindOwners(db, settings, { now = Date.now() } = {}) {
  if (settings.partner_sites_enabled !== "on" || settings.site_proof_reminders === "off") return { reminded: 0 };
  const week = Math.floor(now / (7 * 86400000));
  let reminded = 0;
  for (const s of await repo.unprovenOwnedSites(db)) {
    await repo.notifyPartner(db, { id: `proof-remind:${s.id}:${week}`, partnerId: s.owner_partner_id, kind: "site.proof_reminder", title: `Prove you own ${s.host}`, body: "Your site is waiting. Put a DNS record, a text file, a meta tag or the one-line snippet on it, then press Check now in My sites." }).then((r) => { if (Number(r?.meta?.changes || 0) === 1) reminded += 1; }).catch(() => {});
  }
  return { reminded };
}
