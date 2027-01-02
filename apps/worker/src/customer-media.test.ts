/** The real inbound queue stores media, names the job, and keeps Ben's review explicit. */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { CASE_ROUTER_SYSTEM, createMediaDescriber, modelLayer } from '@handy-os/agents';
import { FakeModelClient, composerWrites, routerReading, scopingReading } from '@handy-os/agents/testing';
import {
  receiveMessage,
  readHandymanThread,
  transcribeCustomerVoiceNotes,
  type InboundMedia,
} from '@handy-os/comms';
import { createFakeProviders, createFakeVoiceNoteTranscriber } from '@handy-os/comms/testing';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { REMINDER_OPT_OUT_LINE, systemActor } from '@handy-os/contracts';
import { and, eq } from 'drizzle-orm';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import {
  DEFAULT_FIXED_LINES,
  CUSTOMER_MEDIA_REVIEW_MS,
  CUSTOMER_MEDIA_REVIEW_TEXT,
  openCaseFileOf,
  listOpenExceptions,
  resolveException,
  saveCaseFile,
} from '@handy-os/desk';
import { JOURNEY_MEDIA_DIR, V1_MEDIA_DIR } from '@handy-os/evals';
import { memoryObjectStore } from '@handy-os/money';
import { PRODUCTION_DESK_FLAGS, workDeskQueue } from './desk-worker';
import { handleInboundTurn } from './desk-intake';
import { mediaReviewDue } from './media-review';

const NOW = new Date('2026-10-09T09:00:00Z');
let t: TestDatabase;
let seeded: SeededBusinesses;
let serial = 750;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const image = {
  bytes: new Uint8Array(readFileSync(join(JOURNEY_MEDIA_DIR, 'dripping-tap.jpg'))),
  contentType: 'image/jpeg',
};
const video = {
  bytes: new Uint8Array(readFileSync(join(V1_MEDIA_DIR, 'synthetic-customer-video.mp4'))),
  contentType: 'video/mp4',
};
const models = () =>
  new FakeModelClient({
    router: () => routerReading(),
    specialist: () =>
      scopingReading({
        facts: [{ key: 'job_type', value: 'dripping kitchen tap' }],
        answeredSubjects: ['job'],
      }),
    composer: () => composerWrites('Thanks for what you sent. What is the postcode for the job?'),
  });

async function arrive(media: InboundMedia[], body = '', phone = `+447700900${serial++}`) {
  const received = await receiveMessage(
    t.db,
    seeded.first,
    {
      channel: 'whatsapp',
      from: phone,
      to: seeded.first.businessPhone,
      body,
      media,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => NOW },
  );
  if (received.outcome !== 'recorded') throw new Error('customer turn missing');
  return { ...received, phone };
}

it('forwards a configured model-layer route for imported WhatsApp photos and videos', async () => {
  const received = await arrive(
    [
      { contentType: image.contentType, ref: 'photo' },
      { contentType: video.contentType, ref: 'video' },
    ],
    'My kitchen tap is dripping.',
  );
  const store = memoryObjectStore({ durability: 'stored' });
  const describe = vi.fn(async (input: { path: string; kind: 'image' | 'video' | 'audio' }) => {
    expect(await store.get(input.path)).toEqual(input.kind === 'image' ? image : video);
    return {
      ok: true as const,
      description: 'A dripping kitchen tap.',
      confidence: 'high' as const,
      model: 'scripted-vision',
      usage: null,
      durationMs: 1,
    };
  });
  const pass = await workDeskQueue(t.db, seeded.first, {
    providers: createFakeProviders(randomUUID()),
    now: () => NOW,
    quietMs: 0,
    media: { store, provider: { read: async (ref) => (ref === 'photo' ? image : video) } },
    desk: { client: modelLayer({ text: models(), describe }) },
  });
  expect(pass.turns.every((turn) => turn.outcome.outcome !== 'failed')).toBe(true);
  const kept = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, received.partyId));
  const turn = kept!.file.turns.find((turn) => turn.id === received.turnId)!;
  expect(describe).toHaveBeenCalledTimes(2);
  expect(turn.media.map((item) => item.description?.description)).toEqual([
    'A dripping kitchen tap.',
    'A dripping kitchen tap.',
  ]);
  expect(kept!.file.held.some((item) => item.reason.startsWith('customer_media_review:'))).toBe(false);
});

