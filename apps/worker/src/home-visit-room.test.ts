/**
 * A narrated clip of a room on a home visit: Handy reads it and drafts the room, the handyman
 * confirms it in one tap, and the tenant's upkeep reaches the landlord. The intent is piece 5 of the
 * approved landlord offer plan (video visit): "the found-work video reading drafts each room's state,
 * note, condition and file items. The handyman confirms with one tap a room ... finds are priced by
 * the price card", and the captain's pick "the tenant's upkeep, 1 to 5, shown to the landlord". An
 * embedded Postgres, a fake model and a scripted video reading; everyone is invented.
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  FakeModelClient,
  type DescribeCall,
  type DescribeResult,
  type QuoteAgentOutput,
} from '@handy-os/agents';
import { createFakeProviders } from '@handy-os/comms/testing';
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
import { joinedPlan } from '@handy-os/money/testing';
import {
  attachRoomVideo,
  confirmRoomDraft,
  confirmVisitVideo,
  finishHomeVisit,
  handymanVisitView,
  prepareVisitVideo,
  recordRoomDraft,
  saveVisitCheck,
  setContractorProfile,
  setVisitUpkeep,
  startHomeVisit,
  vetHandyman,
} from '@handy-os/orchestration';
import { TEST_CENTRE } from '@handy-os/orchestration/testing';
import { bookHomeVisit, HomeVisitRefused, planHomeVisits, setStandingDay } from '@handy-os/scheduling';
import { runHomeVisitClock } from './home-visit-clock';
import { readRoomClip } from './home-visit-room';
import { priceVisitFinding } from './home-visit-findings';

/** Tuesday 6 October 2026, 11:00 in the UK: two days before the visit, so its tenant's notice is in time. */
const BOOKED = new Date('2026-10-06T10:00:00Z');
/** Thursday 8 October 2026, 10:00 in the UK. */
const DAY = new Date('2026-10-08T09:00:00Z');
const TEST = systemActor('test');
const SAID = 'Said: the oven door seal is split and the hob works. Shown: a clean kitchen with a Bosch oven.';

const ANSWER: QuoteAgentOutput = {
  lines: [
    {
      line_key: null,
      description: 'Replace the oven door seal',
      hours: 1,
      materials: [],
      confidence: 0.85,
      category: 'general_fixing',
      not_included: [],
      assumptions: [],
    },
  ],
  open_questions: [],
  no_catalogue_match: [],
  explanation: 'We will replace the seal.',
};

