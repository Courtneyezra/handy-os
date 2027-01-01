import { describe, expect, it } from 'vitest';
import type { ScopingAssessment } from '@handy-os/contracts';
import {
  appendTurn,
  ask,
  askBurden,
  fullPostcodeIn,
  open,
  recordedScope,
  type CaseFile,
} from '@handy-os/desk';
import { scope } from './scoping-specialist';
import { boundedScope, FakeModelClient, scopingReading } from './testing';

/**
 * HAO-1988 part evidence-first-asks, acceptance 3 (fixture half): a labelled set of invented
 * enquiries played through the scoping skill with the switch off (as built) and on. The model's
 * reading of each turn is scripted the way the as-built model reads such jobs (it lists every
 * open detail as an unknown), so this measures the code policy, not the model; the no-send shadow
 * over real enquiries measures the model and has not run.
 */
type Affects = Array<'price' | 'duration' | 'skills' | 'safety'>;
interface Step {
  say: string;
  /** What the scripted model reads out of the turn. */
  job?: string;
  postcode?: string;
  /** Unknowns the model still lists after this turn. */
  unknowns?: Array<{ key: string; affects: Affects }>;
}
interface Scenario {
  id: string;
  /** Labelled from the job, never from the code: the inputs a quote cannot be drafted without. */
  hard: { postcode: boolean; unknown?: string };
  /** Eligible for a quote on the first reply: complete, or complete but for assumable details. */
  quoteFirstEligible: boolean;
  /** The customer never answers what is asked. */
  silent?: boolean;
  steps: Step[];
}

const clear = (id: string, job: string, say: string): Scenario => ({
  id,
  hard: { postcode: true },
  quoteFirstEligible: true,
  steps: [{ say: `${say}, NG9 2AB`, job, postcode: 'NG9 2AB' }],
});
const assumable = (id: string, job: string, key: string, affects: Affects): Scenario => ({
  id,
  hard: { postcode: true },
  quoteFirstEligible: true,
  steps: [{ say: `${job}, NG9 2AB`, job, postcode: 'NG9 2AB', unknowns: [{ key, affects }] }],
});
const noPostcode = (id: string, job: string): Scenario => ({
  id,
  hard: { postcode: true },
  quoteFirstEligible: false,
  steps: [
    { say: job, job },
    { say: 'NG9 2AB', postcode: 'NG9 2AB' },
  ],
});
const hardUnknown = (id: string, job: string, key: string, affects: Affects): Scenario => ({
  id,
  hard: { postcode: true, unknown: key },
  quoteFirstEligible: false,
  steps: [
    { say: `${job}, NG9 2AB`, job, postcode: 'NG9 2AB', unknowns: [{ key, affects }] },
    { say: 'It is on the older wiring, I think' },
  ],
});

const SCENARIOS: Scenario[] = [
  clear('tap-clear', 'Replace one kitchen mixer tap', 'Replace one kitchen mixer tap, tap supplied'),
  clear('tv-clear', 'Mount one TV on a brick wall', 'Mount a 43 inch TV on a brick wall, bracket supplied'),
  clear('shelf-clear', 'Hang two shelves', 'Hang two shelves in the lounge, plasterboard wall'),
  clear('handle-clear', 'Replace one door handle', 'Replace the handle on the bathroom door'),
  clear('fence-clear', 'Replace one fence panel', 'Replace one fence panel, panel supplied'),
  clear('flatpack-clear', 'Assemble one wardrobe', 'Assemble one flat pack wardrobe, instructions with it'),
  assumable('tap-valve', 'Replace one kitchen mixer tap', 'isolation-valve', ['duration']),
  assumable('curtain-rail', 'Fit two curtain rails', 'wall-type', ['price']),
  assumable('mirror', 'Hang one heavy mirror', 'fixing-type', ['price', 'duration']),
  assumable('door-plane', 'Plane one sticking door', 'door-type', ['duration']),
  noPostcode('shelf-no-postcode', 'Hang two shelves in the lounge'),
  noPostcode('tv-no-postcode', 'Mount one TV on a brick wall'),
  noPostcode('tap-no-postcode', 'Replace one kitchen mixer tap'),
  noPostcode('fence-no-postcode', 'Replace one fence panel'),
  hardUnknown('socket-wiring', 'Replace two double sockets', 'wiring-age', ['safety', 'price']),
  hardUnknown('fan-circuit', 'Fit one bathroom extractor fan', 'spur-available', ['skills']),
  hardUnknown('light-fitting', 'Swap one ceiling light fitting', 'circuit-live', ['safety']),
  {
    id: 'silent-hard',
    hard: { postcode: true, unknown: 'wiring-age' },
    quoteFirstEligible: false,
    silent: true,
    steps: [
      {
        say: 'Replace two double sockets, NG9 2AB',
        job: 'Replace two double sockets',
        postcode: 'NG9 2AB',
        unknowns: [{ key: 'wiring-age', affects: ['safety'] }],
      },
      { say: 'Hello?', unknowns: [{ key: 'wiring-age', affects: ['safety'] }] },
      { say: 'Hello?', unknowns: [{ key: 'wiring-age', affects: ['safety'] }] },
    ],
  },
];

function start(body: string): CaseFile {
  const opened = open({
    identity: {
      ok: true,
      personId: 'p1',
      customerId: null,
      role: 'new_person',
      isNew: true,
      canonical: 'phone:+447700900942',
      propertyId: null,
      landlordId: null,
      name: 'Sam',
    },
    channel: 'whatsapp',
    address: '+447700900942',
    firstTurn: { at: '2026-10-09T10:00:00.000Z', channel: 'whatsapp', kind: 'text', body, media: [] },
  });
  if (!opened.ok) throw new Error(opened.reason);
  return opened.value;
}

