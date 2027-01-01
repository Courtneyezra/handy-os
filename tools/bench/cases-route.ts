/** The bench's Mark bad routes: what the playground may write to the cases folder, and who may ask. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { SKILL_IDS } from '@handy-os/contracts';
import type { JourneyInspection } from '../conversations/inspection';
import { SCENARIOS_DIR } from '../conversations/scenario';
import { JOURNEY_IDS } from './journeys';
import {
  customerTurnsUpTo,
  listCases,
  PICKABLE_TOOLS,
  replayOfJourney,
  saveCase,
  SaveRefused,
  TICKS,
  type Replay,
  type Tick,
} from '../harness/save-case';

export interface CasesDeps {
  casesDir: string;
  /** The bench's own origin, as the page is served (`BENCH_ORIGIN`). */
  origin: string;
  /**
   * The recorded chat a request names: a live customer's, or one path of a scripted journey with the
   * numbers of the turns the runner played on it.
   */
  sourceOf(source: { phone: string } | { journey: string; path: number }): Promise<
    | {
        inspection: JourneyInspection;
        played?: number[];
        /** A household chat's replay, read once the marked turn's start is known. */
        household?: (markedAt: Date) => Replay;
      }
    | undefined
  >;
  /** A live customer sent a photo, video or voice note, which a saved case cannot replay. */
  hasMedia(phone: string): boolean;
  scenariosDir?: string;
  /** Where each saved case stands in git; absent, every readable case is just saved. */
  stateOf?: (id: string) => 'saved' | 'fix_open' | 'fixed';
  /** Files the case's fix after a save, given its id and file path only. */
  onSave?: (id: string, file: string) => Promise<void>;
}

/** The curated journey whose prefix keeps its silence by a rule Mark bad does not replay yet. */
const UNSUPPORTED_JOURNEYS: readonly string[] = ['134-stop-and-unsubscribe'];

const refuse = (status: number, error: string, reason?: string) =>
  Response.json({ error, ...(reason ? { reason } : {}) }, { status });

const isTick = (t: unknown): t is Tick =>
  !!t &&
  typeof t === 'object' &&
  typeof (t as Tick).id === 'string' &&
  ((t as Tick).value === undefined || typeof (t as Tick).value === 'string');

export async function casesRoute(request: Request, deps: CasesDeps): Promise<Response> {
  if (request.method === 'GET')
    return Response.json({
      ticks: TICKS,
      skills: SKILL_IDS,
      tools: PICKABLE_TOOLS,
      cases: listCases(deps.casesDir, deps.stateOf),
    });
  if (request.method !== 'POST') return refuse(405, 'Only GET and POST.', 'method');
  // Only the page the bench itself serves may ask for a file: its origin exactly, which a browser always names on a POST.
  if (request.headers.get('origin') !== deps.origin) return refuse(403, 'Not the bench page.', 'origin');
  if (request.headers.get('content-type')?.split(';')[0]!.trim().toLowerCase() !== 'application/json')
    return refuse(415, 'Send JSON.', 'content_type');
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const turn = body?.turn;
  const source: { journey: string; path: number } | { phone: string } | null =
    JOURNEY_IDS.some((id) => id === body?.journey) && Number.isInteger(body?.path)
      ? { journey: body!.journey as string, path: body!.path as number }
      : typeof body?.phone === 'string'
        ? { phone: body.phone }
        : null;
  if (
    !body ||
    !source ||
    !Number.isInteger(turn) ||
    (turn as number) < 1 ||
    typeof body.note !== 'string' ||
    (body.goodReply !== undefined && typeof body.goodReply !== 'string') ||
    !Array.isArray(body.ticks) ||
    !body.ticks.every(isTick)
  )
    return refuse(400, 'The request is not a Mark bad form.', 'shape');
  if ('journey' in source && UNSUPPORTED_JOURNEYS.includes(source.journey))
    return refuse(
      422,
      'This journey cannot be saved as a case yet: its replay is not supported.',
      'unsupported',
    );
  const found = await deps.sourceOf(source);
  if (!found) return refuse(404, 'No recorded chat to save from.', 'no_source');
  const { inspection } = found;
  if ('phone' in source && deps.hasMedia(source.phone))
    return refuse(
      422,
      'This chat has a photo, video or voice note that a saved case cannot replay. Mark a chat without one.',
      'media',
    );
  try {
    let replay: Replay | undefined;
    if ('journey' in source) {
      const file = join(deps.scenariosDir ?? SCENARIOS_DIR, `${source.journey}.yaml`);
      if (!existsSync(file)) return refuse(404, 'No such journey.', 'no_source');
      replay = replayOfJourney(
        parseYaml(readFileSync(file, 'utf8')),
        source.path,
        (found.played ?? []).slice(0, turn as number),
      );
    }
    const turns = customerTurnsUpTo(inspection, turn as number);
    if (found.household) replay = found.household(turns.at(-1)!.at);
    const saved = saveCase(
      {
        turns,
        replay,
        note: body.note,
        goodReply: body.goodReply as string | undefined,
        ticks: body.ticks,
        confirmedInvented: body.confirmedInvented === true,
      },
      deps.casesDir,
    );
    await deps.onSave?.(saved.id, join(deps.casesDir, `${saved.id}.yaml`));
    return Response.json({ id: saved.id, cases: listCases(deps.casesDir, deps.stateOf) });
  } catch (error) {
    if (error instanceof SaveRefused)
      return Response.json(
        { error: error.message, reason: error.reason, leftovers: error.leftovers },
        { status: 422 },
      );
    throw error;
  }
}
