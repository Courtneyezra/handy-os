/**
 * A landlord changes something small in the chat: the desk says the change back in one line, makes it
 * only when their next message says yes, and files a safety paper they send as a PDF or a photo.
 * The intent is part 2 of the approved landlord-chat plan (small changes after their yes) and its
 * list of refusals: another landlord's home, a visit not open, no yes yet, a home off the plan.
 * Wired as the production worker wires the desk, over the embedded database with scripted models and
 * fake providers; everyone here is invented, on Ofcom's drama numbers.
 */
import { FakeModelClient, routerReading } from '@handy-os/agents/testing';
import type { DescribeCall } from '@handy-os/agents';
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { REMINDER_OPT_OUT_LINE, systemActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { openCaseFileOf } from '@handy-os/desk';
import { loadJourneys, playJourney, type Beat, type JourneyDoor } from '@handy-os/evals';
import { addHome, addLandlord, homesOf } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import { setContractorProfile, vetHandyman } from '@handy-os/orchestration';
import { TEST_CENTRE } from '@handy-os/orchestration/testing';
import { planHomeVisits, setStandingDay } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PRODUCTION_DESK_FLAGS, workDeskQueue, type DeskWorkerDeps } from './desk-worker';
const by = systemActor('landlord-changes-test');
const writing = { by, createdFrom: 'staff' as const };

let t: TestDatabase;
let first: SeededBusiness;
let providers: FakeProviders;
beforeAll(async () => {
  t = await createTestDatabase();
  ({ first } = await seedTestBusinesses(t.db));
  providers = createFakeProviders();
});
afterAll(() => t.close());

let clock = new Date('2026-10-20T10:00:00Z').getTime();
const now = () => new Date(clock);
const QUIET_MS = 8_000;

const ASKED = routerReading({
  intent: 'landlord_account',
  asks: [{ intent: 'landlord_account', words: '' }],
  case_id: null,
  urgency: 'none',
  confidence: 0.95,
  entities: { job: null, location: null, when: null },
  danger: 'none',
  anger_at_us: false,
  questions: [],
});

const store = memoryObjectStore({ durability: 'stored' });
const PDF = Buffer.from('%PDF-1.4 an invented gas safety record');
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
const PRINTED =
  'Kind: gas safety record\nAddress: 14 Test Road\nIssued: 2026-10-01\nRuns out: 2027-09-30\nReference: not shown';
const read: DescribeCall[] = [];

/** A lead that runs the tools given, then answers; what each tool answered is kept. */
const lead = (tools: { name: string; input: Record<string, unknown> }[], answers: string[]) =>
  new FakeModelClient({
    router: (call) => (call.system.startsWith('You route one inbound message') ? ASKED : routerReading()),
    lead: ({ messages }) => {
      const last = messages?.at(-1);
      if (last?.role !== 'tool_results') return { tools };
      answers.push(JSON.stringify(last));
      return { final: { rationale: 'Answered.', outcome: 'replied', declined: false } };
    },
  });

const says = (text: string) => ({ name: 'send_message', input: { text, template: null } });
const call = (name: string, input: Record<string, unknown>) => ({ name, input });

const worker = (client: FakeModelClient): DeskWorkerDeps => ({
  providers,
  now,
  desk: {
    client,
    scoping: {
      async describe(asked) {
        read.push(asked);
        return {
          ok: true,
          description: PRINTED,
          confidence: 'high',
          model: 'fake',
          usage: null,
          durationMs: 1,
        };
      },
    },
  },
  media: {
    store,
    provider: {
      read: async (ref) =>
        ref.endsWith('.jpg')
          ? { bytes: JPEG, contentType: 'image/jpeg' }
          : { bytes: PDF, contentType: 'application/pdf' },
    },
  },
  ...PRODUCTION_DESK_FLAGS,
  publicBaseUrl: 'https://handy.invalid',
});

// The offer to refuse quote reminders under the first reply to each number (rulebook A14) is
// reminder-offer.test.ts's to prove; what the customer heard here leaves it out.
const sentTo = (phone: string) =>
  providers.messaging.sent
    .filter((message) => message.to.endsWith(phone) && message.body !== REMINDER_OPT_OUT_LINE)
    .map((message) => message.body);

