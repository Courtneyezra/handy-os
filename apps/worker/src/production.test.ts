/** The production worker's composition, on the test database with a fake `fetch`: nothing leaves the process. */
import { randomUUID } from 'node:crypto';
import { TraceCollector, withTrace } from '@handy-os/telemetry';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FakeModelClient, composerWrites, routerReading, scopingReading } from '@handy-os/agents/testing';
import { createDeepgramCallTranscriber, receiveMessage } from '@handy-os/comms';
import { setTestSetting } from '@handy-os/comms/testing';
import { tracedRecording } from '@handy-os/agents';
import { systemActor, type ProductionConfig } from '@handy-os/contracts';
import { withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions, openCaseFileOf } from '@handy-os/desk';
import { bookCallback, nextCallbackSlots } from '@handy-os/scheduling';
import { workDeskQueue } from './desk-worker';
import { workerComposition } from './production';

const BEN = '+441632960813';
let t: TestDatabase;
let seeded: SeededBusinesses;
const requests: Array<{ url: string; body: URLSearchParams }> = [];
const fakeFetch: typeof fetch = async (input, init) => {
  const url = String(input);
  requests.push({ url, body: new URLSearchParams(String(init?.body ?? '')) });
  const sid = url.endsWith('/Calls.json') ? `CA${randomUUID()}` : `SM${randomUUID()}`;
  return new Response(JSON.stringify({ sid, id: sid }), { status: 201 });
};
const config = (businessId: string): ProductionConfig => ({
  databaseUrl: 'postgres://unused.invalid/handy',
  hostMarker: 'test',
  businessId,
  businessSlug: 'test',
  businessTradingName: 'Test Handy',
  siteAddress: 'https://handy.example.invalid',
  publicBaseUrl: 'https://api.handy.example.invalid',
  webBaseUrl: 'https://handy.example.invalid',
  clerkJwtKey: 'unused',
  clerkAuthorizedParties: [],
  clerkWebhookSigningSecret: 'unused',
  clerkPublishableKey: 'unused',
  stripeSecretKey: 'unused',
  stripeWebhookSecret: 'unused',
  stripePublishableKey: null,
  twilioAccountSid: 'ACtest',
  twilioAuthToken: 'test-token',
  twilioFromNumber: '+441632960000',
  resendApiKey: 'test-key',
  resendWebhookSecret: 'unused',
  resendFromEmail: 'desk@handy.example.invalid',
  deepgramApiKey: 'unused',
  openRouterApiKey: 'unused',
  geminiApiKey: 'test-gemini-key',
  objectStorage: {
    endpoint: 'https://store.example.invalid',
    bucket: 'unused',
    region: 'unused',
    accessKeyId: 'unused',
    secretAccessKey: 'unused',
  },
  port: 0,
  workerPort: 0,
});

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  const actor = systemActor('test');
  await withBusiness(t.db, seeded.first, async (scope) => {
    await writeSetting(scope, { key: 'call.ben_e164', value: BEN, by: actor });
  });
});
afterAll(() => t.close());

const calls = () => requests.filter((r) => r.url.endsWith('/Calls.json'));

