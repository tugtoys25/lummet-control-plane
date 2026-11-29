// Test helper: an in-memory ADS_DB built from migrations-ads/*.sql. The whole file is executed at once because the control-plane
// shim's statement splitter cannot read CREATE TRIGGER ... BEGIN ... END bodies.
// db.batch() is made behave like D1's: a batch is ONE transaction (all statements or none), and two batches never interleave.
// The base shim runs batch statements one by one with awaits in between, which would let concurrent batches mix and would hide (or invent)
// double-spend problems in the money tests.
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestDb } from './d1-shim.js';
const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'migrations-ads');
export function createAdsDb() {
  const db = createTestDb();
  for (const f of readdirSync(DIR).filter((x) => x.endsWith('.sql')).sort()) db._exec(readFileSync(join(DIR, f), 'utf-8'));
  let queue = Promise.resolve();
  db.batch = (statements) => {
    const run = queue.then(async () => {
      db._exec('BEGIN');
      try {
        const results = [];
        for (const stmt of statements) results.push(/^\s*(select|with)\b/i.test(stmt._sql || '') ? await stmt.all() : await stmt.run());
        db._exec('COMMIT');
        return results;
      } catch (e) { db._exec('ROLLBACK'); throw e; }
    });
    queue = run.catch(() => {});
    return run;
  };
  return db;
}
