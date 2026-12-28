/**
 * The home visits' clock and the price of what a visit finds. The intent is change 4 of the approved
 * landlord plan (home visits): "later ones are planned by themselves", "at least 24 hours' written
 * notice to the tenant", and "bigger findings become prices through the found-work flow". An embedded
 * Postgres, a fake model and the fake gate; everyone is invented, on Ofcom's drama numbers.
 *
 * The queue's part of showing visits wherever jobs appear is here too. Its intent: "home visits
 * appear in the handyman's Today tab, running-late messages, and Ben's brief and calendar labels;
 * and a visit finding whose pricing fails for good reaches Ben".
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FakeModelClient, type DescribeCall, type QuoteAgentOutput } from '@handy-os/agents';
import { createFakeProviders, triedThroughSuspension, type FakeProviders } from '@handy-os/comms/testing';
import { queueMaxAttempts, systemActor, type QueueJobPayload } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { readClockActions } from '@handy-os/desk';
import { addHome, addLandlord, partyForTypedPhone } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import {
  confirmVisitPhoto,
  finishHomeVisit,
  handymanVisitView,
  openIssueRepair,
  recordHomeIssue,
  prepareVisitPhoto,
  reportRunningLate,
  saveVisitCheck,
  sendHomeVisitLateNotice,
  setContractorProfile,
  startHomeVisit,
  vetHandyman,
} from '@handy-os/orchestration';
import { TEST_CENTRE } from '@handy-os/orchestration/testing';
import { createFakePaymentProvider } from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import { bookHomeVisit, planHomeVisits, setStandingDay, setTypedDay } from '@handy-os/scheduling';
import { deadQueueHandlers, queueHandlers } from './handlers';
import { escalateUnpricedIssue, priceHomeIssue, priceVisitFinding } from './home-visit-findings';
import { runHomeVisitClock } from './home-visit-clock';
import { createWorker } from './queue';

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

/** A home with one tenant on a paid plan, and its first visit planned. */
async function plannedVisit(line: string, landlordPhone: string, tenantPhone: string) {
  const landlord = await withBusiness(t.db, business, async (scope) => {
    const writing = { by: TEST, createdFrom: 'staff' as const };
    const added = await addLandlord(scope, {
      ...writing,
      name: 'Robin Example',
      phone: landlordPhone,
      kind: 'landlord',
    });
    const home = await addHome(scope, {
      ...writing,
      landlordId: added.landlordId,
      address: `${line} Test Road, Beeston, NG9 2AB`,
      tenants: [{ name: 'Sam Example', phone: tenantPhone }],
    });
    return { ...added, propertyId: home.propertyId };
  });
  await joinedPlan(t.db, business, {
    landlordId: landlord.landlordId,
    propertyIds: [landlord.propertyId],
    at: NOW,
  });
  await withBusiness(t.db, business, (scope) => planHomeVisits(scope, TEST, NOW));
  const [visit] = await t.admin<{ id: string }>('select id from home_visits where landlord_id = $1', [
    landlord.landlordId,
  ]);
  return { ...landlord, visitId: visit!.id };
}

/** Start the visit, find the kitchen fan broken, and finish with a photo of every room. */
async function walkWithFinding(visitId: string, onTheDay: Date): Promise<string> {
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
  return findingId;
}

/** Run the queue until nothing is due, a failed job tried again at once until it is given up on. */
const runQueue = (now: Date, sending: FakeProviders | null) =>
  createWorker({
    db: t.db,
    handlers: queueHandlers({ db: t.db, payments: createFakePaymentProvider(), providers: sending }),
    deadHandlers: deadQueueHandlers({ db: t.db }),
    clock: () => now,
    retryDelayMs: () => 0,
  }).runDue();

const openCards = (reason: string) =>
  t.admin<{ job_id: string | null; visit: string | null }>(
    `select job_id, context->>'homeVisitId' as visit from exceptions
      where reason = $1 and resolved_at is null order by public_key`,
    [reason],
  );

