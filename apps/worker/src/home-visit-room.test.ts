/**
 * A narrated clip of a room on a home visit: Handy reads it and drafts the room, the handyman
 * confirms it in one tap, and the tenant's upkeep reaches the landlord. The intent is piece 5 of the
 * approved landlord offer plan (video visit): "the found-work video reading drafts each room's state,
 * note, condition and file items. The handyman confirms with one tap a room ... finds are priced by
 * the price card", and the captain's pick "the tenant's upkeep, 1 to 5, shown to the landlord". An
 * embedded Postgres, a fake model and a scripted video reading; everyone is invented.
 */
import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  FakeModelClient,
  type DescribeCall,
  type DescribeResult,
  type QuoteAgentOutput,
} from '@handy-os/agents';
import { eraseParty } from '@handy-os/compliance';
import { createFakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { enqueueJob, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { HOME_VISIT_WALK } from '@handy-os/domain';
import { addHome, addLandlord } from '@handy-os/identity';
import { createFakePaymentProvider, memoryObjectStore } from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import {
  addHomeItem,
  attachRoomVideo,
  setHomePlace,
  confirmVisitPhoto,
  confirmRoomDraft,
  confirmVisitVideo,
  finishHomeVisit,
  handymanVisitView,
  prepareVisitVideo,
  recordRoomDraft,
  prepareVisitPhoto,
  saveVisitCheck,
  setContractorProfile,
  setUpkeepScoreEnabled,
  setVisitUpkeep,
  startHomeVisit,
  vetHandyman,
} from '@handy-os/orchestration';
import { TEST_CENTRE } from '@handy-os/orchestration/testing';
import { bookHomeVisit, HomeVisitRefused, planHomeVisits, setStandingDay } from '@handy-os/scheduling';
import { runHomeVisitClock } from './home-visit-clock';
import { readRoomClip } from './home-visit-room';
import { priceVisitFinding } from './home-visit-findings';
import { queueHandlers } from './handlers';
import { createWorker } from './queue';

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
  ['2026-10-14', 'am'],
  ['2026-10-14', 'pm'],
  ['2026-10-15', 'am'],
  ['2026-10-15', 'pm'],
  ['2026-10-16', 'am'],
  ['2026-10-16', 'pm'],
  ['2026-10-19', 'am'],
  ['2026-10-19', 'pm'],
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
    await setUpkeepScoreEnabled(scope, true, TEST);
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
    const writing = { by: TEST, createdFrom: 'staff' as const, at: BOOKED };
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
async function clip(
  mine: { visitId: string; partyId: string },
  checkId: string,
  stillId?: string,
): Promise<string> {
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
    attachRoomVideo(scope, { ...mine, checkId, videoId: prepared.documentId, stillId }, store),
  );
  return prepared.documentId;
}

/** A photo up through the two steps the app takes. */
async function photo(mine: { visitId: string; partyId: string }): Promise<string> {
  const bytes = Uint8Array.from(Buffer.from(`a photo ${clips++}`));
  const prepared = await prepareVisitPhoto(
    t.db,
    business,
    {
      ...mine,
      contentType: 'image/jpeg',
      byteLength: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    },
    store,
  );
  if (!('uploadUrl' in prepared)) throw new Error('a new photo is not stored yet');
  await store.receive(prepared.uploadUrl.slice('/object-uploads/'.length), bytes, 'image/jpeg');
  await confirmVisitPhoto(t.db, business, { ...mine, documentId: prepared.documentId }, store);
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
    places: [
      { kind: 'stopcock', where: 'Under the kitchen sink', note: '' },
      { kind: 'boiler', where: 'In the airing cupboard', note: 'Combi' },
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

  it('leaves a clip that was replaced while it was read, and a clip it cannot read, for the handyman, and refuses a photo or an alarm as a clip', async () => {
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
      places: [],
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

    // The same visit: a clip on an alarm is refused, and so is a photo named as a clip. The photo is stored
    // and under this visit's prefix, so only the kind check can refuse it.
    const alarm = (await view(mine)).checks.find((check) => check.kind === 'smoke_alarm')!;
    await expect(clip(mine, alarm.checkId)).rejects.toBeInstanceOf(HomeVisitRefused);
    const photoId = await photo(mine);
    await expect(
      withBusiness(t.db, business, (scope) =>
        attachRoomVideo(scope, { ...mine, checkId: room.checkId, videoId: photoId }, store),
      ),
    ).rejects.toMatchObject({ refusal: 'video_missing' });
  });
});

describe('confirming a drafted room', () => {
  it('files only what the home’s file does not already hold, whatever the letter case', async () => {
    const mine = await startedVisit(true);
    const room = await kitchen(mine);
    await withBusiness(t.db, business, (scope) =>
      addHomeItem(
        scope,
        {
          item: 'OVEN',
          make: 'bosch',
          model: 'hbs534',
          year: null,
          photoDocumentId: null,
          landlordId: mine.landlordId,
          propertyId: mine.propertyId,
          by: TEST,
        },
        DAY,
      ),
    );
    const videoId = await clip(mine, room.checkId);
    await readRoomClip(
      t.db,
      business,
      { checkId: room.checkId, videoId },
      { describe: async () => reading(4) },
    );
    await withBusiness(t.db, business, (scope) =>
      confirmRoomDraft(scope, { ...mine, checkId: room.checkId }, DAY),
    );
    expect(await inventory(mine.propertyId)).toEqual([{ item: 'Hob' }, { item: 'OVEN' }]);
  });

  it('keeps a room he already recorded as fixed, with its minutes, and files only the items', async () => {
    const mine = await startedVisit(true);
    const room = await kitchen(mine);
    const videoId = await clip(mine, room.checkId);
    const before = await photo(mine);
    const afterFix = await photo(mine);
    await withBusiness(t.db, business, (scope) =>
      saveVisitCheck(
        scope,
        {
          ...mine,
          checkId: room.checkId,
          state: 'fixed',
          note: 'Replaced the door seal',
          fixMinutes: 20,
          photoId: null,
          beforeId: before,
          afterId: afterFix,
        },
        store,
      ),
    );
    // Handy's reading arrives after the fix was recorded.
    await readRoomClip(
      t.db,
      business,
      { checkId: room.checkId, videoId },
      { describe: async () => reading(4) },
    );
    await withBusiness(t.db, business, (scope) =>
      confirmRoomDraft(scope, { ...mine, checkId: room.checkId }, DAY),
    );
    const after = await kitchen(mine);
    expect([after.state, after.note, after.fixMinutes]).toEqual(['fixed', 'Replaced the door seal', 20]);
    expect(await inventory(mine.propertyId)).toEqual([{ item: 'Hob' }, { item: 'Oven' }]);
  });
});

describe('the first visit’s walk for the file', () => {
  const places = (propertyId: string) =>
    t.admin<{ kind: string; location: string }>(
      'select kind, location from home_places where property_id = $1 order by kind',
      [propertyId],
    );

  it('is a line of the first visit only, and its clip fills the places the file lacks', async () => {
    const mine = await startedVisit(true);
    const walk = (await view(mine)).checks.find((check) => check.name === HOME_VISIT_WALK)!;
    expect(walk.kind).toBe('room');
    const videoId = await clip(mine, walk.checkId);
    await readRoomClip(
      t.db,
      business,
      { checkId: walk.checkId, videoId },
      { describe: async () => reading(5) },
    );
    // Where the landlord already wrote a thing stands; Handy fills the rest only once he confirms.
    await withBusiness(t.db, business, (scope) =>
      setHomePlace(
        scope,
        {
          kind: 'stopcock',
          where: 'Under the stairs',
          note: '',
          landlordId: mine.landlordId,
          propertyId: mine.propertyId,
          by: TEST,
        },
        DAY,
      ),
    );
    expect(await places(mine.propertyId)).toEqual([{ kind: 'stopcock', location: 'Under the stairs' }]);
    await withBusiness(t.db, business, (scope) =>
      confirmRoomDraft(scope, { ...mine, checkId: walk.checkId }, DAY),
    );
    expect(await places(mine.propertyId)).toEqual([
      { kind: 'boiler', location: 'In the airing cupboard' },
      { kind: 'stopcock', location: 'Under the stairs' },
    ]);
    // The walk shows no room's upkeep.
    expect((await view(mine)).upkeep.suggested).toBeNull();
  });

  it('files each item with the still of the clip it came from, as its photo', async () => {
    const mine = await startedVisit(true);
    const room = await kitchen(mine);
    const still = await photo(mine);
    const videoId = await clip(mine, room.checkId, still);
    await readRoomClip(
      t.db,
      business,
      { checkId: room.checkId, videoId },
      { describe: async () => reading(4) },
    );
    await withBusiness(t.db, business, (scope) =>
      confirmRoomDraft(scope, { ...mine, checkId: room.checkId }, DAY),
    );
    const filed = await t.admin<{ item: string; photo_id: string | null }>(
      'select item, photo_id from home_items where property_id = $1 order by item',
      [mine.propertyId],
    );
    expect(filed).toEqual([
      { item: 'Hob', photo_id: still },
      { item: 'Oven', photo_id: still },
    ]);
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
    expect((await view(mine)).upkeep).toEqual({ enabled: true, score: null, suggested: 4 });

    await withBusiness(t.db, business, (scope) => setVisitUpkeep(scope, { ...mine, score: 2 }, DAY));
    expect((await view(mine)).upkeep).toEqual({ enabled: true, score: 2, suggested: 4 });
    // The event record can never be erased, so the score stays in the visit's row and out of it.
    const scored = await t.admin<{ payload: unknown; idempotency_key: string }>(
      "select payload, idempotency_key from events where type = 'home_visit.upkeep_scored' and subject_id = $1",
      [mine.visitId],
    );
    expect(scored.map((event) => event.payload)).toEqual([{}]);
    await expect(
      withBusiness(t.db, business, (scope) => setVisitUpkeep(scope, { ...mine, score: 6 }, DAY)),
    ).rejects.toThrow();

    // Switched off, nothing is suggested, none can be set, and a reading keeps no score.
    await withBusiness(t.db, business, (scope) => setUpkeepScoreEnabled(scope, false, TEST));
    try {
      expect((await view(mine)).upkeep).toEqual({ enabled: false, score: null, suggested: null });
      await expect(
        withBusiness(t.db, business, (scope) => setVisitUpkeep(scope, { ...mine, score: 3 }, DAY)),
      ).rejects.toMatchObject({ refusal: 'upkeep_off' });
      const room = rooms[2]!;
      const videoId = await clip(mine, room.checkId);
      await readRoomClip(
        t.db,
        business,
        { checkId: room.checkId, videoId },
        { describe: async () => reading(4) },
      );
      expect(
        (await view(mine)).checks.find((check) => check.checkId === room.checkId)!.draft?.upkeep,
      ).toBeNull();
    } finally {
      await withBusiness(t.db, business, (scope) => setUpkeepScoreEnabled(scope, true, TEST));
    }

    const empty = await startedVisit(false);
    await expect(
      withBusiness(t.db, business, (scope) => setVisitUpkeep(scope, { ...empty, score: 3 }, DAY)),
    ).rejects.toMatchObject({ refusal: 'no_tenant' });
    expect((await view(empty)).upkeep).toEqual({ enabled: true, score: null, suggested: null });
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

/** A finished first visit whose kitchen clip was read as `kitchenReading` and confirmed, and every other room found good. */
async function aVisitWithAFinding(
  kitchenReading: Extract<DescribeResult, { ok: true }>,
  { confirmKitchen = true, stillOfKitchen = false } = {},
) {
  const mine = await startedVisit(true);
  const { checks } = await view(mine);
  for (const check of checks) {
    if (check.name === 'Kitchen') {
      const videoId = await clip(mine, check.checkId, stillOfKitchen ? await photo(mine) : undefined);
      await readRoomClip(
        t.db,
        business,
        { checkId: check.checkId, videoId },
        { describe: async () => kitchenReading },
      );
      if (confirmKitchen)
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
  if (confirmKitchen) await withBusiness(t.db, business, (scope) => finishHomeVisit(scope, mine, DAY));
  return { mine, findingId: (await kitchen(mine)).checkId };
}

describe('a find on a clip', () => {
  it('cannot be finished while a room’s reading is not confirmed, is then priced from what was said and shown, and leaves the next visit without a walk', async () => {
    const { mine, findingId } = await aVisitWithAFinding(reading(4), { confirmKitchen: false });
    expect((await view(mine)).missing).toEqual([
      { checkId: expect.any(String), name: 'Kitchen', needs: ['answer'] },
    ]);
    await expect(
      withBusiness(t.db, business, (scope) => finishHomeVisit(scope, mine, DAY)),
    ).rejects.toMatchObject({ refusal: 'not_finished' });
    await withBusiness(t.db, business, (scope) =>
      confirmRoomDraft(scope, { ...mine, checkId: findingId }, DAY),
    );
    const client = new FakeModelClient({ specialist: () => ANSWER });
    const price = () =>
      priceVisitFinding(t.db, business, { checkId: findingId }, DAY, {
        quoteAgent: { client, vroom: null, now: () => DAY },
      });
    // A find on a visit still under way is nobody's repair yet: nothing is opened, priced or sent.
    expect(await price()).toBe('skipped');
    expect(client.calls).toEqual([]);
    expect(await t.admin('select repair_job_id from home_visit_checks where id = $1', [findingId])).toEqual([
      { repair_job_id: null },
    ]);
    await withBusiness(t.db, business, (scope) => finishHomeVisit(scope, mine, DAY));
    expect(await price()).toBe('drafted');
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

    // The home's next visit starts from the rooms of this one, without the first visit's walk for the file.
    await withBusiness(t.db, business, (scope) => planHomeVisits(scope, TEST, BOOKED));
    const [next] = await t.admin<{ id: string }>(
      "select id from home_visits where landlord_id = $1 and status = 'planned'",
      [mine.landlordId],
    );
    const [day, slot] = HALF_DAYS[booked++]!;
    await withBusiness(t.db, business, (scope) =>
      bookHomeVisit(scope, { visitId: next!.id, day, slot, by: TEST }, BOOKED),
    );
    await runHomeVisitClock(t.db, business, { providers, now: () => BOOKED });
    const later = { visitId: next!.id, partyId: mine.partyId };
    await withBusiness(t.db, business, (scope) =>
      startHomeVisit(scope, later, new Date(`${day}T${slot === 'am' ? '09' : '13'}:00:00Z`)),
    );
    const names = (await view(later)).checks.map((check) => check.name);
    expect(names).toContain('Kitchen');
    expect(names).not.toContain(HOME_VISIT_WALK);

    // Once the tenant is erased the room's words are redacted: a find on it is priced no more.
    const calls = client.calls.length;
    const [tenant] = await t.admin<{ tenant_party_id: string }>(
      'select tenant_party_id from tenancies where property_id = $1',
      [mine.propertyId],
    );
    const erased = await eraseParty(
      t.db,
      business,
      {
        partyId: tenant!.tenant_party_id,
        verifiedBy: 'call_back',
        by: TEST,
        now: new Date('2026-10-20T09:00:00Z'),
      },
      { files: store },
    );
    expect(erased).toMatchObject({ outcome: 'erased' });
    expect(await price()).toBe('skipped');
    expect(client.calls).toHaveLength(calls);
  });

  it.each([
    ['gas', 'Said: the hob smells of gas. Shown: a kitchen.', 'The hob smells of gas'],
    [
      'asbestos',
      'Said: this ceiling looks like asbestos. Shown: a kitchen.',
      'The textured ceiling is cracked',
    ],
  ])('leaves a find of %s to Ben, and drafts no quote', async (_kind, said, note) => {
    const { findingId } = await aVisitWithAFinding({
      ...reading(3),
      description: said,
      room: { ...reading(3).room!, note, items: [], places: [] },
    });
    const client = new FakeModelClient({ specialist: () => ANSWER });
    // Through the worker: the card it raises is the rule's action, so the queue records it, and the same
    // job for a find that is nobody's repair (below) does nothing and records none.
    const worker = createWorker({
      db: t.db,
      handlers: queueHandlers({
        db: t.db,
        payments: createFakePaymentProvider(),
        quoteAgent: { client, vroom: null, now: () => DAY },
      }),
      clock: () => DAY,
    });
    const ran = async (checkId: string) => {
      const dedupeKey = `home_visit.finding:${checkId}`;
      await withBusiness(t.db, business, (scope) =>
        enqueueJob(scope, { type: 'home_visit.finding', payload: { checkId }, dedupeKey, runAt: DAY }, DAY),
      );
      for (let round = 0; round < 10; round++) if (!(await worker.runDue()).done) break;
      const [job] = await t.admin<{ status: string }>('select status from queue.jobs where dedupe_key = $1', [
        dedupeKey,
      ]);
      const recorded = await t.admin(
        `select 1 from events e join queue.jobs q on e.idempotency_key = 'rule.acted:' || q.id::text
          where q.dedupe_key = $1`,
        [dedupeKey],
      );
      return { status: job?.status, recorded: recorded.length };
    };
    expect(await ran(findingId)).toEqual({ status: 'done', recorded: 1 });
    // No finding, so nothing to do: the job finished, and it recorded no action.
    expect(await ran(randomUUID())).toEqual({ status: 'done', recorded: 0 });
    // Neither run asked the pricing model about a regulated find.
    expect(client.calls).toEqual([]);
    expect(
      await t.admin(
        `select 1 from exceptions e join home_visit_checks c on c.repair_job_id = e.job_id
          where c.id = $1 and e.reason = 'visit_finding_unpriced' and e.resolved_at is null`,
        [findingId],
      ),
    ).toHaveLength(1);
  });

  // Found work stops on a photo read as asbestos too (found-work.ts): the clip's words may say nothing of it.
  it('leaves a find to Ben when only a photo of it is read as asbestos, and asks no model for a price', async () => {
    const { findingId } = await aVisitWithAFinding(reading(4), { stillOfKitchen: true });
    const client = new FakeModelClient({ specialist: () => ANSWER });
    const describe = async (): Promise<DescribeResult> => ({
      ok: true,
      description: 'A textured ceiling that looks like asbestos.',
      confidence: 'high',
      model: 'vision-test',
      usage: null,
      durationMs: 1,
    });
    expect(
      await priceVisitFinding(t.db, business, { checkId: findingId }, DAY, {
        quoteAgent: { client, vroom: null, now: () => DAY },
        describe,
      }),
    ).toBe('raised');
    expect(client.calls).toEqual([]);
    expect(
      await t.admin(
        `select 1 from exceptions e join home_visit_checks c on c.repair_job_id = e.job_id
          where c.id = $1 and e.reason = 'visit_finding_unpriced' and e.resolved_at is null`,
        [findingId],
      ),
    ).toHaveLength(1);
  });
});
