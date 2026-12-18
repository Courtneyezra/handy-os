/**
 * Ben's "Cancel this job" at the desk: jobs the customer books and pays on the quote page, and
 * loopback-only doors for what the browser cannot see. A door has the provider refuse one job's
 * refunds, and take them again. Another has the handyman set off, as his app's "On my way" does. A
 * third runs the queued handyman notice as the worker runs it. The last reads what a cancel left
 * behind. Nobody here is real.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { notifyHandyman, receiveMessage } from '@handy-os/comms';
import type { FakeProviders } from '@handy-os/comms/testing';
import { seedFixtureHandyman, seedQuoteFixture } from '@handy-os/api/testing';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import type { SeededBusiness, TestDatabase } from '@handy-os/db/testing';
import { addIdentifier } from '@handy-os/identity';
import type { FakePaymentProvider, ProviderRefund, RefundRequest } from '@handy-os/money';
import { reportProgress } from '@handy-os/orchestration';

/** The handyman's phone, in Ofcom's drama range. */
const HIS_PHONE = '+447700900741';

export interface CancelFixtures {
  handyman: string;
  /** Each a quote the customer books and pays on its page, for Ben to cancel one way or another. */
  quotes: Record<
    'deposit' | 'inFull' | 'refused' | 'started' | 'kept' | 'againHome' | 'againLink',
    { jobId: string; token: string }
  >;
}

/**
 * Four quotes led by one handyman. `inFull` is the tap and shelves with a longer tap, so paying it
 * in full is over the £250 a refund on Ben's list may be without the founder.
 */