async function writesIn(
  phone: string,
  body: string,
  tools: { name: string; input: Record<string, unknown> }[],
  media: { contentType: string; ref: string }[] = [],
) {
  const answers: string[] = [];
  const client = lead(tools, answers);
  clock += 60_000;
  const arrived = await receiveMessage(
    t.db,
    first,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${first.businessPhone}`,
      body,
      media,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  clock += QUIET_MS;
  await workDeskQueue(t.db, first, worker(client));
  const stored = await withBusiness(t.db, first, (scope) => openCaseFileOf(scope, arrived.partyId));
  const shown = client.calls
    .filter((c) => c.role === 'lead')
    .map((c) => c.user)
    .join('\n');
  return { file: stored!.file, shown, answered: answers.join('\n') };
}

/** A landlord with one let home, on the plan unless said, and a handyman who could visit it. */
async function aLandlord(phone: string, address: string, onPlan = true) {
  const landlord = await withBusiness(t.db, first, async (scope) => {
    const added = await addLandlord(scope, {
      ...writing,
      name: 'Robin Example',
      phone,
      kind: 'landlord',
    });
    await addHome(scope, {
      ...writing,
      landlordId: added.landlordId,
      address,
      tenants: [{ name: 'Sam Example', phone: phone.replace('9006', '9009') }],
    });
    return added;
  });
  const [home] = await withBusiness(t.db, first, (scope) => homesOf(scope, landlord.partyId));
  if (onPlan) {
    await joinedPlan(t.db, first, {
      landlordId: landlord.landlordId,
      propertyIds: [home!.propertyId],
      at: now(),
    });
    await withBusiness(t.db, first, (scope) => planHomeVisits(scope, by, now()));
  }
  return { ...landlord, propertyId: home!.propertyId };
}

const visitsOf = (propertyId: string) =>
  withBusiness(t.db, first, (scope) =>
    scope.tx.select().from(schema.homeVisits).where(eq(schema.homeVisits.propertyId, propertyId)),
  );
const wishesOf = (propertyId: string) =>
  withBusiness(t.db, first, (scope) =>
    scope.tx.select().from(schema.homeIssues).where(eq(schema.homeIssues.propertyId, propertyId)),
  );
const placesOf = (propertyId: string) =>
  withBusiness(t.db, first, (scope) =>
    scope.tx.select().from(schema.homePlaces).where(eq(schema.homePlaces.propertyId, propertyId)),
  );
const itemsOf = (propertyId: string) =>
  withBusiness(t.db, first, (scope) =>
    scope.tx.select().from(schema.homeItems).where(eq(schema.homeItems.propertyId, propertyId)),
  );
const papersOf = (propertyId: string) =>
  withBusiness(t.db, first, (scope) =>
    scope.tx.select().from(schema.homePapers).where(eq(schema.homePapers.propertyId, propertyId)),
  );

beforeAll(async () => {
  await withBusiness(t.db, first, async (scope) => {
    const partyId = first.parties.contractor;
    await setContractorProfile(
      scope,
      { partyId, skills: ['general_fixing'], base: TEST_CENTRE, radiusMiles: 20, by },
      now(),
    );
    await vetHandyman(scope, { partyId, approved: true, insuredUntil: '2028-12-31', by }, now());
    for (const dayOfWeek of [1, 2, 3, 4, 5])
      await setStandingDay(
        scope,
        { partyId, dayOfWeek, startTime: '08:00', endTime: '18:00', isActive: true, by },
        now(),
      );
  });
});

describe('a landlord changing something in the chat', () => {
  it('books the visit day only once their next message says yes', async () => {
    const phone = '+447700900631';
    const home = await aLandlord(phone, '14 Test Road, Beeston, NG9 2AB');
    const line = 'Shall we book the visit at 14 Test Road for Monday 2 November, in the morning?';

    const asked = await writesIn(phone, 'Monday the 2nd in the morning for the visit please', [
      call('ask_visit_day', { property_id: home.propertyId, day: '2026-11-02', half: 'am' }),
      says(line),
    ]);

    expect(sentTo(phone).join('\n')).toContain(line);
    expect(asked.file.landlordAsk?.line).toBe(line);
    expect((await visitsOf(home.propertyId)).map((v) => v.status)).toEqual(['planned']);

    const done = await writesIn(phone, 'Yes please', [says('Your visit is booked.')]);

    expect((await visitsOf(home.propertyId)).map((v) => [v.status, v.day, v.slot])).toEqual([
      ['booked', '2026-11-02', 'am'],
    ]);
    expect(done.shown).toContain(
      'The visit at 14 Test Road is booked for Monday 2 November, in the morning.',
    );
    expect(done.file.landlordAsk).toBeUndefined();
    expect(sentTo(phone).at(-1)).toContain('Your visit is booked.');
  });

  it('changes nothing on a yes with a but, nor on a yes after something else', async () => {
    const phone = '+447700900632';
    const home = await aLandlord(phone, '16 Test Road, Beeston, NG9 2AB');
    const asks = (what: string) => [
      call('ask_next_visit', { property_id: home.propertyId, what }),
      says(`Shall we add "${what}" to the next visit at 16 Test Road?`),
    ];

    await writesIn(phone, 'Can they check the damp in the bathroom?', asks('damp in the bathroom'));
    await writesIn(phone, 'Yes but make it the kitchen', [says('Which should it be?')]);
    await writesIn(phone, 'yes', [says('What can we help with?')]);
    await writesIn(phone, 'Can they look at the back gate?', asks('the back gate'));
    await writesIn(phone, 'Who is my tenant?', [says('Sam is.')]);
    await writesIn(phone, 'yes', [says('How can we help?')]);

    expect(await wishesOf(home.propertyId)).toEqual([]);

    await writesIn(phone, 'And the mould by the window?', asks('mould by the window'));
    await writesIn(phone, 'yes', [says('That is on the list.')]);

    expect((await wishesOf(home.propertyId)).map((w) => [w.title, w.status, w.tenantPartyId])).toEqual([
      ['mould by the window', 'next_visit', null],
    ]);
  });

  it('keeps where a thing is and what an item is, each after its yes', async () => {
    const phone = '+447700900633';
    const home = await aLandlord(phone, '18 Test Road, Beeston, NG9 2AB', false);

    await writesIn(phone, 'The stopcock is under the kitchen sink', [
      call('ask_home_place', {
        property_id: home.propertyId,
        thing: 'stopcock',
        where: 'under the kitchen sink',
      }),
      says('Shall we note for 18 Test Road where to find the stopcock: "under the kitchen sink"?'),
    ]);
    await writesIn(phone, 'yes', [says('Noted.')]);
    await writesIn(phone, 'The boiler is a Worcester 30i from 2019', [
      call('ask_home_item', {
        property_id: home.propertyId,
        item: 'Boiler',
        make: 'Worcester',
        model: '30i',
        year: 2019,
      }),
      says('Shall we add this to the list for 18 Test Road: Boiler, Worcester 30i, 2019?'),
    ]);
    await writesIn(phone, 'go ahead', [says('Added.')]);

    expect((await placesOf(home.propertyId)).map((p) => [p.kind, p.location])).toEqual([
      ['stopcock', 'under the kitchen sink'],
    ]);
    expect((await itemsOf(home.propertyId)).map((i) => [i.item, i.make, i.model, i.year])).toEqual([
      ['Boiler', 'Worcester', '30i', 2019],
    ]);
  });

  it.each([
    ['a PDF', 'application/pdf', 'record.pdf', '+447700900634', '20 Test Road'],
    ['a photo', 'image/jpeg', 'record.jpg', '+447700900635', '22 Test Road'],
  ])('files a safety paper sent as %s, after their yes', async (_, contentType, ref, phone, street) => {
    const home = await aLandlord(phone, `${street}, Beeston, NG9 2AB`);
    const line = `Shall we file the gas safety record for ${street}, running out on 30 September 2027?`;
    read.length = 0;

    const asked = await writesIn(
      phone,
      '',
      [
        call('read_paper', { back: 0 }),
        call('ask_file_paper', {
          back: 0,
          property_id: home.propertyId,
          kind: 'gas_safety',
          runs_out: '2027-09-30',
          issued: '2026-10-01',
          reference: '',
        }),
        says(line),
      ],
      [{ contentType, ref: `twilio/${randomUUID()}/${ref}` }],
    );

    expect(read.filter((r) => r.purpose === 'paper').map((r) => r.mimeType)).toEqual([contentType]);
    expect(asked.answered).toContain('Runs out: 2027-09-30');
    expect(sentTo(phone)).toEqual([expect.stringContaining(line)]);
    expect(await papersOf(home.propertyId)).toEqual([]);

    await writesIn(phone, 'yes', [says('Filed.')]);

    expect((await papersOf(home.propertyId)).map((p) => [p.kind, p.dueOn, p.issuedOn])).toEqual([
      ['gas_safety', '2027-09-30', '2026-10-01'],
    ]);
    const jobs = await withBusiness(t.db, first, (scope) =>
      scope.tx
        .select({ id: schema.jobs.id })
        .from(schema.jobs)
        .where(
          and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.propertyId, home.propertyId)),
        ),
    );
    expect(jobs).toEqual([]);
  });

  it('asks nothing for another landlord’s home, a paper for a home off the plan, or a visit not open', async () => {
    const phone = '+447700900636';
    const offPlan = await aLandlord(phone, '24 Test Road, Beeston, NG9 2AB', false);
    const other = await aLandlord('+447700900637', '26 Test Road, Beeston, NG9 2AB');

    const another = await writesIn(phone, 'The stopcock at 26 is in the hall', [
      call('ask_home_place', { property_id: other.propertyId, thing: 'stopcock', where: 'in the hall' }),
      says('That is not one of your homes.'),
    ]);
    const paper = await writesIn(
      phone,
      'Here is the new certificate',
      [
        call('ask_file_paper', {
          back: 0,
          property_id: offPlan.propertyId,
          kind: 'gas_safety',
          runs_out: '2027-09-30',
          issued: '',
          reference: '',
        }),
        says('Papers are filed for homes on the plan.'),
      ],
      [{ contentType: 'application/pdf', ref: `twilio/${randomUUID()}/record.pdf` }],
    );
    const visit = await writesIn(phone, 'Book my visit for the 2nd', [
      call('ask_visit_day', { property_id: offPlan.propertyId, day: '2026-11-02', half: 'am' }),
      says('There is no visit planned.'),
    ]);

    expect(another.answered).toContain('property_id is the id of one of their homes');
    expect(paper.answered).toContain('that home is not on their plan');
    expect(visit.answered).toContain('there is no visit planned for that home');
    expect(visit.file.landlordAsk).toBeUndefined();
  });

  it('sends no question whose reply leaves out the line it will act on', async () => {
    const phone = '+447700900638';
    const home = await aLandlord(phone, '28 Test Road, Beeston, NG9 2AB', false);

    const turn = await writesIn(phone, 'The fuse box is in the hall cupboard', [
      call('ask_home_place', { property_id: home.propertyId, thing: 'fuse_box', where: 'hall cupboard' }),
      says('Shall we save that?'),
    ]);

    expect(turn.answered).toContain('the reply must carry this line word for word');
    expect(sentTo(phone).join('\n')).not.toContain('Shall we save that?');
    expect(turn.file.landlordAsk).toBeUndefined();
  });
});

describe('the paper journey', () => {
  it('plays landlord-files-a-paper from the photo to the filed record', async () => {
    const journey = loadJourneys().journeys.find((item) => item.id === 'landlord-files-a-paper')!;
    const phone = '+447700900639';
    const line = 'Shall we file the gas safety record for 30 Test Road, running out on 30 September 2027?';
    let propertyId = '';

    const door: JourneyDoor = {
      async prepare() {
        ({ propertyId } = await aLandlord(phone, '30 Test Road, Beeston, NG9 2AB'));
      },
      async play(beat: Beat) {
        if (beat.do !== 'customer') throw new Error(`the paper door does not play ${beat.do}`);
        const before = sentTo(phone).length;
        const photo = beat.media?.length;
        await writesIn(
          phone,
          beat.text!,
          photo
            ? [
                call('read_paper', { back: 0 }),
                call('ask_file_paper', {
                  back: 0,
                  property_id: propertyId,
                  kind: 'gas_safety',
                  runs_out: '2027-09-30',
                  issued: '2026-10-01',
                  reference: '',
                }),
                says(line),
              ]
            : [says('That is filed.')],
          photo ? [{ contentType: 'image/jpeg', ref: `twilio/${randomUUID()}/record.jpg` }] : [],
        );
        return {
          received: sentTo(phone).slice(before),
          channel: 'whatsapp' as const,
          template: null,
          elapsedMs: 0,
          hasQuoteLink: false,
          quote: 'none' as const,
          booked: false,
          forBen: false,
          recordedOnJob: false,
          notices: [],
          quoteLines: [],
          quoteAmounts: [],
        };
      },
    };

    const report = await playJourney(door, journey);

    expect(report.pending).toBeNull();
    expect(report.failures).toEqual([]);
    expect((await papersOf(propertyId)).map((p) => [p.kind, p.dueOn])).toEqual([
      ['gas_safety', '2027-09-30'],
    ]);
  }, 120_000);
});
