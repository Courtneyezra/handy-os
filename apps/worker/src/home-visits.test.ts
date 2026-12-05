/**
 * The home visits' clock and the price of what a visit finds. The intent is change 4 of the approved
 * landlord plan (home visits): "later ones are planned by themselves", "at least 24 hours' written
 * notice to the tenant", and "bigger findings become prices through the found-work flow". An embedded
 * Postgres, a fake model and the fake gate; everyone is invented, on Ofcom's drama numbers.
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FakeModelClient, type DescribeCall, type QuoteAgentOutput } from '@handy-os/agents';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addHome, addLandlord } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import {
  confirmVisitPhoto,
  finishHomeVisit,
  handymanVisitView,
  prepareVisitPhoto,
  saveVisitCheck,
  setContractorProfile,
  startHomeVisit,
  vetHandyman,
} from '@handy-os/orchestration';
import { TEST_CENTRE } from '@handy-os/orchestration/testing';
import { bookHomeVisit, setStandingDay } from '@handy-os/scheduling';
import { priceVisitFinding } from './home-visit-findings';
import { runHomeVisitClock } from './home-visit-clock';

/** Tuesday 6 October 2026, 11:00 in the UK. */
const NOW = new Date('2026-10-06T10:00:00Z');
const TEST = systemActor('test');
const LANDLORD = '+447700900861';
const TENANT = '+447700900862';
const NOTE = 'The extractor fan above the hob does not turn';
const PHOTO_READ = 'A kitchen extractor fan with a cracked blade.';

const ANSWER: QuoteAgentOutput = {
  lines: [
    {
      line_key: null,
      description: 'Replace the kitchen extractor fan',
      hours: 2,
      materials: [],
      confidence: 0.85,
      category: 'general_fixing',
      not_included: [],
      assumptions: [],
    },
  ],
  open_questions: [],
  no_catalogue_match: [],
  explanation: 'We will replace the extractor fan.',
};

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
const store = memoryObjectStore();
const handyman = () => business.parties.contractor;
const clockAt = (now: Date) => runHomeVisitClock(t.db, business, { providers, now: () => now });
const textsTo = (phone: string) =>
  providers.messaging.sent.filter((message) => message.to === phone).map((message) => message.body);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
  await withBusiness(t.db, business, async (scope) => {
    await setContractorProfile(
      scope,
      { partyId: handyman(), skills: ['general_fixing'], base: TEST_CENTRE, radiusMiles: 20, by: TEST },
      NOW,
    );
    await vetHandyman(
      scope,
      { partyId: handyman(), approved: true, insuredUntil: '2028-12-31', by: TEST },
      NOW,
    );
    for (const dayOfWeek of [1, 2, 3, 4, 5])
      await setStandingDay(
        scope,
        { partyId: handyman(), dayOfWeek, startTime: '08:00', endTime: '18:00', isActive: true, by: TEST },
        NOW,
      );
  });
});
afterAll(async () => {
  try {
    await t.close();
  } finally {
    vi.useRealTimers();
  }
});

async function photo(visitId: string, name: string): Promise<string> {
  const bytes = Uint8Array.from(Buffer.from(`photo of ${name}`));
  const prepared = await prepareVisitPhoto(
    t.db,
    business,
    {
      visitId,
      partyId: handyman(),
      contentType: 'image/jpeg',
      byteLength: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    },
    store,
  );
  if (!('uploadUrl' in prepared)) return prepared.documentId;
  await store.receive(prepared.uploadUrl.slice('/object-uploads/'.length), bytes, 'image/jpeg');
  await confirmVisitPhoto(
    t.db,
    business,
    { visitId, partyId: handyman(), documentId: prepared.documentId },
    store,
  );
  return prepared.documentId;
}

