// Run bookkeeping for control-plane database backups. `at` is a UTC "YYYY-MM-DD HH:MM:SS" string.
export const failStaleRuns = (env, at) => env.LUMMET_DB.prepare(`UPDATE control_plane_backups SET status = 'failed', error_message = 'interrupted before it finished', completed_at = CURRENT_TIMESTAMP
  WHERE status = 'running' AND created_at <= datetime(?, '-30 minutes')`).bind(at).run().then(() => {});
export const findBusyRun = (env, at) => env.LUMMET_DB.prepare(`SELECT id FROM control_plane_backups WHERE status = 'running' AND created_at > datetime(?, '-10 minutes') LIMIT 1`).bind(at).first();
export const findRecentFailure = (env, at, minutes) => env.LUMMET_DB.prepare(`SELECT id FROM control_plane_backups WHERE status = 'failed' AND completed_at > datetime(?, ?) LIMIT 1`).bind(at, `-${Number(minutes)} minutes`).first();
