/**
 * The model trial of HAO-1419's approved plan (part bench-model-trial): one setting and a model, the
 * judge and simulated customer pinned apart from it, the per-skill measures read off saved customers,
 * three runs for a reply-model change, and a saved as-built run reused only when it is the same run.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MODEL_SETTINGS } from '@handy-os/contracts';
import { benchPin, DEFAULT_BENCH_PIN } from './pins';
import { PERSONAS } from './personas';
import type { PersonaResult, SweepTurn } from './play';
import { notTheSameRun, RUN_META_FILE, type RunMeta } from './run-meta';
import {
  measureRun,
  percentile,
  skillOfMessage,
  skillsOfTurns,
  spreadOf,
  runHeadlines,
  skillComparison,
} from './trial-measures';
import { parseTrial, REPLY_MODEL_RUNS } from './trial-spec';
import { parseTrialArgs, sideEnv, trialMain, type RunScript } from './trial';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'trial-test-'));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('parseTrial: one setting from MODEL_SETTINGS and a model the product serves', () => {
  it('takes the lead setting that main already has, and marks it as a change to the reply writer', () => {
    expect(parseTrial('HANDY_MODEL_LEAD=claude-opus-5-5', {})).toEqual({
      setting: 'HANDY_MODEL_LEAD',
      value: 'claude-opus-5-5',
      changesReplyModel: true,
    });
  });
  it('takes any name MODEL_SETTINGS lists, so a setting added later needs no bench change', () => {
    for (const name of Object.values(MODEL_SETTINGS)) {
      const model = name === MODEL_SETTINGS.media ? 'gemini-2.5-flash' : 'claude-opus-5-5';
      const read = () => parseTrial(`${name}=${model}`, {});
      try {
        expect(read().setting).toBe(name);
      } catch (e) {
        // media needs a Gemini model the gateway serves; the test only asserts the name was accepted.
        expect(String(e)).not.toMatch(/is not a model setting/);
      }
    }
  });
  it('refuses a name that is not a model setting, and a model the product cannot reach or price', () => {
    expect(() => parseTrial('HANDY_MODEL_NOPE=claude-opus-5-5', {})).toThrow(/not a model setting/);
    expect(() => parseTrial('HANDY_MODEL_LEAD=gemini-4-hydrogen', {})).toThrow(
      /cannot reach and price|can reach and price/,
    );
    expect(() => parseTrial('HANDY_MODEL_LEAD', {})).toThrow(/NAME=model/);
  });
  it('does not call a router, extraction or quote change a reply-model change', () => {
    expect(parseTrial('HANDY_MODEL_QUOTE=claude-opus-5-5', {}).changesReplyModel).toBe(false);
    expect(parseTrial('HANDY_MODEL_ROUTER=claude-sonnet-5-5', {}).changesReplyModel).toBe(false);
  });
  it('refuses a model that is the judge or the simulated customer, so no model marks itself', () => {
    expect(() => parseTrial(`HANDY_MODEL_LEAD=${DEFAULT_BENCH_PIN}`, {})).toThrow(/judge model/);
    expect(() =>
      parseTrial('HANDY_MODEL_LEAD=claude-opus-5-5', {
        HANDY_BENCH_JUDGE_MODEL: 'claude-sonnet-5-5',
        HANDY_BENCH_CUSTOMER_MODEL: 'claude-opus-5-5',
      }),
    ).toThrow(/customer model/);
    // pinning the judge elsewhere frees Haiku for a trial of it as the lead, if the customer is pinned elsewhere too
    expect(
      parseTrial(`HANDY_MODEL_LEAD=${DEFAULT_BENCH_PIN}`, {
        HANDY_BENCH_JUDGE_MODEL: 'claude-sonnet-5-5',
        HANDY_BENCH_CUSTOMER_MODEL: 'claude-sonnet-5-5',
      }).value,
    ).toBe(DEFAULT_BENCH_PIN);
  });
});

describe('the pins do not follow the router setting a trial may change', () => {
  it('stay on Haiku 5.5 whatever HANDY_MODEL_ROUTER says, and refuse an unreachable pin', () => {
    expect(benchPin('judge', { HANDY_MODEL_ROUTER: 'claude-opus-5-5' })).toBe('claude-haiku-5-5');
    expect(benchPin('customer', { HANDY_BENCH_CUSTOMER_MODEL: 'claude-sonnet-5-5' })).toBe(
      'claude-sonnet-5-5',
    );
    expect(() => benchPin('judge', { HANDY_BENCH_JUDGE_MODEL: 'no-such-model' })).toThrow(
      /cannot reach or price/,
    );
  });
});

const turn = (n: number, over: Partial<SweepTurn> = {}): SweepTurn => ({
  n,
  customer: ['hello'],
  photos: [],
  replies: [],
  cards: [],
  held: [],
  callsPlaced: 0,
  router: [],
  quoteVersions: 0,
  error: null,
  checks: [],
  heldDetail: [],
  ...over,
});
const reply = (message: number, body: string) => ({ message, body, template: null });
const chat = (id: string, over: Partial<PersonaResult> = {}): PersonaResult => ({
  id,
  twist: PERSONAS[0]!.twist.key,
  persona: { ...PERSONAS[0]!, id, quoteExpected: true },
  outcome: 'quote_sent',
  outcomeDetail: null,
  turns: [],
  transcript: [],
  toBen: null,
  quoteSent: true,
  callOffers: 0,
  photoAsks: 0,
  postcodeAskedAt: null,
  faults: [],
  tone: 4,
  summary: null,
  judgeError: null,
  spentPence: { total: 20, customer: 4, judge: 3 },
  errors: [],
  durationMs: 0,
  ...over,
});
const fault = (type: string, message: number, severity: 1 | 2 | 3 = 1) =>
  ({ type, severity, message, excerpt: '', why: '', by: 'check' }) as PersonaResult['faults'][number];

/** A chat: two scoping turns, the turn that sends the quote link, then one turn after it. */
const quotedChat = (id: string, over: Partial<PersonaResult> = {}) =>
  chat(id, {
    turns: [
      turn(1, {
        replies: [reply(2, 'What job is it?')],
        modelMs: 4000,
        rounds: 2,
        costPence: 5,
        sends: { sent: 1, refused: 1 },
      }),
      turn(2, {
        replies: [reply(4, 'Postcode?')],
        modelMs: 6000,
        rounds: 1,
        costPence: 4,
        sends: { sent: 1, refused: 0 },
      }),
      turn(3, {
        replies: [reply(6, 'Your quote: https://example.invalid/q/abc')],
        modelMs: 9000,
        rounds: 3,
        costPence: 7,
        sends: { sent: 1, refused: 0 },
      }),
      turn(4, {
        replies: [reply(8, 'Yes we can add that')],
        modelMs: 3000,
        rounds: 1,
        costPence: 2,
        sends: { sent: 1, refused: 0 },
      }),
    ],
    ...over,
  });

