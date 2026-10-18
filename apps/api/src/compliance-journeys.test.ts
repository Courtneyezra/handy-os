import { eq } from 'drizzle-orm';
import { createFakeVoiceProvider } from '@handy-os/comms/testing';
/**
 * The compliance journeys (fixture `compliance`) on their door: a customer with a finished job and a
 * history, Ben's erasure through the production route, and the worker's retention pass on the door's
 * clock. Fakes only: the memory object store, the fake channel providers, no model call.
 *
 * After each beat the door looks at what Ben could still read of the customer, in every row and in
 * the file store, and at whether every event recorded before the beat is still there unchanged.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { API_ROUTES, BUSINESS_HEADER, systemActor } from '@handy-os/contracts';
import {
  noteBridgeRecording,
  receiveMessage,
  recordCallRecording,
  storeCallRecording,
} from '@handy-os/comms';
import { eraseParty, RETENTION_ENABLED_SETTING, sweepRetention } from '@handy-os/compliance';
import { seedCustomerHistory, type CustomerHistory } from '@handy-os/compliance/testing';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  loadV1Journeys,
  playJourney,
  type BeatObservation,
  type Journey,
  type JourneyDoor,
  type PersonalRecord,
} from '@handy-os/evals';
import { createStubAuthProvider } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { createApp } from './app';

const ORIGIN = 'https://api.example.invalid';
const DAY = 24 * 60 * 60 * 1000;
const START = new Date('2026-10-18T09:00:00Z');

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(() => t.close());

interface Seed {
  thread: Array<{ from: string; text: string }>;
  callTranscript: string;
  customer: { phone: string; email: string; street: string; postcode: string };
  recordedDaysAgo: number;
  retention?: 'on';
}

function complianceDoor(): JourneyDoor {
  const files = memoryObjectStore({ durability: 'stored' });
  let now = START;
  let history: CustomerHistory | null = null;
  let persona: Journey['persona'] | null = null;
  let customer: Seed['customer'] | null = null;
  const api = createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider({
        operator: {
          provider: 'clerk',
          subject: business.operatorLogin.subject,
          expiresAt: new Date('2099-01-01'),
        },
      }),
      clerkWebhookSigningSecret: null,
      now: () => now,
    },
    photos: files,
  });

  const events = () =>
    t.admin<{ id: string; payload: unknown }>(
      'select id, payload from events where business_id = $1 order by seq',
      [business.businessId],
    );

  /** What Ben could still read of the customer: in any row, or in the file store. */
  async function readable(): Promise<PersonalRecord[]> {
    const h = history!;
    const found: PersonalRecord[] = [];
    const [party] = await t.admin<{ display_name: string }>(
      'select display_name from parties where id = $1',
      [h.partyId],
    );
    if (party?.display_name === persona!.name) found.push('name');
    const contacts = await t.admin(
      'select id from party_identifiers where party_id = $1 and value in ($2, $3)',
      [h.partyId, customer!.phone, customer!.email],
    );
    if (contacts.length) found.push('contact');
    const [place] = await t.admin<{ postcode: string | null }>(
      'select postcode from properties where id = $1',
      [h.propertyId],
    );
    if (place?.postcode) found.push('address');
    const words = await t.admin<{ channel: string }>(
      `select channel from turns where conversation_id = $1 and body <> ''`,
      [h.conversationId],
    );
    if (words.some((turn) => turn.channel !== 'call')) found.push('messages');
    if (await files.get(h.documents.photo.storageKey)) found.push('photos');
    if (await files.get(h.documents.recording.storageKey)) found.push('recordings');
    if (words.some((turn) => turn.channel === 'call') || (await files.get(h.documents.transcript.storageKey)))
      found.push('transcripts');
    if (await files.get(h.documents.invoicePdf.storageKey)) found.push('invoices');
    return found;
  }

  const setting = (key: string, value: unknown) =>
    withBusiness(t.db, business, async (scope) => {
      const [row] = await scope.tx
        .insert(schema.settings)
        .values({ businessId: business.businessId, key, value, changedBy: systemActor('test') })
        .onConflictDoUpdate({ target: [schema.settings.businessId, schema.settings.key], set: { value } })
        .returning({ id: schema.settings.id });
      await appendEvent(scope, {
        type: 'setting.changed',
        actor: systemActor('test'),
        subjectId: row!.id,
        payload: { key },
        idempotencyKey: `test:${key}:${randomUUID()}`,
      });
    });

  return {
    async prepare(journey) {
      expect(journey.fixture).toBe('compliance');
      const seed = journey.stages[0]!.seed as unknown as Seed;
      persona = journey.persona;
      customer = seed.customer;
      history = await seedCustomerHistory(t.db, business.businessId, {
        name: persona.name,
        ...seed.customer,
        at: new Date(now.getTime() - seed.recordedDaysAgo * DAY),
        said: seed.thread[0]!.text,
        reply: seed.thread[1]!.text,
        transcript: seed.callTranscript,
        files,
      });
      await setting(RETENTION_ENABLED_SETTING, seed.retention === 'on');
    },

    async play(beat): Promise<BeatObservation> {
      const before = await events();
      const started = Date.now();
      if (beat.do === 'clock') {
        now = new Date(
          now.getTime() +
            ((beat.days ?? 0) * 24 * 60 + (beat.hours ?? 0) * 60 + (beat.minutes ?? 0)) * 60_000,
        );
      } else if (beat.do === 'run') {
        await sweepRetention(t.db, business, { files, now });
      } else if (beat.do === 'customer') {
        const arrived = await receiveMessage(
          t.db,
          business,
          {
            channel: 'whatsapp',
            from: `whatsapp:${customer!.phone}`,
            to: `whatsapp:${business.businessPhone}`,
            body: beat.text ?? '',
            providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
          },
          { now: () => now },
        );
        expect(arrived).toMatchObject({ outcome: 'recorded', partyId: history!.partyId });
      } else if (beat.do === 'ben_erase') {
        const response = await api.fetch(
          new Request(ORIGIN + API_ROUTES.erasePerson.path.replace(':partyId', history!.partyId), {
            method: 'POST',
            headers: {
              authorization: 'Bearer operator',
              [BUSINESS_HEADER]: business.businessId,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ verifiedBy: beat.verifiedBy }),
          }),
        );
        expect(response.status).toBe(200);
      } else throw new Error(`the compliance door does not play ${beat.do}`);

      const after = await events();
      return {
        received: [],
        channel: null,
        template: null,
        elapsedMs: Date.now() - started,
        quote: 'none',
        booked: false,
        forBen: false,
        notices: [],
        quoteLines: [],
        quoteAmounts: [],
        hasQuoteLink: false,
        recordedOnJob: false,
        readable: await readable(),
        eventRecordIntact: JSON.stringify(after.slice(0, before.length)) === JSON.stringify(before),
      };
    },
  };
}

