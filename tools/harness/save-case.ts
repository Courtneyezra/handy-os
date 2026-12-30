/**
 * Mark bad on the playground: a turn staff judged wrong, saved as a golden scenario that fails until
 * the desk is fixed (HAO-1855, part playground-save-case). The words are rewritten with from-bench's
 * rewriter and the file is scanned with its leftover scan before anything is written.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parse as parseYaml, stringify } from 'yaml';
import { LEAD_TOOLS, SKILL_IDS } from '@handy-os/contracts';
import type { JourneyInspection } from '../conversations/inspection';
import { parseCheck, ScenarioFile, SCENARIOS_DIR } from '../conversations/scenario';
import {
  decodedOutput,
  HOUSE_TURN_CHECKS,
  londonIso,
  newRewriteState,
  nextScenarioNumber,
  rewriteDetails,
  scanForLeftovers,
  type Leftover,
} from './from-bench';

/** Each tick on the Mark bad form writes one check; `needs` says what the person picks beside it. */
export const TICKS = [
  { id: 'wrong_skill', label: 'Wrong skill: the skill that should have acted', needs: 'skill' },
  { id: 'no_tool', label: 'Should not have used a tool', needs: 'tool' },
  { id: 'tool', label: 'Should have used a tool', needs: 'tool' },
  { id: 'quote', label: 'Should have quoted', needs: null },
  { id: 'questions', label: 'Too many questions', needs: null },
  { id: 'dropped', label: 'Left the customer waiting', needs: null },
] as const;
/** The tools a pick may name: the lead agent's, the only ones the `tool:` and `no_tool:` checks can see. */
export const PICKABLE_TOOLS: readonly string[] = LEAD_TOOLS;
export type TickId = (typeof TICKS)[number]['id'];

const PLAIN_TICK_CHECK: Partial<Record<TickId, string>> = {
  quote: 'quote_drafted',
  questions: 'max_questions:1',
  dropped: 'not_dropped',
};

export interface Tick {
  id: string;
  /** The skill or tool picked beside a tick that needs one. */
  value?: string;
}

export class SaveRefused extends Error {
  constructor(
    readonly reason: 'note_required' | 'not_confirmed' | 'bad_tick' | 'no_turn' | 'leftovers',
    message: string,
    readonly leftovers: Leftover[] = [],
  ) {
    super(message);
  }
}

/** The check a tick writes, checked against the vocabulary the runner reads. */
export function checkOfTick(tick: Tick): string {
  const spec = TICKS.find((t) => t.id === tick.id);
  if (!spec) throw new SaveRefused('bad_tick', `${tick.id} is not a tick on the form`);
  const text =
    spec.id === 'wrong_skill'
      ? `skill:${tick.value ?? ''}`
      : spec.id === 'no_tool' || spec.id === 'tool'
        ? `${spec.id}:${tick.value ?? ''}`
        : PLAIN_TICK_CHECK[spec.id]!;
  if (spec.needs === 'skill' && !(SKILL_IDS as readonly string[]).includes(tick.value ?? ''))
    throw new SaveRefused('bad_tick', `${spec.label}: pick one of ${SKILL_IDS.join(', ')}`);
  if (spec.needs === 'tool' && !PICKABLE_TOOLS.includes(tick.value ?? ''))
    throw new SaveRefused('bad_tick', `${spec.label}: pick one of ${PICKABLE_TOOLS.join(', ')}`);
  parseCheck(text);
  return text;
}

export interface CustomerTurn {
  at: Date;
  messages: string[];
  /** The desk sent nothing at this turn: the prefix keeps that as its expectation. */
  silent?: boolean;
}

/**
 * What the customer said at each checkpoint of an inspection up to the marked one: the inbound
 * messages that checkpoint added. A checkpoint with none (an event) is no customer turn, and the
 * marked one must be a customer turn, never the one before it.
 */
export function customerTurnsUpTo(inspection: JourneyInspection, n: number): CustomerTurn[] {
  const seen = new Set<string>();
  const turns: CustomerTurn[] = [];
  let markedIsCustomer = false;
  for (const checkpoint of [...inspection.checkpoints].sort((a, b) => a.n - b.n)) {
    if (checkpoint.n > n) break;
    const fresh = checkpoint.state.messages
      .filter((m) => m.direction === 'inbound' && !seen.has(m.id))
      .sort((a, b) => a.at.localeCompare(b.at));
    const replies = checkpoint.state.messages.filter((m) => m.direction === 'outbound' && !seen.has(m.id));
    for (const m of checkpoint.state.messages) seen.add(m.id);
    if (checkpoint.n === n) markedIsCustomer = fresh.length > 0;
    if (fresh.length)
      turns.push({ at: new Date(fresh[0]!.at), messages: fresh.map((m) => m.body), silent: !replies.length });
  }
  if (!markedIsCustomer) throw new SaveRefused('no_turn', `turn ${n} has no customer message to save`);
  return turns;
}