describe('a landlord’s home on the visits’ clock', () => {
  it('plans a new home’s visit, texts the booked day and prices what the visit finds', async () => {
    const { landlordId, partyId, propertyId } = await withBusiness(t.db, business, async (scope) => {
      const writing = { by: TEST, createdFrom: 'staff' as const };
      const landlord = await addLandlord(scope, {
        ...writing,
        name: 'Robin Example',
        phone: LANDLORD,
        kind: 'landlord',
      });
      const home = await addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '5 Test Road, Beeston, NG9 2AB',
        tenants: [{ name: 'Sam Example', phone: TENANT }],
      });
      return { ...landlord, propertyId: home.propertyId };
    });
    await joinedPlan(t.db, business, { landlordId, propertyIds: [propertyId], at: NOW });

    expect(await clockAt(NOW)).toEqual({ planned: 1, booked: 0, sent: 0 });
    // The clock runs outside the queue, so the decision reader names its planning from its own events.
    const planned = await withBusiness(t.db, business, (scope) =>
      readClockActions(scope, { from: new Date(0), to: new Date('2100-01-01T00:00:00Z') }),
    );
    expect(planned.length).toBeGreaterThan(0);
    expect(planned.map((action) => [action.skill, action.reason])).toEqual(
      planned.map(() => ['landlord', 'home_visit_clock']),
    );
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
    // Each notice the clock sent is on the record from its own event, with the clock's skill and a reason.
    const told = await withBusiness(t.db, business, (scope) =>
      readClockActions(scope, { from: new Date(0), to: new Date('2100-01-01T00:00:00Z') }),
    );
    expect(
      told
        .filter((action) => action.type.startsWith('home_visit.') && action.type.endsWith('_told'))
        .map((action) => [action.type, action.skill, action.reason])
        .sort(),
    ).toEqual([
      ['home_visit.landlord_told', 'landlord', 'home_visit_notice'],
      ['home_visit.tenant_told', 'landlord', 'home_visit_notice'],
    ]);

    const onTheDay = new Date('2026-10-08T09:00:00Z');
    const findingId = await walkWithFinding(visitId, onTheDay);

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

describe('a handyman running late for home visits', () => {
  it('texts each tenant, and gives Ben a card for a visit that no longer fits or a text that never goes', async () => {
    vi.setSystemTime(NOW);
    const first = await plannedVisit('7', '+447700900863', '+447700900864');
    const second = await plannedVisit('9', '+447700900865', '+447700900866');
    // A short Friday, 9am to 4pm: its afternoon opens at 1pm.
    await withBusiness(t.db, business, async (scope) => {
      await setTypedDay(
        scope,
        {
          partyId: handyman(),
          day: '2026-10-09',
          isAvailable: true,
          startTime: '09:00',
          endTime: '16:00',
          by: TEST,
        },
        NOW,
      );
      await bookHomeVisit(scope, { visitId: first.visitId, day: '2026-10-09', slot: 'am', by: TEST }, NOW);
      await bookHomeVisit(scope, { visitId: second.visitId, day: '2026-10-09', slot: 'pm', by: TEST }, NOW);
    });
    const atNine = new Date('2026-10-09T08:00:00Z');
    vi.setSystemTime(atNine);
    const late = (minutes: 120 | 180) =>
      reportRunningLate(t.db, business, { visitId: first.visitId, byPartyId: handyman(), minutes }, atNine);

    expect(await late(180)).toEqual({ told: 1, toMove: 1 });
    await runQueue(atNine, providers);
    expect(textsTo('+447700900864')).toContain(
      'Hi Sam, Test is running about 3 hours late today. Your new arrival time for the home check is between 12pm and 4pm. Sorry for the wait.',
    );
    expect(textsTo('+447700900866')).toContain(
      'Hi Sam, Test is running about 3 hours late today and may not be able to fit the home check in. Handy will be in touch about it.',
    );
    expect(await openCards('late_visit')).toEqual([{ job_id: null, visit: second.visitId }]);

    // Said again with no way to send: each notice is given up on, and Ben is told who does not know.
    expect(await late(120)).toEqual({ told: 2, toMove: 0 });
    await runQueue(atNine, null);
    expect((await openCards('late_visit_untold')).map((card) => card.visit).sort()).toEqual(
      [first.visitId, second.visitId].sort(),
    );
  });

  // Intent (a reported defect: a queued send had fewer keys than its job has tries, so a provider
  // refusing sends for longer than its first few tries left the later ones nothing to send with).
  it('texts the tenant on the last try of the notice’s job while Twilio refuses every send before it', async () => {
    vi.setSystemTime(NOW);
    const home = await plannedVisit('15', '+447700900869', '+447700900870');
    await withBusiness(t.db, business, (scope) =>
      bookHomeVisit(scope, { visitId: home.visitId, day: '2026-10-13', slot: 'am', by: TEST }, NOW),
    );
    const atNine = new Date('2026-10-13T08:00:00Z');
    vi.setSystemTime(atNine);
    expect(
      await reportRunningLate(
        t.db,
        business,
        { visitId: home.visitId, byPartyId: handyman(), minutes: 120 },
        atNine,
      ),
    ).toEqual({ told: 1, toMove: 0 });
    const [job] = await t.admin<{ payload: QueueJobPayload<'home_visit.late_notice'> }>(
      `select payload from queue.jobs where type = 'home_visit.late_notice' and payload->>'visitId' = $1`,
      [home.visitId],
    );
    const tries = queueMaxAttempts('home_visit.late_notice');
    const told = await triedThroughSuspension(tries, (suspended) =>
      sendHomeVisitLateNotice(t.db, business, job!.payload, { gate: { providers: suspended }, now: atNine }),
    );
    expect(told.outcomes).toEqual([...Array<string>(tries - 1).fill('retry'), 'sent']);
    expect(told.sent).toEqual([
      expect.objectContaining({
        to: '+447700900870',
        body: 'Hi Sam, Test is running about 2 hours late today. Your new arrival time for the home check is between 11am and 3pm. Sorry for the wait.',
      }),
    ]);
  });
});

describe('a finding Handy gives up pricing', () => {
  it('opens its repair and gives Ben a card to price it, and none for a repair already priced', async () => {
    vi.setSystemTime(NOW);
    const home = await plannedVisit('11', '+447700900867', '+447700900868');
    await withBusiness(t.db, business, (scope) =>
      bookHomeVisit(scope, { visitId: home.visitId, day: '2026-10-12', slot: 'am', by: TEST }, NOW),
    );
    await clockAt(NOW);
    const onTheDay = new Date('2026-10-12T09:00:00Z');
    const findingId = await walkWithFinding(home.visitId, onTheDay);

    // No quote agent: every try fails before the repair is opened.
    await runQueue(onTheDay, providers);

    const [finding] = await t.admin<{ repair_job_id: string | null }>(
      'select repair_job_id from home_visit_checks where id = $1',
      [findingId],
    );
    expect(finding!.repair_job_id).not.toBeNull();
    // The first test's finding was priced before its queued try died, so it raised nothing.
    expect(await openCards('visit_finding_unpriced')).toEqual([
      { job_id: finding!.repair_job_id, visit: null },
    ]);
  });
});

// Piece 3 of the approved landlord plan: Get a price on a wish is "priced by the price card, then the
// approval page", as a finding is, and a request Handy gives up pricing reaches Ben.
describe('a wish the landlord asks a price for', () => {
  const WISH = 'Re-grout the bathroom floor';
  async function aWish(landlordPhone: string, tenantPhone: string, line: string) {
    return withBusiness(t.db, business, async (scope) => {
      const writing = { by: TEST, createdFrom: 'staff' as const };
      const landlord = await addLandlord(scope, {
        ...writing,
        name: 'Robin Example',
        phone: landlordPhone,
        kind: 'landlord',
      });
      const home = await addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: `${line} Test Road, Beeston, NG9 2AB`,
        tenants: [{ name: 'Sam Example', phone: tenantPhone }],
      });
      const tenant = await partyForTypedPhone(scope, { ...writing, name: 'Sam Example', phone: tenantPhone });
      const kept = await recordHomeIssue(scope, {
        tenantPartyId: tenant.partyId,
        propertyId: home.propertyId,
        kind: 'wish',
        title: WISH,
        jobId: null,
        by: TEST,
      });
      const { jobId } = await openIssueRepair(scope, {
        landlordId: landlord.landlordId,
        issueId: kept!.issueId,
        by: TEST,
      });
      return { issueId: kept!.issueId, jobId, landlordPartyId: landlord.partyId };
    });
  }

  it('is priced from the tenant’s words and goes to the landlord as any quote does', async () => {
    const { issueId, jobId, landlordPartyId } = await aWish('+447700900871', '+447700900872', '21');
    const client = new FakeModelClient({ specialist: () => ANSWER });
    const price = () =>
      priceHomeIssue(t.db, business, { issueId }, NOW, {
        quoteAgent: { client, vroom: null, now: () => NOW },
      });
    expect(await price()).toBe('drafted');
    expect(client.calls[0]!.user).toContain(WISH);
    const quoted = await t.admin<{ customer_party_id: string; approved_by: string | null }>(
      `select j.customer_party_id, v.approved_by
         from jobs j join quotes q on q.job_id = j.id join quote_versions v on v.quote_id = q.id
        where j.id = $1`,
      [jobId],
    );
    expect(quoted).toEqual([{ customer_party_id: landlordPartyId, approved_by: 'agent:picks' }]);
  });

  it('skips an issue that has no repair to price', async () => {
    const stray = '00000000-0000-4000-8000-00000000dead';
    const client = new FakeModelClient({ specialist: () => ANSWER });
    expect(
      await priceHomeIssue(t.db, business, { issueId: stray }, NOW, {
        quoteAgent: { client, vroom: null, now: () => NOW },
      }),
    ).toBe('skipped');
    expect(client.calls).toEqual([]);
  });

  it('gives Ben one card when Handy gives up, and none for a repair already priced', async () => {
    const unpriced = await aWish('+447700900873', '+447700900874', '23');
    const priced = await aWish('+447700900875', '+447700900876', '25');
    const client = new FakeModelClient({ specialist: () => ANSWER });
    await priceHomeIssue(t.db, business, { issueId: priced.issueId }, NOW, {
      quoteAgent: { client, vroom: null, now: () => NOW },
    });
    const before = (await openCards('visit_finding_unpriced')).length;
    for (const issue of [unpriced, priced, unpriced])
      await withBusiness(t.db, business, (scope) =>
        escalateUnpricedIssue(scope, { issueId: issue.issueId }, NOW),
      );
    const cards = await openCards('visit_finding_unpriced');
    expect(cards.length - before).toBe(1);
    expect(cards.map((card) => card.job_id)).toContain(unpriced.jobId);
    expect(cards.map((card) => card.job_id)).not.toContain(priced.jobId);
  });
});
