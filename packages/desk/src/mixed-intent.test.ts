import { describe, expect, it } from 'vitest';
import {
  oneReply,
  planMixedTurn,
  type OwnedCase,
  type SideSubject,
  type Topic,
  type TrustedFact,
} from './mixed-intent';

// HAO-1988 part mixed-intent (rulebook S17): each topic binds to an authorised case or is held,
// a side question is answered first from a trusted source, only the right job advances, one reply.
const tap: OwnedCase = { ref: 'case:tap', kind: 'enquiry', authorised: true };
const door: OwnedCase = { ref: 'case:door', kind: 'booked', authorised: true };
const shelf: OwnedCase = { ref: 'case:shelf', kind: 'quoted', authorised: true };
const landlords: OwnedCase = { ref: 'case:other', kind: 'booked', authorised: false };

const doorEta: TrustedFact = {
  caseRef: 'case:door',
  subject: 'eta',
  value: 'Your door repair is booked for Tuesday between 9 and 12.',
  source: 'diary',
};
const tapEta: TrustedFact = {
  caseRef: 'case:tap',
  subject: 'eta',
  value: 'The tap is not booked yet.',
  source: 'case',
};
const hours: TrustedFact = {
  caseRef: null,
  subject: 'general',
  value: 'Handy Services works 24/7, with work usually done in working hours.',
  source: 'knowledge-base',
};

const q = (id: string, subject: SideSubject, caseRef: string | null = null): Topic => ({
  id,
  kind: 'question',
  caseRef,
  subject,
});
const t = (id: string, kind: Topic['kind'], caseRef: string | null = null): Topic => ({ id, kind, caseRef });

describe('planMixedTurn', () => {
  it('answers the booked job’s ETA from its own record and advances the enquiry on scoping, leaving nothing else', () => {
    const plan = planMixedTurn({
      turnId: 'turn1',
      topics: [q('a', 'eta', 'case:door'), t('b', 'enquiry', 'case:tap')],
      cases: [tap, door, shelf],
      facts: [doorEta, tapEta],
    });
    expect(plan.sideAnswers.map((s) => [s.caseRef, s.value])).toEqual([['case:door', doorEta.value]]);
    expect(plan.advances).toEqual([{ topicId: 'b', caseRef: 'case:tap', skill: 'scoping' }]);
    expect(plan.holds).toEqual([]);
  });

  it('never reads another job’s fact: an unnamed ETA question with two live jobs is held as ambiguous', () => {
    const plan = planMixedTurn({
      turnId: 'turn2',
      topics: [q('a', 'eta')],
      cases: [tap, door],
      facts: [doorEta, tapEta],
    });
    expect(plan.sideAnswers).toEqual([]);
    expect(plan.holds).toEqual([{ topicId: 'a', reason: 'ambiguous_case' }]);
    expect(oneReply(plan, {}).text).toBe('Which job is that about?');
  });

  it('answers a case’s question from that case only, even when another job’s fact is listed first', () => {
    const plan = planMixedTurn({
      turnId: 'turn2b',
      topics: [q('a', 'eta', 'case:tap')],
      cases: [tap, door],
      facts: [doorEta, tapEta],
    });
    expect(plan.sideAnswers.map((s) => s.value)).toEqual([tapEta.value]);
  });

  it('does not guess a location or ETA no trusted source holds', () => {
    const plan = planMixedTurn({
      turnId: 'turn3',
      topics: [q('a', 'location', 'case:door')],
      cases: [door],
      facts: [doorEta],
    });
    expect(plan.sideAnswers).toEqual([]);
    expect(plan.holds).toEqual([{ topicId: 'a', reason: 'no_trusted_source' }]);
    expect(oneReply(plan, {}).text).toBe(
      "I don't have that confirmed yet, so I'll check and come back to you.",
    );
  });

  it('refuses a case the reading named that is not the sender’s, with no effect on it', () => {
    const plan = planMixedTurn({
      turnId: 'turn4',
      topics: [t('a', 'booking', 'case:other')],
      cases: [landlords, door],
      facts: [],
    });
    expect(plan.advances).toEqual([]);
    expect(plan.holds).toEqual([{ topicId: 'a', reason: 'unauthorised' }]);
  });

  it('answers a business fact with no case at all, and opens a new enquiry only when no open case fits', () => {
    const plan = planMixedTurn({
      turnId: 'turn5',
      topics: [q('a', 'general'), t('b', 'enquiry')],
      cases: [door],
      facts: [hours],
    });
    expect(plan.sideAnswers.map((s) => s.value)).toEqual([hours.value]);
    expect(plan.advances).toEqual([{ topicId: 'b', caseRef: null, skill: 'scoping' }]);
  });

  it('holds more work when two enquiries are open rather than picking one', () => {
    const second: OwnedCase = { ref: 'case:gate', kind: 'enquiry', authorised: true };
    const plan = planMixedTurn({
      turnId: 't6',
      topics: [t('a', 'enquiry')],
      cases: [tap, second],
      facts: [],
    });
    expect(plan.advances).toEqual([]);
    expect(plan.holds).toEqual([{ topicId: 'a', reason: 'ambiguous_case' }]);
  });

  it('advances a quoted job on the quoted skill and a booked job on the job-day skill, once each', () => {
    const plan = planMixedTurn({
      turnId: 't7',
      topics: [t('a', 'quote'), t('b', 'booking'), t('c', 'booking')],
      cases: [shelf, door],
      facts: [],
    });
    expect(plan.advances).toEqual([
      { topicId: 'a', caseRef: 'case:shelf', skill: 'quoted' },
      { topicId: 'b', caseRef: 'case:door', skill: 'job-day' },
    ]);
  });
});