describe('the compliance journeys', () => {
  it('plays erasure and retention end to end', async () => {
    const loaded = loadV1Journeys();
    expect(loaded.problems).toEqual([]);
    const journeys = loaded.journeys.filter((journey) => journey.fixture === 'compliance');
    expect(journeys.map((journey) => journey.id).sort()).toEqual([
      'erasure-request-forgets-the-customer',
      'retention-ages-out-recordings-and-media',
    ]);
    const failures: string[] = [];
    for (const journey of journeys) failures.push(...(await playJourney(complianceDoor(), journey)).failures);
    expect(failures).toEqual([]);
  }, 120_000);

  it('refuses the erasure route to a handyman, and a handyman as the person to erase', async () => {
    const api = createApp({
      auth: {
        db: t.db,
        provider: createStubAuthProvider({
          operator: {
            provider: 'clerk',
            subject: business.operatorLogin.subject,
            expiresAt: new Date('2099-01-01'),
          },
        }),
        clerkWebhookSigningSecret: null,
        now: () => START,
      },
      photos: memoryObjectStore(),
    });
    const ask = (partyId: string, body: unknown) =>
      api.fetch(
        new Request(ORIGIN + API_ROUTES.erasePerson.path.replace(':partyId', partyId), {
          method: 'POST',
          headers: {
            authorization: 'Bearer operator',
            [BUSINESS_HEADER]: business.businessId,
            'content-type': 'application/json',
          },
          body: JSON.stringify(body),
        }),
      );
    const handyman = await ask(business.parties.contractor, { verifiedBy: 'written' });
    expect(handyman.status).toBe(409);
    expect(await handyman.json()).toEqual({ error: 'not_a_customer' });
    expect((await ask(business.parties.customer, { verifiedBy: 'by_feel' })).status).toBe(400);
    expect((await ask(randomUUID(), { verifiedBy: 'written' })).status).toBe(404);
  });
});

