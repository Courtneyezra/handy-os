/**
 * Ben's approval of a reply the autonomy ladder held (PRD.md section 8): the card's "approve" sends
 * the held words through the one gate in his name and only then closes the card; "decline" closes
 * it and nothing goes; a send the gate does not carry, or a host with no way to send, leaves the
 * card open and says why. Invented people only; the providers are fakes.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { receiveMessage, sendMessage, sendProposedReply } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { BUSINESS_HEADER, partyActor, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  createCaseFile,
  holdItem,
  listOpenExceptions,
  loadCaseFile,
  missingFor,
  openException,
  readCommunicationRecovery,
  saveCaseFile,
  type ReplyChannel,
} from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { resolveDeskException } from './actions/exceptions';
import { createApp } from './app';

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
const BY = systemActor('test');
const AT = new Date('2026-10-20T10:00:00Z');
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
});
afterAll(() => t.close());

const principal = () => ({
  businessId: business.businessId,
  partyId: business.parties.operator,
  roles: ['operator' as const],
});

/** A case whose reply the ladder held for approval, and its card on Ben's queue. */
async function heldSend(
  body: string,
  channel: ReplyChannel = 'whatsapp',
  unansweredSince?: string,
  answers?: boolean,
  to: { partyId: string; conversationId: string } = {
    partyId: business.parties.customer,
    conversationId: business.conversationId,
  },
) {
  const { file } = openConversation(
    { personId: to.partyId, text: 'My kitchen tap drips. NG9 2AB' },
    { newId: () => randomUUID() },
  );
  return withBusiness(t.db, business, async (scope) => {
    const stored = await createCaseFile(scope, {
      file,
      conversationId: to.conversationId,
      partyId: to.partyId,
      jobId: null,
      by: BY,
    });
    const held = holdItem(file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'My kitchen tap drips. NG9 2AB',
      reason: `send_proposed: the autonomy ladder has this reply at approve, so Ben approves it before it goes (${randomUUID()}:lead)`,
      missing: missingFor('send_proposed'),
      proposal: {
        channel,
        body,
        template: null,
        runId: randomUUID(),
        key: `${randomUUID()}:lead`,
        ...(unansweredSince ? { unansweredSince } : {}),
        ...(answers ? { answers } : {}),
      },
    });
    if (!held.ok) throw new Error(held.reason);
    await saveCaseFile(scope, stored, { by: BY });
    const card = (await listOpenExceptions(scope)).find(
      (row) => row.kind === 'held' && row.context.recovery?.itemId === held.value.id,
    );
    if (!card || card.kind !== 'held') throw new Error('the held send did not reach the queue');
    expect(await readCommunicationRecovery(scope, card)).toMatchObject({
      sendProposed: true,
      closureProposed: false,
      outgoingMessage: body,
    });
    return { fileId: file.id, key: card.key, itemId: held.value.id };
  });
}

const sentBodies = () => providers.messaging.sent.map((m) => m.body);

async function stillOpen(key: string) {
  return withBusiness(t.db, business, async (scope) => !!(await openException(scope, key)));
}