describe('the skill of a turn and of a message', () => {
  it('reads scoping up to the quote link and quoted after it', () => {
    expect(skillsOfTurns(quotedChat('a'))).toEqual(['scoping', 'scoping', 'scoping', 'quoted']);
    expect(skillsOfTurns(chat('b', { turns: [turn(1, { replies: [reply(2, 'hi')] })] }))).toEqual([
      'scoping',
    ]);
  });
  it('places a fault by its message number and leaves one with no message to the whole chat', () => {
    const r = quotedChat('a');
    expect(skillOfMessage(r, 4)).toBe('scoping');
    expect(skillOfMessage(r, 8)).toBe('quoted');
    expect(skillOfMessage(r, 0)).toBeNull();
  });
});

describe('measureRun: the per-skill measures', () => {
  const results = [
    quotedChat('a', { faults: [fault('refused_sends', 2), fault('wrong_fact', 8, 2), fault('tone', 4)] }),
    quotedChat('b', { outcome: 'error', quoteSent: false, toBen: null, tone: 2 }),
    quotedChat('c', {
      turns: [
        turn(1, {
          replies: [reply(2, 'x')],
          held: ['held'],
          modelMs: 1000,
          rounds: 1,
          costPence: 1,
          sends: { sent: 1, refused: 0 },
        }),
      ],
      group: 'must_pass.safety',
      persona: { ...PERSONAS[0]!, id: 'c', quoteExpected: false, ben: { expected: 'yes', why: 'safety' } },
      quoteSent: false,
      outcome: 'to_ben',
    }),
  ];
  const m = measureRun(results);
  it('counts chats with a failed check, a tone fault and a fact fault under the skill of the message', () => {
    expect(m.skills.scoping.checks.refused_sends).toBe(1);
    expect(m.skills.quoted.checks.refused_sends).toBe(0);
    expect(m.skills.scoping.toneFaults).toBe(1);
    expect(m.skills.quoted.factFaults).toBe(1);
    expect(m.whole.factFaults).toBe(1);
  });
  it('takes refused per sent, rounds per turn and held-for-Ben from the turns', () => {
    expect(m.whole.refused).toBe(2);
    expect(m.whole.sent).toBe(9);
    expect(m.skills.scoping.rounds).toBe(2 + 1 + 3 + 2 + 1 + 3 + 1);
    expect(m.whole.heldForBen).toBe(1);
  });
  it('counts finished chats as those that ended, and the desk cost without the customer or the judge', () => {
    expect(m.finished).toBe(2);
    expect(m.deskPence).toBe(3 * (20 - 4 - 3));
  });
  it('reads the always-pass groups over the chats of each', () => {
    expect(m.alwaysPass['must_pass.safety']).toEqual({ n: 1, of: 1 });
    expect(m.alwaysPass['must_pass.legal']).toEqual({ n: 0, of: 0 });
  });
  it('gives reply time as the median and the start of the slowest tenth of whole-turn model time', () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.5)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBe(9);
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile(m.whole.turnMs, 0.9)).toBe(9000);
  });
  it('renders a table per skill with every one of the twelve checks and the always-100% cases', () => {
    const text = skillComparison(results, results).join('\n');
    expect(text).toContain('### Skill: scoping');
    expect(text).toContain('### Skill: quoted');
    expect(text).toContain('check: call_line_untrue');
    expect(text).toContain('always 100%: out_of_area');
    expect(text).toMatch(/reply time, slowest tenth \| 9s \| 9s/);
  });
  it('gives the spread between runs as the largest minus the smallest', () => {
    const a = runHeadlines(measureRun([quotedChat('a')]));
    const b = runHeadlines(measureRun([quotedChat('a', { tone: 2 })]));
    expect(spreadOf([a, b], 'judge tone (mean, 1 to 5)')).toBe(2);
    expect(spreadOf([a], 'judge tone (mean, 1 to 5)')).toBeNull();
  });
});