it('clears a previous media hold and its exception when the provider recovers, then drafts without asking for another photo', async () => {
  const received = await arrive([{ contentType: image.contentType, ref: 'photo' }], '');
  await arrive([], 'My kitchen tap is dripping.', received.phone);
  const store = memoryObjectStore({ durability: 'stored' });
  const providers = createFakeProviders(randomUUID());
  let available = false;
  const describe = vi.fn(async () =>
    available
      ? {
          ok: true as const,
          description: 'A single kitchen tap dripping at the spout.',
          confidence: 'high' as const,
          model: 'scripted-vision',
          usage: null,
          durationMs: 1,
        }
      : { ok: false as const, reason: 'missing_gemini_api_key' },
  );
  const draft = vi.fn(async () => ({
    quoteId: randomUUID(),
    versionId: randomUUID(),
    created: true,
    estimatorFailed: null,
    lines: [],
  }));
  const client = new FakeModelClient({
    router: () => routerReading(),
    specialist: ({ system }) =>
      system.startsWith('You are the Quoting specialist.')
        ? {
            lines: [
              {
                title: 'Fix the dripping kitchen tap',
                category: 'plumbing_minor',
                qty: 1,
                detail: null,
                assumptions: [],
                notIncluded: [],
              },
            ],
            missing: [],
          }
        : scopingReading({
            facts: [
              { key: 'job_type', value: 'dripping kitchen tap' },
              ...(available ? [{ key: 'location', value: 'NG9 2AB' }] : []),
            ],
            answeredSubjects: available ? ['job', 'postcode'] : ['job'],
            ...(!available
              ? {
                  assessment: {
                    decision: 'needs_ben',
                    reasons: ['The photo is awaiting review'],
                    lines: [],
                    unknowns: [],
                  },
                }
              : {}),
          }),
    composer: () =>
      composerWrites(available ? 'Thanks for the details.' : 'What is the postcode for the job?'),
  });
  const deps = {
    providers,
    now: () => NOW,
    quietMs: 0,
    media: { store, provider: { read: async () => image } },
    desk: {
      client,
      scoping: { describe, serviceArea: async () => true },
      callOffer: {
        enabled: async () => 'off',
        times: {
          nowCanRing: async () => false,
        },
      },
      quoting: { jobIdOf: () => seeded.first.jobId, draft: { draft } },
    },
  };
  await workDeskQueue(t.db, seeded.first, deps);
  expect(describe).toHaveBeenCalledTimes(1);
  const held = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, received.partyId));
  const item = held!.file.held.find((item) => item.reason.startsWith('customer_media_review:'))!;
  expect(item).toBeTruthy();
  expect(draft).not.toHaveBeenCalled();
  // The provider recovers on the next text-only turn; the original object is used again.
  available = true;
  await arrive([], 'NG9 2AB', received.phone);
  await workDeskQueue(t.db, seeded.first, deps);
  const recovered = await withBusiness(t.db, seeded.first, (scope) =>
    openCaseFileOf(scope, received.partyId),
  );
  expect(describe).toHaveBeenCalledTimes(2);
  expect(recovered!.file.held.some((item) => item.reason.startsWith('customer_media_review:'))).toBe(false);
  expect(recovered!.file.facts).toContainEqual(
    expect.objectContaining({
      source: expect.objectContaining({ kind: 'media_description' }),
      value: 'A single kitchen tap dripping at the spout.',
    }),
  );
  expect(draft).toHaveBeenCalledTimes(1);
  expect(recovered!.file.held.some((item) => item.reason.includes('Scoping needs Ben:'))).toBe(false);
  expect(client.calls.filter((call) => call.role === 'specialist').at(-1)!.user).toContain(
    'A single kitchen tap dripping at the spout.',
  );
  const open = await withBusiness(t.db, seeded.first, listOpenExceptions);
  expect(open.some((row) => row.key.endsWith(item.id))).toBe(false);
  await mediaReviewDue(
    t.db,
    seeded.first,
    { caseFileId: held!.file.id, itemId: item.id },
    new Date(NOW.getTime() + CUSTOMER_MEDIA_REVIEW_MS),
  );
  expect(
    (await withBusiness(t.db, seeded.first, listOpenExceptions)).some((row) => row.key.endsWith(item.id)),
  ).toBe(false);
  expect(
    providers.messaging.sent
      .filter((message) => message.to === received.phone)
      .map((message) => message.body)
      .join(' '),
  ).not.toMatch(/(?:send|another|more) (?:a |the )?(?:photo|video)/i);
});

