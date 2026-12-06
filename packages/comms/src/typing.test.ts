/**
 * The typing indicator's gate checks (HAO-525 part 3): an opt-out bars it as it bars the reply, and
 * a provider failure comes back as a result, never a throw.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { recordOptOut } from '@handy-os/identity';
import { conversationOf, setConversationControl } from './conversations';
import { receiveMessage } from './inbound';
import { createFakeProviders } from './providers/fakes';
import { senderSwitchKey } from './sender-registry';
import { showTyping } from './typing';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

async function customer(phone: string) {
  const arrived = await receiveMessage(
    t.db,
    seeded.first,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${seeded.first.businessPhone}`,
      body: 'Hi, can you fix my tap?',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => new Date('2026-10-06T12:00:00Z') },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  return arrived.partyId;
}

const typingFor = (providers: ReturnType<typeof createFakeProviders>, partyId: string) =>
  showTyping(t.db, seeded.first, { providers }, { toPartyId: partyId, messageId: 'SMa' });

describe('showTyping', () => {
  it('shows typing on the number the customer wrote from', async () => {
    const providers = createFakeProviders();
    const partyId = await customer('+447700900611');
    expect(await typingFor(providers, partyId)).toEqual({ outcome: 'shown' });
    expect(providers.messaging.typing).toEqual([{ to: '+447700900611', messageId: 'SMa' }]);
  });

  it('shows nothing to someone who opted out', async () => {
    const providers = createFakeProviders();
    const phone = '+447700900612';
    const partyId = await customer(phone);
    const [row] = await t.admin<{ id: string }>(
      `select id from party_identifiers where business_id = $1 and value = $2`,
      [seeded.first.businessId, phone],
    );
    await withBusiness(t.db, seeded.first, (scope) =>
      recordOptOut(scope, {
        partyId,
        identifierId: row!.id,
        scope: 'all',
        by: partyActor(partyId),
      }),
    );
    expect(await typingFor(providers, partyId)).toEqual({ outcome: 'skipped' });
    expect(providers.messaging.typing).toEqual([]);
  });

  it('answers failed, and does not throw, when the provider refuses', async () => {
    const providers = createFakeProviders();
    providers.messaging.showTyping = async () => {
      throw new Error('Twilio typing indicator answered HTTP 403');
    };
    const partyId = await customer('+447700900613');
    expect(await typingFor(providers, partyId)).toEqual({
      outcome: 'failed',
      error: 'Twilio typing indicator answered HTTP 403',
    });
  });

  it('shows nothing while the desk sender is switched off', async () => {
    const providers = createFakeProviders();
    const partyId = await customer('+447700900614');
    await withBusiness(t.db, seeded.first, (scope) =>
      writeSetting(scope, { key: senderSwitchKey('agent.desk'), value: false, by: systemActor('test') }),
    );
    expect(await typingFor(providers, partyId)).toEqual({ outcome: 'skipped' });
    await withBusiness(t.db, seeded.first, (scope) =>
      writeSetting(scope, { key: senderSwitchKey('agent.desk'), value: true, by: systemActor('test') }),
    );
    expect(await typingFor(providers, partyId)).toEqual({ outcome: 'shown' });
  });

  it('shows nothing while a person has taken the conversation', async () => {
    const providers = createFakeProviders();
    const partyId = await customer('+447700900615');
    const conversation = await withBusiness(t.db, seeded.first, (scope) => conversationOf(scope, partyId));
    await withBusiness(t.db, seeded.first, (scope) =>
      setConversationControl(scope, {
        conversationId: conversation!.conversationId,
        control: 'human',
        by: partyActor(seeded.first.parties.operator),
      }),
    );
    expect(await typingFor(providers, partyId)).toEqual({ outcome: 'skipped' });
    expect(providers.messaging.typing).toEqual([]);
  });
});
