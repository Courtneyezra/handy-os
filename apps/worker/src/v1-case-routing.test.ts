import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDatabase, seedTestBusinesses, type TestDatabase } from '@handy-os/db/testing';
import { loadV1Journeys, playJourney, type JourneyDoor } from '@handy-os/evals';
import { createV1Door } from './v1-door';

let t: TestDatabase;
let door: JourneyDoor;
const journey = loadV1Journeys().journeys.find(
  (item) => item.id === 'fresh-enquiry-attaches-and-opens-a-case',
)!;
beforeAll(async () => {
  t = await createTestDatabase();
  const business = (await seedTestBusinesses(t.db)).first;
  door = createV1Door(t.db, business, t.admin);
}, 120_000);
afterAll(() => t.close());

it('plays the fresh-enquiry journey with the follow-up on its single open case', async () => {
  const report = await playJourney(door, journey);
  expect(report.pending).toBeNull();
  expect(report.failures).toEqual([]);
}, 60_000);

// The defects the local messaging bench found on the production path (22 Oct 2026).
it.each([
  'greeting-then-enquiry-opens-one-case',
  'pre-quote-correction-gets-a-reply',
  'scoping-follow-ups-get-replies',
])(
  'plays %s',
  async (id) => {
    const report = await playJourney(
      door,
      loadV1Journeys().journeys.find((item) => item.id === id)!,
    );
    expect(report.pending).toBeNull();
    expect(report.failures).toEqual([]);
  },
  60_000,
);

it('keeps separate work separate and uses the open-case context for selection and ambiguity', async () => {
  await door.prepare(journey);
  const say = (text: string) => door.play({ do: 'customer', text, checkpoints: [] }, journey);
  const first = await say('Please fix my leaking tap');
  expect(first).toMatchObject({ openCases: 1, caseOpened: true });
  const separate = await say('A separate job to repair a fence');
  expect(separate).toMatchObject({ openCases: 2, caseOpened: true, sameCase: false });
  const ambiguous = await say('Can you update me?');
  expect(ambiguous.received).toEqual(['Which job is this about?']);
  expect(ambiguous).toMatchObject({ openCases: 2, caseOpened: false, decisionRecorded: true });
  const selected = await say('The fence job');
  expect(selected).toMatchObject({ openCases: 2, caseOpened: false, sameCase: true, decisionRecorded: true });
}, 60_000);
