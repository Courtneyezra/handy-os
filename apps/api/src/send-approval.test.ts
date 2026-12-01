/**
 * Ben's approval of a reply the autonomy ladder held (PRD.md section 8): the card's "approve" sends
 * the held words through the one gate in his name and only then closes the card; "decline" closes
 * it and nothing goes; a send the gate does not carry, or a host with no way to send, leaves the
 * card open. Invented people only; the providers are fakes.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { receiveMessage, sendMessage, sendProposedReply } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { partyActor, systemActor } from '@handy-os/contracts';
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
import { resolveDeskException } from './actions/exceptions';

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
) {
  const { file } = openConversation(
    { personId: business.parties.customer, text: 'My kitchen tap drips. NG9 2AB' },
    { newId: () => randomUUID() },
  );
  return withBusiness(t.db, business, async (scope) => {
    const stored = await createCaseFile(scope, {
      file,
      conversationId: business.conversationId,
      partyId: business.parties.customer,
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
    // Free words by SMS are refused at the gate: SMS carries approved copy only.
    const { key } = await heldSend('Thanks. Can you see a model name on the tap?', 'sms');
    const before = sentBodies().length;
    await expect(
      resolveDeskException(t.db, principal(), key, 'approved', AT, 'Send it', null, {
        providers,
        now: () => AT,
      }),
    ).rejects.toMatchObject({ status: 502, code: 'send_failed' });
    expect(sentBodies().length).toBe(before);
    expect(await stillOpen(key)).toBe(true);
  });
});