describe('a landlord’s home on the visits’ clock', () => {
  it('plans a new home’s visit, texts the booked day and prices what the visit finds', async () => {
    const { landlordId, partyId } = await withBusiness(t.db, business, async (scope) => {
      const writing = { by: TEST, createdFrom: 'staff' as const };
      const landlord = await addLandlord(scope, {
        ...writing,
        name: 'Robin Example',
        phone: LANDLORD,
        kind: 'landlord',
      });
      await addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '5 Test Road, Beeston, NG9 2AB',
        tenants: [{ name: 'Sam Example', phone: TENANT }],
      });
      return landlord;
    });

    expect(await clockAt(NOW)).toEqual({ planned: 1, booked: 0, sent: 0 });
    const [visit] = await t.admin<{ id: string }>('select id from home_visits where landlord_id = $1', [
      landlordId,
    ]);
    const visitId = visit!.id;
    await withBusiness(t.db, business, (scope) =>
      bookHomeVisit(scope, { visitId, day: '2026-10-08', slot: 'am', by: TEST }, NOW),
    );
    expect(await clockAt(NOW)).toEqual({ planned: 0, booked: 0, sent: 2 });
    expect(textsTo(TENANT)).toEqual([expect.stringContaining('Thursday 8 October')]);
    expect(textsTo(LANDLORD)).toEqual([expect.stringContaining('Thursday 8 October')]);
    // Told once: the clock's next pass texts nobody again.
    expect(await clockAt(NOW)).toEqual({ planned: 0, booked: 0, sent: 0 });

    const onTheDay = new Date('2026-10-08T09:00:00Z');
    vi.setSystemTime(onTheDay);
    const mine = { visitId, partyId: handyman() };
    await withBusiness(t.db, business, (scope) => startHomeVisit(scope, mine, onTheDay));
    const { checks } = await withBusiness(t.db, business, (scope) =>
      handymanVisitView(scope, mine, store, onTheDay),
    );
    let findingId = '';
    for (const check of checks) {
      const finding = check.name === 'Kitchen';
      if (finding) findingId = check.checkId;
      const photoId = check.kind === 'room' ? await photo(visitId, check.name) : null;
      await withBusiness(t.db, business, (scope) =>
        saveVisitCheck(
          scope,
          {
            ...mine,
            checkId: check.checkId,
            state: finding ? 'needs_work' : 'good',
            note: finding ? NOTE : '',
            fixMinutes: 0,
            photoId,
            beforeId: null,
            afterId: null,
          },
          store,
        ),
      );
    }
    await withBusiness(t.db, business, (scope) => finishHomeVisit(scope, mine, onTheDay));

    const client = new FakeModelClient({ specialist: () => ANSWER });
    const seen: DescribeCall[] = [];
    const price = () =>
      priceVisitFinding(t.db, business, { checkId: findingId }, onTheDay, {
        quoteAgent: { client, vroom: null, now: () => onTheDay },
        describe: async (input) => {
          seen.push(input);
          return {
            ok: true as const,
            description: PHOTO_READ,
            confidence: 'high' as const,
            model: 'vision-test',
            usage: null,
            durationMs: 1,
          };
        },
      });
    expect(await price()).toBe('drafted');
    expect(seen.map((call) => call.kind)).toEqual(['image']);
    expect(client.calls[0]!.user).toContain(NOTE);
    expect(client.calls[0]!.user).toContain(PHOTO_READ);
    const quoted = await t.admin<{
      job_id: string;
      customer_party_id: string;
      description: string;
      approved_by: string | null;
    }>(
      `select j.id as job_id, j.customer_party_id, v.approved_by, l.description
         from home_visit_checks c
         join jobs j on j.id = c.repair_job_id
         join quotes q on q.job_id = j.id
         join quote_versions v on v.quote_id = q.id
         join quote_lines l on l.quote_version_id = v.id
        where c.id = $1`,
      [findingId],
    );
    // Handy's price goes out as any other does: the system approves it and queues the landlord's link.
    expect(quoted.map((line) => [line.customer_party_id, line.description, line.approved_by])).toEqual([
      [partyId, 'Replace the kitchen extractor fan', 'agent:picks'],
    ]);
    const links = await t.admin<{ payload: { jobId: string } }>(
      "select payload from queue.jobs where type = 'quote.send_link'",
    );
    expect(links.map((link) => link.payload.jobId)).toEqual([quoted[0]!.job_id]);
  });
});
