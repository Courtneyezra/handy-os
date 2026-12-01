import { customerInputSequence } from '@handy-os/comms';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { sendBalanceNotices } from '@handy-os/money';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { notifyHandyman, retireSenderIdentity, sendMessage, setConversationControl } from '@handy-os/comms';
import { createFakeProviders, signTwilio } from '@handy-os/comms/testing';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import {
  createTestDatabase,
  snapshotTestDatabase,
  realPostgres,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import { approveOrEditQuote, deliverApprovedQuote, reviewQuoteScope } from '@handy-os/quoting';
import { appendTurn, loadCaseFile, saveCaseFile } from '@handy-os/desk';
import { createChannelRoutes } from './webhooks';

let t: TestDatabase;
let seeded: SeededBusinesses;
let shared: TestDatabase;
let sharedSeed: SeededBusinesses;
let reset: () => Promise<void>;
beforeAll(async () => {
  shared = await createTestDatabase();
  sharedSeed = await seedTestBusinesses(shared.db);
  reset = await snapshotTestDatabase(shared);
});
beforeEach(async () => {
  t = shared;
  seeded = sharedSeed;
  await reset();
});
afterEach(async () => {
  if (t !== shared) await t.close();
});
afterAll(() => shared.close());
const NOW = new Date('2026-10-06T12:00:00Z');
const BASE = 'https://api.example.invalid';
const TOKEN = 'synthetic-fallback-token';

async function fixture(
  kind: 'quote' | 'agent' | 'approval' | 'invoice',
  legacy = false,
  unknown = false,
  race = false,
) {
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
  const sendKey = `${kind}:${randomUUID()}`;
  if (kind === 'quote')
    await approveOrEditQuote(t.db, business, {
      versionId: business.quoteVersionId,
      byPartyId: business.parties.operator,
    });
  const replay = async () => {
    if (kind === 'quote') {
      if (legacy)
        return sendMessage(
          t.db,
          business,
          {
            preparedThrough: await withBusiness(t.db, business, (scope) =>
              customerInputSequence(scope, business.parties.customer),
            ),
            sender: 'system.quote',
            approver: systemActor('quote'),
            toPartyId: business.parties.customer,
            jobId: business.jobId,
            body: 'Your quote is ready.',
            idempotencyKey: sendKey,
          },
          { providers, now: () => NOW },
        );
      else
        return deliverApprovedQuote(t.db, business, {
          providers,
          now: NOW,
          jobId: business.jobId,
          quoteId: business.quoteId,
          versionId: business.quoteVersionId,
          publicSiteOrigin: 'https://quotes.example.invalid',
        });
    } else if (kind === 'approval')
      return notifyHandyman(
        t.db,
        business,
        {
          kind: 'quote_to_approve',
          jobId: business.jobId,
          quoteVersionId: business.quoteVersionId,
          contractorPartyId: business.parties.contractor,
          idempotencyKey: sendKey,
        },
        { providers, now: () => NOW },
      );
    else if (kind === 'invoice')
      return sendBalanceNotices(
        t.db,
        business,
        [
          {
            kind: 'invoice',
            preparedThrough: await withBusiness(t.db, business, (scope) =>
              customerInputSequence(scope, business.parties.customer),
            ),
            invoiceId: business.invoiceId,
            jobId: business.jobId,
            toPartyId: business.parties.customer,
            channel: 'whatsapp',
            sender: 'system.invoice',
            subject: 'Your invoice',
            body: 'Your invoice TEST-1 is ready. £10.00 has been paid and £20.00 is due by 20 October. The VAT inside the balance is £3.33.',
            fields: { number: 'TEST-1', balance: '£20.00', due_on: '20 October', pay_url: '' },
            idempotencyKey: sendKey,
          },
        ],
        { providers, now: () => NOW },
      );
    else
      return sendMessage(
        t.db,
        business,
        {
          preparedThrough: await withBusiness(t.db, business, (scope) =>
            customerInputSequence(scope, business.parties.customer),
          ),
          sender: 'agent.desk',
          approver: 'agent:desk',
          toPartyId: business.parties.customer,
          jobId: business.jobId,
          body: 'For the one blind, what is the postcode?',
          runId: `run_${randomUUID()}`,
          idempotencyKey: sendKey,
        },
        { providers, now: () => NOW },
      );
  };
  await replay();
  expect(providers.messaging.sent).toHaveLength(1);
  const outgoing = providers.messaging.sent[0]!;
  expect(outgoing.channel).toBe('whatsapp');
  const report = () =>
    post(`message-status?turnId=${outgoing.turnId}&channel=whatsapp`, {
      MessageSid: outgoing.id,
      MessageStatus: 'undelivered',
      ErrorCode: '63024',
    });
  return { business, providers, outgoing, inbound, report, replay };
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

/**
 * Intent: words nothing else may carry stay on the failed message for Ben. No email can go here. The
 * quote link has approved SMS words, so its text sender is off too. It stays on for the others: no
 * text may carry the desk's own words to a number that never texted (ruling 34), or a handyman's
 * approval notice.
 */
it.each(['quote', 'agent', 'approval'] as const)(
  'unchanged %s that no text or email may carry preserves failed words for Ben',
  async (kind) => {
    const { business, providers, outgoing, report, replay } = await fixture(kind);
    await withBusiness(t.db, business, async (scope) => {
      const retired = kind === 'quote' ? (['email', 'sms'] as const) : (['email'] as const);
      for (const channel of retired)
        await retireSenderIdentity(scope, { channel, by: partyActor(business.parties.operator) });
    });
    const history = await t.admin('select * from quote_versions where quote_id=$1', [business.quoteId]);
    const records = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await report()).status).toBe(204);
      const receipt = await replay();
      if (kind === 'quote') expect(receipt).toBe(false);
      else expect(receipt).toMatchObject({ outcome: 'failed', duplicate: true, turnId: outgoing.turnId });
      expect(providers.messaging.sent).toEqual([outgoing]);
      const turns = await t.admin('select * from turns where id=$1', [outgoing.turnId]);
      expect(turns).toMatchObject([
        {
          body: outgoing.body,
          status: 'failed',
          channel: 'whatsapp',
          delivery_receipts: [{ deliveryId: outgoing.id, status: 'failed' }],
        },
      ]);
      const exceptions = await t.admin('select * from exceptions where public_key=$1', [
        `message_unsent:${outgoing.turnId}`,
      ]);
      expect(exceptions).toMatchObject([
        {
          business_id: business.businessId,
          job_id: business.jobId,
          kind: 'message_unsent',
          assignee: 'desk',
          resolved_at: null,
        },
      ]);
      expect(exceptions).toHaveLength(1);
      records.push({ attempt, receipt, turns, exceptions, providerAttempts: [...providers.messaging.sent] });
    }
    expect(await t.admin('select * from quote_versions where quote_id=$1', [business.quoteId])).toEqual(
      history,
    );
    if (process.env.CURRENTNESS_EVIDENCE_DIR)
      await writeFile(
        `${process.env.CURRENTNESS_EVIDENCE_DIR}/repair-fallback-${kind}.json`,
        JSON.stringify({ kind, originalText: outgoing.body, caseId: business.caseFileId, records }),
      );
  },
);

