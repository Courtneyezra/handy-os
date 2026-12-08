import { customerInputSequence } from '@handy-os/comms';
/** Real backend sessions and pg_blocking_pids prove lock contention, rather than interleaved mocks. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import {
  placeBenCall,
  receiveMessage,
  sendMessage,
  sendHandymanMessage,
  conversationOf,
  deliveryReported,
} from '@handy-os/comms';
import { createFakeVoiceProvider, createFakeProviders, setTestSetting } from '@handy-os/comms/testing';
import { agentActor, partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import { seedTestBusinesses, type TestDatabase, type SeededBusiness } from '@handy-os/db/testing';
import {
  createCaseFile,
  markJobUrgent,
  noteScopingBegun,
  noteTenantHome,
  recordJobCustomerTimeframe,
  saveCaseFile,
  setStage,
  transitionJobStage,
  type StoredCaseFile,
} from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { addHome, addIdentifier, addLandlord, createParty, loadPrincipal } from '@handy-os/identity';
import { assignByOperator, assignLead, moveBookedJob, releaseLead } from '@handy-os/orchestration';
import { recordTenantDays, reviewQuoteScope } from '@handy-os/quoting';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import { confirmBooking, holdSlot } from '@handy-os/scheduling';
import { handleInboundTurn } from '@handy-os/worker';
import { realPostgres } from './postgres';

const NOW = new Date('2026-10-09T10:00:00Z');
const BY = systemActor('contention-test');
let t: TestDatabase;
let business: SeededBusiness;
let serial = 880;
beforeAll(async () => {
  t = await realPostgres();
  business = (await seedTestBusinesses(t.db)).first;
}, 120000);
afterAll(async () => {
  await t?.close();
});
const inside = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, work);
const latch = () => {
  let release!: () => void;
  const promise = new Promise<void>((r) => {
    release = r;
  });
  return { promise, release };
};
/** Until a session waits on a lock: any lock, or one held by the backend `blocker`. */
async function contended(blocker?: number) {
  await expect
    .poll(
      async () => {
        const rows = await t.admin<{ waiting: number }>(
          blocker === undefined
            ? 'select count(*)::integer waiting from pg_stat_activity where datname=current_database() and cardinality(pg_blocking_pids(pid))>0'
            : 'select count(*)::integer waiting from pg_stat_activity where datname=current_database() and $1=any(pg_blocking_pids(pid))',
          blocker === undefined ? [] : [blocker],
        );
        return rows[0]!.waiting;
      },
      { timeout: 10000, interval: 25 },
    )
    .toBeGreaterThan(0);
}
async function fixture() {
  const phone = `+447700900${serial++}`;
  const customer = await inside(async (scope) => {
    const id = await createParty(scope, { displayName: 'Invented Customer', createdFrom: 'staff', by: BY });
    await addIdentifier(scope, {
      partyId: id,
      address: { kind: 'phone_e164', value: phone },
      source: 'test',
      by: BY,
    });
    return id;
  });
  const skill = `fixture_${randomUUID()}`;
  const handyman = await addTestHandyman(t.db, business, { skills: [skill], now: NOW });
  const next = await addTestHandyman(t.db, business, { skills: [skill], now: NOW });
  const jobId = await addTestJob(t.db, business, {
    customerPartyId: customer,
    skills: [skill],
    priced: true,
  });
  const receive = (key: string = randomUUID()) =>
    receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: `whatsapp:${phone}`,
        to: `whatsapp:${business.businessPhone}`,
        body: 'Here are the tap details.',
        providerMessageId: `SM${key}`,
      },
      { now: () => NOW },
    );
  const first = await receive();
  if (first.outcome !== 'recorded') throw new Error('No conversation');
  /** He takes the job, as a claim on the Feed does: behind the job's row lock, he becomes its lead. */
  const answer = async (scope: BusinessScope) => {
    await scope.tx
      .select({ id: schema.jobs.id })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)))
      .for('no key update');
    return assignLead(scope, { jobId, contractorPartyId: handyman, by: partyActor(handyman) }, NOW);
  };
  /** Ben moves it from him to the next handyman: behind the job's row lock, the lead released, then placed by hand. */
  const reassignment = async (scope: BusinessScope) => {
    await scope.tx
      .select({ id: schema.jobs.id })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)))
      .for('no key update');
    const by = (await loadPrincipal(scope, business.parties.operator))!;
    await releaseLead(scope, jobId, partyActor(by.partyId), NOW, 'reassigned');
    return assignByOperator(scope, { jobId, contractorPartyId: next, by }, NOW);
  };
  return { customer, phone, jobId, handyman, next, receive, first, answer, reassignment };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function lockContact(scope: BusinessScope, f: Awaited<ReturnType<typeof fixture>>) {
  await scope.tx
    .select({ id: schema.jobs.id })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, f.jobId)))
    .for('no key update');
  await scope.tx
    .select({ id: schema.parties.id })
    .from(schema.parties)
    .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, f.customer)))
    .for('update');
}
const refusesDesk = {
  handleTurn: async () => {
    throw new Error('AI must not own this turn');
  },
  clockPass: async () => {
    throw new Error('No clock expected');
  },
};

