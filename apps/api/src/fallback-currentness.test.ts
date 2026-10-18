import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { notifyHandyman, sendMessage, setConversationControl } from '@handy-os/comms';
import { createFakeProviders, signTwilio } from '@handy-os/comms/testing';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import { approveOrEditQuote, deliverApprovedQuote, reviewQuoteScope } from '@handy-os/quoting';
import { appendTurn, loadCaseFile, saveCaseFile } from '@handy-os/desk';
import { createChannelRoutes } from './webhooks';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeEach(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterEach(() => t.close());
const NOW = new Date('2026-10-06T12:00:00Z');
const BASE = 'https://api.example.invalid';
const TOKEN = 'synthetic-fallback-token';

async function fixture(kind: 'quote' | 'agent' | 'approval', legacy = false, unknown = false, race = false) {
  const business = seeded.first;
  const providers = createFakeProviders();
  let raced = false;
  const db = race
    ? new Proxy(t.db, {
        get(target, key) {
          if (key === 'transaction')
            return async (...args: Parameters<typeof t.db.transaction>) => {
              const result = await target.transaction(...args);
              if (
                !raced &&
                result &&
                typeof result === 'object' &&
                'plan' in result &&
                'recorded' in result
              ) {
                raced = true;
                await withBusiness(t.db, business, (scope) =>
                  reviewQuoteScope(scope, {
                    jobId: business.jobId,
                    turnId: randomUUID(),
                    by: systemActor('test'),
                  }),
                );
              }
              return result;
            };
          const value: unknown = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      })
    : t.db;
  const routes = createChannelRoutes({
    db,
    publicBaseUrl: BASE,
    providersFor: () => providers,
    secretsFor: () => ({ twilioAuthToken: TOKEN }),
    now: () => NOW,
  });
  const post = async (route: string, fields: Record<string, string>) => {
    const path = `/webhooks/twilio/${business.businessId}/${route}`;
    const body = new URLSearchParams(fields).toString();
    return routes(
      new Request(`http://internal${path}`, {
        method: 'POST',
        body,
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-twilio-signature': signTwilio(TOKEN, `${BASE}${path}`, body),
        },
      }),
    );
  };
  const inbound = (body: string, phone = business.customerPhone) =>
    post('messages', {
      From: `whatsapp:${phone}`,
      To: `whatsapp:${business.businessPhone}`,
      Body: body,
      MessageSid: `SM${randomUUID().replaceAll('-', '')}`,
    });
  expect((await inbound('Please quote for the work.')).status).toBe(200);
  expect((await inbound('Ready to review.', business.contractorPhone)).status).toBe(200);
  await withBusiness(t.db, business, async (scope) => {
    const held = await loadCaseFile(scope, business.caseFileId);
    const inputs = await scope.tx
      .select()
      .from(schema.turns)
      .where(
        and(
          eq(schema.turns.businessId, scope.businessId),
          eq(schema.turns.conversationId, business.conversationId),
          eq(schema.turns.direction, 'inbound'),
        ),
      );
    for (const input of inputs) {
      if (held!.file.turns.some((turn) => turn.id === input.id)) continue;
      const added = appendTurn(held!.file, {
        id: input.id,
        at: NOW.toISOString(),
        channel: 'whatsapp',
        direction: 'inbound',
        partyId: business.parties.customer,
        kind: 'text',
        body: input.body ?? '',
        media: [],
        runId: null,
        approver: null,
        handledBy: 'synthetic-owner-review',
      });
      expect(added.ok).toBe(true);
    }
    await saveCaseFile(scope, held!, { by: partyActor(business.parties.operator), now: NOW });
  });
  if (unknown) {
    const accept = providers.messaging.sendWhatsApp.bind(providers.messaging);
    providers.messaging.sendWhatsApp = async (message) => {
      await accept(message);
      throw Error('synthetic response lost');
    };
  }
  if (kind === 'quote') {
    await approveOrEditQuote(t.db, business, {
      versionId: business.quoteVersionId,
      byPartyId: business.parties.operator,
    });
    if (legacy)
      await sendMessage(
        t.db,
        business,
        {
          sender: 'system.quote',
          approver: systemActor('quote'),
          toPartyId: business.parties.customer,
          jobId: business.jobId,
          body: 'Your quote is ready.',
          idempotencyKey: `legacy:${randomUUID()}`,
        },
        { providers, now: () => NOW },
      );
    else
      await deliverApprovedQuote(t.db, business, {
        providers,
        now: NOW,
        jobId: business.jobId,
        quoteId: business.quoteId,
        versionId: business.quoteVersionId,
        publicSiteOrigin: 'https://quotes.example.invalid',
      });
  } else if (kind === 'approval')
    await notifyHandyman(
      t.db,
      business,
      {
        kind: 'quote_to_approve',
        jobId: business.jobId,
        quoteVersionId: business.quoteVersionId,
        contractorPartyId: business.parties.contractor,
        idempotencyKey: `approval:${randomUUID()}`,
      },
      { providers, now: () => NOW },
    );
  else
    await sendMessage(
      t.db,
      business,
      {
        sender: 'agent.desk',
        approver: 'agent:desk',
        toPartyId: business.parties.customer,
        jobId: business.jobId,
        body: 'For the one blind, what is the postcode?',
        runId: `run_${randomUUID()}`,
        idempotencyKey: `agent:${randomUUID()}`,
      },
      { providers, now: () => NOW },
    );
  expect(providers.messaging.sent).toHaveLength(1);
  const outgoing = providers.messaging.sent[0]!;
  expect(outgoing.channel).toBe('whatsapp');
  const report = () =>
    post(`message-status?turnId=${outgoing.turnId}&channel=whatsapp`, {
      MessageSid: outgoing.id,
      MessageStatus: 'undelivered',
      ErrorCode: '63024',
    });
  return { business, providers, outgoing, inbound, report };
}

it.each(['quote', 'agent', 'approval'] as const)(
  'signed delayed fallback respects currentness for %s',
  async (kind) => {
    const { business, providers, outgoing, inbound, report } = await fixture(kind);
    expect((await inbound('There are two blinds, not one. The wall is tiled, not plaster.')).status).toBe(
      200,
    );
    await withBusiness(t.db, business, (scope) =>
      reviewQuoteScope(scope, {
        jobId: business.jobId,
        turnId: randomUUID(),
        by: systemActor('test'),
      }),
    );
    expect((await report()).status).toBe(204);
    expect((await report()).status).toBe(204);
    expect(providers.messaging.sent).toEqual([outgoing]);
    const rows = await t.admin('select status, channel, delivery_receipts from turns where delivery_id=$1', [
      outgoing.id,
    ]);
    expect(rows).toMatchObject([
      {
        status: 'failed',
        channel: 'whatsapp',
        delivery_receipts: [{ deliveryId: outgoing.id, status: 'failed' }],
      },
    ]);
    expect(
      await t.admin('select id from exceptions where business_id=$1 and job_id=$2 and resolved_at is null', [
        business.businessId,
        business.jobId,
      ]),
    ).not.toHaveLength(0);
  },
);

it.each(['quote', 'agent', 'approval'] as const)('new input alone bars delayed %s fallback', async (kind) => {
  const { providers, outgoing, inbound, report } = await fixture(kind);
  await inbound('Actually the work has changed.');
  expect((await report()).status).toBe(204);
  expect(providers.messaging.sent).toEqual([outgoing]);
});

it.each(['quote', 'agent', 'approval'] as const)(
  'unchanged %s fallback retains words and sends only one SMS',
  async (kind) => {
    const { providers, outgoing, report } = await fixture(kind);
    expect((await report()).status).toBe(204);
    expect((await report()).status).toBe(204);
    expect(providers.messaging.sent.map((message) => [message.channel, message.body])).toEqual([
      ['whatsapp', outgoing.body],
      ['sms', outgoing.body],
    ]);
  },
);

it.each(
  (['quote', 'agent', 'approval'] as const).flatMap((kind) =>
    (['stop', 'human', 'returned'] as const).map((mode) => ({ kind, mode })),
  ),
)('owner and consent changes bar $kind fallback: $mode', async ({ kind, mode }) => {
  const { business, providers, outgoing, inbound, report } = await fixture(kind);
  if (mode === 'stop') await inbound('Do not contact me');
  else
    await withBusiness(t.db, business, async (scope) => {
      await setConversationControl(scope, {
        conversationId: business.conversationId,
        control: 'human',
        by: partyActor(business.parties.operator),
      });
      if (mode === 'returned')
        await setConversationControl(scope, {
          conversationId: business.conversationId,
          control: 'desk',
          by: partyActor(business.parties.operator),
        });
    });
  expect((await report()).status).toBe(204);
  expect(providers.messaging.sent).toEqual([outgoing]);
});

it('missing quote provenance keeps the signed failure visible without fallback', async () => {
  const { providers, outgoing, report } = await fixture('quote', true);
  expect((await report()).status).toBe(204);
  expect(providers.messaging.sent).toEqual([outgoing]);
});

it('approval status changes without a scope advance bar the old notice fallback', async () => {
  const { business, providers, outgoing, report } = await fixture('approval');
  await approveOrEditQuote(t.db, business, {
    versionId: business.quoteVersionId,
    byPartyId: business.parties.operator,
  });
  expect((await report()).status).toBe(204);
  expect(providers.messaging.sent).toEqual([outgoing]);
});

it('a correction between fallback authorization and transport is fenced', async () => {
  const { providers, outgoing, report } = await fixture('quote', false, false, true);
  expect((await report()).status).toBe(204);
  expect(providers.messaging.sent).toEqual([outgoing]);
});

it('a signed failure of an unknown outcome never launches another attempt', async () => {
  const { providers, outgoing, report } = await fixture('agent', false, true);
  expect((await t.admin('select status from turns where id=$1', [outgoing.turnId]))[0]).toEqual({
    status: 'unknown',
  });
  expect((await report()).status).toBe(204);
  expect((await report()).status).toBe(204);
  expect(providers.messaging.sent).toEqual([outgoing]);
});

it('released lead ownership bars the old approval notice fallback', async () => {
  const { business, providers, outgoing, report } = await fixture('approval');
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx
      .update(schema.assignments)
      .set({ releasedAt: NOW, releasedReason: 'synthetic reassignment' })
      .where(
        and(
          eq(schema.assignments.businessId, scope.businessId),
          eq(schema.assignments.id, business.assignmentId),
        ),
      );
    await appendEvent(scope, {
      type: 'assignment.released',
      actor: systemActor('test'),
      subjectId: business.assignmentId,
      payload: {},
      jobId: business.jobId,
      idempotencyKey: `test:release:${business.assignmentId}`,
    });
  });
  expect((await report()).status).toBe(204);
  expect(providers.messaging.sent).toEqual([outgoing]);
});