it('approved invoice producer falls back once after signed WhatsApp failure', async () => {
  const { business, providers, outgoing, report, replay } = await fixture('invoice');
  const records = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    expect((await report()).status).toBe(204);
    await replay();
    expect(providers.messaging.sent.map(({ channel, body }) => [channel, body])).toEqual([
      ['whatsapp', outgoing.body],
      ['sms', outgoing.body],
    ]);
    const turns = await t.admin('select * from turns where id=$1', [outgoing.turnId]);
    expect(turns).toMatchObject([{ status: 'sent', channel: 'sms', body: outgoing.body }]);
    const exceptions = await t.admin('select * from exceptions where public_key=$1', [
      `message_unsent:${outgoing.turnId}`,
    ]);
    expect(exceptions).toEqual([]);
    records.push({ attempt, turns, exceptions, providerAttempts: [...providers.messaging.sent] });
  }
  if (process.env.CURRENTNESS_EVIDENCE_DIR)
    await writeFile(
      `${process.env.CURRENTNESS_EVIDENCE_DIR}/repair-fallback-invoice.json`,
      JSON.stringify({
        originalText: outgoing.body,
        jobId: business.jobId,
        caseId: business.caseFileId,
        records,
      }),
    );
});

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

it('approved invoice fallback holds contact through transport against human takeover', async () => {
  t = await realPostgres();
  seeded = await seedTestBusinesses(t.db);
  const { business, providers, outgoing, report, replay } = await fixture('invoice');
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((done) => {
    enter = done;
  });
  const resumed = new Promise<void>((done) => {
    release = done;
  });
  const send = providers.messaging.sendSms.bind(providers.messaging);
  providers.messaging.sendSms = async (message) => {
    enter();
    await resumed;
    return send(message);
  };
  const callback = report();
  await entered;
  let taken = false;
  const takeover = withBusiness(t.db, business, async (scope) => {
    await setConversationControl(scope, {
      conversationId: business.conversationId,
      control: 'human',
      by: partyActor(business.parties.operator),
    });
    taken = true;
  });
  try {
    await expect
      .poll(
        async () =>
          (
            await t.admin<{ n: number }>(
              'select count(*)::int n from pg_stat_activity where datname=current_database() and cardinality(pg_blocking_pids(pid))>0',
            )
          )[0]!.n,
        { timeout: 5000, interval: 25 },
      )
      .toBeGreaterThan(0);
    expect(taken).toBe(false);
  } finally {
    release();
  }
  expect((await callback).status).toBe(204);
  await takeover;
  expect((await report()).status).toBe(204);
  await replay();
  expect(await t.admin('select status, channel from turns where id=$1', [outgoing.turnId])).toEqual([
    { status: 'sent', channel: 'sms' },
  ]);
  expect(providers.messaging.sent.map(({ channel, body }) => [channel, body])).toEqual([
    ['whatsapp', outgoing.body],
    ['sms', outgoing.body],
  ]);
});

it.each(['human', 'scope'] as const)('approved invoice fallback refuses newer %s state', async (change) => {
  const { business, providers, outgoing, inbound, report, replay } = await fixture('invoice');
  if (change === 'scope') {
    await inbound('Actually, the quote needs changes.');
    await withBusiness(t.db, business, (scope) =>
      reviewQuoteScope(scope, {
        jobId: business.jobId,
        turnId: randomUUID(),
        by: systemActor('test'),
      }),
    );
  } else
    await withBusiness(t.db, business, (scope) =>
      setConversationControl(scope, {
        conversationId: business.conversationId,
        control: 'human',
        by: partyActor(business.parties.operator),
      }),
    );
  for (let attempt = 0; attempt < 2; attempt++) {
    expect((await report()).status).toBe(204);
    await replay();
    expect(await t.admin('select status from turns where id=$1', [outgoing.turnId])).toEqual([
      { status: 'failed' },
    ]);
    expect(providers.messaging.sent).toEqual([outgoing]);
  }
});