it('an inbound message waits for a claiming transaction and routes once to its committed holder', async () => {
  const f = await fixture();
  const held = latch(),
    release = latch();
  const transfer = inside(async (scope) => {
    await lockContact(scope, f);
    await f.answer(scope);
    held.release();
    await release.promise;
  });
  await held.promise;
  const incoming = f.receive('overlap');
  try {
    await contended();
  } finally {
    release.release();
  }
  await transfer;
  const arrived = await incoming;
  if (arrived.outcome !== 'recorded') throw new Error('Inbound not recorded');
  expect(
    await handleInboundTurn(t.db, business, arrived.turnId, {
      desk: refusesDesk,
      quietMs: 0,
      now: () => NOW,
    }),
  ).toMatchObject({ outcome: 'routed', contractorPartyId: f.handyman });
  expect(await f.receive('overlap')).toMatchObject({ outcome: 'duplicate' });
  expect(await inside((scope) => conversationOf(scope, f.customer))).toMatchObject({ control: 'handyman' });
  expect(
    await t.admin('select job_id from turns where business_id=$1 and id=$2', [
      business.businessId,
      arrived.turnId,
    ]),
  ).toEqual([{ job_id: f.jobId }]);
});

it('intake itself waits behind a reassignment and rereads the new holder without calling AI', async () => {
  const f = await fixture();
  await inside(f.answer);
  const arrived = await f.receive();
  if (arrived.outcome !== 'recorded') throw new Error('No inbound');
  const held = latch(),
    release = latch();
  const transfer = inside(async (scope) => {
    await lockContact(scope, f);
    await f.reassignment(scope);
    held.release();
    await release.promise;
  });
  await held.promise;
  const intake = handleInboundTurn(t.db, business, arrived.turnId, {
    desk: refusesDesk,
    quietMs: 0,
    now: () => NOW,
  });
  try {
    await contended();
  } finally {
    release.release();
  }
  await transfer;
  expect(await intake).toMatchObject({ outcome: 'routed', contractorPartyId: f.next });
});

it('outbound provider IO holds contact until it finishes; reassignment then refuses the previous handyman', async () => {
  const f = await fixture();
  await inside(f.answer);
  const providers = createFakeProviders(randomUUID());
  const entered = latch(),
    release = latch();
  const realSend = providers.messaging.sendWhatsApp.bind(providers.messaging);
  providers.messaging.sendWhatsApp = async (message) => {
    entered.release();
    await release.promise;
    return realSend(message);
  };
  const send = (key: string) =>
    sendHandymanMessage(
      t.db,
      business,
      {
        jobId: f.jobId,
        contractorPartyId: f.handyman,
        text: 'I can help with your tap.',
        idempotencyKey: key,
      },
      { providers, now: () => NOW },
    );
  const outbound = send('io-overlap');
  await entered.promise;
  const transfer = inside(f.reassignment);
  try {
    await contended();
    expect(providers.messaging.sent).toHaveLength(0);
  } finally {
    release.release();
  }
  expect(await outbound).toMatchObject({ outcome: 'sent' });
  await transfer;
  expect(await send('stale-old-holder')).toMatchObject({ outcome: 'absent' });
  expect(providers.messaging.sent).toHaveLength(1);
});

/**
 * An order the scheduler can reach by chance, held on purpose. Ben's reassignment holds the job and
 * the customer (as releaseLead's conversation does) while a send settles: its turn.sent row names the
 * job and the customer, so the foreign keys share-lock both and it waits on the customer. Placing the
 * job then sends Handy's standing draft, and approving it must not ask for a job lock the settling
 * send's share lock refuses: that would close the cycle, and Postgres kills one side with 40P01.
 */
