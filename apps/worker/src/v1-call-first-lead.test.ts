/**
 * WORK-PACKAGES.md WP2's done-when journey, "call-first lead reaches chat scoping with a seeded
 * brief", played on the worker door from the recorded Twilio and Deepgram exchange
 * (packages/evals/v1/recorded/call-first-lead), with its two-minute timing on the door's clock.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDatabase, seedTestBusinesses, type TestDatabase } from '@handy-os/db/testing';
import { loadV1Journeys, playJourney, type JourneyDoor } from '@handy-os/evals';
import { createV1Door } from './v1-door';

let t: TestDatabase;
let door: JourneyDoor;
const journey = loadV1Journeys().journeys.find((item) => item.id === 'call-first-lead-reaches-chat-scoping')!;
beforeAll(async () => {
  t = await createTestDatabase();
  const business = (await seedTestBusinesses(t.db)).first;
  door = createV1Door(t.db, business, t.admin);
}, 120_000);
afterAll(() => t.close());

it('plays the call-first lead from WhatsApp, through Ben’s recorded call, to chat scoping', async () => {
  const report = await playJourney(door, journey);
  expect(report.pending).toBeNull();
  expect(report.failures).toEqual([]);
  expect(
    await t.admin("select id from exceptions where reason='call_pool_unconfigured' and resolved_at is null"),
  ).toEqual([]);
}, 60_000);

it('measures the brief and the follow-up on the door’s clock, inside two minutes of the call ending', async () => {
  await door.prepare(journey);
  const [lead, call] = journey.stages[0]!.beats;
  const first = await door.play({ ...lead!, checkpoints: [] }, journey);
  // No call task by default (the founder’s decision of 18 Nov 2026).
  expect(first.callTaskDueMinutes).toBeNull();
  const seen = await door.play({ ...call!, checkpoints: [] }, journey);
  expect(seen).toMatchObject({ recordingNotice: false, pressOneToConnect: false, briefSeeded: true });
  // The recording comes back 15s after the call ends, its transcript at 47s, the desk runs at 54s.
  expect(seen.afterCallSeconds).toBe(54);
  expect(seen.callTaskDueMinutes).toBeNull();
}, 60_000);