it('discards transcription returning after erasure without creating a transcript document', async () => {
  const files = memoryObjectStore({ durability: 'stored' });
  const history = await seedCustomerHistory(t.db, business.businessId, {
    name: 'Aster Fenwick',
    phone: '+447700900899',
    email: 'aster@example.invalid',
    street: '8 Invented Lane',
    postcode: 'DE72 3ZZ',
    at: START,
    files,
  });
  const [bridge] = await t.admin<{ id: string; call_id: string; turn_id: string }>(
    'select id, call_id, turn_id from bridge_calls where customer_party_id = $1',
    [history.partyId],
  );
  if (!bridge) throw new Error('no bridge');
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx
      .update(schema.bridgeCalls)
      .set({ recording: 'recorded', transcriptDocumentId: null })
      .where(eq(schema.bridgeCalls.id, bridge.id));
    await appendEvent(scope, {
      type: 'bridge.noted',
      actor: systemActor('test'),
      subjectId: bridge.id,
      payload: {},
      idempotencyKey: `pending:${bridge.id}`,
    });
    await scope.tx.update(schema.turns).set({ body: '' }).where(eq(schema.turns.id, bridge.turn_id));
    await appendEvent(scope, {
      type: 'turn.transcript_recorded',
      actor: systemActor('test'),
      subjectId: bridge.turn_id,
      payload: {},
      idempotencyKey: `pending:${bridge.turn_id}`,
    });
  });
  const [call] = await t.admin<{ provider_call_id: string }>(
    'select provider_call_id from calls where id = $1',
    [bridge.call_id],
  );
  let started!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  let finish!: (text: string) => void;
  const text = new Promise<string>((resolve) => {
    finish = resolve;
  });
  const pending = noteBridgeRecording(t.db, business, call!.provider_call_id, {
    voice: createFakeVoiceProvider(),
    publicBaseUrl: ORIGIN,
    transcriber: {
      transcribe: async () => {
        started();
        return text;
      },
    },
  });
  await entered;
  const outcome = await eraseParty(
    t.db,
    business,
    { partyId: history.partyId, by: systemActor('test'), verifiedBy: 'same_number', now: START },
    { files },
  );
  expect(outcome.outcome).toBe('erased');
  const before = await t.admin('select id from documents where party_id = $1 order by id', [history.partyId]);
  finish('Aster says the tap is leaking.');
  await pending;
  expect(await t.admin('select body from turns where id = $1', [bridge.turn_id])).toEqual([{ body: '' }]);
  expect(
    await recordCallRecording(t.db, business, {
      providerCallId: call!.provider_call_id,
      recordingId: 'REaftererasure',
    }),
  ).toEqual({ outcome: 'refused', reason: 'erased' });
  expect(
    await t.admin('select id from documents where party_id = $1 order by id', [history.partyId]),
  ).toEqual(before);
});