it('placing a job with a standing draft never deadlocks against a send settling on it', async () => {
  const f = await fixture();
  await inside(f.answer);
  const providers = createFakeProviders(randomUUID());
  const sent = await sendHandymanMessage(
    t.db,
    business,
    {
      jobId: f.jobId,
      contractorPartyId: f.handyman,
      text: 'I can help with your tap.',
      idempotencyKey: 'settle',
    },
    { providers, now: () => NOW },
  );
  if (sent.outcome !== 'sent') throw new Error('No send to settle');
  const held = latch(),
    release = latch();
  const transfer = inside(async (scope) => {
    await lockContact(scope, f);
    held.release();
    await release.promise;
    return f.reassignment(scope);
  });
  await held.promise;
  // The settlement's own write: an event on the turn that names the job and the customer.
  const settling = inside((scope) =>
    appendEvent(scope, {
      type: 'turn.sent',
      actor: partyActor(f.handyman),
      subjectId: sent.turnId,
      payload: { channel: 'whatsapp', providerCodes: [] },
      idempotencyKey: `turn.sent:${sent.turnId}:settling-behind-reassignment`,
      channel: 'whatsapp',
      jobId: f.jobId,
      partyId: f.customer,
    }),
  );
  try {
    await contended();
  } finally {
    release.release();
  }
  expect(await transfer).toMatchObject({ assignmentId: expect.any(String) });
  await settling;
  expect(await f.receive()).toMatchObject({ outcome: 'recorded' });
});

/**
 * The same order on a paid job nobody has claimed: Ben's Place books its paid day and moves the job to
 * scheduled while a send settles on it. The stage move must not ask for a job lock the send's share lock
 * refuses.
 */
it('placing a paid unclaimed job books its day without deadlocking against a send settling on it', async () => {
  const f = await fixture();
  await inside(f.answer);
  const sent = await sendHandymanMessage(
    t.db,
    business,
    {
      jobId: f.jobId,
      contractorPartyId: f.handyman,
      text: 'I can help with your tap.',
      idempotencyKey: 'settle-paid',
    },
    { providers: createFakeProviders(randomUUID()), now: () => NOW },
  );
  if (sent.outcome !== 'sent') throw new Error('No send to settle');
  const claimId = randomUUID();
  await inside(async (scope) => {
    await releaseLead(scope, f.jobId, partyActor(f.handyman), NOW, 'reassigned');
    await transitionJobStage(scope, { jobId: f.jobId, to: 'accepted', by: BY, evidence: `claim:${claimId}` });
    await scope.tx.insert(schema.jobClaims).values({
      id: claimId,
      businessId: scope.businessId,
      jobId: f.jobId,
      status: 'open',
      day: '2026-10-12',
      slot: 'am',
      minutes: 60,
      openedAt: NOW,
      createdAt: NOW,
    });
    await appendEvent(scope, {
      type: 'job_claim.opened',
      actor: BY,
      subjectId: claimId,
      payload: { jobId: f.jobId, urgent: false, status: 'open' },
      idempotencyKey: `job_claim.opened:${claimId}`,
      jobId: f.jobId,
    });
  });
  const held = latch(),
    release = latch();
  const placing = inside(async (scope) => {
    await lockContact(scope, f);
    held.release();
    await release.promise;
    const by = (await loadPrincipal(scope, business.parties.operator))!;
    return assignByOperator(scope, { jobId: f.jobId, contractorPartyId: f.next, by }, NOW);
  });
  await held.promise;
  const settling = inside((scope) =>
    appendEvent(scope, {
      type: 'turn.sent',
      actor: partyActor(f.handyman),
      subjectId: sent.turnId,
      payload: { channel: 'whatsapp', providerCodes: [] },
      idempotencyKey: `turn.sent:${sent.turnId}:settling-behind-place`,
      channel: 'whatsapp',
      jobId: f.jobId,
      partyId: f.customer,
    }),
  );
  try {
    await contended();
  } finally {
    release.release();
  }
  expect(await placing).toMatchObject({ assignmentId: expect.any(String) });
  await settling;
  const booked = await inside((scope) =>
    scope.tx
      .select({ contractor: schema.bookings.contractorPartyId, status: schema.bookings.status })
      .from(schema.bookings)
      .where(and(eq(schema.bookings.businessId, scope.businessId), eq(schema.bookings.jobId, f.jobId))),
  );
  expect(booked).toEqual([{ contractor: f.next, status: 'confirmed' }]);
});

