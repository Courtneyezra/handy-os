import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { systemActor } from '@handy-os/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import { recordCallStatus, recordCallRecording, readCallRecording } from './inbound';
import { createFakeVoiceProvider } from './providers/voice-fakes';
import {
  createTwilioRecordingProvider,
  escalateCallRecording,
  storeCallRecording,
  type RecordingCopyStore,
} from './recording-copy';
let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

it('copies and verifies audio once and isolates the recording by business', async () => {
  const context = seeded.first;
  await recordCallStatus(
    t.db,
    context,
    {
      providerCallId: 'CAcopy',
      direction: 'inbound',
      from: '+447700900811',
      to: context.businessPhone,
      status: 'completed',
    },
    {},
  );
  const report = { providerCallId: 'CAcopy', recordingId: 'REcopy' };
  const attached = await recordCallRecording(t.db, context, report);
  expect(attached.outcome).toBe('recording_attached');
  if (attached.outcome !== 'recording_attached') throw new Error('not attached');
  expect(await recordCallRecording(t.db, context, report)).toEqual({ outcome: 'duplicate' });
  const kept = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const store: RecordingCopyStore = {
    durability: 'stored',
    put: async (key, bytes, contentType) => {
      kept.set(key, { bytes, contentType });
    },
    get: async (key) => kept.get(key) ?? null,
  };
  const read = vi.fn(async () => ({ bytes: new Uint8Array([1, 2, 3]), contentType: 'audio/wav' }));
  const deps = {
    store,
    provider: { read },
    bridge: { voice: createFakeVoiceProvider(), publicBaseUrl: 'https://example.invalid' },
  };
  await storeCallRecording(t.db, context, attached.documentId, deps);
  await storeCallRecording(t.db, context, attached.documentId, deps);
  expect(read).toHaveBeenCalledTimes(1);
  expect(await readCallRecording(t.db, context, attached.documentId, store)).toEqual({
    bytes: new Uint8Array([1, 2, 3]),
    contentType: 'audio/wav',
  });
  expect(await readCallRecording(t.db, seeded.second, attached.documentId, store)).toBeNull();
  expect(await t.admin('select durability from documents where id = $1', [attached.documentId])).toEqual([
    { durability: 'stored' },
  ]);
  expect(
    await t.admin("select count(*)::int as n from queue.jobs where type = 'call.recording.store'"),
  ).toEqual([{ n: 1 }]);
});

/**
 * Twilio's Recordings media endpoint as its documentation describes it: with no `RequestedChannels`,
 * a two-party call's recording is served in the format it was made in; asking a one-channel
 * recording, such as any made by `<Record>`, for two channels is a 400 Bad Request.
 */
function twilioRecordings(made: Record<string, 1 | 2>): typeof fetch {
  return async (input) => {
    const url = new URL(String(input));
    const channels = made[/\/Recordings\/(RE\w+)\.wav$/.exec(url.pathname)?.[1] ?? ''];
    if (!channels) return new Response(null, { status: 404 });
    const requested = url.searchParams.get('RequestedChannels');
    if (requested === '2' && channels === 1) return new Response(null, { status: 400 });
    return new Response(twilioWav(requested === '1' ? 1 : channels));
  };
}

/** A recording as Twilio serves `.wav`: 16-bit PCM at 8 kHz, a moment of silence. */
function twilioWav(channels: 1 | 2): Uint8Array {
  const dataBytes = 80 * channels * 2;
  const view = new DataView(new ArrayBuffer(44 + dataBytes));
  const ascii = (at: number, text: string) =>
    [...text].forEach((letter, index) => view.setUint8(at + index, letter.charCodeAt(0)));
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 8000 * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, dataBytes, true);
  return new Uint8Array(view.buffer);
}

const wavChannels = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset).getUint16(22, true);

// A voicemail's copy died when Twilio was asked for it as two channels: a voicemail has one. A
// joined call keeps two, because its transcript names each speaker by channel (`providers/deepgram.ts`).
it('stores a one-channel voicemail and keeps the two legs of a joined call on their own channels', async () => {
  const context = seeded.first;
  const kept = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const deps = {
    store: {
      durability: 'stored',
      put: async (key, bytes, contentType) => {
        kept.set(key, { bytes, contentType });
      },
      get: async (key) => kept.get(key) ?? null,
    } satisfies RecordingCopyStore,
    provider: createTwilioRecordingProvider({
      accountSid: 'ACfake',
      authToken: 'secret',
      fetch: twilioRecordings({ REvoicemailleft: 1, REjoinedcall: 2 }),
    }),
    bridge: { voice: createFakeVoiceProvider(), publicBaseUrl: 'https://example.invalid' },
  };
  const stored = async (providerCallId: string, from: string, recordingId: string, source: string) => {
    await recordCallStatus(
      t.db,
      context,
      { providerCallId, direction: 'inbound', from, to: context.businessPhone, status: 'completed' },
      {},
    );
    const attached = await recordCallRecording(t.db, context, { providerCallId, recordingId, source });
    if (attached.outcome !== 'recording_attached') throw new Error('not attached');
    await storeCallRecording(t.db, context, attached.documentId, deps);
    return readCallRecording(t.db, context, attached.documentId, deps.store);
  };
  const voicemail = await stored('CAvoicemailleft', '+447700900814', 'REvoicemailleft', 'RecordVerb');
  const joined = await stored('CAjoinedcall', '+447700900815', 'REjoinedcall', 'DialVerb');
  expect(voicemail && wavChannels(voicemail.bytes)).toBe(1);
  expect(joined && wavChannels(joined.bytes)).toBe(2);
});

