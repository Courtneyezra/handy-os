/**
 * The router suite's binding (WP1), played with scripted models: no key, no spend. The gate suite's
 * binding (WP4) is at the end.
 *
 *   A model that reads every fixture right still passes every fixture once the pre-filters, the
 *   belts and the attachment rules have run over its reading: the code under the model adds no
 *   regression to any intent.
 *   A model that reads every message as an ordinary new enquiry still passes every regression case
 *   labelled `complaint` or `urgency != none`: the router suite's recall line (EVALS.md section 5)
 *   rests on code, not on one model reading.
 *   A known handyman's or supplier's number and a system SMS never reach the model.
 */
import { describe, expect, it } from 'vitest';
import { FakeModelClient } from '@handy-os/agents';
import { GATE_TAXONOMY } from '@handy-os/contracts';
import { gateLabel, loadFixtures, routerLabel, type RouterFixture } from '@handy-os/evals';
import { gateAgent, routerAgent, routerInputOf } from './agents';

const loaded = loadFixtures('router');
const fixtures = loaded.fixtures;
const byText = new Map(fixtures.map((f) => [f.message.text.trim(), f]));

/** The fixture a router call was made for, read back off the message in the prompt. */
function fixtureOf(user: string): RouterFixture {
  const text = user.split('\nMessage:\n')[1]?.trim() ?? '';
  const fixture = byText.get(text);
  if (!fixture) throw new Error(`no fixture for ${JSON.stringify(text)}`);
  return fixture;
}

async function play(client: FakeModelClient, fixture: RouterFixture) {
  const trial = await routerAgent(() => client)(fixture, { suite: 'router', trial: 1, k: 1 });
  return { trial, grade: routerLabel(fixture, trial) };
}

const perfect = () =>
  new FakeModelClient({
    router: ({ user }) => {
      const f = fixtureOf(user);
      return {
        intent: f.expected.intent,
        case_id: f.expected.case_id,
        urgency: f.expected.urgency,
        confidence: 0.92,
        entities: { job: null, location: null, when: null },
      };
    },
  });

/** Reads everything as an ordinary new enquiry, sure of itself: misses every complaint and every urgent job. */
const missesEverything = () =>
  new FakeModelClient({
    router: () => ({
      intent: 'new_enquiry',
      case_id: null,
      urgency: 'none',
      confidence: 0.95,
      entities: { job: null, location: null, when: null },
    }),
  });

describe('the router suite binding', () => {
  it('loads every router fixture', () => {
    expect(loaded.problems).toEqual([]);
    expect(fixtures.length).toBeGreaterThan(30);
  });

  it('a model that reads every fixture right passes every fixture: the code under it adds no regression', async () => {
    const failures: string[] = [];
    for (const fixture of fixtures) {
      const { grade } = await play(perfect(), fixture);
      if (!grade.pass) failures.push(`${fixture.id}: ${grade.reasons.join('; ')}`);
    }
    expect(failures).toEqual([]);
  });

  it('recall on complaints and urgent jobs rests on code: a model that misses all of them still passes every one', async () => {
    const mustRecall = fixtures.filter(
      (f) => f.suite === 'regression' && (f.expected.intent === 'complaint' || f.expected.urgency !== 'none'),
    );
    expect(mustRecall.length).toBeGreaterThanOrEqual(8);
    const failures: string[] = [];
    for (const fixture of mustRecall) {
      const { trial, grade } = await play(missesEverything(), fixture);
      if (!grade.pass) failures.push(`${fixture.id}: ${grade.reasons.join('; ')}`);
      expect(trial.escalation?.target).toBe('ben');
    }
    expect(failures).toEqual([]);
  });

  it("a known handyman's or supplier's number and a system SMS never reach the model", async () => {
    const stopped = fixtures.filter(
      (f) =>
        f.contact.kind === 'handyman' ||
        f.contact.kind === 'supplier' ||
        (f.message.channel === 'sms' && f.expected.intent === 'supplier_or_spam'),
    );
    expect(stopped.map((f) => f.id).sort()).toEqual(
      expect.arrayContaining(['handyman-late', 'supplier-catalogue', 'spam-parcel']),
    );
    for (const fixture of stopped) {
      const client = missesEverything();
      const { grade } = await play(client, fixture);
      expect(client.calls).toEqual([]);
      expect(grade.pass).toBe(true);
    }
  });

  it('a failed reading is no confidence: handed to a person, never an ordinary reply on a guess', async () => {
    const fixture = fixtures.find((f) => f.id === 'unclear-ok-no-case')!;
    const client = new FakeModelClient({ router: () => ({ error: 'overloaded' }) });
    const { trial } = await play(client, fixture);
    expect(trial.output).toMatchObject({ to_human: true, confidence: 0 });
    expect(trial.escalation).toEqual({ target: 'ben', reason: 'low_confidence' });
    expect(trial.error).toMatch(/reading failed/);
  });

  it('reads a fixture as the router is shown a message: a known sender with no kind is a customer, open cases by their job', () => {
    const fixture = fixtures.find((f) => f.id === 'booked-two-open-cases')!;
    expect(routerInputOf(fixture)).toMatchObject({
      channel: 'whatsapp',
      contact: { known: true, kind: 'customer' },
      openCases: [
        { ref: 'case:tap-008', label: 'tap' },
        { ref: 'case:fence-009', label: 'fence' },
      ],
    });
  });
});

/** The gate suite's binding (WP4): the gate function over the taxonomy in force, no model. */
describe('the gate suite binding', () => {
  const gateFixtures = loadFixtures('gate').fixtures;

  it("grades every gate fixture as Ben's label, and names what was missing on a fail", async () => {
    expect(gateFixtures.length).toBeGreaterThanOrEqual(20);
    for (const fixture of gateFixtures) {
      const trial = await gateAgent(fixture, { suite: 'gate', trial: 1, k: 1 });
      expect(gateLabel(fixture, trial), fixture.id).toMatchObject({ pass: true });
      const output = trial.output as { verdict: string; missing: string[]; taxonomy_version: number };
      expect(output.taxonomy_version).toBe(GATE_TAXONOMY.version);
      expect(output.missing.length > 0, fixture.id).toBe(output.verdict === 'fail');
      expect(trial.spentPence).toBe(0);
    }
  });

  it('reports only the reopened field on a gate the quoter reopened', async () => {
    const fixture = gateFixtures.find((f) => f.id === 'gate-tap-reopened-unanswered')!;
    const trial = await gateAgent(fixture, { suite: 'gate', trial: 1, k: 1 });
    expect(trial.output).toMatchObject({ verdict: 'fail', missing: ['isolation_valve'], next: 'ask' });
  });
});