/**
 * The same order on a booked job Ben moves to another handyman, with the gate's own send: the move holds
 * the job and the customer (as releasing the lead does) while the handyman's message settles, its
 * turn.sent row share-locking the job and waiting on the customer. Putting the job back on the Feed must
 * not ask for a job lock that share lock refuses, or Postgres kills one side: Ben's move fails, or the
 * message has gone out with its result unrecorded.
 */
it('moving a booked job to another handyman never deadlocks against a send settling on it', async () => {
  const f = await fixture();
  await inside(f.answer);
  await inside(async (scope) => {
    const by = partyActor(f.handyman);
    const { bookingId } = await holdSlot(
      scope,
      { jobId: f.jobId, contractorPartyId: f.handyman, day: '2026-10-12', slot: 'am', minutes: 60, by },
      NOW,
    );
    await confirmBooking(scope, { bookingId, by }, NOW);
    await transitionJobStage(scope, {
      jobId: f.jobId,
      to: 'scheduled',
      by: BY,
      evidence: `booking:${bookingId}`,
    });
  });
  const providers = createFakeProviders(randomUUID());
  const delivering = latch(),
    delivered = latch();
  const deliver = providers.messaging.sendWhatsApp.bind(providers.messaging);
  providers.messaging.sendWhatsApp = async (message) => {
    delivering.release();
    await delivered.promise;
    return deliver(message);
  };
  const sending = sendHandymanMessage(
    t.db,
    business,
    {
      jobId: f.jobId,
      contractorPartyId: f.handyman,
      text: 'I can help with your tap.',
      idempotencyKey: 'settle-move',
    },
    { providers, now: () => NOW },
  );
  await delivering.promise;
  // The settlement's first lock is its turn's row: held here, it starts only once the move holds the
  // job and the customer, so it reaches the customer second whichever session the scheduler runs first.
  const turnHeld = latch(),
    settleMayStart = latch();
  const holdingTurn = inside(async (scope) => {
    const [turn] = await scope.tx
      .select({ id: schema.turns.id })
      .from(schema.turns)
      .where(
        and(
          eq(schema.turns.businessId, scope.businessId),
          eq(schema.turns.jobId, f.jobId),
          eq(schema.turns.direction, 'outbound'),
          eq(schema.turns.status, 'pending'),
        ),
      )
      .for('update');
    if (!turn) throw new Error('No send in flight');
    turnHeld.release();
    await settleMayStart.promise;
    return turn.id;
  });
  await turnHeld.promise;
  const held = latch(),
    release = latch();
  let mover = 0;
  const moving = inside(async (scope) => {
    const self = await scope.tx.execute(sql`select pg_backend_pid() as pid`);
    mover = (self as { rows: { pid: number }[] }).rows[0]!.pid;
    // The provider call holds the job and the customer: the move takes them once it has finished.
    await lockContact(scope, f);
    held.release();
    await release.promise;
    const by = (await loadPrincipal(scope, business.parties.operator))!;
    return moveBookedJob(scope, { jobId: f.jobId, to: 'handyman', reason: 'desk', by }, NOW);
  });
  delivered.release();
  await held.promise;
  settleMayStart.release();
  const turnId = await holdingTurn;
  try {
    await contended(mover);
  } finally {
    release.release();
  }
  expect(await moving).toMatchObject({ to: 'handyman', claimId: expect.any(String) });
  expect(await sending).toMatchObject({ outcome: 'sent' });
  expect(
    await t.admin(
      "select count(*)::integer n from events where business_id=$1 and type='turn.sent' and subject_id=$2",
      [business.businessId, turnId],
    ),
  ).toEqual([{ n: 1 }]);
});

/** The conversation the desk keeps on the fixture's job, opened by its first message and now scoping. */
async function caseFileOn(f: Fixture): Promise<StoredCaseFile> {
  const { file } = openConversation(
    { personId: f.customer, address: f.phone, text: 'The kitchen tap drips.', at: NOW.toISOString() },
    { now: () => NOW },
  );
  file.id = randomUUID();
  const moved = setStage(file, 'scoping', 'the customer described the work', { now: () => NOW });
  if (!moved.ok) throw new Error(moved.reason);
  return inside((scope) =>
    createCaseFile(scope, {
      file,
      conversationId: f.first.conversationId,
      partyId: f.customer,
      jobId: f.jobId,
      by: BY,
    }),
  );
}
/** How each session ended: ok, or the PostgreSQL code that ended it (40P01 is a deadlock). */
async function endings(...sessions: Promise<unknown>[]): Promise<string[]> {
  const codeOf = (error: unknown): string | undefined => {
    const { code, cause } = (error ?? {}) as { code?: unknown; cause?: unknown };
    return typeof code === 'string' ? code : cause ? codeOf(cause) : undefined;
  };
  return (await Promise.allSettled(sessions)).map((ended) =>
    ended.status === 'fulfilled' ? 'ok' : (codeOf(ended.reason) ?? String(ended.reason)),
  );
}