describe('the production worker composition', () => {
  it.each([200, 401])(
    'imports an MM WhatsApp photo inline or logs its download failure (HTTP %s)',
    async (status) => {
      const at = new Date('2026-10-09T09:00:00Z');
      const messageSid = `MM${'a'.repeat(32)}`;
      const mediaSid = `ME${'b'.repeat(32)}`;
      const png = new Uint8Array(Buffer.from('89504e470d0a1a0a', 'hex'));
      const http = vi.fn<typeof fetch>(async (input, init) => {
        const url = String(input);
        if (url.includes(`/Messages/${messageSid}/Media/`))
          return status === 200
            ? new Response(null, {
                status: 302,
                headers: { location: 'https://media.twiliocdn.com/test-photo' },
              })
            : new Response('provider body with secret information', { status });
        if (url === 'https://media.twiliocdn.com/test-photo')
          return new Response(png, { headers: { 'content-type': 'image/png' } });
        // Gemini, reached through the model gateway: the worker's default media route.
        if (url === 'https://openrouter.ai/api/v1/chat/completions')
          return Response.json({
            model: 'google/gemini-3.6-flash',
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: JSON.stringify({
                    description: 'A dripping tap with a visible handle.',
                    confidence: 'high',
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 10 },
          });
        if (url.startsWith('https://store.example.invalid/')) {
          if (init?.method === 'PUT') return new Response(null, { status: 200 });
          return new Response(png, { headers: { 'content-type': 'image/png' } });
        }
        return fakeFetch(input, init);
      });
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const stagingConfig = {
          ...config(seeded.first.businessId),
          staging: true,
          stagingAllowlist: { phones: ['+447700900962'], emails: ['demo@example.invalid'] },
        };
        const parts = workerComposition(t.db, stagingConfig, http);
        const arrived = await receiveMessage(
          t.db,
          seeded.first,
          {
            channel: 'whatsapp',
            from: '+447700900962',
            to: seeded.first.businessPhone,
            body: 'My tap is dripping.',
            providerMessageId: `${messageSid}-${status}`,
            media: [{ contentType: 'image/png', ref: `twilio/messages/${messageSid}/media/${mediaSid}` }],
          },
          { now: () => at },
        );
        if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
        const trace = new TraceCollector();
        await withTrace(trace, () =>
          workDeskQueue(t.db, seeded.first, {
            providers: parts.providers,
            media: parts.media,
            quietMs: 0,
            now: () => at,
            desk: {
              scoping: parts.scoping,
              client: new FakeModelClient({
                router: () => routerReading(),
                specialist: () => scopingReading(),
                composer: () => composerWrites('Thanks.'),
              }),
            },
          }),
        );
        const [doc] = await t.admin<{
          id: string;
          storage_key: string;
          durability: string;
          content_hash: string | null;
        }>(
          'select d.id, d.storage_key, d.durability, d.content_hash from documents d join turns t on t.business_id=d.business_id and t.media ? d.id::text where t.id=$1',
          [arrived.turnId],
        );
        const downloaded = http.mock.calls.find(([input]) =>
          String(input).includes(`/Messages/${messageSid}/Media/`),
        );
        expect(downloaded?.[1]?.headers).toMatchObject({
          authorization: `Basic ${Buffer.from('ACtest:test-token').toString('base64')}`,
        });
        if (status === 200) {
          expect(trace.since().filter((span) => span.name === 'describe image')).toMatchObject([
            {
              kind: 'model',
              metadata: {
                'gen_ai.operation.name': 'describe',
                'gen_ai.provider.name': 'openrouter',
                'gen_ai.request.model': 'gemini-3.6-flash',
                'gen_ai.usage.input_tokens': 10,
                'gen_ai.usage.output_tokens': 10,
              },
            },
          ]);
          expect(doc).toMatchObject({
            durability: 'stored',
            content_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
          });
          expect(doc!.storage_key).toContain('/customer-media/');
          expect(
            http.mock.calls.find(([input]) => String(input).includes('twiliocdn.com'))?.[1]?.headers,
          ).toEqual({});
          expect(log).not.toHaveBeenCalled();
          const saved = await withBusiness(t.db, seeded.first, (scope) =>
            openCaseFileOf(scope, arrived.partyId),
          );
          expect(saved!.file.facts).toContainEqual(
            expect.objectContaining({
              value: 'A dripping tap with a visible handle.',
              source: expect.objectContaining({ kind: 'media_description' }),
            }),
          );
          expect(saved!.file.held.some((item) => item.reason.startsWith('customer_media_review:'))).toBe(
            false,
          );
        } else {
          expect(doc).toMatchObject({ durability: 'local_only', content_hash: null });
          expect(log).toHaveBeenCalledExactlyOnceWith(
            JSON.stringify({
              about: 'customer media import',
              turnId: arrived.turnId,
              documentId: doc!.id,
              stage: 'download',
              status,
              reason: 'http_status',
              message: 'Error: customer media copy failed',
              error: 'Error: customer media copy failed',
            }),
          );
        }
      } finally {
        log.mockRestore();
      }
    },
  );

  it.each([
    {
      route: 'the gateway',
      env: {},
      missing: { openRouterApiKey: '' },
      reason: 'missing_openrouter_api_key',
    },
    {
      route: 'the opted-out direct line',
      env: { HANDY_MODELS_DIRECT: '1' },
      missing: { geminiApiKey: undefined },
      reason: 'missing_gemini_api_key',
    },
  ])(
    'logs a missing media credential on $route loudly with no provider URL, key, or customer text',
    async ({ env, missing, reason }) => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const parts = workerComposition(
          t.db,
          { ...config(seeded.first.businessId), ...missing },
          fakeFetch,
          env,
        );
        expect(
          await parts.scoping.describe({
            path: 'stored/photo',
            mediaId: 'photo-id',
            kind: 'image',
            mimeType: 'image/jpeg',
            customerContext: 'Customer text must stay out of logs',
          }),
        ).toEqual({ ok: false, reason });
        expect(log).toHaveBeenCalledExactlyOnceWith(
          JSON.stringify({
            about: 'customer media description',
            mediaId: 'photo-id',
            reason,
            message: 'Error: customer media description unavailable',
            error: 'Error: customer media description unavailable',
          }),
        );
      } finally {
        log.mockRestore();
      }
    },
  );

  it("hands the desk the voice bridge, so a call now is offered in Ben's hours", async () => {
    const at = new Date('2026-10-06T10:00:00Z');
    const now = () => at;
    const parts = workerComposition(t.db, config(seeded.first.businessId), fakeFetch);
    const phone = '+447700900960';
    const arrived = await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'whatsapp',
        from: `whatsapp:${phone}`,
        to: `whatsapp:${seeded.first.businessPhone}`,
        body: 'Are you a real person?',
        providerMessageId: randomUUID(),
      },
      { now },
    );
    expect(arrived.outcome).toBe('recorded');
    const client = new FakeModelClient({
      router: () => routerReading(),
      specialist: () =>
        scopingReading({ facts: [{ key: 'job_type', value: 'tap' }], answeredSubjects: ['job'] }),
      composer: () => composerWrites('Thanks.'),
    });
    await workDeskQueue(t.db, seeded.first, {
      providers: parts.providers,
      bridge: parts.bridge,
      now: () => new Date(at.getTime() + 10_000),
      desk: { client },
    });
    const sent = requests.filter(
      (r) => r.url.endsWith('/Messages.json') && r.body.get('To') === `whatsapp:${phone}`,
    );
    expect(sent.map((r) => r.body.get('Body'))).toEqual([
      expect.stringMatching(/^Want a quick call with Ben\? He can ring now if that suits\.$/),
    ]);
  });

  it('rings Ben through the Twilio voice provider when a booked callback is due', async () => {
    const poolNumber = '+447700900996';
    await setTestSetting(t.db, seeded.first, 'call.pool_numbers', [poolNumber]);
    const parts = workerComposition(t.db, config(seeded.first.businessId), fakeFetch);
    const at = new Date('2026-10-06T10:00:00Z');
    const lead = await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'sms',
        from: '+447700900961',
        to: seeded.first.businessPhone,
        body: 'Need a shelf up.',
        providerMessageId: randomUUID(),
      },
      { now: () => at },
    );
    if (lead.outcome !== 'recorded') throw new Error(lead.outcome);
    const [slot] = await withBusiness(t.db, seeded.first, (scope) => nextCallbackSlots(scope, at));
    await withBusiness(t.db, seeded.first, (scope) =>
      bookCallback(scope, lead.conversationId, slot!, at, null),
    );
    const booked = (await withBusiness(t.db, seeded.first, (scope) => listOpenExceptions(scope))).find(
      (row) => row.reason === 'callback_booked' && row.conversationId === lead.conversationId,
    )!;
    const before = calls().length;
    await parts.handlers['call.remind'](
      {
        id: randomUUID(),
        businessId: seeded.first.businessId,
        type: 'call.remind',
        payload: { exceptionId: booked.id },
        attempt: 1,
      },
      new Date(slot!.startsAt),
    );
    // The call waits for the office's Ready; no Pushover is wired here, so the queued ring is the tap.
    expect(calls().slice(before)).toEqual([]);
    const [waiting] = await t.admin<{ id: string }>(
      `select id from bridge_calls where business_id = $1 and run_id like 'ben:%' order by occurred_at desc limit 1`,
      [seeded.first.businessId],
    );
    await parts.handlers['call.ring'](
      {
        id: randomUUID(),
        businessId: seeded.first.businessId,
        type: 'call.ring',
        payload: { bridgeId: waiting!.id, via: 'ready', attempt: 0 },
        attempt: 1,
      },
      new Date(slot!.startsAt),
    );
    expect(
      calls()
        .slice(before)
        .map((r) => [r.body.get('To'), r.body.get('From')]),
    ).toEqual([[BEN, poolNumber]]);
  });
});

it('traces a Deepgram recording with its model and preserves the labelled transcript', async () => {
  const transcriber = createDeepgramCallTranscriber({
    apiKey: 'invented-test-key',
    readAudio: async () => ({ bytes: new Uint8Array([1, 2]), contentType: 'audio/wav' }),
    fetch: async () =>
      Response.json({
        results: { channels: [{ alternatives: [{ transcript: 'Invented words' }] }] },
      }),
  });
  const trace = new TraceCollector();
  const result = await withTrace(trace, () =>
    tracedRecording(
      () => transcriber.transcribe({ bridgeId: 'invented', recordingDocumentId: null }),
      'nova-3',
    ),
  );
  expect(result).toBe('[Handyman]: Invented words');
  expect(trace.since()).toMatchObject([
    {
      kind: 'model',
      metadata: {
        'gen_ai.operation.name': 'transcribe',
        'gen_ai.provider.name': 'deepgram',
        'gen_ai.request.model': 'nova-3',
      },
      output: { text: result },
    },
  ]);
});
