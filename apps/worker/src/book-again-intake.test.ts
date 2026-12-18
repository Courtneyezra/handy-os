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
import { customerInputSequence, repeatContactOf, sendMessage, startBookAgain } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { openCaseFilesOf, openEnquiryJob } from '@handy-os/desk';
import { addIdentifier, keepJobInPortal } from '@handy-os/identity';
import { and, eq } from 'drizzle-orm';
import { PRODUCTION_DESK_FLAGS, workDeskQueue } from './desk-worker';

const NOW = new Date('2026-10-06T12:00:00Z');
let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(() => t.close());

async function endJob(jobId: string, from: string) {
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'cancelled' })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: systemActor('test'),
      subjectId: jobId,
      payload: { from: from as never, to: 'cancelled' },
      idempotencyKey: `test:job.stage_changed:${jobId}:cancelled`,
      jobId,
    });
  });
}

async function tapOnFinishedJob(note: string) {
  // An earlier case's repeat is over, so this tap opens its own.
  const open = await t.admin(
    "select id, stage from jobs where scope ? 'repeatJobId' and stage not in ('cancelled','closed','done') and customer_party_id = $1",
    [business.parties.customer],
  );
  for (const job of open) await endJob(job.id as string, job.stage as string);
  // The seed's job is paid; finishing it makes it one a homeowner can book again.
  const source = { id: business.jobId, customer_party_id: business.parties.customer };
  const started = await withBusiness(t.db, business, async (scope) => {
    const by = systemActor('test');
    const [job] = await scope.tx
      .select({ stage: schema.jobs.stage })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, source.id)));
    if (job!.stage !== 'done') {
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
    }
    await keepJobInPortal(scope, { jobId: source.id, by, now: NOW, issueLink: false });
    const again = await startBookAgain(scope, {
      partyId: source.customer_party_id,
      fromJobId: source.id,
      note,
      now: NOW,
    });
    if (again.outcome !== 'started') throw new Error(again.outcome);
    return again;
  });
  return { source, started };
}

const routerSaysNewEnquiry = () =>
  new FakeModelClient({
    // A router that never recognises the case: the words are attributed to the repeat job all the same.
    router: callRepliesRead({}, (call) =>
      call.system !== CASE_ROUTER_SYSTEM
        ? routerReading()
        : {
            intent: 'new_enquiry',
            case_id: null,
            urgency: 'none',
            confidence: 0.9,
            entities: { job: null, location: null, when: null },
          },
    ),
    specialist: () => scopingReading({ facts: [], answeredSubjects: [] }),
    composer: () => composerWrites('Thanks.'),
  });

it('puts the tap’s words on the repeat job it opened even when the router would call them a new enquiry, and opens no second job', async () => {
  const { source, started } = await tapOnFinishedJob('The same again please');
  const jobsBefore = await t.admin('select id from jobs where customer_party_id = $1', [
    source.customer_party_id,
  ]);
  const client = routerSaysNewEnquiry();
  await workDeskQueue(t.db, business, {
    providers: createFakeProviders(),
    now: () => NOW,
    quietMs: 0,
    desk: { client },
    ...PRODUCTION_DESK_FLAGS,
  });

  expect(
    await t.admin('select id from jobs where customer_party_id = $1', [source.customer_party_id]),
  ).toEqual(jobsBefore);
  const files = await withBusiness(t.db, business, (scope) =>
    openCaseFilesOf(scope, source.customer_party_id),
  );
  const repeat = files.find((file) => file.jobId === started.jobId);
  expect(repeat?.file.turns.some((turn) => turn.body.includes('The same again please'))).toBe(true);
});

