/** Stored customer files are exposed only to Ben, the assignee, or the open offer's handyman. */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  attributeTurnToJob,
  inboundDocumentIds,
  receiveMessage,
  storeCustomerTurnMedia,
} from '@handy-os/comms';
import { partyActor, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import { JOURNEY_MEDIA_DIR, V1_MEDIA_DIR } from '@handy-os/evals';
import { loadPrincipal } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { startOfferChain } from '@handy-os/orchestration';
import { addTestJob } from '@handy-os/orchestration/testing';
import { jobSheet } from './views/sheet';

const NOW = new Date('2026-10-09T09:00:00Z');
let t: TestDatabase;
let seeded: SeededBusinesses;
const store = memoryObjectStore({ durability: 'stored' });
const image = {
  bytes: new Uint8Array(readFileSync(join(JOURNEY_MEDIA_DIR, 'dripping-tap.jpg'))),
  contentType: 'image/jpeg',
};
const video = {
  bytes: new Uint8Array(readFileSync(join(V1_MEDIA_DIR, 'synthetic-customer-video.mp4'))),
  contentType: 'video/mp4',
};
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

async function storedArrival(phone: string, jobId: string) {
  const received = await receiveMessage(
    t.db,
    seeded.first,
    {
      channel: 'whatsapp',
      from: phone,
      to: seeded.first.businessPhone,
      body: 'Here are a picture and a video.',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      media: [
        { contentType: image.contentType, ref: 'photo' },
        { contentType: video.contentType, ref: 'video' },
      ],
    },
    { now: () => NOW },
  );
  if (received.outcome !== 'recorded') throw new Error('missing test turn');
  await storeCustomerTurnMedia(t.db, seeded.first, received.turnId, {
    store,
    provider: { read: async (ref) => (ref === 'photo' ? image : video) },
  });
  await withBusiness(t.db, seeded.first, (scope) =>
    attributeTurnToJob(scope, { turnId: received.turnId, jobId, by: systemActor('test-fixture') }),
  );
  const [turn] = await t.admin<{ media: unknown }>('select media from turns where id=$1', [received.turnId]);
  return inboundDocumentIds(turn!.media);
}

async function sheet(partyId: string, jobId: string, business = seeded.first) {
  return withBusiness(t.db, business, async (scope) => {
    const principal = await loadPrincipal(scope, partyId);
    if (!principal) throw new Error('test viewer missing');
    return jobSheet(scope, principal, jobId, NOW, store, 'https://api.example.invalid');
  });
}

async function expectFiles(partyId: string, jobId: string, documentIds: string[]) {
  const view = await sheet(partyId, jobId);
  const files = view!.photos.filter((file) => documentIds.includes(file.documentId));
  expect(files.map((file) => file.kind)).toEqual(['customer_photo', 'customer_video']);
  for (const file of files) {
    expect(file.url).toBeTruthy();
    const token = new URL(file.url!).pathname.split('/').at(-1)!;
    const object = await store.readGranted(token);
    expect(object).toEqual(file.kind === 'customer_photo' ? image : video);
  }
}

it('gives Ben and the assigned handyman readable photos and videos, and refuses other handymen and businesses', async () => {
  const ids = await storedArrival(seeded.first.customerPhone, seeded.first.jobId);
  await expectFiles(seeded.first.parties.operator, seeded.first.jobId, ids);
  await expectFiles(seeded.first.parties.contractor, seeded.first.jobId, ids);
  expect(await sheet(seeded.first.parties.vatContractor, seeded.first.jobId)).toBeNull();
  expect(await sheet(seeded.second.parties.operator, seeded.first.jobId, seeded.second)).toBeNull();
});

it('includes the customer video in an open offer’s media, with the existing privacy projection', async () => {
  const jobId = await addTestJob(t.db, seeded.first, {
    priced: true,
    customerPartyId: seeded.first.parties.customer,
    skills: ['general'],
  });
  await withBusiness(t.db, seeded.first, (scope) =>
    startOfferChain(scope, { jobId, by: partyActor(seeded.first.parties.owner) }, NOW, {
      match: async () => [
        {
          contractorPartyId: seeded.first.parties.contractor,
          skills: ['general'],
          distanceMiles: 1,
          firstFreeDay: '2026-10-12',
          freeDays: 4,
        },
      ],
    }),
  );
  const ids = await storedArrival('+447700900799', jobId);
  await expectFiles(seeded.first.parties.contractor, jobId, ids);
  const view = await sheet(seeded.first.parties.contractor, jobId);
  expect(view).toMatchObject({ viewer: 'offered', visit: null, lead: null });
  expect(view!.photos.every((file) => file.kind !== 'receipt' && file.kind !== 'signature')).toBe(true);
});
