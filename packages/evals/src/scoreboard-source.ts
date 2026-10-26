/**
 * The founder's scoreboard page (`GET /v1/founder/evals`): the evaluation harness's latest run per
 * tier, read back from wherever the harness kept it. The source is a seam, `ScoreboardSource`, so the
 * API names no vendor:
 *
 *   langfuseScoreboards   the runs the harness published, one trace each: its root span named
 *                         `EVAL_HARNESS_TRACE`, tagged with the tier, its output the scoreboard, read
 *                         through Langfuse's v2 observations API (its v3 traces API is retired).
 *                         Configured by `LANGFUSE_*`
 *   directoryScoreboards  the `scoreboard.json` the harness writes beside each run, under a results
 *                         directory (`<dir>/<runId>/scoreboard.json`). Configured by
 *                         `HANDY_EVAL_RESULTS_DIR`
 *
 * A scoreboard is held to the contract's schema before it is shown; one that does not parse is
 * passed over, never repaired. Nothing here writes, and a failed read says only what failed: never a
 * key and never a response body.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  EVAL_HARNESS_TRACE,
  EVAL_TIERS,
  EvalScoreboard,
  type EvalScoreboardView,
  type EvalTier,
} from '@handy-os/contracts';
import { langfuseConfig, type Fetch, type LangfuseConfig } from './langfuse-export';

/** Where the scoreboard page reads the harness's runs from. */
export interface ScoreboardSource {
  readonly kind: 'langfuse' | 'directory';
  /** The tier's latest run, or null when it has none yet. */
  latest(tier: EvalTier): Promise<EvalScoreboard | null>;
}

/** The environment variable that names a results directory. */
export const EVAL_RESULTS_DIR_ENV = 'HANDY_EVAL_RESULTS_DIR';

/** How far back a tier's latest run is looked for. */
export const SCOREBOARD_WINDOW_DAYS = 14;

/** The runs read a page at a time, and at most this many pages: a fortnight of runs fits in one. */
export const SCOREBOARD_PAGE = 100;
const SCOREBOARD_PAGES = 5;

/** How long one request to Langfuse may take before the page says it could not be read. */
export const SCOREBOARD_TIMEOUT_MS = 5_000;

/** The reason the page gives when nothing is configured. One line, naming what to set. */
export const NO_SCOREBOARD_SOURCE = `No scoreboard source is configured: set LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY, or ${EVAL_RESULTS_DIR_ENV}.`;

/** A scoreboard of this tier, or null when the value is not one. */
function scoreboardOf(value: unknown, tier: EvalTier): EvalScoreboard | null {
  const parsed = EvalScoreboard.safeParse(value);
  return parsed.success && parsed.data.tier === tier ? parsed.data : null;
}

/** The later of two runs: by when it ended, then by its id so the answer never depends on order. */
const later = (a: EvalScoreboard, b: EvalScoreboard): EvalScoreboard => {
  const diff = Date.parse(a.endedAt) - Date.parse(b.endedAt);
  if (diff !== 0 && !Number.isNaN(diff)) return diff > 0 ? a : b;
  return a.runId >= b.runId ? a : b;
};

/** The runs in a results directory: every `<dir>/<run id>/scoreboard.json` that parses. */
export function directoryScoreboards(dir: string): ScoreboardSource {
  const root = path.resolve(dir);
  return {
    kind: 'directory',
    latest: async (tier) => {
      let entries: Array<{ name: string; isDirectory(): boolean }>;
      try {
        entries = await fs.readdir(root, { withFileTypes: true });
      } catch {
        throw new Error(`The results directory ${dir} could not be read.`);
      }
      let best: EvalScoreboard | null = null;
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        let raw: string;
        try {
          raw = await fs.readFile(path.join(root, entry.name, 'scoreboard.json'), 'utf8');
        } catch {
          continue;
        }
        let value: unknown;
        try {
          value = JSON.parse(raw);
        } catch {
          continue;
        }
        const board = scoreboardOf(value, tier);
        if (board) best = best ? later(best, board) : board;
      }
      return best;
    },
  };
}

/** The fetch this source asks with: Langfuse's, with the signal that times a request out. */
export type ScoreboardFetch = (
  url: string,
  init: Parameters<Fetch>[1] & { signal?: AbortSignal },
) => ReturnType<Fetch>;