describe('approving a send the autonomy ladder held', () => {
  it('sends the held words in the approver’s name, then closes the card', async () => {
    const words = 'Thanks. Is it a mixer tap with one lever?';
    const { fileId, key, itemId } = await heldSend(words);
    const before = sentBodies().length;
    // No way to send on this host: the card stays open, nothing goes.
    await expect(
      resolveDeskException(t.db, principal(), key, 'approved', AT, 'Send it'),
    ).rejects.toMatchObject({ status: 503, code: 'delivery_not_configured' });
    expect(await stillOpen(key)).toBe(true);

    const delivery = { providers, now: () => AT };
    expect(
      await resolveDeskException(t.db, principal(), key, 'approved', AT, 'Send it', null, delivery),
    ).toMatchObject({ outcome: 'resolved' });
    expect(sentBodies().slice(before)).toEqual([words]);
    expect(await stillOpen(key)).toBe(false);
    const stored = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, fileId));
    expect(stored!.file.held.some((h) => h.id === itemId)).toBe(false);
    expect(stored!.file.turns.at(-1)).toMatchObject({
      direction: 'outbound',
      body: words,
      approver: partyActor(business.parties.operator),
    });
    const [turn] = await t.admin<{ approver: string; body: string }>(
      "select approver, body from turns where business_id = $1 and conversation_id = $2 and id = $3 and direction = 'outbound'",
      [business.businessId, business.conversationId, stored!.file.turns.at(-1)!.id],
    );
    expect(turn).toEqual({ approver: partyActor(business.parties.operator), body: words });
  });

  it('keeps an approved nudge open when the customer answered after its source turn', async () => {
    const delivery = { providers, now: () => AT };
    const source = await sendMessage(
      t.db,
      business,
      {
        sender: 'desk.human_reply',
        approver: partyActor(business.parties.operator),
        toPartyId: business.parties.customer,
        channel: 'whatsapp',
        body: 'Is the tap still dripping?',
        idempotencyKey: randomUUID(),
      },
      delivery,
    );
    if (source.outcome !== 'sent') throw new Error('the source question was not sent');
    const { key } = await heldSend('Do you still need help with the tap?', 'whatsapp', source.turnId);
    await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: `whatsapp:${business.customerPhone}`,
        to: `whatsapp:${business.businessPhone}`,
        body: 'It has stopped dripping.',
        providerMessageId: randomUUID(),
      },
      { now: () => AT },
    );
    const before = sentBodies().length;
    const row = await withBusiness(t.db, business, (scope) => openException(scope, key));
    if (!row || row.kind !== 'held') throw new Error('the nudge card was not open');
    expect(
      await sendProposedReply(
        t.db,
        business,
        { row, by: partyActor(business.parties.operator), note: 'Send it', at: AT },
        delivery,
      ),
    ).toMatchObject({ outcome: 'not_sent' });
    expect(sentBodies().length).toBe(before);
    expect(await stillOpen(key)).toBe(true);
    expect(
      await resolveDeskException(t.db, principal(), key, 'declined', AT, 'Already answered', null, delivery),
    ).toMatchObject({ outcome: 'resolved' });
  });

  // The founder's follow-up cadence (30 Nov 2026): the worker times a quote's follow-ups from an
  // approved reply only when it answers what the customer asked.
  it.each([true, false])('tells the worker whether the approved reply answers them: %s', async (answers) => {
    const { fileId, key } = await heldSend(
      answers ? 'Yes, parts are included.' : 'You are very welcome.',
      'whatsapp',
      undefined,
      answers,
    );
    await resolveDeskException(t.db, principal(), key, 'approved', AT, 'Send it', null, {
      providers,
      now: () => AT,
    });
    const queued = await t.admin<{ payload: { answers?: boolean } }>(
      "select payload from queue.jobs where business_id=$1 and type='lead.nudges.start' and payload->>'caseFileId'=$2",
      [business.businessId, fileId],
    );
    expect(queued.map((job) => job.payload.answers ?? false)).toEqual([answers]);
  });

  it('declining closes the card and nothing is sent', async () => {
    const { fileId, key } = await heldSend('Thanks. Is the drip from the spout or from the base?');
    const before = sentBodies().length;
    expect(
      await resolveDeskException(t.db, principal(), key, 'declined', AT, 'I will ring them', null, {
        providers,
        now: () => AT,
      }),
    ).toMatchObject({ outcome: 'resolved' });
    expect(sentBodies().length).toBe(before);
    expect(await stillOpen(key)).toBe(false);
    const stored = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, fileId));
    expect(stored!.file.held.some((h) => h.proposal)).toBe(false);
  });

  it('sends the approver’s changed words instead, with no note needed, and records them as what went', async () => {
    const { fileId, key } = await heldSend('Thanks. Can you send a photo of the tap and the pipes under it?');
    const edited = 'Thanks. Could you send a photo of the tap?';
    const before = sentBodies().length;
    expect(
      await resolveDeskException(
        t.db,
        principal(),
        key,
        'approved',
        AT,
        undefined,
        null,
        { providers, now: () => AT },
        undefined,
        null,
        undefined,
        edited,
      ),
    ).toMatchObject({ outcome: 'resolved' });
    expect(sentBodies().slice(before)).toEqual([edited]);
    expect(await stillOpen(key)).toBe(false);
    const stored = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, fileId));
    expect(stored!.file.turns.at(-1)).toMatchObject({
      direction: 'outbound',
      body: edited,
      approver: partyActor(business.parties.operator),
    });
  });

  it('approves as written with no note, and still needs a note to decline', async () => {
    const words = 'Thanks. Which room is the tap in?';
    const { key } = await heldSend(words);
    const delivery = { providers, now: () => AT };
    await expect(
      resolveDeskException(t.db, principal(), key, 'declined', AT, undefined, null, delivery),
    ).rejects.toMatchObject({ status: 400 });
    expect(await stillOpen(key)).toBe(true);
    const before = sentBodies().length;
    expect(
      await resolveDeskException(t.db, principal(), key, 'approved', AT, undefined, null, delivery),
    ).toMatchObject({ outcome: 'resolved' });
    expect(sentBodies().slice(before)).toEqual([words]);
  });

  it('refuses changed words on a decline, and on a card that holds no reply', async () => {
    const { key } = await heldSend('Thanks. Is the tap upstairs?');
    const delivery = { providers, now: () => AT };
    const before = sentBodies().length;
    await expect(
      resolveDeskException(
        t.db,
        principal(),
        key,
        'declined',
        AT,
        'No',
        null,
        delivery,
        undefined,
        null,
        undefined,
        'Different words',
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(sentBodies().length).toBe(before);
    expect(await stillOpen(key)).toBe(true);
  });

  it('leaves the card open when the gate does not carry the send', async () => {
    // This customer has only written on WhatsApp, so no text may carry the desk's words to them.
    const { key } = await heldSend('Thanks. Can you see a model name on the tap?', 'sms');
    const before = sentBodies().length;
    const approve = () =>
      resolveDeskException(t.db, principal(), key, 'approved', AT, 'Send it', null, {
        providers,
        now: () => AT,
      });
    await expect(approve()).rejects.toMatchObject({
      status: 502,
      code: 'send_failed',
      reason: 'text_not_allowed',
    });
    // Approving again, with the cause still standing, still says why (HAO-172).
    await expect(approve()).rejects.toMatchObject({ reason: 'text_not_allowed' });
    expect(sentBodies().length).toBe(before);
    expect(await stillOpen(key)).toBe(true);
  });

  // HAO-373: a held reply refused on approval goes when approved again once what refused it is gone.
  it('sends a refused reply when approved again after its cause is gone', async () => {
    const phone = '+447700900878';
    const minutes = (n: number) => new Date(AT.getTime() + n * 60_000);
    const writes = (body: string, at: Date) =>
      receiveMessage(
        t.db,
        business,
        {
          channel: 'whatsapp',
          from: `whatsapp:${phone}`,
          to: `whatsapp:${business.businessPhone}`,
          body,
          providerMessageId: randomUUID(),
        },
        { now: () => at },
      );
    const arrived = await writes('My kitchen tap drips. NG9 2AB', minutes(-25 * 60));
    if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
    const words = 'Thanks. Is it a mixer tap with one lever?';
    const { key } = await heldSend(words, 'whatsapp', undefined, undefined, arrived);
    const toThem = () => providers.messaging.sent.filter((m) => m.to.endsWith(phone)).map((m) => m.body);
    const approve = (at: Date) =>
      resolveDeskException(t.db, principal(), key, 'approved', at, 'Send it', null, {
        providers,
        now: () => at,
      });

    // A day after their message the WhatsApp window has shut.
    await expect(approve(AT)).rejects.toMatchObject({ status: 502, reason: 'window_shut' });
    expect(toThem()).toEqual([]);
    expect(await stillOpen(key)).toBe(true);

    await writes('Are you still there?', minutes(1));
    expect(await approve(minutes(2))).toMatchObject({ outcome: 'resolved' });
    expect(toThem()).toEqual([words]);
    expect(await stillOpen(key)).toBe(false);
  });

  // HAO-172: approving a held reply to a customer who wrote by text sends it by text, or the card
  // says why it cannot. A person's own words still go by text only as approved copy (HAO-328).
  it('sends a texting customer the held words by text, and says why changed words cannot go', async () => {
    const phone = '+447700900877';
    const arrived = await receiveMessage(
      t.db,
      business,
      {
        channel: 'sms',
        from: phone,
        to: business.businessPhone,
        body: 'My kitchen tap drips. NG9 2AB',
        providerMessageId: randomUUID(),
      },
      { now: () => AT },
    );
    if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
    const words = 'Thanks. Is it a mixer tap with one lever?';
    const { fileId, key } = await heldSend(words, 'sms', undefined, undefined, arrived);
    const texted = () =>
      providers.messaging.sent.filter((m) => m.to === phone).map(({ channel, body }) => ({ channel, body }));
    const app = createApp({
      auth: {
        db: t.db,
        provider: createStubAuthProvider({
          ben: { provider: 'clerk', subject: 'ben', expiresAt: new Date('2026-10-21T10:00:00Z') },
        }),
        clerkWebhookSigningSecret: null,
        now: () => AT,
      },
      delivery: { providers, now: () => AT },
    });
    await withBusiness(t.db, business, (scope) =>
      linkLogin(scope, { partyId: business.parties.operator, provider: 'clerk', subject: 'ben', by: BY }),
    );
    const approve = async (body: Record<string, unknown>) => {
      const answer = await app.request(`/v1/desk/exceptions/${encodeURIComponent(key)}/resolve`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ben',
          [BUSINESS_HEADER]: business.businessId,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ resolution: 'approved', ...body }),
      });
      return { status: answer.status, body: (await answer.json()) as unknown };
    };

    expect(await approve({ editedBody: 'Hi, is it a mixer tap?' })).toEqual({
      status: 502,
      body: { error: 'send_failed', reason: 'text_changed' },
    });
    expect(texted()).toEqual([]);
    expect(await stillOpen(key)).toBe(true);

    // Refusing the changed words leaves the words as written free to go.
    expect(await approve({})).toMatchObject({ status: 200, body: { outcome: 'resolved' } });
    expect(texted()).toEqual([{ channel: 'sms', body: words }]);
    expect(await stillOpen(key)).toBe(false);
    const stored = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, fileId));
    expect(stored!.file.turns.at(-1)).toMatchObject({
      direction: 'outbound',
      channel: 'sms',
      body: words,
      approver: partyActor(business.parties.operator),
    });
  });
});