it('logs a missing provider, acknowledges received media, and escalates an unanswered review at its durable deadline once', async () => {
  const received = await arrive([{ contentType: image.contentType, ref: 'photo' }], 'My tap is dripping.');
  const store = memoryObjectStore({ durability: 'stored' });
  const providers = createFakeProviders(randomUUID());
  const onFailure = vi.fn();
  const describe = createMediaDescriber({ env: {}, read: (path) => store.get(path), onFailure });
  const deps = {
    providers,
    now: () => NOW,
    quietMs: 0,
    media: { store, provider: { read: async () => image } },
    desk: { client: models(), scoping: { describe } },
  };
  await workDeskQueue(t.db, seeded.first, deps);
  await workDeskQueue(t.db, seeded.first, deps);
  const held = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, received.partyId));
  const item = held!.file.held.find((item) => item.reason.startsWith('customer_media_review:'))!;
  const due = new Date(NOW.getTime() + CUSTOMER_MEDIA_REVIEW_MS);
  expect(onFailure).toHaveBeenCalledExactlyOnceWith({
    mediaId: held!.file.turns.find((turn) => turn.id === received.turnId)!.media[0]!.id,
    reason: 'missing_openrouter_api_key',
  });
  expect(
    providers.messaging.sent.filter(
      (message) => message.to === received.phone && message.body === CUSTOMER_MEDIA_REVIEW_TEXT,
    ),
  ).toHaveLength(1);
  const review = (await withBusiness(t.db, seeded.first, listOpenExceptions)).find((row) =>
    row.key.endsWith(item.id),
  )!;
  expect(review).toMatchObject({
    urgency: 60,
    assignee: 'desk',
    context: { reviewDueAt: due.toISOString() },
  });
  await t.admin('delete from queue.jobs where business_id=$1 and dedupe_key=$2', [
    seeded.first.businessId,
    `media.review_due:${item.id}`,
  ]);
  await workDeskQueue(t.db, seeded.second, deps);
  expect(
    await t.admin('select id from queue.jobs where business_id=$1 and dedupe_key=$2', [
      seeded.first.businessId,
      `media.review_due:${item.id}`,
    ]),
  ).toEqual([]);
  await workDeskQueue(t.db, seeded.first, deps);
  await workDeskQueue(t.db, seeded.first, deps);
  const queued = await t.admin<{ run_at: Date; payload: unknown }>(
    'select run_at, payload from queue.jobs where business_id=$1 and dedupe_key=$2',
    [seeded.first.businessId, `media.review_due:${item.id}`],
  );
  expect(queued).toEqual([{ run_at: due, payload: { caseFileId: held!.file.id, itemId: item.id } }]);
  const payload = { caseFileId: held!.file.id, itemId: item.id };
  await mediaReviewDue(t.db, seeded.second, payload, due);
  await mediaReviewDue(t.db, seeded.first, payload, due);
  await mediaReviewDue(t.db, seeded.first, payload, due);
  const escalated = (await withBusiness(t.db, seeded.first, listOpenExceptions)).filter((row) =>
    row.key.endsWith(item.id),
  );
  expect(escalated).toHaveLength(1);
  expect(escalated[0]).toMatchObject({
    reason: 'customer_media_review_overdue',
    assignee: 'founder',
    urgency: 85,
  });
});

it('stores a photo and video across one pending burst, binds both to its job, and makes their paths readable without guessed descriptions', async () => {
  const first = await arrive([], 'My kitchen tap is dripping.');
  const second = await arrive(
    [
      { contentType: image.contentType, ref: 'photo' },
      { contentType: video.contentType, ref: 'video' },
    ],
    '',
    first.phone,
  );
  const store = memoryObjectStore({ durability: 'stored' });
  const provider = { read: vi.fn(async (ref: string) => (ref === 'photo' ? image : video)) };
  const providers = createFakeProviders(randomUUID());
  const pass = await workDeskQueue(t.db, seeded.first, {
    providers,
    now: () => NOW,
    quietMs: 0,
    media: { store, provider },
    desk: { client: models() },
  });
  expect(pass.turns.every((turn) => turn.outcome.outcome !== 'failed')).toBe(true);
  const held = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, first.partyId));
  expect(held!.jobId).toBeTruthy();
  const turn = held!.file.turns.find((turn) => turn.id === second.turnId)!;
  expect(turn.media.map((media) => media.kind)).toEqual(['image', 'video']);
  expect(turn.media.map((media) => media.mime)).toEqual(['image/jpeg', 'video/mp4']);
  for (const media of turn.media) {
    expect(media.path).toBeTruthy();
    expect(await store.get(media.path!)).toBeTruthy();
    expect(media.stored).toBe('durable');
    expect(media.description).toBeNull();
  }
  expect(provider.read).toHaveBeenCalledTimes(2);
  expect(held!.file.facts.filter((fact) => fact.source.kind === 'media_description')).toEqual([]);
  expect(held!.file.held.some((item) => item.reason.startsWith('customer_media_review:'))).toBe(true);
  expect(
    (await withBusiness(t.db, seeded.first, listOpenExceptions)).some((item) => item.jobId === held!.jobId),
  ).toBe(true);
  const docs = await t.admin<{ job_id: string; durability: string }>(
    `select job_id, durability from documents where id=any($1::uuid[])`,
    [turn.media.map((media) => media.id)],
  );
  expect(docs).toEqual([
    { job_id: held!.jobId, durability: 'stored' },
    { job_id: held!.jobId, durability: 'stored' },
  ]);
  const attributed = await t.admin<{ n: number }>(
    `select count(*)::int n from events where type='document.job_attributed' and subject_id=any($1::uuid[])`,
    [turn.media.map((media) => media.id)],
  );
  expect(attributed[0]!.n).toBe(2);
  await withBusiness(t.db, seeded.first, async (scope) => {
    const review = (await listOpenExceptions(scope)).find(
      (item) => item.jobId === held!.jobId && item.reason === 'customer_media_review',
    )!;
    await resolveException(scope, {
      key: review.key,
      resolution: 'cleared',
      by: systemActor('test-fixture'),
    });
    await saveCaseFile(scope, held!, { by: systemActor('test-fixture'), now: NOW });
    expect((await listOpenExceptions(scope)).some((item) => item.key === review.key)).toBe(false);
  });
});

