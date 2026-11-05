import { describe, expect, it } from 'vitest';
import { PICTURE_DIMENSIONS, PictureFact } from '@handy-os/contracts';
import type { JourneyInspection } from '../inspection';
import { PERSONAS } from './personas';
import {
  COVERAGE_DIMENSIONS,
  coverageMarkdown,
  pictureCoverage,
  styleOf,
  summariseCoverage,
} from './picture-coverage';
import type { PersonaResult, SweepTurn } from './play';
import { summarise } from './summary';

const fact = (
  dimension: PictureFact['dimension'],
  value: string | null,
  status: PictureFact['status'],
): PictureFact =>
  PictureFact.parse({
    id: `picture_${dimension}_${value}_${status}`,
    dimension,
    value,
    evidenceIds: [],
    sourceTurnId: value ? 'turn-1' : null,
    sourceType: value ? 'message' : 'none',
    speaker: value ? 'customer' : 'unknown',
    basis: 'said',
    polarity: 'asserted',
    confidenceBand: status === 'confirmed' ? 'high' : 'low',
    status,
    observedAt: '2026-10-27T10:15:00.000Z',
    supersedes: null,
  });

/** A journey inspection whose checkpoints end on cases holding these picture facts. */
const inspected = (...checkpoints: PictureFact[][][]): JourneyInspection =>
  ({
    schema: 'handy.journey.v1',
    customer: '+447700900300',
    coverage: { complete: true, droppedSpans: 0 },
    spans: [],
    checkpoints: checkpoints.map((cases, n) => ({
      n: n + 1,
      spanCursor: 0,
      error: null,
      state: {
        messages: [],
        quotes: [],
        eventIds: [],
        cases: cases.map((facts, i) => ({
          id: `case-${i}`,
          revision: 1,
          decisions: [],
          file: {
            context: {
              signals: [],
              reading: null,
              marks: [],
              picture: { schemaVersion: 1, version: 1, history: [], evidence: [], facts },
            },
          },
        })),
      },
    })),
  }) as unknown as JourneyInspection;

const turn = (customer: string[]): SweepTurn => ({
  n: 1,
  customer,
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
});

const persona = PERSONAS[0]!;
const result = (over: Partial<PersonaResult> = {}): PersonaResult => ({
  id: persona.id,
  twist: persona.twist.key,
  persona,
  outcome: 'quote_sent',
  outcomeDetail: null,
  turns: [turn(['My tap drips']), turn(['NG7 2AB, it is my own home']), turn(['[handyman_approves_quote]'])],
  transcript: [
    '1. customer: My tap drips',
    '2. desk: Thanks, we can sort that. Is it a mixer, and is it leaking at the base?',
    '3. customer: A mixer, at the spout',
    "4. desk: If you can send a quick video of the tap, talking us through it and anything you're worried about, that helps us price it.",
    "5. desk: What's the postcode for the job, whether that's your own home or one you rent out or manage?",
    '6. customer: NG7 2AB, it is my own home',
    "7. desk: Your quote is ready: https://quotes.example.invalid/q/abc\n\nAny questions, or if you'd like more detail on anything, happy to answer.",
  ],
  toBen: null,
  quoteSent: true,
  callOffers: 0,
  photoAsks: 1,
  postcodeAskedAt: 2,
  faults: [],
  tone: 4,
  summary: null,
  judgeError: null,
  spentPence: { total: 20, customer: 1, judge: 1 },
  errors: [],
  durationMs: 1000,
  ...over,
});

const unknowns = PICTURE_DIMENSIONS.map((d) => fact(d, null, 'unknown'));
const without = (...dimensions: string[]) => unknowns.filter((f) => !dimensions.includes(f.dimension));

describe('picture coverage', () => {
  it('measures the dimensions a customer can fill, never the service-verified commercial facts', () => {
    expect(COVERAGE_DIMENSIONS).toHaveLength(PICTURE_DIMENSIONS.length - 1);
    expect(COVERAGE_DIMENSIONS).not.toContain('commercialFacts');
  });

  it('counts a dimension once when the last checkpoint holds a confirmed or supported fact', () => {
    const r = result({
      inspection: inspected(
        [unknowns],
        [
          [
            ...without('property', 'concerns', 'urgency', 'commercialFacts'),
            fact('property', 'own_home', 'confirmed'),
            fact('concerns', 'disruption', 'supported'),
            fact('concerns', 'timing', 'confirmed'),
            // Expired and disputed facts, and a verified commercial record, cover nothing.
            fact('urgency', 'urgent', 'expired'),
            fact('commercialFacts', 'verified_account', 'confirmed'),
          ],
        ],
      ),
    });
    expect(pictureCoverage(r)).toEqual({
      dimensions: [
        { dimension: 'property', values: ['own_home'], status: 'confirmed' },
        { dimension: 'concerns', values: ['disruption', 'timing'], status: 'confirmed' },
      ],
      covered: 2,
      of: 8,
      // The two-part question is two asks; the video request and the postcode are one each, and
      // neither the invitations inside them nor the closing line add any.
      asks: 4,
      customerTurns: 2,
    });
  });

  it('reads every case of the customer, and only the state the conversation ended in', () => {
    const r = result({
      inspection: inspected(
        [[...without('detail'), fact('detail', 'detailed', 'confirmed')]],
        [unknowns, [...without('payer'), fact('payer', 'distinct', 'supported')]],
      ),
    });
    expect(pictureCoverage(r)?.dimensions).toEqual([
      { dimension: 'payer', values: ['distinct'], status: 'supported' },
    ]);
  });

  it('leaves a run that kept no inspection unmeasured rather than counting it as nothing known', () => {
    expect(pictureCoverage(result())).toBeNull();
    expect(pictureCoverage(result({ inspection: inspected() }))).toBeNull();
    const none = result({ id: 'a', inspection: inspected([unknowns]) });
    const some = result({
      id: 'b',
      inspection: inspected([[...without('property'), fact('property', 'landlord', 'confirmed')]]),
    });
    expect(summariseCoverage([result(), none, some])).toEqual({
      measured: 2,
      covered: 1,
      of: 16,
      rate: 0.063,
      withAny: 1,
      byDimension: {
        property: 1,
        urgency: 0,
        priceSensitivity: 0,
        detail: 0,
        decisionMaker: 0,
        payer: 0,
        concerns: 0,
        communication: 0,
      },
      meanAsks: 4,
      meanCustomerTurns: 2,
    });
    expect(summariseCoverage([result()])).toMatchObject({ measured: 0, of: 0, rate: null, meanAsks: null });
  });

  it('is in the sweep summary, overall, by way of writing and per customer', () => {
    const r = result({
      inspection: inspected([[...without('property'), fact('property', 'own_home', 'confirmed')]]),
    });
    expect(styleOf(persona.style)).toBe('Terse');
    const lines = coverageMarkdown([r]);
    expect(lines).toContain('| all | 1/1 | 1/8 | 12.5% | 1 | 4 | 2 |');
    expect(lines).toContain('| Terse | 1/1 | 1/8 | 12.5% | 1 | 4 | 2 |');
    expect(lines).toContain(`- ${persona.id}: 1/8 (property: own_home)`);
    const summary = summarise([r]);
    expect(summary.markdown).toContain('## Picture coverage');
    expect(summary.json.pictureCoverage).toMatchObject({ covered: 1, of: 8, rate: 0.125 });
    expect(summary.json.personas[0]!.pictureCoverage).toMatchObject({ covered: 1, asks: 4 });
  });
});