let t: TestDatabase;
let business: SeededBusiness;
const store = memoryObjectStore();
const handyman = () => business.parties.contractor;
const providers = createFakeProviders();
let serial = 900;
/** Each visit takes a half day of his diary, so each is booked on a half day of its own. */
const HALF_DAYS = [
  ['2026-10-08', 'am'],
  ['2026-10-08', 'pm'],
  ['2026-10-09', 'am'],
  ['2026-10-09', 'pm'],
  ['2026-10-12', 'am'],
  ['2026-10-12', 'pm'],
  ['2026-10-13', 'am'],
  ['2026-10-13', 'pm'],
] as const;
let booked = 0;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(BOOKED);
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await withBusiness(t.db, business, async (scope) => {
    await setContractorProfile(
      scope,
      { partyId: handyman(), skills: ['general_fixing'], base: TEST_CENTRE, radiusMiles: 20, by: TEST },
      DAY,
    );
    await vetHandyman(
      scope,
      { partyId: handyman(), approved: true, insuredUntil: '2028-12-31', by: TEST },
      DAY,
    );
    for (const dayOfWeek of [1, 2, 3, 4, 5])
      await setStandingDay(
        scope,
        { partyId: handyman(), dayOfWeek, startTime: '08:00', endTime: '18:00', isActive: true, by: TEST },
        BOOKED,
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

/** A started visit at a new home, with a tenant or without. */
async function startedVisit(tenant: boolean) {
  const n = serial++;
  const { landlordId, propertyId } = await withBusiness(t.db, business, async (scope) => {
    const writing = { by: TEST, createdFrom: 'staff' as const };
    const landlord = await addLandlord(scope, {
      ...writing,
      name: 'Robin Example',
      phone: `+4477009${n}1`,
      kind: 'landlord',
    });
    const home = await addHome(scope, {
      ...writing,
      landlordId: landlord.landlordId,
      address: `${n} Test Road, Beeston, NG9 2AB`,
      tenants: tenant ? [{ name: 'Sam Example', phone: `+4477009${n}2` }] : [],
    });
    return { landlordId: landlord.landlordId, propertyId: home.propertyId };
  });
  const [day, slot] = HALF_DAYS[booked++]!;
  await joinedPlan(t.db, business, { landlordId, propertyIds: [propertyId], at: BOOKED });
  await withBusiness(t.db, business, (scope) => planHomeVisits(scope, TEST, BOOKED));
  const [row] = await t.admin<{ id: string }>('select id from home_visits where landlord_id = $1', [
    landlordId,
  ]);
  const visitId = row!.id;
  await withBusiness(t.db, business, (scope) =>
    bookHomeVisit(scope, { visitId, day, slot, by: TEST }, BOOKED),
  );
  // Each tenant is sent their written notice a day or more ahead, as the visits' clock does it.
  await runHomeVisitClock(t.db, business, { providers, now: () => BOOKED });
  const mine = { visitId, partyId: handyman() };
  await withBusiness(t.db, business, (scope) =>
    startHomeVisit(scope, mine, new Date(`${day}T${slot === 'am' ? '09' : '13'}:00:00Z`)),
  );
  return { ...mine, landlordId, propertyId };
}

const view = (mine: { visitId: string; partyId: string }) =>
  withBusiness(t.db, business, (scope) => handymanVisitView(scope, mine, store, DAY));

let clips = 0;
/** A clip up through the two steps the app takes, then put on the room. */
async function clip(mine: { visitId: string; partyId: string }, checkId: string): Promise<string> {
  const bytes = Uint8Array.from(Buffer.from(`a clip ${clips++}`));
  const prepared = await prepareVisitVideo(
    t.db,
    business,
    {
      ...mine,
      contentType: 'video/mp4',
      byteLength: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    },
    store,
  );
  if (!('uploadUrl' in prepared)) throw new Error('a new clip is not stored yet');
  await store.receive(prepared.uploadUrl.slice('/object-uploads/'.length), bytes, 'video/mp4');
  await confirmVisitVideo(t.db, business, { ...mine, documentId: prepared.documentId }, store);
  await withBusiness(t.db, business, (scope) =>
    attachRoomVideo(scope, { ...mine, checkId, videoId: prepared.documentId }, store),
  );
  return prepared.documentId;
}

const reading = (upkeep: number | null): Extract<DescribeResult, { ok: true }> => ({
  ok: true,
  description: SAID,
  confidence: 'high',
  room: {
    state: 'needs_work',
    note: 'The oven door seal is split',
    upkeep,
    items: [
      { item: 'Oven', make: 'Bosch', model: 'HBS534', year: 2019 },
      { item: 'Hob', make: '', model: '', year: null },
    ],
  },
  model: 'vision-test',
  usage: null,
  durationMs: 1,
});

const kitchen = async (mine: { visitId: string; partyId: string }) =>
  (await view(mine)).checks.find((check) => check.name === 'Kitchen')!;

const inventory = (propertyId: string) =>
  t.admin<{ item: string }>('select item from home_items where property_id = $1 order by item', [propertyId]);

describe('a drafted room', () => {
  it('is only a draft until the handyman confirms it, and confirming files its items once', async () => {
    const mine = await startedVisit(true);
    const room = await kitchen(mine);
    const videoId = await clip(mine, room.checkId);
    const seen: DescribeCall[] = [];
    const describe = async (input: DescribeCall) => (seen.push(input), reading(4));

    expect(await readRoomClip(t.db, business, { checkId: room.checkId, videoId }, { describe })).toBe(
      'drafted',
    );
    expect(seen).toMatchObject([{ kind: 'video', purpose: 'room_visit' }]);
    expect(seen[0]!.customerContext).toContain('Kitchen');

    const drafted = await kitchen(mine);
    expect(drafted.draft).toMatchObject({
      state: 'needs_work',
      note: 'The oven door seal is split',
      upkeep: 4,
    });
    // Nothing is on the checklist or in the home's file yet.
    expect([drafted.state, drafted.note]).toEqual([null, '']);
    expect(await inventory(mine.propertyId)).toEqual([]);
    // A clip stands as the room's photo, so a room that needs work asks for none beside it.
    expect((await view(mine)).missing.find((line) => line.name === 'Kitchen')?.needs).toEqual(['answer']);

    await withBusiness(t.db, business, (scope) =>
      confirmRoomDraft(scope, { ...mine, checkId: room.checkId }, DAY),
    );
    const confirmed = await kitchen(mine);
    expect([confirmed.state, confirmed.note]).toEqual(['needs_work', 'The oven door seal is split']);
    expect(confirmed.draft).toBeNull();
    expect((await view(mine)).missing.find((line) => line.name === 'Kitchen')).toBeUndefined();
    expect(await inventory(mine.propertyId)).toEqual([{ item: 'Hob' }, { item: 'Oven' }]);

    // Tapping again changes nothing, and what the file already has is not filed twice.
    await withBusiness(t.db, business, (scope) =>
      confirmRoomDraft(scope, { ...mine, checkId: room.checkId }, DAY),
    );
    expect(await inventory(mine.propertyId)).toHaveLength(2);
  });

  it('leaves a clip that was replaced while it was read, and a clip it cannot read, for the handyman', async () => {
    const mine = await startedVisit(true);
    const room = await kitchen(mine);
    const first = await clip(mine, room.checkId);
    const second = await clip(mine, room.checkId);
    const draft = {
      videoId: first,
      state: 'good' as const,
      note: '',
      said: SAID,
      upkeep: 3,
      items: [],
    };
    // The reading of the first clip arrives after the second replaced it: it is dropped.
    expect(
      await withBusiness(t.db, business, (scope) =>
        recordRoomDraft(scope, { checkId: room.checkId, draft }, TEST),
      ),
    ).toBe(false);
    expect(await readRoomClip(t.db, business, { checkId: room.checkId, videoId: first }, {})).toBe('skipped');

    const failing = async (): Promise<DescribeResult> => ({ ok: false, reason: 'description_failed' });
    await expect(
      readRoomClip(t.db, business, { checkId: room.checkId, videoId: second }, { describe: failing }),
    ).rejects.toThrow('description_failed');
    expect((await kitchen(mine)).draft).toBeNull();
    await expect(
      withBusiness(t.db, business, (scope) =>
        confirmRoomDraft(scope, { ...mine, checkId: room.checkId }, DAY),
      ),
    ).rejects.toMatchObject({ refusal: 'no_draft' });
  });

  it('is refused a photo named as a clip, and a clip on an alarm', async () => {
    const mine = await startedVisit(true);
    const { checks } = await view(mine);
    const alarm = checks.find((check) => check.kind === 'smoke_alarm')!;
    const room = checks.find((check) => check.kind === 'room')!;
    await expect(clip(mine, alarm.checkId)).rejects.toBeInstanceOf(HomeVisitRefused);
    const [someone] = await t.admin<{ id: string }>('select id from documents limit 1');
    await expect(
      withBusiness(t.db, business, (scope) =>
        attachRoomVideo(scope, { ...mine, checkId: room.checkId, videoId: someone!.id }, store),
      ),
    ).rejects.toMatchObject({ refusal: 'video_missing' });
  });
});

describe('the tenant’s upkeep', () => {
  it('is suggested from the confirmed rooms, kept when the visit finishes and refused where nobody lives', async () => {
    const mine = await startedVisit(true);
    const rooms = (await view(mine)).checks.filter((check) => check.kind === 'room');
    for (const [index, room] of rooms.slice(0, 2).entries()) {
      const videoId = await clip(mine, room.checkId);
      await readRoomClip(
        t.db,
        business,
        { checkId: room.checkId, videoId },
        { describe: async () => reading(index === 0 ? 5 : 3) },
      );
      await withBusiness(t.db, business, (scope) =>
        confirmRoomDraft(scope, { ...mine, checkId: room.checkId }, DAY),
      );
    }
    expect((await view(mine)).upkeep).toEqual({ score: null, suggested: 4 });

    await withBusiness(t.db, business, (scope) => setVisitUpkeep(scope, { ...mine, score: 2 }, DAY));
    expect((await view(mine)).upkeep).toEqual({ score: 2, suggested: 4 });
    await expect(
      withBusiness(t.db, business, (scope) => setVisitUpkeep(scope, { ...mine, score: 6 }, DAY)),
    ).rejects.toThrow();

    const empty = await startedVisit(false);
    await expect(
      withBusiness(t.db, business, (scope) => setVisitUpkeep(scope, { ...empty, score: 3 }, DAY)),
    ).rejects.toMatchObject({ refusal: 'no_tenant' });
    expect((await view(empty)).upkeep).toEqual({ score: null, suggested: null });
  });

  it('takes the suggestion at finish when the handyman set none', async () => {
    const mine = await startedVisit(true);
    const { checks } = await view(mine);
    for (const check of checks) {
      const room = check.kind === 'room';
      const videoId = room ? await clip(mine, check.checkId) : null;
      if (videoId)
        await readRoomClip(
          t.db,
          business,
          { checkId: check.checkId, videoId },
          {
            describe: async () =>
              ({
                ...reading(3),
                room: { ...reading(3).room!, state: 'good', note: '', items: [] },
              }) as DescribeResult,
          },
        );
      if (videoId)
        await withBusiness(t.db, business, (scope) =>
          confirmRoomDraft(scope, { ...mine, checkId: check.checkId }, DAY),
        );
      else
        await withBusiness(t.db, business, (scope) =>
          saveVisitCheck(
            scope,
            {
              ...mine,
              checkId: check.checkId,
              state: 'good',
              note: '',
              fixMinutes: 0,
              photoId: null,
              beforeId: null,
              afterId: null,
            },
            store,
          ),
        );
    }
    await withBusiness(t.db, business, (scope) => finishHomeVisit(scope, mine, DAY));
    expect(await t.admin('select upkeep_score from home_visits where id = $1', [mine.visitId])).toEqual([
      { upkeep_score: 3 },
    ]);
  });
});

describe('a find on a clip', () => {
  it('is priced from what was said and shown on the clip', async () => {
    const mine = await startedVisit(true);
    const { checks } = await view(mine);
    for (const check of checks) {
      if (check.name === 'Kitchen') {
        const videoId = await clip(mine, check.checkId);
        await readRoomClip(
          t.db,
          business,
          { checkId: check.checkId, videoId },
          { describe: async () => reading(4) },
        );
        await withBusiness(t.db, business, (scope) =>
          confirmRoomDraft(scope, { ...mine, checkId: check.checkId }, DAY),
        );
      } else {
        const room = check.kind === 'room';
        const videoId = room ? await clip(mine, check.checkId) : null;
        if (videoId) {
          await readRoomClip(
            t.db,
            business,
            { checkId: check.checkId, videoId },
            {
              describe: async () =>
                ({
                  ...reading(3),
                  room: { ...reading(3).room!, state: 'good', note: '', items: [] },
                }) as DescribeResult,
            },
          );
          await withBusiness(t.db, business, (scope) =>
            confirmRoomDraft(scope, { ...mine, checkId: check.checkId }, DAY),
          );
        } else
          await withBusiness(t.db, business, (scope) =>
            saveVisitCheck(
              scope,
              {
                ...mine,
                checkId: check.checkId,
                state: 'good',
                note: '',
                fixMinutes: 0,
                photoId: null,
                beforeId: null,
                afterId: null,
              },
              store,
            ),
          );
      }
    }
    await withBusiness(t.db, business, (scope) => finishHomeVisit(scope, mine, DAY));
    const findingId = (await kitchen(mine)).checkId;
    const client = new FakeModelClient({ specialist: () => ANSWER });
    expect(
      await priceVisitFinding(t.db, business, { checkId: findingId }, DAY, {
        quoteAgent: { client, vroom: null, now: () => DAY },
      }),
    ).toBe('drafted');
    expect(client.calls[0]!.user).toContain('The oven door seal is split');
    expect(client.calls[0]!.user).toContain('a clean kitchen with a Bosch oven');
    const [quoted] = await t.admin<{ description: string; approved_by: string | null }>(
      `select l.description, v.approved_by from home_visit_checks c
         join quotes q on q.job_id = c.repair_job_id
         join quote_versions v on v.quote_id = q.id
         join quote_lines l on l.quote_version_id = v.id where c.id = $1`,
      [findingId],
    );
    expect(quoted).toEqual({ description: 'Replace the oven door seal', approved_by: 'agent:picks' });
  });
});