it('offers text or a call when the download fails, without claiming to see the photo', async () => {
  const received = await arrive([{ contentType: image.contentType, ref: 'unavailable' }]);
  const providers = createFakeProviders(randomUUID());
  const store = memoryObjectStore({ durability: 'stored' });
  await workDeskQueue(t.db, seeded.first, {
    providers,
    now: () => NOW,
    quietMs: 0,
    media: {
      store,
      provider: {
        read: async () => {
          throw new Error('unavailable');
        },
      },
    },
    desk: { client: models() },
  });
  const sent = providers.messaging.sent.filter((message) => message.to === received.phone);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.body).toContain("couldn't open");
  expect(sent[0]!.body).toContain('type it out');
  // The unreadable-attachment line asks them to type it out, with no call offer.
  expect(sent[0]!.body).not.toMatch(/call|ring/);
  const held = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, received.partyId));
  expect(held!.file.turns.find((turn) => turn.id === received.turnId)).toMatchObject({
    mediaFailed: 1,
    media: [{ path: null, description: null }],
  });
});

it('keeps an unsupported voice note visible and sends the honest fallback once, including when it precedes text in the burst', async () => {
  const received = await arrive([{ contentType: 'audio/ogg', ref: 'unsupported' }]);
  await arrive([], 'This is about my tap.', received.phone);
  const providers = createFakeProviders(randomUUID());
  const provider = { read: vi.fn(async () => image) };
  const deps = {
    providers,
    now: () => NOW,
    quietMs: 0,
    media: { store: memoryObjectStore({ durability: 'stored' }), provider },
    desk: { client: models() },
  };
  await workDeskQueue(t.db, seeded.first, deps);
  await workDeskQueue(t.db, seeded.first, deps);
  expect(provider.read).not.toHaveBeenCalled();
  const sent = providers.messaging.sent.filter((message) => message.to === received.phone);
  // One reply, its bubbles each a WhatsApp of their own: the answer, then the fallback, once.
  expect(sent.map((m) => m.body)).toEqual([
    'Thanks for what you sent. What is the postcode for the job?',
    "We can't listen to voice notes here. Can you type it out for us?",
  ]);
  const held = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, received.partyId));
  expect(held!.file.turns.find((turn) => turn.id === received.turnId)).toMatchObject({
    media: [],
    unopened: ['voice note'],
  });
});