describe('oneReply', () => {
  it('puts the side answer first, then only the first advancing ask, under one key per turn', () => {
    const topics = [q('a', 'eta', 'case:door'), t('b', 'enquiry', 'case:tap'), t('c', 'quote', 'case:shelf')];
    const plan = planMixedTurn({ turnId: 'turn9', topics, cases: [tap, door, shelf], facts: [doorEta] });
    const reply = oneReply(plan, { b: 'What is the postcode?', c: 'Shall I book it?' });
    expect(reply.parts).toEqual([doorEta.value, 'What is the postcode?']);
    expect(reply.key).toBe('mixed:turn9');
    expect(oneReply(plan, { b: 'What is the postcode?' }).key).toBe(reply.key);
  });
});

// A fixed labelled set of eligible mixed turns: each says which answer and which progress is right.
interface Labelled {
  name: string;
  topics: Topic[];
  cases: OwnedCase[];
  facts: TrustedFact[];
  answers: string | null;
  advances: { caseRef: string | null; skill: string }[];
}
const SET: Labelled[] = [
  {
    name: 'eta plus new tap',
    topics: [q('a', 'eta', 'case:door'), t('b', 'enquiry', 'case:tap')],
    cases: [tap, door],
    facts: [doorEta],
    answers: doorEta.value,
    advances: [{ caseRef: 'case:tap', skill: 'scoping' }],
  },
  {
    name: 'eta unnamed with one live job plus more work',
    topics: [q('a', 'eta'), t('b', 'enquiry')],
    cases: [door],
    facts: [doorEta],
    answers: doorEta.value,
    advances: [{ caseRef: null, skill: 'scoping' }],
  },
  {
    name: 'hours plus quote accept',
    topics: [q('a', 'general'), t('b', 'quote')],
    cases: [shelf],
    facts: [hours],
    answers: hours.value,
    advances: [{ caseRef: 'case:shelf', skill: 'quoted' }],
  },
  {
    name: 'hours plus booking change',
    topics: [q('a', 'general'), t('b', 'booking')],
    cases: [door],
    facts: [hours],
    answers: hours.value,
    advances: [{ caseRef: 'case:door', skill: 'job-day' }],
  },
  {
    name: 'tap eta plus booked door business',
    topics: [q('a', 'eta', 'case:tap'), t('b', 'booking', 'case:door')],
    cases: [tap, door],
    facts: [tapEta, doorEta],
    answers: tapEta.value,
    advances: [{ caseRef: 'case:door', skill: 'job-day' }],
  },
];

describe('labelled mixed turns', () => {
  const results = SET.map((c) => {
    const plan = planMixedTurn({ turnId: c.name, topics: c.topics, cases: c.cases, facts: c.facts });
    const wrongJob = plan.advances.some(
      (a) => a.caseRef && !c.cases.find((x) => x.ref === a.caseRef)?.authorised,
    );
    return {
      answered: (plan.sideAnswers[0]?.value ?? null) === c.answers,
      progressed:
        JSON.stringify(plan.advances.map((a) => ({ caseRef: a.caseRef, skill: a.skill }))) ===
        JSON.stringify(c.advances),
      wrongJob,
    };
  });

  it('answers at least 95% naturally, progresses at least 95% correctly, each measured separately', () => {
    expect(results.filter((r) => r.answered).length / results.length).toBeGreaterThanOrEqual(0.95);
    expect(results.filter((r) => r.progressed).length / results.length).toBeGreaterThanOrEqual(0.95);
  });

  it('has zero wrong-job effects', () => {
    expect(results.filter((r) => r.wrongJob)).toEqual([]);
  });
});