/**
 * The desk's last save of a turn holds the conversation's row and its claim on the queue, not the
 * customer's contact. Its events share-lock the job and the customer, so a save that asked for the job
 * only after them waited on a contact path that held the job and was taking the customer: a cycle, and
 * Postgres ended the desk's turn with 40P01 at its lock on the job. Asking for the job first, as every
 * contact path does, makes the save wait its turn instead.
 */
it("the desk's save of a conversation waits behind a contact path on its job instead of deadlocking", async () => {
  const f = await fixture();
  const held = await caseFileOn(f);
  const holding = latch(),
    release = latch();
  const contact = inside(async (scope) => {
    await scope.tx
      .select({ id: schema.jobs.id })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, f.jobId)))
      .for('no key update');
    holding.release();
    await release.promise;
    await lockContact(scope, f);
  });
  await holding.promise;
  const saving = inside((scope) => saveCaseFile(scope, held, { by: BY, now: NOW }));
  try {
    await contended();
  } finally {
    release.release();
  }
  expect(await endings(contact, saving)).toEqual(['ok', 'ok']);
  expect(await saving).toMatchObject({ revision: held.revision + 1 });
});

/**
 * The desk's other steps on a job run holding the customer's contact (the job, then the customer),
 * while a send may be settling on that job: its turn.sent row share-locks the job and waits on the
 * customer. A step that then asked for the job FOR UPDATE would wait on that share lock and close the
 * cycle, so each takes the lock its contact already holds.
 */
const deskSteps: Array<[string, (f: Fixture) => Promise<(scope: BusinessScope) => Promise<unknown>>]> = [
  [
    'saving the conversation',
    async (f) => {
      const held = await caseFileOn(f);
      return (scope) => saveCaseFile(scope, held, { by: BY, now: NOW });
    },
  ],
  [
    'recording when the customer wants the work',
    async (f) => (scope) =>
      recordJobCustomerTimeframe(scope, {
        jobId: f.jobId,
        fact: {
          id: randomUUID(),
          key: 'customer_timeframe',
          value: JSON.stringify({ urgency: 'by_date', byDate: '2026-11-30', label: 'Before December' }),
          at: NOW.toISOString(),
          by: 'scoping',
          source: { kind: 'seed', note: 'invented timing statement' },
        },
        by: BY,
      }),
  ],
  [
    'noting that scoping has begun',
    async (f) => {
      const held = await caseFileOn(f);
      return (scope) => noteScopingBegun(scope, held, BY);
    },
  ],
  [
    'marking the job urgent',
    async (f) => (scope) => markJobUrgent(scope, { jobId: f.jobId, turnId: f.first.turnId, by: BY }),
  ],
  [
    "reviewing the quote's scope",
    async (f) => (scope) => reviewQuoteScope(scope, { jobId: f.jobId, turnId: f.first.turnId, by: BY }),
  ],
  [
    "recording a tenant's days",
    async (f) => (scope) =>
      recordTenantDays(scope, { jobId: f.jobId, days: [{ day: '2026-10-12', slot: null }], by: BY, at: NOW }),
  ],
  [
    "placing the job at a tenant's home",
    async (f) => {
      await inside(async (scope) => {
        const writing = { by: BY, createdFrom: 'staff' as const };
        const { landlordId } = await addLandlord(scope, {
          ...writing,
          name: 'Invented Landlord',
          phone: `+447700900${serial++}`,
          kind: 'landlord',
        });
        await addHome(scope, {
          ...writing,
          landlordId,
          address: '14 Test Road, Beeston, NG9 2AB',
          tenants: [{ name: 'Invented Customer', phone: f.phone }],
        });
      });
      const held = await caseFileOn(f);
      return (scope) => noteTenantHome(scope, held, { by: BY, now: NOW });
    },
  ],
];
it.each(deskSteps)(
  '%s, holding the contact, never deadlocks against a send settling on the job',
  async (_, prepare) => {
    const f = await fixture();
    const step = await prepare(f);
    const sent = await sendMessage(
      t.db,
      business,
      {
        preparedThrough: await inside((scope) => customerInputSequence(scope, f.customer)),
        sender: 'agent.desk',
        approver: agentActor('desk'),
        toPartyId: f.customer,
        jobId: f.jobId,
        body: 'Thanks, we are looking at the tap.',
        runId: 'contention',
        idempotencyKey: `desk-reply:${f.jobId}`,
      },
      { providers: createFakeProviders(randomUUID()), now: () => NOW },
    );
    if (sent.outcome !== 'sent') throw new Error('No send to settle');
    const held = latch(),
      release = latch();
    const desk = inside(async (scope) => {
      await lockContact(scope, f);
      held.release();
      await release.promise;
      await step(scope);
    });
    await held.promise;
    const settling = inside((scope) =>
      appendEvent(scope, {
        type: 'turn.sent',
        actor: agentActor('desk'),
        subjectId: sent.turnId,
        payload: { channel: 'whatsapp', providerCodes: [] },
        idempotencyKey: `turn.sent:${sent.turnId}:settling-behind-desk`,
        channel: 'whatsapp',
        jobId: f.jobId,
        partyId: f.customer,
      }),
    );
    try {
      await contended();
    } finally {
      release.release();
    }
    expect(await endings(desk, settling)).toEqual(['ok', 'ok']);
  },
);