it.each([
  { text: 'Please refund £50', exception: 'refund', mediaType: 'audio/ogg', burst: false },
  { text: 'Can you service my gas boiler?', exception: 'regulated', mediaType: 'image/jpeg', burst: false },
  { text: 'Please refund £50', exception: 'refund', mediaType: 'application/pdf', burst: true },
])(
  'handles $exception text before the attachment fallback ($mediaType, burst=$burst)',
  async ({ text, exception, mediaType, burst }) => {
    const received = await arrive(
      burst ? [] : [{ contentType: mediaType, ref: `unavailable-${randomUUID()}` }],
      text,
    );
    if (burst) await arrive([{ contentType: mediaType, ref: 'unsupported' }], '', received.phone);
    const providers = createFakeProviders(randomUUID());
    const notify = vi.fn(async () => {});
    const client = new FakeModelClient({
      router: () =>
        routerReading({
          intent: exception === 'refund' ? 'complaint_refund_trust' : 'regulated_work',
          asks: [
            { intent: exception === 'refund' ? 'complaint_refund_trust' : 'regulated_work', words: text },
          ],
          exception,
        }),
    });
    await workDeskQueue(t.db, seeded.first, {
      providers,
      now: () => NOW,
      quietMs: 0,
      media: {
        store: memoryObjectStore({ durability: 'stored' }),
        provider: {
          read: async () => {
            throw new Error('unavailable');
          },
        },
      },
      desk: { client, notify },
    });
    const sent = providers.messaging.sent.filter((message) => message.to === received.phone);
    const reply = sent.map((message) => message.body).join('\n');
    expect(reply).toContain(DEFAULT_FIXED_LINES[exception === 'refund' ? 'refund' : 'gas'].split('\n')[0]);
    const fallback = mediaType === 'audio/ogg' ? 'listen to voice notes' : "couldn't open";
    expect(reply.split(fallback)).toHaveLength(2);
    const held = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, received.partyId));
    if (exception === 'refund') {
      expect(held!.file.held.some((item) => item.exception === 'refund')).toBe(true);
      expect(await withBusiness(t.db, seeded.first, listOpenExceptions)).toContainEqual(
        expect.objectContaining({
          kind: 'refund',
          jobId: held!.jobId,
          context: { amountPence: 5_000 },
        }),
      );
    } else {
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'regulated_work', lineSent: true }),
      );
    }
  },
);

it('copies media before routing an accepted job to its handyman and sends no desk reply', async () => {
  await withBusiness(t.db, seeded.first, async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'accepted' })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, seeded.first.jobId)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: systemActor('test-fixture'),
      subjectId: seeded.first.jobId,
      payload: { from: 'scoping', to: 'accepted' },
      idempotencyKey: `media-test:accepted:${seeded.first.jobId}`,
      jobId: seeded.first.jobId,
    });
  });
  const received = await arrive(
    [{ contentType: video.contentType, ref: 'video' }],
    'A video of the tap.',
    seeded.first.customerPhone,
  );
  const store = memoryObjectStore({ durability: 'stored' });
  const providers = createFakeProviders(randomUUID());
  const pass = await workDeskQueue(t.db, seeded.first, {
    providers,
    now: () => NOW,
    quietMs: 0,
    media: { store, provider: { read: async () => video } },
    desk: { client: models() },
  });
  const result = pass.turns.find((turn) => turn.turnId === received.turnId);
  expect(result!.outcome.outcome).toBe('routed');
  expect(providers.messaging.sent.filter((message) => message.to === received.phone)).toEqual([]);
  const [doc] = await t.admin<{ storage_key: string; job_id: string; durability: string }>(
    `select d.storage_key, d.job_id, d.durability from documents d join turns t on t.business_id=d.business_id and t.media ? d.id::text where t.id=$1`,
    [received.turnId],
  );
  expect(doc).toMatchObject({ job_id: seeded.first.jobId, durability: 'stored' });
  expect(await store.get(doc!.storage_key)).toEqual(video);
  const voice = await arrive([{ contentType: 'audio/ogg', ref: 'voice' }], '', received.phone);
  const routed = await workDeskQueue(t.db, seeded.first, {
    providers,
    now: () => NOW,
    quietMs: 0,
    media: {
      store,
      provider: {
        read: async () => {
          throw new Error('audio must not download');
        },
      },
    },
    desk: { client: models() },
  });
  expect(routed.turns.find((turn) => turn.turnId === voice.turnId)!.outcome.outcome).toBe('routed');
  expect(providers.messaging.sent.filter((message) => message.to === voice.phone)).toEqual([]);
  const thread = await withBusiness(t.db, seeded.first, (scope) =>
    readHandymanThread(scope, {
      jobId: seeded.first.jobId,
      partyId: seeded.first.parties.contractor,
      desk: false,
      now: NOW,
    }),
  );
  expect(thread!.messages.find((message) => message.id === voice.turnId)).toMatchObject({
    body: '',
    unopened: ['voice note'],
  });
  // He is told a message is waiting, once for the two that came inside the same few minutes.
  const notices = await t.admin<{ payload: Record<string, string> }>(
    "select payload from queue.jobs where business_id = $1 and type = 'handyman.notify' and payload->>'kind' = 'customer_message'",
    [seeded.first.businessId],
  );
  expect(notices.map((row) => row.payload)).toEqual([
    {
      jobId: seeded.first.jobId,
      contractorPartyId: seeded.first.parties.contractor,
      kind: 'customer_message',
      subjectId: received.turnId,
    },
  ]);
});

const voiceNote = { bytes: new Uint8Array([0x4f, 0x67, 0x67, 0x53, 1, 2, 3]), contentType: 'audio/ogg' };