it('consumes a tap whose repeat job ended before it was read: no new job, and its words reach no other open case', async () => {
  const { source, started } = await tapOnFinishedJob('The same again, please, with the side gate');
  // Another job of theirs is still open: it is the case a stray form turn could attach to.
  const other = await withBusiness(t.db, business, (scope) =>
    openEnquiryJob(scope, { customerPartyId: source.customer_party_id, by: systemActor('test') }),
  );
  await endJob(started.jobId, 'scoping');
  const jobsBefore = await t.admin('select id from jobs where customer_party_id = $1', [
    source.customer_party_id,
  ]);

  await workDeskQueue(t.db, business, {
    providers: createFakeProviders(),
    now: () => NOW,
    quietMs: 0,
    desk: { client: routerSaysNewEnquiry() },
    ...PRODUCTION_DESK_FLAGS,
  });

  expect(
    await t.admin('select id from jobs where customer_party_id = $1', [source.customer_party_id]),
  ).toEqual(jobsBefore);
  const files = await withBusiness(t.db, business, (scope) =>
    openCaseFilesOf(scope, source.customer_party_id),
  );
  expect(files.flatMap((file) => file.file.turns).some((turn) => turn.body.includes('side gate'))).toBe(
    false,
  );
  expect(files.find((file) => file.jobId === other.jobId)).toBeUndefined();
});

it('answers a repeat only at the number it was started from, never a typed email or another number', async () => {
  const { source, started } = await tapOnFinishedJob('Again, please');
  const by = systemActor('test');
  await withBusiness(t.db, business, async (scope) => {
    await addIdentifier(scope, {
      partyId: source.customer_party_id,
      address: { kind: 'email', value: 'typed-on-a-form@example.invalid' },
      source: 'form',
      by,
    });
  });
  const providers = createFakeProviders();
  const send = async (channel: 'whatsapp' | 'email' | undefined, key: string) =>
    sendMessage(
      t.db,
      business,
      {
        preparedThrough: await withBusiness(t.db, business, (scope) =>
          customerInputSequence(scope, source.customer_party_id),
        ),
        sender: 'agent.desk',
        approver: 'agent:desk',
        toPartyId: source.customer_party_id,
        jobId: started.jobId,
        ...(channel ? { channel } : {}),
        body: 'Your new price is ready.',
        idempotencyKey: `test:repeat-reach:${key}`,
        runId: `test:repeat-reach:${key}`,
      },
      { providers, now: () => NOW },
    );
  const email = await send('email', 'email');
  expect(email.outcome).toBe('refused');
  expect(providers.email.sent).toEqual([]);
  const text = await send(undefined, 'default');
  expect(text.outcome).toBe('sent');
  const [tap] = await t.admin(
    `select i.value as phone from turns t join party_identifiers i on i.id = t.party_identifier_id
     where t.job_id = $1 and t.delivery_id = $2`,
    [started.jobId, `book-again:${started.jobId}`],
  );
  expect(providers.messaging.sent.map((m) => m.to)).toEqual([tap!.phone]);
});

it('keeps no copy of the number on the job, speaks it only to the customer, and fails closed once it is erased', async () => {
  const { source, started } = await tapOnFinishedJob('Again, with the side gate');
  const [job] = await t.admin('select scope from jobs where id = $1', [started.jobId]);
  expect(JSON.stringify(job!.scope)).not.toMatch(/\+44\d{9,}/);
  const pin = (partyId: string) =>
    withBusiness(t.db, business, (scope) => repeatContactOf(scope, started.jobId, partyId));
  const [tap] = await t.admin(
    `select i.value as phone from turns t join party_identifiers i on i.id = t.party_identifier_id
     where t.job_id = $1 and t.delivery_id = $2`,
    [started.jobId, `book-again:${started.jobId}`],
  );
  expect(await pin(source.customer_party_id)).toEqual({ phone: tap!.phone });
  // A handyman's own notice about the repeat goes to his own number: no pin applies to him.
  expect(await pin(business.parties.contractor)).toBeNull();
  await withBusiness(t.db, business, async (scope) => {
    const [row] = await scope.tx
      .update(schema.partyIdentifiers)
      .set({ value: 'erased:test', erasedAt: NOW })
      .where(
        and(
          eq(schema.partyIdentifiers.businessId, scope.businessId),
          eq(schema.partyIdentifiers.value, tap!.phone as string),
        ),
      )
      .returning({ id: schema.partyIdentifiers.id });
    await appendEvent(scope, {
      type: 'party.identifier_erased',
      actor: systemActor('test'),
      subjectId: row!.id,
      payload: { reason: 'erasure' },
      idempotencyKey: `test:identifier_erased:${row!.id}`,
    });
  });
  expect(await pin(source.customer_party_id)).toEqual({ phone: null });
});