it('transfer wins over stale AI delivery and concurrent delivery callbacks settle only once', async () => {
  const f = await fixture();
  const providers = createFakeProviders(randomUUID());
  const old = {
    preparedThrough: await withBusiness(t.db, business, (scope) => customerInputSequence(scope, f.customer)),
    sender: 'agent.desk' as const,
    approver: agentActor('desk'),
    toPartyId: f.customer,
    jobId: f.jobId,
    body: 'Thanks for the details.',
    runId: 'contention',
    idempotencyKey: 'before-transfer',
  };
  const sent = await sendMessage(t.db, business, old, { providers, now: () => NOW });
  expect(sent).toMatchObject({ outcome: 'sent' });
  const deliveryId = providers.messaging.sent[0]!.id;
  const held = latch(),
    release = latch();
  const transfer = inside(async (scope) => {
    await lockContact(scope, f);
    await f.answer(scope);
    held.release();
    await release.promise;
  });
  await held.promise;
  const stale = sendMessage(
    t.db,
    business,
    { ...old, idempotencyKey: 'after-transfer' },
    { providers, now: () => NOW },
  );
  const callbacks = Promise.all(
    [1, 2].map(() =>
      deliveryReported(t.db, business, { deliveryId, status: 'delivered' }, { providers, now: () => NOW }),
    ),
  );
  try {
    await contended();
  } finally {
    release.release();
  }
  await transfer;
  expect(await stale).toMatchObject({ outcome: 'refused', reason: 'person_in_control' });
  expect((await callbacks).map((r) => r.outcome).sort()).toEqual(['delivered', 'unchanged']);
  expect(providers.messaging.sent).toHaveLength(1);
  const events = await t.admin(
    "select id from events where business_id=$1 and type='turn.delivered' and subject_id=$2",
    [business.businessId, sent.outcome === 'sent' ? sent.turnId : null],
  );
  expect(events).toHaveLength(1);
});

it('guarded and callback Ben preparations take contact locks before business serialization', async () => {
  const f = await fixture();
  await setTestSetting(t.db, business, 'call.bridge_enabled', false, NOW);
  const held = latch();
  const release = latch();
  const voice = createFakeVoiceProvider();
  const deps = { voice, publicBaseUrl: 'https://api.example.invalid', now: () => NOW };
  const guarded = placeBenCall(
    t.db,
    business,
    { conversationId: f.first.conversationId, jobId: f.jobId, runId: randomUUID(), immediate: true },
    {
      ...deps,
      assertCurrent: async (scope) => {
        await lockContact(scope, f);
        held.release();
        await release.promise;
      },
    },
  );
  await held.promise;
  const callback = placeBenCall(
    t.db,
    business,
    { conversationId: f.first.conversationId, jobId: null, runId: randomUUID(), immediate: true },
    deps,
  );
  try {
    await contended();
  } finally {
    release.release();
  }
  expect(await guarded).toEqual({ ok: false, reason: 'switched_off' });
  expect(await callback).toEqual({ ok: false, reason: 'switched_off' });
});