it('transcribes a voice note before the router reads it, answers it like typed words and meters its minutes on the turn', async () => {
  const received = await arrive([{ contentType: 'audio/ogg', ref: 'voice-words' }]);
  const providers = createFakeProviders(randomUUID());
  const client = models();
  const fake = createFakeVoiceNoteTranscriber(() => 'My kitchen tap is dripping, I am in NG7 3EF.', 9);
  const deps = {
    providers,
    now: () => NOW,
    quietMs: 0,
    voiceNotes: { provider: { read: async () => voiceNote }, transcribe: fake.transcribe },
    desk: { client },
  };
  await workDeskQueue(t.db, seeded.first, deps);
  await workDeskQueue(t.db, seeded.first, deps);
  expect(fake.heard).toEqual([expect.objectContaining({ bytes: voiceNote.bytes, mime: 'audio/ogg' })]);
  expect(fake.heard[0]!.keyterms!.length).toBeGreaterThan(0);
  const sent = providers.messaging.sent.filter((message) => message.to === received.phone);
  expect(sent.map((m) => m.body)).toEqual(['Thanks for what you sent. What is the postcode for the job?']);
  // The opt-out classifier reads it first, then the router, like a typed message.
  const [communication, router] = client.calls.filter((call) => call.role === 'router');
  expect(JSON.parse(communication!.user)).toMatchObject({
    currentSource: 'My kitchen tap is dripping, I am in NG7 3EF.',
  });
  expect(router!.user).toContain(
    'My kitchen tap is dripping, I am in NG7 3EF. [sent as a voice note: the words are transcribed]',
  );
  const [row] = await withBusiness(t.db, seeded.first, (scope) =>
    scope.tx.select().from(schema.turns).where(eq(schema.turns.id, received.turnId)),
  );
  expect(row!.body).toBe('My kitchen tap is dripping, I am in NG7 3EF.');
  expect(row!.media).toEqual([
    expect.objectContaining({
      voiceNote: 'transcribed',
      ref: 'voice-words',
      seconds: 9,
      model: 'fake-transcriber',
    }),
  ]);
  const events = await withBusiness(t.db, seeded.first, (scope) =>
    scope.tx
      .select({ payload: schema.events.payload })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.subjectId, received.turnId),
          eq(schema.events.type, 'turn.voice_note_transcribed'),
        ),
      ),
  );
  expect(events).toEqual([{ payload: { notes: 1 } }]);
  const kept = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, received.partyId));
  const turn = kept!.file.turns.find((turn) => turn.id === received.turnId)!;
  expect(turn).toMatchObject({ body: 'My kitchen tap is dripping, I am in NG7 3EF.', voiceNotes: 1 });
  expect(turn.unopened ?? []).toEqual([]);
  const metered = kept!.file.runs!.filter((run) => run.kind === 'voice_note');
  expect(metered).toEqual([
    expect.objectContaining({
      runId: `voice-note:${received.turnId}`,
      turnId: received.turnId,
      calls: [expect.objectContaining({ role: 'transcribe', audioSeconds: 9, turnId: received.turnId })],
    }),
  ]);
  expect(metered[0]!.calls[0]!.costPence).toBeCloseTo((9 / 60) * 0.0056 * 0.78 * 100, 6);
});

it('asks for a voice note typed when it cannot be transcribed, and keeps it unopened', async () => {
  const received = await arrive([{ contentType: 'audio/ogg', ref: 'voice-silent' }]);
  const providers = createFakeProviders(randomUUID());
  const failures: unknown[] = [];
  const deps = {
    providers,
    now: () => NOW,
    quietMs: 0,
    voiceNotes: {
      provider: { read: async () => voiceNote },
      transcribe: createFakeVoiceNoteTranscriber(() => null).transcribe,
      onFailure: (about: unknown) => failures.push(about),
    },
    desk: { client: models() },
  };
  await workDeskQueue(t.db, seeded.first, deps);
  const sent = providers.messaging.sent.filter((message) => message.to === received.phone);
  expect(sent.map((m) => m.body)).toContain(DEFAULT_FIXED_LINES.voice_note_unavailable);
  expect(failures).toEqual([
    {
      turnId: received.turnId,
      stage: 'transcription',
      reason: 'the fake transcriber could not hear the voice note',
    },
  ]);
  const kept = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, received.partyId));
  const turn = kept!.file.turns.find((turn) => turn.id === received.turnId)!;
  expect(turn).toMatchObject({ body: '', unopened: ['voice note'] });
  expect(turn.voiceNotes).toBeUndefined();
  expect(kept!.file.runs?.some((run) => run.kind === 'voice_note')).toBe(false);
});

