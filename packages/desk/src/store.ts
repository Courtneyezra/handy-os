/**
 * Where case files live in process. The stub door runs the desk in process, so its store is a Map.
 * The worker's store is the durable one over the database (database-store.ts): a read there is a
 * query in a business's transaction, so it is its own set of calls and not this interface, and it
 * keeps the same rules. The one cross-file rule lives here: a person with an open file
 * has their turn appended there, never a second file opened: a further job while a conversation is
 * open joins it (Contract 2). A file is open until its job is booked or done (case-file.ts
 * CLOSED_STAGES); after that the person's next turn opens a new file, with no job type, location or
 * quote of its own yet, because it is a new job, which starts from the Person (person-context.ts:
 * the closed one's job, quote and booking come along as context). A file at `quoted` or `accepted`
 * stays open: that quote is still being decided or waiting on a date, so a message then belongs to
 * it, until a quoted one goes 30 days with no acceptance (the watch skill).
 *
 * Every store hands back files in the Conversation's current shape: a durable store reads a row
 * written before held items through case-file.ts `upgradeCaseFile`, so no row is migrated.
 *
 * A file is changed in place, so whoever changes one puts it again afterwards: the gateway does
 * after every turn, clock pass and age. The memory store needs nothing from that; a durable store
 * writes what it is handed.
 */
import { refuseProductionHost } from '@handy-os/contracts';
import { isClosed, type CaseFile } from './case-file';

export interface CaseFileStore {
  get(id: string): CaseFile | null;
  /** The open file (not booked or done) a person is a party on, newest first. */
  findOpenFor(personId: string): CaseFile | null;
  put(file: CaseFile): void;
  all(): CaseFile[];
  clear(): void;
  /**
   * Drops one file for good (the test contact reset, test-contact/reset.ts): it leaves the store, and
   * a later put of that id is ignored, so a turn or a clock pass already running on the file cannot
   * write it back. A durable store deletes no row here; the reset deletes the rows itself.
   */
  forget(id: string): void;
}

/** The one reading of `findOpenFor`, shared by every store: not closed, the person a party, newest opened first. */
export function newestOpenFor(files: Iterable<CaseFile>, personId: string): CaseFile | null {
  const open = Array.from(files).filter(
    (f) => !isClosed(f.stage) && f.parties.some((p) => p.personId === personId),
  );
  open.sort((a, b) => Date.parse(b.openedAt) - Date.parse(a.openedAt));
  return open[0] ?? null;
}

export class MemoryCaseFileStore implements CaseFileStore {
  private files = new Map<string, CaseFile>();
  private forgotten = new Set<string>();
  constructor() {
    refuseProductionHost('the memory case file store');
  }
  get(id: string): CaseFile | null {
    return this.files.get(id) ?? null;
  }
  findOpenFor(personId: string): CaseFile | null {
    return newestOpenFor(this.files.values(), personId);
  }
  put(file: CaseFile): void {
    if (!this.forgotten.has(file.id)) this.files.set(file.id, file);
  }
  all(): CaseFile[] {
    return Array.from(this.files.values());
  }
  clear(): void {
    this.files.clear();
    this.forgotten.clear();
  }
  forget(id: string): void {
    this.files.delete(id);
    this.forgotten.add(id);
  }
}
