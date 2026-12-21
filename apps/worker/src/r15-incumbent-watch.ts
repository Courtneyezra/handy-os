import { DatabaseSync } from 'node:sqlite';

// The observer checkpoint is operational evidence, not a second duty register. Only the owner can
// authorise a send or acceptance; the last observed deadline is explicitly stale when a read fails.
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
  const observe = store.prepare(`
    INSERT INTO observation VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (business, report) DO UPDATE SET
      sampled_at = excluded.sampled_at, owner_read = excluded.owner_read,
      last_owner_due = CASE WHEN excluded.owner_read = 'read' THEN excluded.last_owner_due
                          ELSE observation.last_owner_due END
    WHERE excluded.sampled_at >= observation.sampled_at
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
      if (!owner) return null;
      observe.run(business, report, at, 'read', owner.due);
      return read.get(business, report) ?? null;
    },
    close: () => store.close(),
  };
}
