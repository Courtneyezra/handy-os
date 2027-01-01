/**
 * Mark bad on the playground (HAO-1855, part playground-save-case, acceptance 1 to 5). The rewriter's
 * cases are from-bench's own, shared through from-bench.fixtures.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { resetSpendMeterForTests } from '@handy-os/agents';
import { conversationsMain } from '../conversations/cli';
import type { JourneyInspection } from '../conversations/inspection';
import { ScenarioFile, SCENARIOS_DIR } from '../conversations/scenario';
import { benchHousehold, householdReplay } from '../bench/household';
import { EMAIL, LANDLINE, MOBILE, NAME, ORIGINALS, POSTCODE } from './from-bench.fixtures';
import {
  buildCase,
  checkOfTick,
  customerTurnsUpTo,
  listCases,
  replayOfJourney,
  saveCase,
  SaveRefused,
  TICKS,
  type MarkBad,
} from './save-case';

const dirs: string[] = [];
const place = () => {
  const dir = mkdtempSync(join(tmpdir(), 'save-case-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  resetSpendMeterForTests();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const at = (iso: string) => new Date(iso);
const mark = (more: Partial<MarkBad> = {}): MarkBad => ({
  turns: [
    { at: at('2026-10-23T09:15:00.000Z'), messages: ['Hi'] },
    {
      at: at('2026-10-23T09:16:09.000Z'),
      messages: ['Can I get a quote for a tv on a wall', 'about 55 inch'],
    },
  ],
  note: 'It asked three questions at once.',
  ticks: [],
  confirmedInvented: true,
  ...more,
});
const refusal = (run: () => unknown): SaveRefused => {
  try {
    run();
  } catch (error) {
    if (error instanceof SaveRefused) return error;
    throw error;
  }
  throw new Error('the save was not refused');
};

// Acceptance 1: each tick writes exactly one check.
describe('ticks', () => {
  it.each([
    [{ id: 'wrong_skill', value: 'quoted' }, 'skill:quoted'],
    [{ id: 'no_tool', value: 'send_message' }, 'no_tool:send_message'],
    [{ id: 'tool', value: 'transition' }, 'tool:transition'],
    [{ id: 'quote' }, 'quote_drafted'],
    [{ id: 'questions' }, 'max_questions:1'],
    [{ id: 'dropped' }, 'not_dropped'],
  ])('%j writes %s', (tick, check) => {
    expect(checkOfTick(tick)).toBe(check);
  });

  it('has one row of the table for each tick the form offers', () => {
    expect(TICKS.map((t) => t.id)).toEqual([
      'wrong_skill',
      'no_tool',
      'tool',
      'quote',
      'questions',
      'dropped',
    ]);
  });

  it.each([
    { id: 'wrong_skill' },
    { id: 'wrong_skill', value: 'not-a-skill' },
    { id: 'tool', value: 'quoted' },
    { id: 'no_tool' },
    { id: 'invented' },
  ])('refuses %j, which names no skill or tool of the vocabulary', (tick) => {
    expect(refusal(() => checkOfTick(tick)).reason).toBe('bad_tick');
  });

  it('asks what went wrong: an empty or blank note refuses the save', () => {
    for (const note of ['', '   \n'])
      expect(refusal(() => buildCase(mark({ note }), place())).reason).toBe('note_required');
  });
});

// Acceptance 2: the file's shape.
describe('the saved scenario', () => {
  it('holds the customer turns up to the marked one, the house checks, the ticks, the note and the good reply', () => {
    const dir = place();
    const saved = saveCase(
      mark({
        goodReply: 'Happy to help 👋\nWhat size is the TV?',
        ticks: [{ id: 'questions' }, { id: 'quote' }, { id: 'wrong_skill', value: 'scoping' }],
      }),
      dir,
    );
    const raw = parseYaml(readFileSync(join(dir, `${saved.id}.yaml`), 'utf8'));
    const file = ScenarioFile.parse(raw);
    expect(file.turns).toHaveLength(2);
    expect(raw.turns[0].customer).toEqual(['Hi']);
    expect(raw.turns[1].customer).toEqual(['Can I get a quote for a tv on a wall', 'about 55 inch']);
    expect(raw.turns[0].expect.checks).toEqual(['one_reply', 'max_bubbles:3', 'we_voice', 'max_questions:1']);
    expect(raw.turns[1].expect).toEqual({
      sample: ['Happy to help 👋', 'What size is the TV?'],
      checks: [
        'one_reply',
        'max_bubbles:3',
        'we_voice',
        'max_questions:1',
        'quote_drafted',
        'skill:scoping',
        'note:"It asked three questions at once."',
      ],
    });
    expect(listCases(dir)).toEqual([expect.objectContaining({ id: saved.id, state: 'saved', turns: 2 })]);
  });

  it('names the case without any chat word, so a contact detail in the first message never reaches a file name', () => {
    const saved = buildCase(
      mark({ turns: [{ at: at('2026-10-23T09:15:00.000Z'), messages: [`${EMAIL} ${POSTCODE}`] }] }),
      place(),
    );
    expect(saved.id).toMatch(/^\d+-marked-bad$/);
    expect(saved.files.map((f) => basename(f.path))).toEqual([`${saved.id}.yaml`, `${saved.id}.md`]);
    expect(saved.files[1]!.text).not.toMatch(/sarah|NG7 2RD/i);
  });

  it('keeps the source silence in the prefix and house reply checks where a reply was owed', () => {
    const saved = buildCase(
      mark({
        turns: [
          { at: at('2026-10-23T09:15:00.000Z'), messages: ['stop'], silent: true },
          { at: at('2026-10-23T09:16:00.000Z'), messages: ['hello'], silent: false },
          { at: at('2026-10-23T09:17:00.000Z'), messages: ['again'] },
        ],
      }),
      place(),
    );
    const turns = parseYaml(saved.files[0]!.text).turns;
    expect(turns[0].expect.checks).toEqual(['silent']);
    expect(turns[1].expect.checks).toContain('one_reply');
  });

  const message = (id: string, direction: string, body: string, time: string) => ({
    id,
    direction,
    body,
    at: time,
  });
  const inspection = {
    checkpoints: [
      {
        n: 1,
        state: {
          messages: [
            message('a', 'inbound', 'Hi', '2026-10-23T09:15:00.000Z'),
            message('b', 'outbound', 'Hello', '2026-10-23T09:15:09.000Z'),
          ],
        },
      },
      {
        n: 2,
        state: {
          messages: [
            message('a', 'inbound', 'Hi', '2026-10-23T09:15:00.000Z'),
            message('b', 'outbound', 'Hello', '2026-10-23T09:15:09.000Z'),
          ],
        },
      },
      {
        n: 3,
        state: {
          messages: [
            message('a', 'inbound', 'Hi', '2026-10-23T09:15:00.000Z'),
            message('d', 'inbound', 'tv please', '2026-10-23T09:16:11.000Z'),
            message('c', 'inbound', 'wall mount', '2026-10-23T09:16:09.000Z'),
          ],
        },
      },
    ],
  } as unknown as JourneyInspection;

  it('reads the customer turns from a recorded inspection, burst in order, events skipped', () => {
    expect(customerTurnsUpTo(inspection, 3).map((t) => t.messages)).toEqual([
      ['Hi'],
      ['wall mount', 'tv please'],
    ]);
    expect(customerTurnsUpTo(inspection, 1).map((t) => t.messages)).toEqual([['Hi']]);
    expect(customerTurnsUpTo(inspection, 3).map((t) => t.silent)).toEqual([false, true]);
    expect(refusal(() => customerTurnsUpTo(inspection, 9)).reason).toBe('no_turn');
    // Checkpoint 2 added no customer message: marking it must not save the turn before it.
    expect(refusal(() => customerTurnsUpTo(inspection, 2)).reason).toBe('no_turn');
  });
});

// Acceptance 2, at the gate tier: the runner reaches the marked turn and the ticked check decides it.
it('plays at the gate tier (scripted models): the ticked skill fails where the desk used another and passes where it acted', async () => {
  const root = place();
  const scenarios = join(root, 'scenarios');
  mkdirSync(scenarios);
  const journey = parseYaml(readFileSync(join(SCENARIOS_DIR, '01-two-jobs-has-parts.yaml'), 'utf8'));
  const markWith = (skill: string) =>
    saveCase(
      mark({ replay: replayOfJourney(journey, 0, [1, 2]), ticks: [{ id: 'wrong_skill', value: skill }] }),
      scenarios,
    ).id;
  const bad = markWith('money');
  const corrected = markWith('scoping');
  let dir = '';
  await conversationsMain(['--fake', '--dir', scenarios], {
    guardDir: join(root, 'guard'),
    outputRoot: root,
    log: (line) => {
      dir = /^Report: (.+)\/report\.md$/.exec(line)?.[1] ?? dir;
    },
  });
  const report = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')) as {
    scenarios: {
      id: string;
      paths: { error: string | null; turns: { checks: { check: string; pass: boolean }[] }[] }[];
    }[];
  };
  const turns = (id: string) => report.scenarios.find((s) => s.id === id)!.paths[0]!.turns;
  for (const id of [bad, corrected]) {
    expect(turns(id)).toHaveLength(2);
    expect(turns(id)[0]!.checks.every((c) => c.pass)).toBe(true);
  }
  const failed = (id: string) =>
    turns(id)[1]!
      .checks.filter((c) => !c.pass)
      .map((c) => c.check);
  expect(failed(bad)).toEqual(['skill:money']);
  expect(failed(corrected)).toEqual([]);
}, 300_000);

// HAO-1855, part playground-property-flow, acceptance 6: Mark bad on a tenant's turn saves the household and who wrote each turn, and it plays at the gate tier to the marked turn.
it("saves a household's turns with setup.property and each turn's as:, and plays them at the gate tier to the marked turn", async () => {
  const root = place();
  const scenarios = join(root, 'scenarios');
  mkdirSync(scenarios);
  let next = 701;
  const { setup, writers } = benchHousehold(1, () => `+447700900${next++}`);
  const tenant = writers[1]!;
  const said = [
    {
      phone: tenant.phone,
      at: '2026-12-04T10:00:00.000Z',
      body: "My back door won't close properly, it catches at the bottom.",
    },
    { phone: tenant.phone, at: '2026-12-04T10:03:00.000Z', body: "I'm in Tuesday morning." },
  ];
  const marked = (skill: string) =>
    saveCase(
      mark({
        turns: said.map((m) => ({ at: at(m.at), messages: [m.body] })),
        replay: householdReplay(setup, writers, said, { phone: tenant.phone, at: at(said[1]!.at) }),
        ticks: [{ id: 'wrong_skill', value: skill }],
      }),
      scenarios,
    ).id;
  const bad = marked('money');
  const corrected = marked('scoping');
  const file = parseYaml(readFileSync(join(scenarios, `${bad}.yaml`), 'utf8')) as {
    setup: { property: { landlord: { name: string }; homes: unknown[] }; as: unknown };
    turns: { as: unknown }[];
  };
  expect(file.setup.property.homes).toHaveLength(3);
  expect(file.turns.map((t) => t.as)).toEqual([{ tenant: tenant.home }]);
  let dir = '';
  await conversationsMain(['--fake', '--dir', scenarios], {
    guardDir: join(root, 'guard'),
    outputRoot: root,
    log: (line) => {
      dir = /^Report: (.+)\/report\.md$/.exec(line)?.[1] ?? dir;
    },
  });
  const report = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')) as {
    scenarios: { id: string; paths: { turns: { checks: { check: string; pass: boolean }[] }[] }[] }[];
  };
  const failed = (id: string) =>
    report.scenarios
      .find((s) => s.id === id)!
      .paths[0]!.turns.at(-1)!
      .checks.filter((c) => !c.pass)
      .map((c) => c.check);
  expect(failed(bad)).toEqual(['skill:money']);
  expect(failed(corrected)).toEqual([]);
}, 300_000);

// Acceptance 3: from-bench's rewriter and leftover scan.
describe('invented details', () => {
  const real = `my name is ${NAME}, ${MOBILE} or ${LANDLINE}, ${EMAIL}, ${POSTCODE} https://shop.example.co.uk/item 87f24a63`;
  it('rewrites phones, emails, postcodes, links and references in every word saved', () => {
    const saved = buildCase(
      mark({
        turns: [{ at: at('2026-10-23T09:15:00.000Z'), messages: [real] }],
        note: real,
        goodReply: real,
      }),
      place(),
    );
    const text = saved.files
      .map((f) => f.text)
      .join('\n')
      .toLowerCase();
    for (const original of ORIGINALS.filter(
      (o) => o !== 'Sarah' && o !== 'Pemberton' && o !== 'Bob' && o !== 'Elmtree',
    ))
      expect(text, original).not.toContain(original.toLowerCase());
    expect(text).toContain('name@example.invalid');
    expect(text).toContain('https://page-1.invalid/');
  });

  it('stops the save and names what the scan found when the rewriter missed something', () => {
    const missed = refusal(() => buildCase(mark({ note: real }), place(), (text) => text));
    expect(missed.reason).toBe('leftovers');
    expect(missed.leftovers.map((l) => l.kind)).toEqual(
      expect.arrayContaining(['phone', 'email', 'postcode', 'link', 'ref']),
    );
    for (const kind of ['phone', 'email', 'postcode', 'link', 'ref']) expect(missed.message).toContain(kind);
    for (const original of [MOBILE, EMAIL, POSTCODE]) expect(missed.message).not.toContain(original);
  });
});

// Acceptance 4: the confirmation.
it.each([false, undefined, 'yes'])(
  'writes nothing until the words are confirmed invented (%s)',
  (confirmedInvented) => {
    const dir = place();
    expect(
      refusal(() => saveCase(mark({ confirmedInvented: confirmedInvented as boolean }), dir)).reason,
    ).toBe('not_confirmed');
    expect(readdirSync(dir)).toEqual([]);
  },
);

// Acceptance 5.
it('lists only the cases the playground saved, with their state', () => {
  const dir = place();
  writeFileSync(join(dir, '01-other.yaml'), 'id: 01-other\nsources: [data:x]\n');
  const first = saveCase(mark(), dir);
  const second = saveCase(mark({ note: 'Second one.' }), dir);
  writeFileSync(join(dir, `${second.id}.yaml`), 'turns: [');
  // A file the runner's own reader refuses (its id is not its name) is not a saved case.
  writeFileSync(join(dir, '300-marked-bad.yaml'), readFileSync(join(dir, `${first.id}.yaml`), 'utf8'));
  expect(listCases(dir)).toEqual([
    expect.objectContaining({ id: first.id, state: 'saved' }),
    expect.objectContaining({ id: second.id, state: 'unreadable' }),
    expect.objectContaining({ id: '300-marked-bad', state: 'unreadable' }),
  ]);
});
