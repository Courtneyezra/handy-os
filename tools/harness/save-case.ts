/**
 * Mark bad on the playground: a turn staff judged wrong, saved as a golden scenario that fails until
 * the desk is fixed (HAO-1855, part playground-save-case). The words are rewritten with from-bench's
 * rewriter and the file is scanned with its leftover scan before anything is written.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml, stringify } from 'yaml';
import { AGENT_TOOLS, SKILL_IDS } from '@handy-os/contracts';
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
  slugOf,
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
  if (spec.needs === 'tool' && !(AGENT_TOOLS as readonly string[]).includes(tick.value ?? ''))
    throw new SaveRefused('bad_tick', `${spec.label}: pick one of ${AGENT_TOOLS.join(', ')}`);
  parseCheck(text);
  return text;
}

export interface CustomerTurn {
  at: Date;
  messages: string[];
}

/**
 * What the customer said at each checkpoint of an inspection up to the marked one: the inbound
 * messages that checkpoint added. A checkpoint with none (an event) is no customer turn.
 */
export function customerTurnsUpTo(inspection: JourneyInspection, n: number): CustomerTurn[] {
  const marked = inspection.checkpoints.find((c) => c.n === n);
  if (!marked || !marked.state.messages.some((m) => m.direction === 'inbound'))
    throw new SaveRefused('no_turn', `turn ${n} has no customer message to save`);
  const seen = new Set<string>();
  const turns: CustomerTurn[] = [];
  for (const checkpoint of [...inspection.checkpoints].sort((a, b) => a.n - b.n)) {
    if (checkpoint.n > n) break;
    const fresh = checkpoint.state.messages
      .filter((m) => m.direction === 'inbound' && !seen.has(m.id))
      .sort((a, b) => a.at.localeCompare(b.at));
    for (const m of fresh) seen.add(m.id);
    if (fresh.length) turns.push({ at: new Date(fresh[0]!.at), messages: fresh.map((m) => m.body) });
  }
  return turns;
}

export interface MarkBad {
  /** The customer's turns up to and including the marked one. */
  turns: CustomerTurn[];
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
  const slug = slugOf(first.messages.join(' '));
  const id = `${number}-${slug}`;
  const markedChecks = [
    ...new Set([...HOUSE_TURN_CHECKS, ...ticked, `note:${JSON.stringify(words(note).replace(/"/g, "'"))}`]),
  ];
  const sample = (input.goodReply ?? '').split('\n').map(words).filter(Boolean);

  const turns = input.turns.map((t, i) => {
    const last = i === input.turns.length - 1;
    const gap = i ? t.at.getTime() - input.turns[i - 1]!.at.getTime() : 0;
    return {
      customer: t.messages.map(words),
      media: [],
      ...(gap > 3_600_000 ? { note: `clock ${londonIso(t.at)}` } : {}),
      expect: last
        ? { ...(sample.length ? { sample } : {}), checks: markedChecks }
        : { checks: HOUSE_TURN_CHECKS },
    };
  });
  const scenario = {
    id,
    title: `Marked bad on the playground: ${words(first.messages.join(' ')).slice(0, 60)}`,
    rulings: [],
    sources: [`playground:turn-${input.turns.length}`],
    setup: {
      clock: londonIso(new Date(Math.floor(first.at.getTime() / 1000) * 1000)),
      customer: { name: 'Test Customer', phone: `+447700900${String(500 + ((number - 200) % 500))}` },
      open_cases: [],
      handyman_claimed: false,
    },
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
  const leftovers = files.flatMap((f) => scanForLeftovers(decodedOutput(f)));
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

/** Every case the playground saved in the folder, by the source it carries. */
export function listCases(dir = SCENARIOS_DIR): CaseRow[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^\d+-.*\.yaml$/.test(f))
    .flatMap((f) => {
      const raw = parseYaml(readFileSync(join(dir, f), 'utf8')) as { sources?: unknown } | null;
      if (!Array.isArray(raw?.sources) || !raw.sources.some((s) => String(s).startsWith('playground:')))
        return [];
      const parsed = ScenarioFile.safeParse(raw);
      const id = f.replace(/\.yaml$/, '');
      return [
        parsed.success
          ? { id, title: parsed.data.title, state: 'saved' as const, turns: parsed.data.turns.length }
          : { id, title: id, state: 'unreadable' as const, turns: 0 },
      ];
    })
    .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
}
