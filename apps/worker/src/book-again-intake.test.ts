// Intent (the approved perks answer, "Book again in one tap ... address and access notes filled in"):
// the words a tap leaves reach the desk and join the repeat job it opened, so the customer has one new
// job and the router is shown it as their case. The embedded test Postgres, the fake providers and
// scripted models: no key is read and nothing is spent.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CASE_ROUTER_SYSTEM } from '@handy-os/agents';
import {
  FakeModelClient,
  callRepliesRead,
  composerWrites,
  routerReading,
  scopingReading,
} from '@handy-os/agents/testing';
import { startBookAgain } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { openCaseFilesOf } from '@handy-os/desk';
import { keepJobInPortal } from '@handy-os/identity';
import { and, eq } from 'drizzle-orm';
import { workDeskQueue } from './desk-worker';

const NOW = new Date('2026-10-06T12:00:00Z');
let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(() => t.close());

it('puts the tap’s words on the repeat job it opened, shown to the router as their case, and opens no second job', async () => {
  // The seed's job is paid; finishing it makes it one a homeowner can book again.
  const source = { id: business.jobId, customer_party_id: business.parties.customer };
  const started = await withBusiness(t.db, business, async (scope) => {
    const by = systemActor('test');
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'done' })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, source.id)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: by,
      subjectId: source.id,
      payload: { from: 'scoping', to: 'done' },
      idempotencyKey: `test:job.stage_changed:${source.id}:done`,
      jobId: source.id,
    });
    await keepJobInPortal(scope, { jobId: source.id, by, now: NOW, issueLink: false });
    const again = await startBookAgain(scope, {
      partyId: source.customer_party_id,
      fromJobId: source.id,
      note: 'The same again please',
      now: NOW,
    });
    if (again.outcome !== 'started') throw new Error(again.outcome);
    return again;
  });
  const jobsBefore = await t.admin('select id from jobs where customer_party_id = $1', [
    source!.customer_party_id,
  ]);

  const shown: string[] = [];
  const client = new FakeModelClient({
    router: callRepliesRead({}, (call) => {
      if (call.system !== CASE_ROUTER_SYSTEM) return routerReading();
      shown.push(call.user);
      const ref = new RegExp(`^- (case:${started.jobId}):`, 'm').exec(call.user)?.[1] ?? null;
      return {
        intent: ref ? 'quote_followup' : 'new_enquiry',
        case_id: ref,
        urgency: 'none',
        confidence: 0.9,
        entities: { job: null, location: null, when: null },
      };
    }),
    specialist: () => scopingReading({ facts: [], answeredSubjects: [] }),
    composer: () => composerWrites('Thanks.'),
  });
  await workDeskQueue(t.db, business, {
    providers: createFakeProviders(),
    now: () => NOW,
    quietMs: 0,
    desk: { client },
    caseRouter: true,
  });

  expect(shown[0]).toContain(`case:${started.jobId}`);
  expect(
    await t.admin('select id from jobs where customer_party_id = $1', [source!.customer_party_id]),
  ).toEqual(jobsBefore);
  const files = await withBusiness(t.db, business, (scope) =>
    openCaseFilesOf(scope, source!.customer_party_id),
  );
  const repeat = files.find((file) => file.jobId === started.jobId);
  expect(repeat?.file.turns.some((turn) => turn.body.includes('The same again please'))).toBe(true);
});