interface ObservationsPage {
  data?: Array<{ output?: unknown }>;
  meta?: { cursor?: string | null };
}

/**
 * The runs the harness published to Langfuse, read through its v2 observations API: the runs' root
 * spans of the tier from the last fortnight, the latest by when it ended. GET only.
 */
export function langfuseScoreboards(
  config: LangfuseConfig,
  fetchImpl: ScoreboardFetch = fetch as unknown as ScoreboardFetch,
  options: { timeoutMs?: number; now?: () => number } = {},
): ScoreboardSource {
  const auth = `Basic ${Buffer.from(`${config.publicKey}:${config.secretKey}`).toString('base64')}`;
  const timeoutMs = options.timeoutMs ?? SCOREBOARD_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  return {
    kind: 'langfuse',
    latest: async (tier) => {
      const since = new Date(now() - SCOREBOARD_WINDOW_DAYS * 86_400_000).toISOString();
      const filter = JSON.stringify([
        { type: 'string', column: 'name', operator: '=', value: EVAL_HARNESS_TRACE },
        { type: 'arrayOptions', column: 'tags', operator: 'any of', value: [tier] },
        { type: 'datetime', column: 'startTime', operator: '>=', value: since },
      ]);
      let best: EvalScoreboard | null = null;
      let cursor: string | null = null;
      for (let page = 0; page < SCOREBOARD_PAGES; page++) {
        const query = new URLSearchParams({ fields: 'core,io', limit: String(SCOREBOARD_PAGE), filter });
        if (cursor) query.set('cursor', cursor);
        let res: Awaited<ReturnType<Fetch>>;
        try {
          res = await fetchImpl(`${config.baseUrl}/api/public/v2/observations?${query}`, {
            method: 'GET',
            headers: { Authorization: auth },
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch (error) {
          const timedOut = error instanceof Error && error.name === 'TimeoutError';
          // The cause is the transport's own error: it carries the URL, never the Authorization header.
          throw new Error(timedOut ? 'Langfuse did not answer in time.' : 'Langfuse could not be reached.', {
            cause: error,
          });
        }
        if (!res.ok) throw new Error(`Langfuse observations answered ${res.status}; the body is not kept.`);
        let body: ObservationsPage;
        try {
          body = JSON.parse(await res.text()) as ObservationsPage;
        } catch {
          throw new Error('Langfuse observations answered with something that is not JSON.');
        }
        for (const observation of body.data ?? []) {
          // The v2 API returns an output as the raw string it was sent as.
          let output = observation.output;
          if (typeof output === 'string') {
            try {
              output = JSON.parse(output) as unknown;
            } catch {
              continue;
            }
          }
          const board = scoreboardOf(output, tier);
          if (board) best = best ? later(best, board) : board;
        }
        cursor = body.meta?.cursor ?? null;
        if (!cursor) break;
      }
      return best;
    },
  };
}

/** The scoreboard page: the latest run of each tier, in the contract's order, or why there is none. */
export async function scoreboardView(source: ScoreboardSource | null): Promise<EvalScoreboardView> {
  if (!source)
    return {
      source: 'none',
      tiers: EVAL_TIERS.map((tier) => ({ tier, latest: null })),
      unavailable: NO_SCOREBOARD_SOURCE,
    };
  const reads = await Promise.allSettled(EVAL_TIERS.map((tier) => source.latest(tier)));
  const failed = reads.find((read) => read.status === 'rejected');
  return {
    source: source.kind,
    tiers: EVAL_TIERS.map((tier, i) => {
      const read = reads[i]!;
      return { tier, latest: read.status === 'fulfilled' ? read.value : null };
    }),
    unavailable: failed
      ? failed.reason instanceof Error
        ? failed.reason.message
        : 'The scoreboard source could not be read.'
      : null,
  };
}

/**
 * The source the environment configures: Langfuse when its keys are set, otherwise the results
 * directory `HANDY_EVAL_RESULTS_DIR` names, otherwise none.
 */
export function scoreboardSourceFrom(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl?: ScoreboardFetch,
): ScoreboardSource | null {
  const langfuse = langfuseConfig(env);
  if ('config' in langfuse) return langfuseScoreboards(langfuse.config, fetchImpl);
  const dir = env[EVAL_RESULTS_DIR_ENV]?.trim();
  return dir ? directoryScoreboards(dir) : null;
}
