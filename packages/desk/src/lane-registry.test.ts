/**
 * The lane registry (Contract 3a): the directory from intent to lanes, and the catalogue it covers.
 *
 * Lifted from handyservices-app `server/comms-v2/desk/lane-registry.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { INTENTS, STAGES } from './case-file';
import {
  LANE_REGISTRY,
  SEND_NOTHING,
  WITHOUT_A_LANE,
  hasNoLane,
  lanesFor,
  lanesForScopingSubject,
  toolServerOf,
  unclassifiedLane,
  type LaneEntry,
} from './lane-registry';

describe('the lane registry', () => {
  it('gives every intent in the catalogue at most two lanes at every stage, or a way the page handles it without one', () => {
    // A file closed as not serviceable is never where a turn lands (a later message opens a new
    // conversation), so no lane serves at it; were one routed there, it would be held as "no lane".
    for (const intent of INTENTS) {
      for (const stage of STAGES.filter((s) => s !== 'not_serviceable')) {
        const lanes = lanesFor(intent, stage);
        expect(lanes.length, `${intent} at ${stage}`).toBeLessThanOrEqual(2);
        expect(lanes.length > 0 || !!WITHOUT_A_LANE[intent], `${intent} at ${stage}`).toBe(true);
        expect(hasNoLane(intent, stage), `${intent} at ${stage}`).toBe(false);
      }
    }
  });
  it("maps the catalogue's rows: a quote request to Scoping, then Quoting once ready; after the quote to Quoting; booking to Scheduling; paying to Service", () => {
    expect(lanesFor('quote_request', 'first_contact')).toEqual(['scoping']);
    expect(lanesFor('quote_request', 'scoping')).toEqual(['scoping']);
    expect(lanesFor('quote_request', 'ready')).toEqual(['quoting']);
    expect(lanesFor('quote_request', 'quoted')).toEqual(['quoting']);
    expect(lanesFor('after_quote', 'quoted')).toEqual(['quoting']);
    expect(lanesFor('chasing_quote', 'quoted')).toEqual(['quoting']);
    expect(lanesFor('booking', 'quoted')).toEqual(['scheduling']);
    expect(lanesFor('changing_booked_date', 'booked')).toEqual(['scheduling']);
    expect(lanesFor('paying', 'booked')).toEqual(['service']);
    expect(lanesFor('job_in_progress', 'booked')).toEqual(['scheduling', 'service']);
    expect(lanesFor('aftercare', 'done')).toEqual(['service']);
    expect(lanesFor('sales', 'scoping')).toEqual([]);
  });
  it("at ready a quote request is Quoting's alone; Scoping serves it there only for a scoping subject (answers 147, 187)", () => {
    expect(lanesForScopingSubject('quote_request', 'ready')).toEqual(['scoping', 'quoting']);
    expect(lanesForScopingSubject('quote_request', 'scoping')).toEqual(['scoping']);
    expect(lanesForScopingSubject('quote_request', 'quoted')).toEqual(['quoting']);
    expect(lanesForScopingSubject('booking', 'ready')).toEqual(['scheduling']);
  });
  it('sends nothing on a turn that is not from a customer (a supplier, a wrong number, a sales pitch), and only there (answers 147, 149)', () => {
    expect(Array.from(SEND_NOTHING)).toEqual(['not_a_customer', 'sales']);
    for (const intent of ['not_a_customer', 'sales'] as const) {
      for (const stage of STAGES) expect(lanesFor(intent, stage)).toEqual([]);
      expect(hasNoLane(intent, 'done')).toBe(false);
    }
  });
  it("names each lane's tool server, and keeps the DIY-first lane reserved: registered, serving nothing", () => {
    expect(toolServerOf('scheduling')).toBe('diary');
    expect(toolServerOf('diy_first')).toBe('troubleshooting');
    expect(LANE_REGISTRY.find((e) => e.lane === 'diy_first')).toMatchObject({ reserved: true, serves: [] });
  });
  it('a turn nobody can classify goes to Scoping before ready and to Service after (X30)', () => {
    expect(unclassifiedLane('first_contact')).toBe('scoping');
    expect(unclassifiedLane('scoping')).toBe('scoping');
    expect(unclassifiedLane('ready')).toBe('service');
    expect(unclassifiedLane('booked')).toBe('service');
  });
  it('a new lane is one more entry, with no change to the router (answer 26); an intent no entry serves is "no lane"', () => {
    const withDiy: LaneEntry[] = LANE_REGISTRY.map((e) =>
      e.lane === 'diy_first'
        ? {
            lane: 'diy_first',
            toolServer: 'troubleshooting',
            serves: [{ intent: 'aftercare', stages: STAGES }],
          }
        : e,
    );
    expect(lanesFor('aftercare', 'done', withDiy)).toEqual(['service', 'diy_first']);
    const withoutService = LANE_REGISTRY.filter((e) => e.lane !== 'service');
    expect(lanesFor('aftercare', 'done', withoutService)).toEqual([]);
    expect(hasNoLane('aftercare', 'done', withoutService)).toBe(true);
    expect(hasNoLane('sales', 'done', withoutService)).toBe(false);
  });
});
