import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import type { DocumentStore } from '@handy-os/money';
import { recordCallStatus, recordCallRecording, readCallRecording } from './inbound';
import { createFakeVoiceProvider } from './providers/voice-fakes';
import { createTwilioRecordingProvider, storeCallRecording } from './recording-copy';
let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

it('copies and verifies audio once, retains the URL, and isolates the recording by business', async () => {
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
  const report = {
    providerCallId: 'CAcopy',
    recordingId: 'REcopy',
    recordingUrl: 'https://api.twilio.com/recording',
  };
  const attached = await recordCallRecording(t.db, context, report);
  expect(attached.outcome).toBe('recording_attached');
  if (attached.outcome !== 'recording_attached') throw new Error('not attached');
  expect(await recordCallRecording(t.db, context, report)).toEqual({ outcome: 'duplicate' });
  const kept = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const store: DocumentStore = {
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
  expect(
    await t.admin('select provider_url, durability from documents where id = $1', [attached.documentId]),
  ).toEqual([{ provider_url: report.recordingUrl, durability: 'stored' }]);
  expect(
    await t.admin("select count(*)::int as n from queue.jobs where type = 'call.recording.store'"),
  ).toEqual([{ n: 1 }]);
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
    'https://api.twilio.com/2010-04-01/Accounts/ACfake/Recordings/REfake.wav?RequestedChannels=2',
  );
  expect(request.mock.calls[0]?.[1]?.redirect).toBe('error');
  request.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(provider.read('REfake')).rejects.toThrow('HTTP 503');
  request.mockResolvedValueOnce(new Response());
  await expect(provider.read('REfake')).rejects.toThrow('empty');
  await expect(provider.read('https://elsewhere.invalid')).rejects.toThrow('invalid');
});

it('leaves failed copies retryable and raises a desk exception on the final attempt', async () => {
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
  const store: DocumentStore = { durability: 'stored', put: async () => {}, get: async () => null };
  const deps = {
    store,
    provider: { read: async () => ({ bytes: new Uint8Array([1]), contentType: 'audio/wav' }) },
    bridge: { voice: createFakeVoiceProvider(), publicBaseUrl: 'https://example.invalid' },
  };
  await expect(storeCallRecording(t.db, context, attached.documentId, deps)).rejects.toThrow('verification');
  expect(await t.admin('select durability from documents where id = $1', [attached.documentId])).toEqual([
    { durability: 'local_only' },
  ]);
  await expect(storeCallRecording(t.db, context, attached.documentId, deps, 8)).rejects.toThrow(
    'verification',
  );
  await expect(storeCallRecording(t.db, context, attached.documentId, deps, 8)).rejects.toThrow(
    'verification',
  );
  expect(
    await t.admin(
      "select count(*)::int as n from exceptions where kind = 'call_to_reconcile' and context->>'callId' = $1",
      [attached.callId],
    ),
  ).toEqual([{ n: 1 }]);
});