it('uses authenticated fixed Twilio API requests and fails empty or failed responses', async () => {
  const request = vi.fn<typeof fetch>(async () => new Response(new Uint8Array([1, 2])));
  const provider = createTwilioRecordingProvider({
    accountSid: 'ACfake',
    authToken: 'secret',
    fetch: request,
  });
  expect((await provider.read('REfake')).bytes).toEqual(new Uint8Array([1, 2]));
  expect(request.mock.calls[0]?.[0]).toBe(
    'https://api.twilio.com/2010-04-01/Accounts/ACfake/Recordings/REfake.wav',
  );
  expect(request.mock.calls[0]?.[1]?.redirect).toBe('error');
  request.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(provider.read('REfake')).rejects.toThrow('HTTP 503');
  request.mockResolvedValueOnce(new Response());
  await expect(provider.read('REfake')).rejects.toThrow('empty');
  await expect(provider.read('https://elsewhere.invalid')).rejects.toThrow('invalid');
});

it('leaves failed copies retryable and raises one desk exception when the copy is given up on', async () => {
  const context = seeded.first;
  await recordCallStatus(
    t.db,
    context,
    {
      providerCallId: 'CAfailedcopy',
      direction: 'inbound',
      from: '+447700900812',
      to: context.businessPhone,
      status: 'completed',
    },
    {},
  );
  const attached = await recordCallRecording(t.db, context, {
    providerCallId: 'CAfailedcopy',
    recordingId: 'REfailedcopy',
  });
  if (attached.outcome !== 'recording_attached') throw new Error('not attached');
  const store: RecordingCopyStore = { durability: 'stored', put: async () => {}, get: async () => null };
  const deps = {
    store,
    provider: { read: async () => ({ bytes: new Uint8Array([1]), contentType: 'audio/wav' }) },
    bridge: { voice: createFakeVoiceProvider(), publicBaseUrl: 'https://example.invalid' },
  };
  await expect(storeCallRecording(t.db, context, attached.documentId, deps)).rejects.toThrow('verification');
  expect(await t.admin('select durability from documents where id = $1', [attached.documentId])).toEqual([
    { durability: 'local_only' },
  ]);
  expect(
    await t.admin(
      "select count(*)::int as n from exceptions where kind = 'call_to_reconcile' and context->>'callId' = $1",
      [attached.callId],
    ),
  ).toEqual([{ n: 0 }]);
  await escalateCallRecording(t.db, context, attached.documentId);
  await escalateCallRecording(t.db, context, attached.documentId);
  expect(
    await t.admin(
      "select count(*)::int as n from exceptions where kind = 'call_to_reconcile' and context->>'callId' = $1",
      [attached.callId],
    ),
  ).toEqual([{ n: 1 }]);
});

it('gives up on a recording with neither a job nor a conversation without raising', async () => {
  const context = seeded.first;
  await recordCallStatus(
    t.db,
    context,
    {
      providerCallId: 'CAnocontext',
      direction: 'outbound',
      from: context.businessPhone,
      to: '+447700900813',
      status: 'completed',
    },
    {},
  );
  const attached = await recordCallRecording(t.db, context, {
    providerCallId: 'CAnocontext',
    recordingId: 'REnocontext',
  });
  if (attached.outcome !== 'recording_attached') throw new Error('not attached');
  await expect(escalateCallRecording(t.db, context, attached.documentId)).resolves.toBeUndefined();
  expect(
    await t.admin(
      "select count(*)::int as n from exceptions where kind = 'call_to_reconcile' and context->>'callId' = $1",
      [attached.callId],
    ),
  ).toEqual([{ n: 0 }]);
});

it('does not recreate a recording erased before its queued copy runs', async () => {
  const context = seeded.first;
  await recordCallStatus(
    t.db,
    context,
    {
      providerCallId: 'CAerasedcopy',
      direction: 'inbound',
      from: '+447700900813',
      to: context.businessPhone,
      status: 'completed',
    },
    {},
  );
  const attached = await recordCallRecording(t.db, context, {
    providerCallId: 'CAerasedcopy',
    recordingId: 'REerasedcopy',
  });
  if (attached.outcome !== 'recording_attached') throw new Error('not attached');
  await withBusiness(t.db, context, async (scope) => {
    await scope.tx
      .update(schema.documents)
      .set({ erasedAt: new Date() })
      .where(eq(schema.documents.id, attached.documentId));
    await appendEvent(scope, {
      type: 'document.erased',
      actor: systemActor('test'),
      subjectId: attached.documentId,
      payload: { reason: 'erasure' },
      idempotencyKey: `erased:${attached.documentId}`,
    });
  });
  const read = vi.fn(async () => ({ bytes: new Uint8Array([1]), contentType: 'audio/wav' }));
  const put = vi.fn(async () => {});
  await storeCallRecording(t.db, context, attached.documentId, {
    store: { durability: 'stored', put, get: async () => null },
    provider: { read },
    bridge: { voice: createFakeVoiceProvider(), publicBaseUrl: 'https://example.invalid' },
  });
  expect(read).not.toHaveBeenCalled();
  expect(put).not.toHaveBeenCalled();
});