type RawTurn = Record<string, unknown> & { customer?: string[]; expect?: { checks?: string[] } };
/** A scripted journey's own turns and setup up to the marked one: photos, events and notes kept. */
export interface Replay {
  setup: Record<string, unknown>;
  turns: RawTurn[];
}

/** What the customer said at each checkpoint up to `n`, as the bodies it added; an event adds none. */
export function inboundByCheckpoint(inspection: JourneyInspection, n: number): string[][] {
  const seen = new Set<string>();
  return [...inspection.checkpoints]
    .sort((a, b) => a.n - b.n)
    .filter((c) => c.n <= n)
    .map((c) => {
      const fresh = c.state.messages
        .filter((m) => m.direction === 'inbound' && !seen.has(m.id))
        .sort((a, b) => a.at.localeCompare(b.at));
      for (const m of c.state.messages) seen.add(m.id);
      return fresh.map((m) => m.body);
    });
}

/**
 * The turns of a golden scenario's path (0 is main, then each branch) that were played up to the marked
 * checkpoint, as the file writes them. A turn the run skipped (`if_asked`, when it was not asked) is not
 * one of them, which is why the checkpoints are read: they say what the customer actually said.
 */
export function replayOfJourney(raw: unknown, path: number, bodies: string[][]): Replay {
  const file = raw as {
    setup: Record<string, unknown>;
    turns: RawTurn[];
    branches?: { from_turn: number; turns: RawTurn[]; open_cases?: unknown }[];
  };
  const branch = path > 0 ? file.branches?.[path - 1] : undefined;
  if (path > 0 && !branch) throw new SaveRefused('no_turn', `the journey has no path ${path}`);
  const turns = branch ? [...file.turns.slice(0, branch.from_turn), ...branch.turns] : file.turns;
  const played: RawTurn[] = [];
  let at = 0;
  for (const said of bodies) {
    while (turns[at]?.if_asked && (turns[at]!.customer ?? []).join('\n') !== said.join('\n')) at++;
    const t = turns[at++];
    if (!t) throw new SaveRefused('no_turn', 'the journey has fewer turns than the chat');
    played.push(t);
  }
  if (!played.at(-1)?.customer)
    throw new SaveRefused('no_turn', 'the marked turn has no customer message to save');
  return {
    setup: branch?.open_cases ? { ...file.setup, open_cases: branch.open_cases } : file.setup,
    turns: played,
  };
}

export interface MarkBad {
  /** The customer's turns up to and including the marked one. */
  turns: CustomerTurn[];
  /** Where the source is a scripted journey: its own setup and turns, so photos and events replay. */
  replay?: Replay;
  /** What went wrong. Required. */
  note: string;
  /** What a good reply says, one bubble to a line. Optional. */
  goodReply?: string;
  ticks: Tick[];
  /** The person confirmed the words are invented and name no real person. */
  confirmedInvented: boolean;
}

export interface SavedCase {
  id: string;
  files: { path: string; text: string }[];
}

const HOUSE_GLOBAL = [
  'max_bubbles:3',
  'we_voice',
  'emoji_only:👋🙂😂',
  'max_emoji:1',
  'no_generic_ack',
  'no_phrase:"the quote follows"',
  'no_phrase:"the handyman will price"',
];
const JUDGE =
  'Friendly local Nottingham home services team texting in we/us voice. Short, plain, warm. One question at a time. Never corporate or process language.';

