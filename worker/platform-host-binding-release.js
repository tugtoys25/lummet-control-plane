// Releases a deleted site's platform host bindings (migration 0116). Called from the existing `stop_routing` teardown step, so
// the site's routes stop first and no new step or job shape is added. Only the route and DNS record the binding itself created
// are deleted; a route or record that existed before is left alone. The site is going away, so its primary address is not
// restored and nothing is redeployed. A provider failure throws, so the durable teardown job retries it like any other step.
import * as repo from "./repositories/platform-host-bindings.js";

const gone = /not found|does not exist|10007/i;

export async function releaseBindingsForSite(infra, env, siteId) {
  let released = 0;
  // Runs on every site deletion. If migration 0116 has not been applied yet the table is missing: that means no bindings, never a failed deletion.
  let live;
  try { live = await repo.list(env, { siteId, includeRemoved: false, limit: 500 }); }
  catch (e) { if (/no such table|does not exist/i.test(String(e?.message))) return 0; throw e; }
  for (const b of live) {
    if (b.route_created && b.route_id) {
      try { await infra.deleteWorkerRoute(env, b.route_id, { zoneId: b.zone_id }); }
      catch (e) { if (!gone.test(String(e?.message))) throw new Error(`host binding route ${b.hostname}: ${String(e?.message || e).slice(0, 160)}`); }
    }
    if (b.dns_created && b.dns_record_id) {
      try { await infra.deleteDnsRecord(env, b.zone_id, b.dns_record_id); }
      catch (e) { if (!gone.test(String(e?.message))) throw new Error(`host binding DNS ${b.hostname}: ${String(e?.message || e).slice(0, 160)}`); }
    }
    await repo.update(env, b.id, { status: "removed", removed_at: new Date().toISOString(), route_id: null, dns_record_id: null, last_error: "released: site deleted" });
    released++;
  }
  return released;
}