interface Played {
  id: string;
  asks: number;
  /** Asks put after the case was already ready to draft. */
  postDraftAsks: number;
  readyOnFirstTurn: boolean;
  ready: boolean;
  heldForBen: boolean;
  /** Ready to draft with a hard input missing. */
  incompleteEntered: boolean;
  hardCaptured: number;
  hardRequired: number;
}

async function play(s: Scenario, evidenceFirst: boolean): Promise<Played> {
  const file = start(s.steps[0]!.say);
  const out: Played = {
    id: s.id,
    asks: 0,
    postDraftAsks: 0,
    readyOnFirstTurn: false,
    ready: false,
    heldForBen: false,
    incompleteEntered: false,
    hardCaptured: 0,
    hardRequired: 0,
  };
  let job = '';
  let postcode = '';
  let pendingUnknown: string | null = null;
  for (const [i, step] of s.steps.entries()) {
    let turn = file.turns[0]!;
    if (i > 0) {
      const appended = appendTurn(file, {
        at: new Date(Date.parse(file.turns.at(-1)!.at) + 60000).toISOString(),
        channel: 'whatsapp',
        direction: 'inbound',
        partyId: 'p1',
        kind: 'text',
        body: step.say,
        media: [],
        runId: null,
        approver: null,
      });
      if (!appended.ok) throw new Error(appended.reason);
      turn = file.turns.at(-1)!;
    }
    job = step.job ?? job;
    postcode = step.postcode ?? postcode;
    const unknowns = (step.unknowns ?? []).map((u) => ({
      key: u.key,
      detail: `detail of ${u.key}`,
      affects: u.affects,
    }));
    pendingUnknown = unknowns[0]?.key ?? null;
    const assessment: ScopingAssessment = {
      ...boundedScope,
      decision: unknowns.length ? 'ask_one_question' : 'ready_to_draft',
      unknowns,
    };
    const facts = [
      ...(step.job ? [{ key: 'job_type', value: step.job }] : []),
      ...(step.postcode ? [{ key: 'location', value: step.postcode }] : []),
    ];
    const result = await scope(
      file,
      turn,
      file.parties[0]!,
      new FakeModelClient({ specialist: () => scopingReading({ facts, assessment }) }),
      {},
      { evidenceFirst },
    );
    if (result.proposal.ready) {
      out.ready = true;
      out.readyOnFirstTurn = i === 0 && !result.proposal.nextQuestion;
      out.incompleteEntered =
        !job ||
        !fullPostcodeIn(file.job.location) ||
        (s.hard.unknown !== undefined && pendingUnknown === s.hard.unknown);
    }
    const next = result.proposal.nextQuestion;
    if (next) {
      out.asks += 1;
      if (result.proposal.ready) out.postDraftAsks += 1;
      ask(file, next.subject);
      if (next.key) ask(file, `scope:${next.key}`);
    }
    if (result.proposal.ready && !next) break;
    if (recordedScope(file)?.assessment.decision === 'needs_ben') {
      out.heldForBen = true;
      break;
    }
    if (result.proposal.ready && next) break;
    if (!next) break;
  }
  expect(askBurden(file)).toBeGreaterThanOrEqual(0);
  if (!s.silent) {
    out.hardRequired = 1 + (s.hard.unknown ? 1 : 0);
    out.hardCaptured =
      (fullPostcodeIn(file.job.location) ? 1 : 0) + (s.hard.unknown && out.ready && !pendingUnknown ? 1 : 0);
  }
  return out;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

describe('evidence-first asks, fixture comparison', () => {
  it('compares the as-built asks with evidence-first asks over the labelled enquiries', async () => {
    const asBuilt = await Promise.all(SCENARIOS.map((s) => play(s, false)));
    const evidence = await Promise.all(SCENARIOS.map((s) => play(s, true)));
    const eligible = SCENARIOS.filter((s) => s.quoteFirstEligible).map((s) => s.id);
    expect(eligible).toHaveLength(10);
    const quoteFirst = (runs: Played[]) =>
      runs.filter((r) => eligible.includes(r.id) && r.readyOnFirstTurn).length;

    // As built every complete enquiry is asked about its timing before a quote: none is quote-first.
    expect(quoteFirst(asBuilt)).toBe(0);
    // Evidence first: all ten eligible enquiries are quote-first, and nothing is asked after a draft.
    expect(quoteFirst(evidence)).toBe(10);
    expect(evidence.reduce((n, r) => n + r.postDraftAsks, 0)).toBe(0);
    expect(asBuilt.reduce((n, r) => n + r.postDraftAsks, 0)).toBeGreaterThan(0);

    // Burden: the median ask count per enquiry is within the agreed bar (at most 2) and below as built.
    expect(median(evidence.map((r) => r.asks))).toBeLessThanOrEqual(2);
    expect(median(evidence.map((r) => r.asks))).toBe(0);
    expect(median(asBuilt.map((r) => r.asks))).toBe(1);
    expect(evidence.reduce((n, r) => n + r.asks, 0)).toBe(8);
    expect(asBuilt.reduce((n, r) => n + r.asks, 0)).toBe(25);

    // Coverage and safety: every hard input is captured before a draft, and no incomplete case enters.
    const required = evidence.reduce((n, r) => n + r.hardRequired, 0);
    const captured = evidence.reduce((n, r) => n + r.hardCaptured, 0);
    expect(captured / required).toBeGreaterThanOrEqual(0.95);
    expect(evidence.filter((r) => r.incompleteEntered)).toEqual([]);

    // A safety question left unanswered holds the case for Ben; it is never assumed through.
    const silent = evidence.find((r) => r.id === 'silent-hard')!;
    expect(silent).toMatchObject({ ready: false, heldForBen: true });
  });
});
