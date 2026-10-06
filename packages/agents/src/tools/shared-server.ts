/**
 * The shared read server (ruling 178): the reads no lane owns, which the desk makes before routing
 * and any lane may make at any time (./shared-reads.ts). A lane is given the whole server and sees
 * only its own conversation (`singleFileView`).
 *
 * Every tool reads a frozen copy of the case files it is shown (`readViewOf`), so nothing here can
 * change a file, and every answer names its source: the case file ids it read.
 *
 * Lifted from handyservices-app `server/comms-v2/mcp/shared-server.ts`. Its board reads (the Handy
 * Desk's cards, for the ask agent) stayed behind with the board they read.
 */
import { type CaseFile, type CaseFileStore } from '@handy-os/desk';
import { frozenCopy, type ToolSpec } from './servers';
import { SHARED_READ_TOOLS, type SharedReadBase, type SharedReadSources } from './shared-reads';

/** What a shared tool may see of the case files: frozen copies, looked up on each call. */
export interface CaseFileReadView {
  live: boolean;
  all(): CaseFile[];
  get(id: string): CaseFile | null;
}

export interface SharedReadContext extends SharedReadBase {
  files: () => Promise<CaseFileReadView>;
}

/**
 * The shared read context one lane's pass is given: this conversation only, and the readers behind
 * the `§mcp` "Shared reads" rows.
 */
export function laneSharedContext(file: () => CaseFile, sources: SharedReadSources = {}): SharedReadContext {
  return { files: async () => singleFileView(file), ...sources };
}

/** A read view over a store: every file handed out is a frozen copy. */
export function readViewOf(store: Pick<CaseFileStore, 'all' | 'get'>, live: boolean): CaseFileReadView {
  return {
    live,
    all: () => store.all().map((f) => frozenCopy(f)),
    get: (id) => {
      const f = id ? store.get(id) : null;
      return f ? frozenCopy(f) : null;
    },
  };
}

/** A read view over one case file only: what a desk lane is shown of the board. */
export function singleFileView(file: () => CaseFile): CaseFileReadView {
  return {
    live: false,
    all: () => [frozenCopy(file())],
    get: (id) => (id === file().id ? frozenCopy(file()) : null),
  };
}

/** Everything the shared read server carries: the `§mcp` "Shared reads" rows. */
export const SHARED_TOOLS: readonly ToolSpec<SharedReadContext>[] = [...SHARED_READ_TOOLS];