it.each(['transcription', 'media'])(
  'transcribes notes joining during %s before consuming the burst',
  async (stage) => {
    const first = await arrive([{ contentType: 'audio/ogg', ref: 'first-note' }]);
    let joined: Awaited<ReturnType<typeof arrive>> | undefined;
    let joinPending = true;
    let mediaArrival: Promise<void> | undefined;
    const join = async () => {
      if (!joinPending) return;
      joinPending = false;
      joined = await arrive([{ contentType: 'audio/ogg', ref: 'joined-note' }], '', first.phone);
    };
    const fake = createFakeVoiceNoteTranscriber(() => 'My kitchen tap is dripping.', 9);
    const client = models();
    const deps = {
      providers: createFakeProviders(randomUUID()),
      now: () => NOW,
      quietMs: 0,
      voiceNotes: {
        provider: { read: async () => voiceNote },
        transcribe: async (input: Parameters<typeof fake.transcribe>[0]) => {
          if (stage === 'transcription') await join();
          return fake.transcribe(input);
        },
      },
      ...(stage === 'media'
        ? {
            media: {
              store: memoryObjectStore({ durability: 'stored' }),
              provider: {
                read: async () => {
                  mediaArrival ??= join();
                  return image;
                },
              },
            },
          }
        : {}),
      desk: { client },
    };
    if (stage === 'media') await arrive([{ contentType: 'image/jpeg', ref: 'photo' }], '', first.phone);
    await workDeskQueue(t.db, seeded.first, deps);
    await workDeskQueue(t.db, seeded.first, deps);
    await mediaArrival;
    expect(joined).toBeDefined();
    expect(fake.heard).toHaveLength(2);
    const kept = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, first.partyId));
    expect(kept!.file.turns.find((turn) => turn.id === joined!.turnId)).toMatchObject({
      body: 'My kitchen tap is dripping.',
      voiceNotes: 1,
    });
    const readings = client.calls.filter((call) => call.role === 'router');
    expect(readings.some((call) => call.user.includes('sent as a voice note'))).toBe(true);
  },
);

it.each(['download', 'transcription', 'throw'])(
  'keeps a failed %s attempt final when the desk retries a saved unopened turn',
  async (stage) => {
    const received = await arrive([{ contentType: 'audio/ogg', ref: 'failed-once' }]);
    let retry = false;
    const read = vi.fn(async () => {
      if (!retry && stage === 'download') throw new Error('unavailable');
      return voiceNote;
    });
    const fake = createFakeVoiceNoteTranscriber(() => (retry ? 'My kitchen tap is dripping.' : null));
    const transcribe = vi.fn(async (input: Parameters<typeof fake.transcribe>[0]) => {
      if (!retry && stage === 'throw') throw new Error('unavailable');
      return fake.transcribe(input);
    });
    const voiceNotes = { provider: { read }, transcribe };
    await expect(
      handleInboundTurn(t.db, seeded.first, received.turnId, {
        now: () => NOW,
        quietMs: 0,
        voiceNotes,
        desk: {
          handleTurn: async () => {
            throw new Error('desk failed after preparation');
          },
          clockPass: async () => {
            throw new Error('unexpected clock pass');
          },
        },
      }),
    ).rejects.toThrow();
    const before = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, received.partyId));
    expect(before!.file.turns.find((turn) => turn.id === received.turnId)).toMatchObject({
      body: '',
      unopened: ['voice note'],
    });
    retry = true;
    const providers = createFakeProviders(randomUUID());
    await workDeskQueue(t.db, seeded.first, {
      providers,
      now: () => NOW,
      quietMs: 0,
      voiceNotes,
      desk: { client: models() },
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(transcribe).toHaveBeenCalledTimes(stage === 'download' ? 0 : 1);
    const kept = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, received.partyId));
    const turn = kept!.file.turns.find((turn) => turn.id === received.turnId)!;
    expect(turn).toMatchObject({ body: '', unopened: ['voice note'] });
    expect(turn.voiceNotes).toBeUndefined();
    expect(
      providers.messaging.sent
        .filter((message) => message.to === received.phone)
        .map((message) => message.body),
    ).toContain(DEFAULT_FIXED_LINES.voice_note_unavailable);
    const [row] = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx.select().from(schema.turns).where(eq(schema.turns.id, received.turnId)),
    );
    expect(row!.media).toEqual([
      { ref: 'failed-once', contentType: 'audio/ogg', voiceNote: 'failed', unopened: 'voice note' },
    ]);
    const failures = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select()
        .from(schema.events)
        .where(
          and(eq(schema.events.subjectId, received.turnId), eq(schema.events.type, 'turn.voice_note_failed')),
        ),
    );
    expect(failures.map((event) => event.payload)).toEqual([{ notes: 1 }]);
  },
);