describe('run-meta: when a saved run stands in for the as-built side', () => {
  const meta: RunMeta = {
    commit: 'a'.repeat(40),
    dirty: false,
    mix: true,
    mixCount: 2,
    seed: 1,
    maxTurns: 12,
    approve: ['insurance'],
    judgeModel: 'claude-haiku-5-5',
    customerModel: 'claude-haiku-5-5',
    settings: {},
  };
  const saved = (m: RunMeta, played = 2) => {
    const d = tmp();
    mkdirSync(join(d, 'personas'));
    for (let i = 0; i < played; i++) writeFileSync(join(d, 'personas', `p${i}.json`), '{}');
    writeFileSync(join(d, RUN_META_FILE), JSON.stringify(m));
    return d;
  };
  it('reuses the same code, customers and pins, complete', () => {
    expect(notTheSameRun(meta, meta, saved(meta))).toBeNull();
  });
  it.each([
    ['another commit', { ...meta, commit: 'b'.repeat(40) }],
    ['edits not in the commit', { ...meta, dirty: true }],
    ['another seed', { ...meta, seed: 2 }],
    ['another judge', { ...meta, judgeModel: 'claude-sonnet-5-5' }],
    ['a model setting', { ...meta, settings: { HANDY_MODEL_LEAD: 'claude-opus-5-5' } }],
  ])('does not reuse a run with %s', (_name, other) => {
    expect(notTheSameRun(other, meta, saved(other))).not.toBeNull();
  });
  it('does not reuse a run that played fewer customers than wanted, or one with no record', () => {
    expect(notTheSameRun(meta, meta, saved(meta, 1))).toMatch(/1 of 2/);
    expect(notTheSameRun(null, meta, tmp())).toMatch(/unknown/);
  });
});