export async function seedCancelFixtures(
  database: TestDatabase,
  business: SeededBusiness,
  now: () => Date,
): Promise<CancelFixtures> {
  const handyman = await seedFixtureHandyman(database.db, business, 'Cancel Example', now());
  await withBusiness(database.db, business, (scope) =>
    addIdentifier(scope, {
      partyId: handyman,
      address: { kind: 'phone_e164', value: HIS_PHONE },
      source: 'test',
      by: systemActor('e2e-cancel'),
    }),
  );
  // He has written on WhatsApp today, so a notice to him goes in his open window.
  const wrote = await receiveMessage(
    database.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${HIS_PHONE}`,
      to: `whatsapp:${business.businessPhone}`,
      body: 'Ready for job updates.',
      providerMessageId: randomUUID(),
    },
    { now },
  );
  if (wrote.outcome !== 'recorded') throw new Error(`cancel fixture: ${wrote.outcome}`);
  const quote = (title: string, tapMinutes?: number) =>
    seedQuoteFixture(database.db, business, { handyman, title, ...(tapMinutes ? { tapMinutes } : {}) });
  return {
    handyman,
    quotes: {
      deposit: await quote('Fit the synthetic curtain pole'),
      inFull: await quote('Refit the synthetic kitchen doors', 240),
      refused: await quote('Mend the synthetic fence panel'),
      started: await quote('Hang the synthetic blinds'),
      // The customer keeps this one in Handy Home (portal.spec.ts); nobody cancels it.
      kept: await quote('Hang the synthetic shelf'),
      // The customer books these again (perks.spec.ts): one from Your homes, one from the job's own link.
      againHome: await quote('Mend the synthetic gate latch'),
      againLink: await quote('Paint the synthetic fence post'),
    },
  };
}

/**
 * The provider's refunds as the API asks them: each one recorded, and those for a job in `refusing`
 * refused with its reason, as a provider refuses one. By job, not the fake's own switch, so a spec
 * the other browser worker runs meanwhile still has its refunds taken. As the live provider does, a
 * refund is taken back only from the payments it names, so one naming no payment it took, or less
 * than it asks for, is refused.
 */
export function refundsThrough(fake: FakePaymentProvider) {
  const asked: RefundRequest[] = [];
  const refusing = new Map<string, string>();
  let refused = 0;
  const refuse = (request: RefundRequest, failure: string): ProviderRefund => {
    refused += 1;
    return {
      reference: `fake_re_refused_${refused}`,
      status: 'failed',
      amountPence: request.amountPence,
      failure,
      succeededAt: null,
    };
  };
  return {
    asked,
    refusing,
    async refundPayment(request: RefundRequest): Promise<ProviderRefund> {
      asked.push(request);
      const failure = refusing.get(request.jobId);
      if (failure) return refuse(request, failure);
      const taken = await Promise.all((request.paymentReferences ?? []).map((ref) => fake.getPayment(ref)));
      const covered = taken.reduce(
        (sum, payment) => sum + (payment?.status === 'succeeded' ? payment.amountPence : 0),
        0,
      );
      if (!request.businessId || !request.ledgerKey || covered < request.amountPence)
        return refuse(request, 'no_such_payment');
      return fake.refundPayment(request);
    },
  };
}

/** The doors, at `/__e2e/cancel/...`. */
export function cancelDoors(deps: {
  database: TestDatabase;
  business: SeededBusiness;
  fixtures: CancelFixtures;
  refunds: ReturnType<typeof refundsThrough>;
  providers: FakeProviders;
  now: () => Date;
}) {
  const { database, business, fixtures, refunds, providers, now } = deps;
  const rows = <T extends Record<string, unknown>>(query: string, jobId: string) =>
    database.admin<T>(query, [business.businessId, jobId]);

  return async (request: Request, url: URL): Promise<Response | null> => {
    const match =
      /^\/__e2e\/cancel\/(refunds|set-off|notify|state|texts|heard|finish)\/([0-9a-f-]{36})$/.exec(
        url.pathname,
      );
    if (!match) return null;
    const [, door, jobId] = match as unknown as [string, string, string];

    if (door === 'refunds' && request.method === 'POST') {
      const { fail } = (await request.json()) as { fail: string | null };
      if (fail) refunds.refusing.set(jobId, fail);
      else refunds.refusing.delete(jobId);
      return Response.json({ ok: true });
    }
    if (door === 'set-off' && request.method === 'POST') {
      const result = await reportProgress(
        database.db,
        business,
        { jobId, byPartyId: fixtures.handyman, step: 'on_my_way' },
        { providers, now },
      );
      return Response.json(result);
    }
    // The worker's `handyman.notify` handler, for the cancel notices queued for this job.
    if (door === 'notify' && request.method === 'POST') {
      const queued = await rows<{ payload: { contractorPartyId: string; subjectId: string } }>(
        `select payload from queue.jobs
          where business_id = $1 and type = 'handyman.notify' and payload->>'jobId' = $2
            and payload->>'kind' = 'job_cancelled'`,
        jobId,
      );
      const results = [];
      for (const { payload } of queued)
        results.push(
          await notifyHandyman(
            database.db,
            business,
            {
              jobId,
              contractorPartyId: payload.contractorPartyId,
              kind: 'job_cancelled',
              idempotencyKey: `handyman.job_cancelled:${payload.subjectId}`,
            },
            { providers, now },
          ),
        );
      return Response.json({ results });
    }
    // The customer's own WhatsApp message about this job, from the number on their record: what the
    // automatic first link is bound to. Recorded after paying, as a message later than the quote's
    // version would make checkout refuse the quote as changed.
    if (door === 'heard' && request.method === 'POST') {
      await withBusiness(database.db, business, async (scope) => {
        const [conversation] = await scope.tx
          .select({ conversationId: schema.conversations.id })
          .from(schema.conversations)
          .where(
            and(
              eq(schema.conversations.businessId, scope.businessId),
              eq(schema.conversations.partyId, business.parties.customer),
            ),
          )
          .limit(1);
        const [identifier] = await scope.tx
          .select({ id: schema.partyIdentifiers.id })
          .from(schema.partyIdentifiers)
          .where(
            and(
              eq(schema.partyIdentifiers.businessId, scope.businessId),
              eq(schema.partyIdentifiers.value, business.customerPhone),
            ),
          );
        const id = randomUUID();
        await scope.tx.insert(schema.turns).values({
          id,
          businessId: scope.businessId,
          conversationId: conversation!.conversationId,
          direction: 'inbound',
          channel: 'whatsapp',
          partyIdentifierId: identifier!.id,
          jobId,
          occurredAt: new Date(now().getTime() - 30 * 24 * 3_600_000),
          body: 'Can you fix this?',
          status: 'received',
          retentionClass: 'conversation',
        });
        await appendEvent(scope, {
          type: 'turn.recorded',
          actor: systemActor('e2e-cancel'),
          subjectId: id,
          payload: {
            conversationId: conversation!.conversationId,
            direction: 'inbound',
            channel: 'whatsapp',
            jobId,
          },
          idempotencyKey: `e2e-heard:${id}`,
        });
      });
      return Response.json({ ok: true });
    }
    // The visit is done and signed off: the stage a customer can book the job again from.
    if (door === 'finish' && request.method === 'POST') {
      await withBusiness(database.db, business, async (scope) => {
        const [job] = await scope.tx
          .select({ stage: schema.jobs.stage })
          .from(schema.jobs)
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
        await scope.tx
          .update(schema.jobs)
          .set({ stage: 'done' })
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
        await appendEvent(scope, {
          type: 'job.stage_changed',
          actor: systemActor('e2e-cancel'),
          subjectId: jobId,
          payload: { from: job!.stage, to: 'done' },
          idempotencyKey: `e2e-finish:${jobId}`,
          jobId,
        });
      });
      return Response.json({ ok: true });
    }
    // Every text the fake provider took for the customer's number, whatever it says: the homeowner's link text names no job.
    if (door === 'texts' && request.method === 'GET')
      return Response.json({
        texts: providers.messaging.sent
          .filter((message) => message.to.endsWith(business.customerPhone))
          .map((message) => message.body),
      });
    if (door === 'state' && request.method === 'GET') {
      const [job] = await rows<{ title: string; stage: string; closed: boolean }>(
        `select o.title, j.stage, j.closed_at is not null as closed from jobs j
           join objectives o on o.business_id = j.business_id and o.id = j.objective_id
          where j.business_id = $1 and j.id = $2`,
        jobId,
      );
      const clearing = await rows<{ direction: string; total: string }>(
        `select direction, sum(amount_pence)::text as total from ledger_postings
          where business_id = $1 and job_id = $2 and account = 'provider_clearing' group by direction`,
        jobId,
      );
      const of = (direction: string) =>
        Number(clearing.find((row) => row.direction === direction)?.total ?? 0);
      const bookings = await rows<{ status: string; releasedReason: string | null }>(
        `select status, released_reason as "releasedReason" from bookings
          where business_id = $1 and job_id = $2 and not offer_hold order by held_at`,
        jobId,
      );
      const leads = await rows<{ released: boolean; releasedReason: string | null }>(
        `select released_at is not null as released, released_reason as "releasedReason" from assignments
          where business_id = $1 and job_id = $2 and role = 'lead' order by assigned_at`,
        jobId,
      );
      const cards = await rows<{ kind: string; assignee: string; context: Record<string, unknown> }>(
        `select kind, assignee, context from exceptions
          where business_id = $1 and job_id = $2 and resolved_at is null order by raised_at`,
        jobId,
      );
      const paidWith = await rows<{ reference: string }>(
        `select provider_reference as reference from payments
          where business_id = $1 and job_id = $2 order by provider_reference`,
        jobId,
      );
      const queued = await rows<{ kind: string }>(
        `select payload->>'kind' as kind from queue.jobs
          where business_id = $1 and type = 'handyman.notify' and payload->>'jobId' = $2`,
        jobId,
      );
      const sent = (phone: string) =>
        providers.messaging.sent
          .filter((message) => message.to.endsWith(phone) && message.body.includes(job!.title))
          .map((message) => message.body);
      return Response.json({
        stage: job!.stage,
        closed: job!.closed,
        taken: of('debit'),
        givenBack: of('credit'),
        refundsAsked: refunds.asked.filter((each) => each.jobId === jobId).map((each) => each.amountPence),
        refundedFrom: refunds.asked
          .filter((each) => each.jobId === jobId)
          .map((each) => [...(each.paymentReferences ?? [])].sort()),
        paidWith: paidWith.map((row) => row.reference),
        bookings,
        leads,
        cards,
        handymanNotices: queued.map((row) => row.kind),
        toCustomer: sent(business.customerPhone),
        toHandyman: sent(HIS_PHONE),
      });
    }
    return null;
  };
}