it('reconciles an already landed voice note and meters it once when transcription succeeds', async () => {
  const received = await arrive([{ contentType: 'audio/ogg', ref: 'late-words' }]);
  await expect(
    handleInboundTurn(t.db, seeded.first, received.turnId, {
      now: () => NOW,
      quietMs: 0,
      desk: {
        handleTurn: async () => {
          throw new Error('desk failed after landing');
        },
        clockPass: async () => {
          throw new Error('unexpected clock');
        },
      },
    }),
  ).rejects.toThrow();
  const before = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, received.partyId));
  expect(before!.file.turns.find((turn) => turn.id === received.turnId)).toMatchObject({
    body: '',
    unopened: ['voice note'],
  });
  const fake = createFakeVoiceNoteTranscriber(() => 'My kitchen tap is dripping.', 9);
  const voiceNotes = { provider: { read: async () => voiceNote }, transcribe: fake.transcribe };
  expect(await transcribeCustomerVoiceNotes(t.db, seeded.first, received.turnId, voiceNotes)).toBe(1);
  expect(await transcribeCustomerVoiceNotes(t.db, seeded.first, received.turnId, voiceNotes)).toBe(0);
  const kept = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, received.partyId));
  const [row] = await withBusiness(t.db, seeded.first, (scope) =>
    scope.tx.select().from(schema.turns).where(eq(schema.turns.id, received.turnId)),
  );
  expect(kept!.file.turns.find((turn) => turn.id === received.turnId)).toMatchObject({
    body: row!.body,
    unopened: [],
    voiceNotes: 1,
  });
  expect(row!.body).toBe('My kitchen tap is dripping.');
  expect(fake.heard).toHaveLength(1);
  const runs = kept!.file.runs!.filter((run) => run.kind === 'voice_note');
  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({
    runId: `voice-note:${received.turnId}`,
    turnId: received.turnId,
    calls: [expect.objectContaining({ role: 'transcribe', audioSeconds: 9 })],
  });
  expect(runs[0]!.calls[0]!.costPence).toBeCloseTo((9 / 60) * 0.0056 * 0.78 * 100, 6);
});

it('asks for an audio-only voice note typed under the production flags when it cannot be transcribed, never a silent hold for Ben', async () => {
  // The bench, 26 Oct 2026: an empty message read as unclear at 0.2 and held for Ben with the
  // holding line, so the customer was never asked to type it.
  // Earlier tests' queued turns are worked first, so the router calls below are this message's alone.
  await workDeskQueue(t.db, seeded.first, {
    providers: createFakeProviders(randomUUID()),
    now: () => NOW,
    quietMs: 0,
    desk: { client: models() },
  });
  const received = await arrive([{ contentType: 'audio/ogg', ref: 'bench-voice' }]);
  const providers = createFakeProviders(randomUUID());
  const client = new FakeModelClient({
    router: (call) =>
      call.system === CASE_ROUTER_SYSTEM
        ? {
            intent: 'unclear',
            case_id: null,
            urgency: 'none',
            confidence: 0.2,
            entities: { job: null, location: null, when: null },
          }
        : routerReading(),
  });
  await workDeskQueue(t.db, seeded.first, {
    providers,
    now: () => NOW,
    quietMs: 0,
    ...PRODUCTION_DESK_FLAGS,
    voiceNotes: {
      provider: { read: async () => voiceNote },
      transcribe: createFakeVoiceNoteTranscriber(() => null).transcribe,
    },
    desk: { client },
  });
  // The offer to refuse quote reminders under the first reply to each number (rulebook A14) is
  // reminder-offer.test.ts's to prove; what the customer heard here leaves it out.
  const sent = providers.messaging.sent.filter(
    (message) => message.to === received.phone && message.body !== REMINDER_OPT_OUT_LINE,
  );
  expect(sent.map((message) => message.body)).toEqual([DEFAULT_FIXED_LINES.voice_note_unavailable]);
  // With no words to read, the router is not asked: it could only guess and give it to Ben.
  expect(client.calls.some((call) => call.system === CASE_ROUTER_SYSTEM)).toBe(false);
  const kept = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, received.partyId));
  expect(kept!.file.held).toEqual([]);
  // Nothing holds the message for Ben, and no call task by default (the founder’s decision of 18 Nov 2026).
  expect(
    (await withBusiness(t.db, seeded.first, listOpenExceptions))
      .filter((item) => item.conversationId === kept!.conversationId)
      .map((item) => item.reason),
  ).toEqual([]);
});