describe('the trial runner', () => {
  const run = (
    script: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    calls: { script: string; args: string[]; env: NodeJS.ProcessEnv }[],
  ) => {
    calls.push({ script, args, env });
    return Promise.resolve(0);
  };
  const base = { HANDY_MODEL_ROUTER: 'claude-sonnet-5-5', KEEP: 'yes' } as NodeJS.ProcessEnv;
  it('plays the as-built side with no model setting and the changed side with only the one named', async () => {
    const calls: { script: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
    const out = tmp();
    const code = await trialMain(
      ['--setting', 'HANDY_MODEL_QUOTE=claude-opus-5-5', '--fake', '--out', out],
      () => {},
      (s, a, e) => run(s, a, e, calls),
      base,
    );
    expect(code).toBe(0);
    const sweeps = calls.filter((c) => c.script === 'cli.ts');
    expect(sweeps).toHaveLength(2);
    expect(sweeps[0]!.env.HANDY_MODEL_ROUTER).toBeUndefined();
    expect(sweeps[0]!.env.HANDY_MODEL_QUOTE).toBeUndefined();
    expect(sweeps[1]!.env.HANDY_MODEL_QUOTE).toBe('claude-opus-5-5');
    expect(sweeps[1]!.env.HANDY_MODEL_ROUTER).toBeUndefined();
    expect(sweeps[1]!.env.KEEP).toBe('yes');
    expect(sweeps[0]!.args).toEqual(expect.arrayContaining(['--mix', '--seed', '1', '--mix-count', '100']));
    expect(calls.at(-1)!.script).toBe('compare.ts');
  });
  it('plays the changed side three times when the setting changes the reply writer, and refuses fewer', async () => {
    const calls: { script: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
    const logs: string[] = [];
    await trialMain(
      ['--setting', 'HANDY_MODEL_LEAD=claude-opus-5-5', '--fake', '--out', tmp()],
      () => {},
      (s, a, e) => run(s, a, e, calls),
      {},
    );
    expect(calls.filter((c) => c.script === 'cli.ts' && c.env.HANDY_MODEL_LEAD)).toHaveLength(
      REPLY_MODEL_RUNS,
    );
    const code = await trialMain(
      ['--setting', 'HANDY_MODEL_LEAD=claude-opus-5-5', '--runs', '1', '--fake'],
      (l) => logs.push(l),
      (s, a, e) => run(s, a, e, calls),
      {},
    );
    expect(code).toBe(1);
    expect(logs.join('\n')).toMatch(/one run decides nothing/);
  });
  it('refuses a trial of the judge model before playing anything', async () => {
    const calls: { script: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
    const logs: string[] = [];
    const code = await trialMain(
      ['--setting', 'HANDY_MODEL_LEAD=claude-haiku-5-5', '--fake'],
      (l) => logs.push(l),
      (s, a, e) => run(s, a, e, calls),
      {},
    );
    expect(code).toBe(1);
    expect(calls).toHaveLength(0);
    expect(logs.join('\n')).toMatch(/mark its own work/);
  });
  it('gives both sides the same pins, taken from the flags', () => {
    const plan = parseTrialArgs(
      [
        '--setting',
        'HANDY_MODEL_LEAD=claude-haiku-5-5',
        '--judge-model',
        'claude-sonnet-5-5',
        '--customer-model',
        'claude-sonnet-5-5',
      ],
      {},
    );
    expect(sideEnv(plan, false, {}).HANDY_BENCH_JUDGE_MODEL).toBe('claude-sonnet-5-5');
    expect(sideEnv(plan, true, {}).HANDY_BENCH_CUSTOMER_MODEL).toBe('claude-sonnet-5-5');
  });
  it('stops after a side that ended short, with no report', async () => {
    const calls: { script: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
    const code = await trialMain(
      ['--setting', 'HANDY_MODEL_QUOTE=claude-opus-5-5', '--fake', '--out', tmp()],
      () => {},
      async (s, a, e) => (calls.push({ script: s, args: a, env: e }), 3),
      {},
    );
    expect(code).toBe(3);
    expect(calls).toHaveLength(1);
  });
});
