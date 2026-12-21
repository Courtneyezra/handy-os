import { DatabaseSync } from 'node:sqlite';

// Only the owner can authorise a send or acceptance. A failed connection may retain a stale
// deadline, but an owner read with no visible duty must not expose the previous view.
export function openIncumbentWatch(file: string) {
  const store = new DatabaseSync(file);
  store.exec(`
    CREATE TABLE IF NOT EXISTS observation (
      business TEXT NOT NULL, report TEXT NOT NULL, sampled_at TEXT NOT NULL,
      owner_read TEXT NOT NULL, last_owner_due TEXT,
      PRIMARY KEY (business, report)
    ) STRICT
  `);
  const read = store.prepare(`
    SELECT sampled_at, owner_read, last_owner_due FROM observation WHERE business = ? AND report = ?
  `);
  // At the same sample time, no visible duty takes precedence over a delayed success.
  const observe = store.prepare(`
    INSERT INTO observation VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (business, report) DO UPDATE SET
      sampled_at = excluded.sampled_at, owner_read = excluded.owner_read,
      last_owner_due = CASE WHEN excluded.owner_read = 'read_failed' THEN observation.last_owner_due
                          ELSE excluded.last_owner_due END
    WHERE excluded.sampled_at > observation.sampled_at OR (
      excluded.sampled_at = observation.sampled_at AND
      (observation.owner_read <> 'not_visible' OR excluded.owner_read = 'not_visible')
    )
  `);
  return {
    read: (business: string, report: string) => read.get(business, report) ?? null,
    async sample(
      business: string,
      report: string,
      at: string,
      readOwner: () => Promise<{ due: string | null } | null>,
    ) {
      let owner: { due: string | null } | null;
      try {
        owner = await readOwner();
      } catch (error) {
        observe.run(business, report, at, 'read_failed', null);
        throw error;
      }
      observe.run(business, report, at, owner ? 'read' : 'not_visible', owner?.due ?? null);
      if (!owner) return null;
      return read.get(business, report) ?? null;
    },
    close: () => store.close(),
  };
}