/** The scenario for a marked turn, rewritten and scanned; throws SaveRefused where it must not be saved. */
export function buildCase(
  input: MarkBad,
  dir = SCENARIOS_DIR,
  /** The rewriter; a test swaps in one that misses details to show the scan stops the save. */
  rewrite: typeof rewriteDetails = rewriteDetails,
): SavedCase {
  const note = input.note.trim();
  if (!note) throw new SaveRefused('note_required', 'Say what went wrong.');
  if (input.confirmedInvented !== true)
    throw new SaveRefused(
      'not_confirmed',
      'Confirm the words are invented and name no real person before saving.',
    );
  if (!input.turns.length) throw new SaveRefused('no_turn', 'there is no customer turn to save');
  const ticked = input.ticks.map(checkOfTick);

  const state = newRewriteState();
  const words = (text: string) => rewrite(text, state).replace(/\s+/g, ' ').trim();
  const number = nextScenarioNumber(dir);
  const first = input.turns[0]!;
  // The id never carries chat words: a name or contact detail in the first message must not reach a file name.
  const id = `${number}-marked-bad`;
  const markedChecks = [
    ...new Set([...HOUSE_TURN_CHECKS, ...ticked, `note:${JSON.stringify(words(note).replace(/"/g, "'"))}`]),
  ];
  const sample = (input.goodReply ?? '').split('\n').map(words).filter(Boolean);
  const markedExpect = { ...(sample.length ? { sample } : {}), checks: markedChecks };

  const turns = input.replay
    ? input.replay.turns.map((t, i, all) => {
        const last = i === all.length - 1;
        if (last) return { ...t, customer: t.customer!.map(words), expect: markedExpect };
        const silent = t.expect?.checks?.includes('silent');
        return t.customer
          ? {
              ...t,
              customer: t.customer.map(words),
              expect: { checks: silent ? ['silent'] : HOUSE_TURN_CHECKS },
            }
          : { ...t, expect: { checks: t.expect?.checks ?? [] } };
      })
    : input.turns.map((t, i) => {
        const gap = i ? t.at.getTime() - input.turns[i - 1]!.at.getTime() : 0;
        return {
          customer: t.messages.map(words),
          media: [],
          ...(gap > 3_600_000 ? { note: `clock ${londonIso(t.at)}` } : {}),
          expect:
            i === input.turns.length - 1
              ? markedExpect
              : { checks: t.silent ? ['silent'] : HOUSE_TURN_CHECKS },
        };
      });
  const setup = input.replay?.setup ?? {
    clock: londonIso(new Date(Math.floor(first.at.getTime() / 1000) * 1000)),
    customer: { name: 'Test Customer', phone: `+447700900${String(500 + ((number - 200) % 500))}` },
    open_cases: [],
    handyman_claimed: false,
  };
  const firstWords = input.replay
    ? (input.replay.turns[0]!.customer?.join(' ') ?? '')
    : first.messages.join(' ');
  const scenario = {
    id,
    title: `Marked bad on the playground: ${words(firstWords).slice(0, 60)}`,
    rulings: [],
    sources: [`playground:turn-${turns.length}`],
    setup,
    turns,
    global_checks: HOUSE_GLOBAL,
    judge: JUDGE,
  };
  const yamlText = stringify(scenario, { lineWidth: 100 });
  const parsed = ScenarioFile.safeParse(parseYaml(yamlText));
  if (!parsed.success)
    throw new SaveRefused(
      'bad_tick',
      `the case does not read: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  const md = [
    `# Marked bad on the playground: ${id}`,
    '',
    `What went wrong: ${words(note)}`,
    '',
    ...(sample.length ? ['A good reply:', ...sample.map((s) => `> ${s}`), ''] : []),
    `Checks on the marked turn: ${markedChecks.map((c) => `\`${c}\``).join('; ')}.`,
    '',
  ].join('\n');
  const files = [
    { path: join(dir, `${id}.yaml`), text: yamlText },
    { path: join(dir, `${id}.md`), text: md },
  ];
  const leftovers = files.flatMap((f) => [
    ...scanForLeftovers(decodedOutput(f)),
    ...scanForLeftovers(basename(f.path)),
  ]);
  if (leftovers.length)
    throw new SaveRefused(
      'leftovers',
      `Not saved: the words still hold ${[...new Set(leftovers.map((l) => l.kind))].join(', ')}. Reword them with invented details.`,
      leftovers,
    );
  return { id, files };
}

export function saveCase(input: MarkBad, dir = SCENARIOS_DIR): SavedCase {
  const built = buildCase(input, dir);
  for (const f of built.files) writeFileSync(f.path, f.text);
  return built;
}

export interface CaseRow {
  id: string;
  title: string;
  /** `saved`: waiting for a fix. `unreadable`: the file no longer parses as a scenario. */
  state: 'saved' | 'unreadable';
  turns: number;
}

/** Every case the playground saved in the folder, by its file name; one damaged file is one unreadable row. */
export function listCases(dir = SCENARIOS_DIR): CaseRow[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^\d+-marked-bad\.yaml$/.test(f))
    .map((f): CaseRow => {
      const id = f.replace(/\.yaml$/, '');
      try {
        const parsed = ScenarioFile.safeParse(parseYaml(readFileSync(join(dir, f), 'utf8')));
        return parsed.success
          ? { id, title: parsed.data.title, state: 'saved', turns: parsed.data.turns.length }
          : { id, title: id, state: 'unreadable', turns: 0 };
      } catch {
        return { id, title: id, state: 'unreadable', turns: 0 };
      }
    })
    .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
}