it.each(['party', 'bridge', 'turn'] as const)(
  'refuses delayed recording admission and copying after %s erasure',
  async (erased) => {
    const index = ['party', 'bridge', 'turn'].indexOf(erased);
    const files = memoryObjectStore({ durability: 'stored' });
    const history = await seedCustomerHistory(t.db, business.businessId, {
      name: 'Marlow Fenwick',
      phone: `+44770090089${index}`,
      email: `marlow${index}@example.invalid`,
      street: `${20 + index} Imaginary Lane`,
      postcode: 'DE72 3ZZ',
      at: START,
      files,
    });
    const [bridge] = await t.admin<{ id: string; call_id: string; turn_id: string }>(
      'select id, call_id, turn_id from bridge_calls where customer_party_id = $1',
      [history.partyId],
    );
    if (!bridge) throw new Error('no bridge');
    await withBusiness(t.db, business, async (scope) => {
      await scope.tx
        .update(schema.documents)
        .set({ durability: 'local_only' })
        .where(eq(schema.documents.id, history.documents.recording.id));
      await appendEvent(scope, {
        type: 'document.recorded',
        actor: systemActor('test'),
        subjectId: history.documents.recording.id,
        payload: { kind: 'call_recording' },
        idempotencyKey: `pending:${history.documents.recording.id}`,
      });
      if (erased === 'party') {
        await scope.tx
          .update(schema.parties)
          .set({ erasedAt: START })
          .where(eq(schema.parties.id, history.partyId));
        await appendEvent(scope, {
          type: 'party.erased',
          actor: systemActor('test'),
          subjectId: history.partyId,
          payload: { reason: 'erasure' },
          idempotencyKey: `erased:${history.partyId}`,
        });
      } else if (erased === 'bridge') {
        await scope.tx
          .update(schema.bridgeCalls)
          .set({ redactedAt: START })
          .where(eq(schema.bridgeCalls.id, bridge.id));
        await appendEvent(scope, {
          type: 'bridge.redacted',
          actor: systemActor('test'),
          subjectId: bridge.id,
          payload: { reason: 'erasure' },
          idempotencyKey: `erased:${bridge.id}`,
        });
      } else {
        await scope.tx
          .update(schema.turns)
          .set({ redactedAt: START, body: '' })
          .where(eq(schema.turns.id, bridge.turn_id));
        await appendEvent(scope, {
          type: 'turn.redacted',
          actor: systemActor('test'),
          subjectId: bridge.turn_id,
          payload: { reason: 'erasure' },
          idempotencyKey: `erased:${bridge.turn_id}`,
        });
      }
    });
    const [call] = await t.admin<{ provider_call_id: string }>(
      'select provider_call_id from calls where id = $1',
      [bridge.call_id],
    );
    const before = await t.admin('select id from documents where party_id = $1 order by id', [
      history.partyId,
    ]);
    const queueBefore = await t.admin(
      "select id from queue.jobs where type = 'call.recording.store' order by id",
    );
    expect(
      await recordCallRecording(t.db, business, {
        providerCallId: call!.provider_call_id,
        recordingId: `REdelayed${index}`,
      }),
    ).toEqual({ outcome: 'refused', reason: 'erased' });
    expect(
      await t.admin('select id from documents where party_id = $1 order by id', [history.partyId]),
    ).toEqual(before);
    expect(
      await t.admin("select id from queue.jobs where type = 'call.recording.store' order by id"),
    ).toEqual(queueBefore);
    const read = vi.fn(async () => ({ bytes: new Uint8Array([1]), contentType: 'audio/wav' }));
    const put = vi.fn(async () => {});
    await storeCallRecording(t.db, business, history.documents.recording.id, {
      store: { durability: 'stored', put, get: async () => null },
      provider: { read },
      bridge: { voice: createFakeVoiceProvider(), publicBaseUrl: ORIGIN },
    });
    expect(read).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  },
);
