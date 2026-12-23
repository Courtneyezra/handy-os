/**
 * A landlord writes in: on a number or address we know is theirs, the desk is shown their own homes,
 * opens no job for a question about them, and sends their page's link; nobody else is shown any of
 * it. The intent is part 1 of the approved landlord-chat plan (the desk knows the landlord). Wired as
 * the production worker wires the desk, over the embedded database with scripted models and fake
 * providers; everyone here is invented, on Ofcom's drama numbers.
 */
import { FakeModelClient, routerReading } from '@handy-os/agents/testing';
import { receiveEmail, receiveForm, receiveMessage } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  isRepairJob,
  openCaseFileOf,
  placeAtHome,
  repairIntakeStartedAt,
  repairRecordOf,
} from '@handy-os/desk';
import { loadJourneys, playJourney, type Beat, type JourneyDoor } from '@handy-os/evals';
import { addHome, addLandlord, homesOf, verifiedRepairHomes } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import { addPaper, preparePaper, setContractorProfile, vetHandyman } from '@handy-os/orchestration';
import { addTestJob, TEST_CENTRE } from '@handy-os/orchestration/testing';
import { bookHomeVisit, homeVisitDays, planHomeVisits, setStandingDay } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PRODUCTION_DESK_FLAGS, workDeskQueue, type DeskWorkerDeps } from './desk-worker';

// The shipped agreement is unapproved, so joining is shut and the desk offers no plan. The offer this
// file tests is the one made once the captain has approved the words.
vi.mock('@handy-os/contracts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown> & { LANDLORD_AGREEMENT: object }>();
  return { ...actual, LANDLORD_AGREEMENT: { ...actual.LANDLORD_AGREEMENT, approvedOn: '2026-12-09' } };
});

/** The offer a landlord off the plan is sent, typed so a change of words is seen here. */
const PLAN_COVERS_LINE = 'Our landlord plan covers home visits and reminders for your safety papers.';
const by = systemActor('landlord-intake-test');
const writing = { by, createdFrom: 'staff' as const };

let t: TestDatabase;
let first: SeededBusiness;
let second: SeededBusiness;
let providers: FakeProviders;
beforeAll(async () => {
  t = await createTestDatabase();
  ({ first, second } = await seedTestBusinesses(t.db));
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

/** A lead agent that runs the tools given, then answers. */
const lead = (tools: { name: string; input: Record<string, unknown> }[]) =>
  new FakeModelClient({
    router: (call) =>
      // The case router's call is the one that names a case; every other reading is of the message itself.
      call.system.startsWith('You route one inbound message') ? ASKED : routerReading(),
    lead: ({ messages }) =>
      messages?.at(-1)?.role === 'tool_results'
        ? { final: { rationale: 'Answered.', outcome: 'replied', declined: false } }
        : { tools },
  });

const says = (text: string) => ({ name: 'send_message', input: { text, template: null } });

const worker = (client: FakeModelClient): DeskWorkerDeps => ({
  providers,
  now,
  desk: { client },
  ...PRODUCTION_DESK_FLAGS,
  publicBaseUrl: 'https://handy.invalid',
});

const sentTo = (phone: string) =>
  providers.messaging.sent.filter((message) => message.to.endsWith(phone)).map((message) => message.body);

async function read(business: SeededBusiness, partyId: string, client: FakeModelClient) {
  const stored = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, partyId));
  const shown = client.calls
    .filter((call) => call.role === 'lead')
    .map((call) => call.user)
    .join('\n');
  return { stored: stored!, shown };
}

async function writesIn(
  phone: string,
  body: string,
  client = lead([says('Let me look.')]),
  business = first,
) {
  clock += 60_000;
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  clock += QUIET_MS;
  await workDeskQueue(t.db, business, worker(client));
  return { partyId: arrived.partyId, ...(await read(business, arrived.partyId, client)) };
}

const cardsFor = (business: SeededBusiness, partyId: string) =>
  withBusiness(t.db, business, (scope) =>
    scope.tx
      .select({ reason: schema.exceptions.reason })
      .from(schema.exceptions)
      .innerJoin(
        schema.conversations,
        and(
          eq(schema.conversations.businessId, schema.exceptions.businessId),
          eq(schema.conversations.id, schema.exceptions.conversationId),
        ),
      )
      .where(
        and(
          eq(schema.exceptions.businessId, scope.businessId),
          eq(schema.conversations.partyId, partyId),
          eq(schema.exceptions.kind, 'escalation'),
        ),
      ),
  );

/** A lead whose router reads a landlord's question as given. */
const reading = (over: Partial<typeof ASKED>) =>
  new FakeModelClient({
    router: (call) =>
      call.system.startsWith('You route one inbound message') ? { ...ASKED, ...over } : routerReading(),
    lead: ({ messages }) =>
      messages?.at(-1)?.role === 'tool_results'
        ? { final: { rationale: 'Answered.', outcome: 'replied', declined: false } }
        : { tools: [says('Let me look.')] },
  });

/** A landlord with one home and a tenant in it. */
async function aLandlord(business: SeededBusiness, phone: string, address: string, tenant: string) {
  return withBusiness(t.db, business, async (scope) => {
    const landlord = await addLandlord(scope, {
      ...writing,
      name: 'Robin Example',
      phone,
      kind: 'landlord',
    });
    await addHome(scope, {
      ...writing,
      landlordId: landlord.landlordId,
      address,
      tenants: [{ name: `${tenant} Example`, phone: phone.replace('9006', '9009') }],
    });
    return landlord;
  });
}

const jobsOfParty = (business: SeededBusiness, partyId: string) =>
  withBusiness(t.db, business, (scope) =>
    scope.tx
      .select({ id: schema.jobs.id })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.customerPartyId, partyId))),
  );

describe('a landlord at the desk', () => {
  it('is shown their own homes only, and a question about them opens no job', async () => {
    const mine = '+447700900601';
    await aLandlord(first, mine, '14 Test Road, Beeston, NG9 2AB', 'Sam');
    await aLandlord(first, '+447700900602', '16 Other Street, Beeston, NG9 2AB', 'Alex');
    // The same number is a different business's landlord too: that record stays with that business.
    await aLandlord(second, mine, '18 Elsewhere Lane, Beeston, NG9 2AB', 'Charlie');

    const turn = await writesIn(mine, 'Who is in at my house?');

    expect(turn.shown).toContain('their home: 14 Test Road, Beeston, NG9 2AB');
    expect(turn.shown).toContain('tenants: Sam');
    expect(turn.shown).toContain('their plan: they are not on it');
    expect(turn.shown).not.toContain('Other Street');
    expect(turn.shown).not.toContain('Elsewhere Lane');
    expect(turn.shown).not.toContain('Alex');
    expect(turn.stored.file.parties[0]!.role).toBe('landlord');
    expect(turn.stored.file.landlordAccount).toBe(true);
    expect(turn.stored.jobId).toBeNull();
    expect(await jobsOfParty(first, turn.partyId)).toEqual([]);
  });

  // The desk answers and holds a complaint itself, with its own card, as on any first message.
  it('puts one card in front of Ben, not two, for a first question that is also a complaint', async () => {
    const phone = '+447700900614';
    await aLandlord(first, phone, '62 Test Road, Beeston, NG9 2AB', 'Sam');

    const turn = await writesIn(
      phone,
      "I'm fed up with you lot. Who is in at my house?",
      reading({ anger_at_us: true }),
    );

    expect(turn.stored.file.landlordAccount).toBe(true);
    expect(await cardsFor(first, turn.partyId)).toHaveLength(1);
  });

  it('puts nothing in front of Ben for a first question about their gas record', async () => {
    const phone = '+447700900616';
    await aLandlord(first, phone, '66 Test Road, Beeston, NG9 2AB', 'Sam');

    const turn = await writesIn(
      phone,
      'When does my gas safety record run out?',
      lead([says('There is no gas safety record on file for your house.')]),
    );

    expect(await cardsFor(first, turn.partyId)).toEqual([]);
    expect(turn.stored.file.held).toEqual([]);
    expect(JSON.stringify(turn.stored.file)).not.toContain('read as a safety matter');
  });

  it('has the new work they ask for there opened as its own case', async () => {
    const phone = '+447700900617';
    await aLandlord(first, phone, '68 Test Road, Beeston, NG9 2AB', 'Sam');
    await writesIn(phone, 'Who is in at my house?');

    const turn = await writesIn(
      phone,
      'Can you also put a shelf up there?',
      lead([
        { name: 'flag_human', input: { reason: 'new_job', note: 'a shelf to put up' } },
        says('We will pick that up.'),
      ]),
    );

    expect(await jobsOfParty(first, turn.partyId)).toHaveLength(1);
  });

  it('who is not on the plan is offered it once, in the reply that says so', async () => {
    const phone = '+447700900611';
    await aLandlord(first, phone, '34 Test Road, Beeston, NG9 2AB', 'Sam');

    // A reply that only speaks of a plan has not offered it.
    await writesIn(phone, 'Am I on a plan?', lead([says('You are not on a plan.')]));
    const offered = await writesIn(
      phone,
      'When does a visit happen?',
      lead([says(`No visit is booked. ${PLAN_COVERS_LINE}`)]),
    );
    const after = await writesIn(phone, 'And my papers?', lead([says('None are on file.')]));

    expect(offered.shown).toContain(PLAN_COVERS_LINE);
    expect(sentTo(phone).join('\n')).toContain(PLAN_COVERS_LINE);
    expect(after.shown).toContain('do not offer the plan again');
  });

  it('who asks for work is shown none of their record on that job', async () => {
    const phone = '+447700900612';
    await aLandlord(first, phone, '36 Test Road, Beeston, NG9 2AB', 'Sam');
    const client = new FakeModelClient({
      router: () => routerReading(),
      lead: ({ messages }) =>
        messages?.at(-1)?.role === 'tool_results'
          ? { final: { rationale: 'Answered.', outcome: 'replied', declined: false } }
          : { tools: [says('What needs doing?')] },
    });

    const turn = await writesIn(phone, 'Can you fix a fence panel for me?', client);

    expect(turn.stored.jobId).not.toBeNull();
    expect(turn.shown).toContain('Can you fix a fence panel');
    expect(turn.shown).not.toContain('landlord record');
  });

  it('with more homes than are listed is told every open one, and another once they name it', async () => {
    const phone = '+447700900613';
    const landlord = await aLandlord(first, phone, '40 Test Road, Beeston, NG9 2AB', 'Sam');
    await withBusiness(t.db, first, async (scope) => {
      const home = { ...writing, landlordId: landlord.landlordId };
      // Let homes with no paper on file, so each has something open; then one with nothing.
      for (let n = 1; n <= 15; n++)
        await addHome(scope, {
          ...home,
          address: `${40 + n} Test Road, Beeston, NG9 2AB`,
          tenants: [{ name: 'Sam Example', phone: `+4477009007${String(n).padStart(2, '0')}` }],
        });
      await addHome(scope, { ...home, address: '2 Quiet Close, Beeston, NG9 3CD', tenants: [] });
    });

    const turn = await writesIn(phone, 'How are my homes?');
    const named = await writesIn(phone, 'And Quiet Close?');

    for (let n = 0; n <= 15; n++) expect(turn.shown).toContain(`their home: ${40 + n} Test Road`);
    expect(turn.shown).toContain('not detailed here: 2 Quiet Close');
    expect(named.shown).toContain('their home: 2 Quiet Close');
  });

  it('is sent a private link to the page asked for, on their own number, after the reply', async () => {
    const phone = '+447700900603';
    await aLandlord(first, phone, '20 Test Road, Beeston, NG9 2AB', 'Sam');

    await writesIn(
      phone,
      'Can I see my plan?',
      lead([
        { name: 'send_homes_link', input: { tab: 'plan', property_id: '' } },
        says('Your link follows in a separate message.'),
      ]),
    );

    const [reply, link, ...rest] = sentTo(phone);
    expect(rest).toEqual([]);
    expect(reply).toContain('Your link follows');
    expect(link).toMatch(/https:\/\/\S+\/landlord\/\S+\?to=%2Fmy-homes%2Fplan/);
  });

  it('is not shown their record on a web form, which proves no number', async () => {
    const phone = '+447700900604';
    await aLandlord(first, phone, '22 Test Road, Beeston, NG9 2AB', 'Sam');
    clock += 60_000;
    const arrived = await receiveForm(
      t.db,
      first,
      {
        submissionId: randomUUID(),
        name: 'Robin Example',
        phone,
        message: 'Which of my homes has a visit coming up?',
      },
      { now },
    );
    if (arrived.outcome !== 'recorded') throw new Error(`the form was ${arrived.outcome}`);
    clock += QUIET_MS;
    const client = lead([says('Thanks, we have your message.')]);

    await workDeskQueue(t.db, first, worker(client));

    const { shown } = await read(first, arrived.partyId, client);
    expect(shown).toContain('channel: form');
    expect(shown).not.toContain('landlord record');
    expect(shown).not.toContain('22 Test Road');
  });

  it('is not shown their record by email from an address a web form typed against their number', async () => {
    const phone = '+447700900607';
    const email = 'someone@example.invalid';
    await aLandlord(first, phone, '26 Test Road, Beeston, NG9 2AB', 'Sam');
    clock += 60_000;
    await receiveForm(
      t.db,
      first,
      { submissionId: randomUUID(), name: 'Robin Example', phone, email, message: 'A shelf to put up' },
      { now },
    );
    clock += 60_000;
    const emailId = `em_${randomUUID()}`;
    providers.email.inbox.set(emailId, {
      id: emailId,
      from: `Robin Example <${email}>`,
      to: [first.businessEmail],
      subject: 'My homes',
      text: 'Which of my homes has a visit coming up?',
      html: null,
      headers: {},
      messageId: `<${emailId}@mail.example.invalid>`,
      attachments: [],
    });
    const arrived = await receiveEmail(t.db, first, { emailId }, { email: providers.email, now });
    if (arrived.outcome !== 'recorded') throw new Error(`the email was ${arrived.outcome}`);
    clock += QUIET_MS;
    const client = lead([says('Thanks, we have your message.')]);

    await workDeskQueue(t.db, first, worker(client));

    const { shown } = await read(first, arrived.partyId, client);
    expect(shown).toContain('channel: email');
    expect(shown).not.toContain('landlord record');
    expect(shown).not.toContain('their plan:');
  });

  it('is told the name of the handyman booked for their own visit', async () => {
    const phone = '+447700900610';
    const landlord = await aLandlord(first, phone, '32 Test Road, Beeston, NG9 2AB', 'Sam');
    const [home] = await withBusiness(t.db, first, (scope) => homesOf(scope, landlord.partyId));
    await joinedPlan(t.db, first, {
      landlordId: landlord.landlordId,
      propertyIds: [home!.propertyId],
      at: now(),
    });
    const handyman = await withBusiness(t.db, first, async (scope) => {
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
      await planHomeVisits(scope, by, now());
      const [visit] = await scope.tx
        .select()
        .from(schema.homeVisits)
        .where(
          and(
            eq(schema.homeVisits.businessId, scope.businessId),
            eq(schema.homeVisits.propertyId, home!.propertyId),
          ),
        );
      const [day] = await homeVisitDays(scope, visit!, now());
      await bookHomeVisit(scope, { visitId: visit!.id, day: day!.day, slot: day!.slot, by }, now());
      const [party] = await scope.tx
        .select({ name: schema.parties.displayName })
        .from(schema.parties)
        .where(
          and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, day!.contractorPartyId)),
        );
      return party!.name.split(' ')[0]!;
    });

    const turn = await writesIn(phone, 'Who is coming for my visit?', lead([says(`${handyman} is coming.`)]));

    expect(turn.shown).toContain(`${handyman} is coming`);
    expect(sentTo(phone).join('\n')).toContain(`${handyman} is coming.`);
  });

  it('who asks for gas work at their home is still told we do not do it', async () => {
    const phone = '+447700900609';
    await aLandlord(first, phone, '30 Test Road, Beeston, NG9 2AB', 'Sam');

    await writesIn(phone, 'Can you book a gas safety certificate for my house?');

    expect(sentTo(phone).join('\n')).toContain('Gas Safe registered engineer');
  });

  it('stays an ordinary customer while nothing has shown the number is theirs', async () => {
    const phone = '+447700900605';
    // As the public form leaves them: no home, nobody of ours added them, their number unconfirmed.
    await withBusiness(t.db, first, (scope) =>
      addLandlord(scope, { ...writing, name: 'Robin Example', phone, kind: 'landlord' }),
    );

    const turn = await writesIn(phone, 'When is my visit?');

    expect(turn.shown).not.toContain('landlord record');
    expect(turn.stored.file.parties[0]!.role).not.toBe('landlord');
    expect(turn.stored.file.landlordAccount).toBeUndefined();
  });

  it('who is only a tenant is shown no landlord record', async () => {
    await aLandlord(first, '+447700900606', '24 Test Road, Beeston, NG9 2AB', 'Sam');

    const turn = await writesIn('+447700900906', 'When is the visit?');

    expect(turn.shown).toContain('their home: 24 Test Road');
    expect(turn.shown).not.toContain('landlord record');
    expect(turn.shown).not.toContain('their plan:');
    expect(turn.stored.file.landlordAccount).toBeUndefined();
  });
});

/**
 * Part 3 of the approved landlord-chat plan: work asked for at a home they let is that home's repair,
 * and work at a home they live in stays an ordinary customer's enquiry.
 */
describe('work a landlord asks for', () => {
  const working = (reply = 'What needs doing?') =>
    new FakeModelClient({
      router: () => routerReading(),
      lead: ({ messages }) =>
        messages?.at(-1)?.role === 'tool_results'
          ? { final: { rationale: 'Answered.', outcome: 'replied', declined: false } }
          : { tools: [says(reply)] },
    });

  const jobRows = (partyId: string) =>
    withBusiness(t.db, first, (scope) =>
      scope.tx
        .select({
          propertyId: schema.jobs.propertyId,
          tenantPartyId: schema.jobs.tenantPartyId,
          postcode: schema.properties.postcode,
          address: schema.properties.address,
        })
        .from(schema.jobs)
        .leftJoin(
          schema.properties,
          and(
            eq(schema.properties.businessId, schema.jobs.businessId),
            eq(schema.properties.id, schema.jobs.propertyId),
          ),
        )
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.customerPartyId, partyId))),
    );

  it('at the one home they let is placed there, with no postcode asked for and no tenant put on it', async () => {
    const phone = '+447700900621';
    const landlord = await aLandlord(first, phone, '70 Test Road, Beeston, NG9 2AB', 'Sam');
    const [home] = await withBusiness(t.db, first, (scope) => homesOf(scope, landlord.partyId));

    const turn = await writesIn(phone, 'Can you fix a fence panel for me?', working());

    expect(await jobRows(turn.partyId)).toEqual([
      expect.objectContaining({ propertyId: home!.propertyId, tenantPartyId: null, postcode: 'NG9 2AB' }),
    ]);
    expect(turn.stored.file.letHome).toEqual({
      propertyId: home!.propertyId,
      address: expect.stringContaining('70 Test Road'),
    });
    // Intent: the captain's choice to record a repair only for a verified address. A home the desk
    // guessed from the one they let is a suggestion, so nothing is recorded yet.
    expect(await withBusiness(t.db, first, (scope) => repairRecordOf(scope, turn.stored.jobId!))).toBeNull();
    expect(turn.shown).toContain('let home: this job is at 70 Test Road');
    expect(turn.shown).toContain('unless they say it is somewhere else');
    // The tenant is told nothing of work they did not ask for.
    expect(sentTo(phone.replace('9006', '9009'))).toEqual([]);
  });

  it('is placed at the home they name once a later message names it', async () => {
    const phone = '+447700900622';
    const landlord = await aLandlord(first, phone, '72 Test Road, Beeston, NG9 2AB', 'Sam');
    await withBusiness(t.db, first, (scope) =>
      addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '5 Sample Close, Beeston, NG9 3CD',
        tenants: [{ name: 'Alex Example', phone: '+447700900922' }],
      }),
    );

    const unsaid = await writesIn(phone, 'Can you fix a fence panel for me?', working());
    expect(await jobRows(unsaid.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
    expect(unsaid.stored.file.letHome).toBeUndefined();

    const named = await writesIn(phone, 'It is the one at Sample Close', working());
    expect(await jobRows(named.partyId)).toEqual([expect.objectContaining({ postcode: 'NG9 3CD' })]);
    expect(named.stored.file.letHome?.address).toContain('5 Sample Close');
    // Named by the landlord from their own number, so the address is verified and the repair recorded.
    expect(
      await withBusiness(t.db, first, (scope) => repairRecordOf(scope, named.stored.jobId!)),
    ).not.toBeNull();
  });

  it('at a home they say they live in stays an ordinary enquiry', async () => {
    const phone = '+447700900623';
    await aLandlord(first, phone, '74 Test Road, Beeston, NG9 2AB', 'Sam');

    const turn = await writesIn(phone, 'Can you fix a fence panel at my house?', working());

    expect(await jobRows(turn.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
    expect(turn.stored.file.letHome).toBeUndefined();
    expect(turn.shown).not.toContain('let home:');
  });

  it('at a home on their record that nobody rents stays an ordinary enquiry', async () => {
    const phone = '+447700900624';
    await withBusiness(t.db, first, async (scope) => {
      const landlord = await addLandlord(scope, {
        ...writing,
        name: 'Robin Example',
        phone,
        kind: 'landlord',
      });
      await addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '91 Test Road, Beeston, NG9 2AB',
        tenants: [],
      });
    });

    const turn = await writesIn(phone, 'Can you fix a fence panel at 91 Test Road?', working());

    expect(await jobRows(turn.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
    expect(turn.stored.file.letHome).toBeUndefined();
  });

  // Intent: the captain's choice that a saved address stays a suggestion and a proven message naming
  // it records the repair (a repeat enquiry arrives with its earlier home already on the job).
  it('already carrying a suggested home is recorded as a repair once they name that home', async () => {
    const phone = '+447700900661';
    const landlord = await aLandlord(first, phone, '93 Test Road, Beeston, NG9 2AB', 'Sam');
    const [other] = await withBusiness(t.db, first, async (scope) => [
      await addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '9 Sample Close, Beeston, NG9 3CD',
        tenants: [{ name: 'Alex Example', phone: '+447700900941' }],
      }),
    ]);
    const unsaid = await writesIn(phone, 'Can you fix a fence panel for me?', working());
    await withBusiness(t.db, first, (scope) =>
      placeAtHome(scope, {
        jobId: unsaid.stored.jobId!,
        partyId: unsaid.partyId,
        propertyId: other!.propertyId,
        by,
        from: 'let_home',
        verified: false,
      }),
    );
    expect(
      await withBusiness(t.db, first, (scope) => repairRecordOf(scope, unsaid.stored.jobId!)),
    ).toBeNull();

    const named = await writesIn(phone, 'It is the one at Sample Close', working());
    expect(
      await withBusiness(t.db, first, (scope) => repairRecordOf(scope, named.stored.jobId!)),
    ).not.toBeNull();
  });

  // Intent: the captain's choice to finish address corrections on the existing record: naming a
  // different let home moves the job there and verifies it on the same record; a later correction
  // to their own house wins even where it still mentions the first home.
  it('named at one let home and then corrected to another is verified at the second, on the same record', async () => {
    const phone = '+447700900695';
    const landlord = await aLandlord(first, phone, '150 Test Road, Beeston, NG9 2AB', 'Sam');
    const [second] = await withBusiness(t.db, first, async (scope) => [
      await addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '12 Sample Close, Beeston, NG9 3CD',
        tenants: [{ name: 'Alex Example', phone: '+447700900945' }],
      }),
    ]);
    const [firstHome] = (await withBusiness(t.db, first, (scope) => homesOf(scope, landlord.partyId))).filter(
      (h) => h.propertyId !== second!.propertyId,
    );
    const placed = await writesIn(phone, 'Can you fix a fence panel at Test Road?', working());
    const record = await withBusiness(t.db, first, (scope) => repairRecordOf(scope, placed.stored.jobId!));
    expect(record).not.toBeNull();

    const moved = await writesIn(phone, 'Sorry, I meant the one at Sample Close', working());

    expect(moved.stored.jobId).toBe(placed.stored.jobId);
    expect(await jobRows(moved.partyId)).toEqual([expect.objectContaining({ postcode: 'NG9 3CD' })]);
    expect(moved.stored.file.letHome?.propertyId).toBe(second!.propertyId);
    // The first home's postcode is gone from the case, or saving it would project it back on the enquiry.
    expect(
      moved.stored.file.facts
        .filter((fact) => fact.source.kind === 'customer_record' && fact.source.field === 'landlord.home')
        .map((fact) => fact.value),
    ).toEqual(['NG9 3CD']);
    await withBusiness(t.db, first, async (scope) => {
      expect((await repairRecordOf(scope, moved.stored.jobId!))?.id).toBe(record!.id);
      expect(await verifiedRepairHomes(scope, record!.id)).toEqual([
        firstHome!.propertyId,
        second!.propertyId,
      ]);
      expect(await isRepairJob(scope, moved.stored.jobId!)).toBe(true);
    });
  });

  it('named at a let home and then said to be their own house is an ordinary enquiry, though the words mention the first home', async () => {
    const phone = '+447700900696';
    const landlord = await aLandlord(first, phone, '151 Test Road, Beeston, NG9 2AB', 'Sam');
    await withBusiness(t.db, first, (scope) =>
      addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '14 Sample Close, Beeston, NG9 3CD',
        tenants: [{ name: 'Alex Example', phone: '+447700900946' }],
      }),
    );
    const placed = await writesIn(phone, 'Can you fix a fence panel at Test Road?', working());
    expect((await jobRows(placed.partyId))[0]!.propertyId).not.toBeNull();

    const corrected = await writesIn(phone, 'No, it is at my own house, not the Test Road one', working());
    // A later message that names no place changes nothing.
    const after = await writesIn(phone, 'Thanks, the panel is about two metres wide', working());

    expect(corrected.stored.jobId).toBe(placed.stored.jobId);
    expect(await jobRows(after.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
    expect(await withBusiness(t.db, first, (scope) => isRepairJob(scope, after.stored.jobId!))).toBe(false);
  });

  // Intent: the captain's choice to finish address corrections on the existing record: a job put back
  // on a home and taken off it again leaves it twice, each recorded as its own change.
  it('named, corrected to their own house, named again and corrected again leaves the home twice', async () => {
    const phone = '+447700900697';
    const landlord = await aLandlord(first, phone, '152 Test Road, Beeston, NG9 2AB', 'Sam');
    await withBusiness(t.db, first, (scope) =>
      addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '18 Sample Close, Beeston, NG9 3CD',
        tenants: [{ name: 'Alex Example', phone: '+447700900947' }],
      }),
    );
    const placed = await writesIn(phone, 'Can you fix a fence panel at Test Road?', working());
    await writesIn(phone, 'No, it is at my own house, not the Test Road one', working());
    const again = await writesIn(phone, 'Sorry, I meant the Test Road one after all', working());
    expect((await jobRows(again.partyId))[0]!.propertyId).not.toBeNull();

    const last = await writesIn(phone, 'No, it is at my own house, not the Test Road one', working());

    expect(last.stored.jobId).toBe(placed.stored.jobId);
    expect(await jobRows(last.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
  });

  // Intent: the same correction on a repeat enquiry, where the earlier home arrives as a suggestion:
  // naming it only to set it aside confirms nothing.
  it('already carrying a suggested home is not recorded when they name it only to say it is not the place', async () => {
    const phone = '+447700900698';
    const landlord = await aLandlord(first, phone, '153 Test Road, Beeston, NG9 2AB', 'Sam');
    await withBusiness(t.db, first, (scope) =>
      addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '19 Sample Close, Beeston, NG9 3CD',
        tenants: [{ name: 'Alex Example', phone: '+447700900948' }],
      }),
    );
    const [suggested] = (await withBusiness(t.db, first, (scope) => homesOf(scope, landlord.partyId))).filter(
      (h) => h.postcode === 'NG9 2AB',
    );
    const unsaid = await writesIn(phone, 'Can you fix a fence panel for me?', working());
    await withBusiness(t.db, first, (scope) =>
      placeAtHome(scope, {
        jobId: unsaid.stored.jobId!,
        partyId: unsaid.partyId,
        propertyId: suggested!.propertyId,
        by,
        from: 'let_home',
        verified: false,
      }),
    );

    const said = await writesIn(phone, 'It is at my own house, not the Test Road one', working());

    expect(said.stored.jobId).toBe(unsaid.stored.jobId);
    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
    expect(await withBusiness(t.db, first, (scope) => repairRecordOf(scope, said.stored.jobId!))).toBeNull();
  });

  // Intent: signed L6 and the captain's verified-intake choice: another let home named only to be ruled
  // out ("my own house, not the Sample Close one") neither confirms the suggestion nor moves the job.
  it('already carrying a suggested home does not move to another let home named only to set it aside', async () => {
    const phone = '+447700900699';
    const landlord = await aLandlord(first, phone, '154 Test Road, Beeston, NG9 2AB', 'Sam');
    await withBusiness(t.db, first, (scope) =>
      addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '20 Sample Close, Beeston, NG9 3CD',
        tenants: [{ name: 'Alex Example', phone: '+447700900949' }],
      }),
    );
    const [suggested] = (await withBusiness(t.db, first, (scope) => homesOf(scope, landlord.partyId))).filter(
      (h) => h.postcode === 'NG9 2AB',
    );
    const unsaid = await writesIn(phone, 'Can you fix a fence panel for me?', working());
    await withBusiness(t.db, first, (scope) =>
      placeAtHome(scope, {
        jobId: unsaid.stored.jobId!,
        partyId: unsaid.partyId,
        propertyId: suggested!.propertyId,
        by,
        from: 'let_home',
        verified: false,
      }),
    );

    const said = await writesIn(phone, 'It is at my own house, not the Sample Close one', working());

    expect(said.stored.jobId).toBe(unsaid.stored.jobId);
    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
    expect(await withBusiness(t.db, first, (scope) => repairRecordOf(scope, said.stored.jobId!))).toBeNull();
  });

  // Intent: signed L6 and the verified-intake choice: a negation about something else is not a
  // rejection of the address, so an affirmative address in the same words still confirms that home.
  it('already carrying a suggested home moves to the let home they name even with an unrelated negation', async () => {
    const phone = '+447700900648';
    const landlord = await aLandlord(first, phone, '155 Test Road, Beeston, NG9 2AB', 'Sam');
    const other = await withBusiness(t.db, first, (scope) =>
      addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '21 Sample Close, Beeston, NG9 3CD',
        tenants: [{ name: 'Alex Example', phone: '+447700900956' }],
      }),
    );
    const [suggested] = (await withBusiness(t.db, first, (scope) => homesOf(scope, landlord.partyId))).filter(
      (h) => h.postcode === 'NG9 2AB',
    );
    const unsaid = await writesIn(phone, 'Can you fix a fence panel for me?', working());
    await withBusiness(t.db, first, (scope) =>
      placeAtHome(scope, {
        jobId: unsaid.stored.jobId!,
        partyId: unsaid.partyId,
        propertyId: suggested!.propertyId,
        by,
        from: 'let_home',
        verified: false,
      }),
    );

    const said = await writesIn(phone, 'The tap is not working at Sample Close', working());

    expect(said.stored.jobId).toBe(unsaid.stored.jobId);
    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: other.propertyId })]);
    expect(
      await withBusiness(t.db, first, (scope) => repairRecordOf(scope, said.stored.jobId!)),
    ).not.toBeNull();
  });

  // Intent: signed L6 and the captain's choice that a home named only to be ruled out is no placement:
  // the same decision at first placement and at a correction of a placed job.
  it('is not placed at a let home named only to rule it out', async () => {
    const phone = '+447700900636';
    await aLandlord(first, phone, '37 Sample Close, Beeston, NG9 3CD', 'Sam');

    const said = await writesIn(phone, 'The tap is leaking, it is not at Sample Close', working());

    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
  });

  it('already placed at a let home does not move to another one named only to rule it out', async () => {
    const phone = '+447700900627';
    const landlord = await aLandlord(first, phone, '183 Test Road, Beeston, NG9 2AB', 'Sam');
    await withBusiness(t.db, first, (scope) =>
      addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '41 Sample Close, Beeston, NG9 3CD',
        tenants: [{ name: 'Alex Example', phone: '+447700900973' }],
      }),
    );
    const placed = await writesIn(phone, 'The tap at 183 Test Road is leaking', working());
    const [at] = await jobRows(placed.partyId);

    const said = await writesIn(phone, 'It is not at Sample Close', working());

    expect(said.stored.jobId).toBe(placed.stored.jobId);
    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: at!.propertyId })]);
  });

  // Intent: the captain's choice of one ruled-out-address decision at every placement: homes the words
  // rule out are set aside before the words choose among the rest.
  it('is placed at the let home they name when the same words rule out another with a street that also fits', async () => {
    const phone = '+447700900642';
    const landlord = await aLandlord(first, phone, '190 Test Road, Beeston, NG9 2AB', 'Sam');
    await withBusiness(t.db, first, (scope) =>
      addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '44 Sample Close, Beeston, NG9 3CD',
        tenants: [{ name: 'Alex Example', phone: '+447700900974' }],
      }),
    );
    const [named] = (await withBusiness(t.db, first, (scope) => homesOf(scope, landlord.partyId))).filter(
      (h) => h.postcode === 'NG9 2AB',
    );

    const said = await writesIn(phone, 'The fence is down. It is at Test Road, not Sample Close', working());

    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: named!.propertyId })]);
    expect(
      await withBusiness(t.db, first, (scope) => repairRecordOf(scope, said.stored.jobId!)),
    ).not.toBeNull();
  });

  // Intent: the captain's choice that the latest place they gave stands over what they named before.
  it('is placed at the let home the latest message names when an earlier one named another street', async () => {
    const phone = '+447700900644';
    const landlord = await aLandlord(first, phone, '200 Test Road, Beeston, NG9 2AB', 'Sam');
    await withBusiness(t.db, first, (scope) =>
      addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '48 Sample Close, Beeston, NG9 3CD',
        tenants: [{ name: 'Alex Example', phone: '+447700900975' }],
      }),
    );
    const [named] = (await withBusiness(t.db, first, (scope) => homesOf(scope, landlord.partyId))).filter(
      (h) => h.postcode === 'NG9 2AB',
    );
    const unsure = await writesIn(phone, 'The fence is down at Sample Close or Test Road', working());
    expect((await jobRows(unsure.partyId))[0]!.propertyId).toBeNull();

    const said = await writesIn(phone, 'It is the Test Road one', working());

    expect(said.stored.jobId).toBe(unsure.stored.jobId);
    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: named!.propertyId })]);
  });

  // Intent: the captain's choice to distinguish an address given that is none of theirs from no address
  // given: the guessed home comes off and nothing is invented in its place.
  it('guessed onto their only let home comes off it when they correct to a street that is none of theirs', async () => {
    const phone = '+447700900646';
    await aLandlord(first, phone, '214 Test Road, Beeston, NG9 2AB', 'Sam');
    const placed = await writesIn(phone, 'Can you fix a fence panel for me?', working());
    expect((await jobRows(placed.partyId))[0]!.propertyId).not.toBeNull();

    const said = await writesIn(phone, 'Sorry, it is at 17 Other Lane', working());

    expect(said.stored.jobId).toBe(placed.stored.jobId);
    expect(await jobRows(said.partyId)).toEqual([
      expect.objectContaining({ propertyId: null, postcode: null }),
    ]);
    expect(said.stored.file.letHome).toBeUndefined();
  });

  it('is not guessed onto their only let home when the first place they give is a street that is none of theirs', async () => {
    const phone = '+447700900647';
    await aLandlord(first, phone, '218 Test Road, Beeston, NG9 2AB', 'Sam');

    const said = await writesIn(phone, 'The fence is down. Correction: Other Lane', working());

    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
  });

  // Intent: scope wording that holds a street word is the work, not an address, so a placed job stays.
  it('stays at their only let home when later words only say what part of it needs work', async () => {
    const phone = '+447700900690';
    await aLandlord(first, phone, '222 Test Road, Beeston, NG9 2AB', 'Sam');
    const placed = await writesIn(phone, 'Can you fix a fence panel for me?', working());
    const home = (await jobRows(placed.partyId))[0]!.propertyId;
    expect(home).not.toBeNull();

    const said = await writesIn(phone, 'The front drive needs repaving too', working());

    expect(said.stored.jobId).toBe(placed.stored.jobId);
    expect((await jobRows(said.partyId))[0]!.propertyId).toBe(home);
  });

  // Intent: a postcode alone does not confirm a home when the words give another door on its street.
  it('is not placed at the home whose postcode is given with another door number on its street', async () => {
    const phone = '+447700900691';
    await aLandlord(first, phone, '226 Test Road, Beeston, NG9 2AB', 'Sam');

    const said = await writesIn(phone, 'The fence is down at 17 Test Road, NG9 2AB', working());

    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
  });

  // Intent: a correction that names another road after its cue is an address said, whatever the road is called.
  it('comes off their only let home when they correct to a road called Main Road', async () => {
    const phone = '+447700900692';
    await aLandlord(first, phone, '230 Test Road, Beeston, NG9 2AB', 'Sam');
    const placed = await writesIn(phone, 'Can you fix a fence panel for me?', working());
    expect((await jobRows(placed.partyId))[0]!.propertyId).not.toBeNull();

    const said = await writesIn(phone, 'Correction: Main Road', working());

    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
  });

  // Intent: a postcode alone does not confirm a home when the words give a different street.
  it('is not placed at the home whose postcode is given with a different street', async () => {
    const phone = '+447700900693';
    await aLandlord(first, phone, '234 Test Road, Beeston, NG9 2AB', 'Sam');

    const said = await writesIn(phone, 'The fence is down at 17 Other Lane, NG9 2AB', working());

    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
  });

  // Intent: the whole street written is compared, so a postcode does not carry a home to another
  // street that shares its last two words. Catches: comparing only the street type and the word before it.
  it('is not placed at North Park Road when the words give South Park Road at its postcode', async () => {
    const phone = '+447700900694';
    await aLandlord(first, phone, '231 North Park Road, Beeston, NG9 2AB', 'Sam');

    const said = await writesIn(phone, 'The fence is down at 17 South Park Road, NG9 2AB', working());

    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
  });

  it('is placed at North Park Road when the words give that street and its own postcode', async () => {
    const phone = '+447700900681';
    const landlord = await aLandlord(first, phone, '232 North Park Road, Beeston, NG9 2AB', 'Sam');
    const [home] = await withBusiness(t.db, first, (scope) => homesOf(scope, landlord.partyId));

    const said = await writesIn(phone, 'The fence is down at 232 North Park Road, NG9 2AB', working());

    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: home!.propertyId })]);
  });

  // Intent: a saved street is not the end of a longer street written whole, even with no postcode said.
  // Catches: matching the saved "Park Road" as the suffix of the written "North Park Road".
  it('is not placed at Park Road when the words give North Park Road', async () => {
    const phone = '+447700900684';
    await aLandlord(first, phone, '236 Park Road, Beeston, NG9 2AB', 'Sam');

    const said = await writesIn(phone, 'The fence is down at 17 North Park Road', working());

    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
  });

  // Intent: a numbered street written with a leading "The" is a full address, not scope wording.
  // Catches: dropping the whole name for its determiner, so the saved "London Road" matches as its suffix.
  it('is not placed at London Road when the words give 17 The Old London Road', async () => {
    const phone = '+447700900685';
    await aLandlord(first, phone, '237 London Road, Beeston, NG9 2AB', 'Sam');

    const said = await writesIn(phone, 'The fence is down at 17 The Old London Road', working());

    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
  });

  // Intent: the written door number stays with the street when "the" sits between them, so another door is another home.
  // Catches: reading the word before the street name as the door, which is "the" and verifies 17 for 18.
  it.each([
    ['+447700900686', '17 Old London Road, Beeston, NG9 2AB', 'The fence is down at 18 The Old London Road'],
    [
      '+447700900687',
      '19 Old London Road, Beeston, NG9 2AB',
      'The fence is down at 18 The Old London Road, NG9 2AB',
    ],
  ])('is not placed at another door of Old London Road (%s)', async (phone, saved, words) => {
    await aLandlord(first, phone, saved, 'Sam');

    const said = await writesIn(phone, words, working());

    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
  });

  // Intent: the whole written street decides, so a saved street is not the start of a longer one.
  // Catches: matching the saved "Avenue" as the beginning of the written "Avenue Road" at the same door.
  it('is not placed at 17 The Avenue when the words give 17 Avenue Road', async () => {
    const phone = '+447700900688';
    await aLandlord(first, phone, '17 The Avenue, Beeston, NG9 2AB', 'Sam');

    const said = await writesIn(phone, 'The fence is down at 17 Avenue Road', working());

    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
  });

  // Intent: "and" inside a numbered street name keeps it whole, so its end is not another saved street.
  // Catches: dropping any name with "and" in it, which leaves the saved "Anchor Road" matching as a suffix.
  it('is not placed at 17 Anchor Road when the words give 17 Crown and Anchor Road', async () => {
    const phone = '+447700900689';
    await aLandlord(first, phone, '17 Anchor Road, Beeston, NG9 2AB', 'Sam');

    const said = await writesIn(phone, 'The fence is down at 17 Crown and Anchor Road', working());

    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
  });

  // Intent: a clause boundary keeps an unrelated place out of the street's name, so the named home is still recognised.
  // Catches: reading "work, and Sample Close" as one street, which rejects the saved Sample Close as a suffix.
  it('is placed at Sample Close when the words say where they are, then a clause naming it', async () => {
    const phone = '+447700900650';
    const landlord = await aLandlord(first, phone, '238 Sample Close, Beeston, NG9 2AB', 'Sam');
    const [home] = await withBusiness(t.db, first, (scope) => homesOf(scope, landlord.partyId));

    const said = await writesIn(phone, "I'm at work, and Sample Close needs a new fence", working());

    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: home!.propertyId })]);
  });

  // Intent: a line break after an abbreviation's dot still ends the clause, so a home named on the next line is recognised.
  // Catches: dropping the newline with the dot, which reads "Oak Road Sample Close" as one street.
  it('is placed at Sample Close when it is named on the line after an abbreviated street', async () => {
    const phone = '+447700900652';
    const landlord = await aLandlord(first, phone, '239 Sample Close, Beeston, NG9 2AB', 'Sam');
    const [home] = await withBusiness(t.db, first, (scope) => homesOf(scope, landlord.partyId));

    const said = await writesIn(phone, "I'm at 4 Oak Rd.\nSample Close needs a new fence", working());

    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: home!.propertyId })]);
  });

  // Intent: a Unicode line separator after an abbreviation's dot is a line break like a newline, so the next line's home is recognised.
  // Catches: treating U+2028 as horizontal space, which reads "Oak Road Sample Close" as one street.
  it('is placed at Sample Close when it is named after a Unicode line separator that follows an abbreviation', async () => {
    const phone = '+447700900654';
    const landlord = await aLandlord(first, phone, '240 Sample Close, Beeston, NG9 2AB', 'Sam');
    const [home] = await withBusiness(t.db, first, (scope) => homesOf(scope, landlord.partyId));

    const said = await writesIn(phone, "I'm at 4 Oak Rd.\u2028Sample Close needs a new fence", working());

    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: home!.propertyId })]);
  });

  // Intent: a pasted non-breaking space after an abbreviation's dot is horizontal spacing, not a clause end.
  // Catches: limiting the abbreviation's gap to a plain space or tab, which splits "St.\u00a0John's Road".
  it('is not placed at 19 Johns Road when the words give 19 St.\u00a0John\u2019s Road', async () => {
    const phone = '+447700900653';
    await aLandlord(first, phone, '19 Johns Road, Beeston, NG9 2AB', 'Sam');

    const said = await writesIn(phone, 'The fence is down at 19 St.\u00a0John\u2019s Road', working());

    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
  });

  // Intent: the dot of "St." belongs to the street, so the whole written street still contradicts a saved one.
  // Catches: reading the dot as a clause end, which leaves the saved "John's Road" matching as a suffix.
  it('is not placed at 17 Johns Road when the words give 17 St. Johns Road', async () => {
    const phone = '+447700900651';
    await aLandlord(first, phone, '17 Johns Road, Beeston, NG9 2AB', 'Sam');

    const said = await writesIn(phone, "The fence is down at 17 St. John's Road", working());

    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
  });

  // Intent: a clear numbered street of three name words contradicts a saved home's postcode.
  // Catches: reading at most two name words, which ignores the street and trusts the postcode.
  it('is not placed at the home whose postcode is given with a three-word street that is none of theirs', async () => {
    const phone = '+447700900683';
    await aLandlord(first, phone, '235 Test Road, Beeston, NG9 2AB', 'Sam');

    const said = await writesIn(phone, 'The fence is down at 4 New Mill Farm Road, NG9 2AB', working());

    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
  });

  // Intent: a numbered road whose name holds a scope word ("Old Main Road") is an address said.
  // Catches: judging only the word directly before the scope word.
  it('comes off their only let home when they say they meant a numbered Old Main Road', async () => {
    const phone = '+447700900682';
    await aLandlord(first, phone, '233 Test Road, Beeston, NG9 2AB', 'Sam');
    const placed = await writesIn(phone, 'Can you fix a fence panel for me?', working());
    expect((await jobRows(placed.partyId))[0]!.propertyId).not.toBeNull();

    const said = await writesIn(phone, 'Sorry, it is at 12 Old Main Road', working());

    expect(await jobRows(said.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
  });

  // Intent: a correction to another let home leaves no postcode of the home the job left on the case,
  // since the case's location is written back to the enquiry.
  it('moved to the other let home by name has that home as its location, not the postcode it was typed with', async () => {
    const phone = '+447700900645';
    const landlord = await aLandlord(first, phone, '210 Test Road, Beeston, NG9 2AB', 'Sam');
    await withBusiness(t.db, first, (scope) =>
      addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '52 Sample Close, Beeston, NG9 3CD',
        tenants: [{ name: 'Alex Example', phone: '+447700900976' }],
      }),
    );
    const placed = await writesIn(phone, 'The fence is down at 210 Test Road, NG9 2AB', working());
    expect(placed.stored.file.job.location).toContain('NG9 2AB');

    const said = await writesIn(phone, 'Sorry, I meant the Sample Close one', working());

    expect(said.stored.jobId).toBe(placed.stored.jobId);
    expect(said.stored.file.job.location).toContain('NG9 3CD');
    expect(said.stored.file.job.location).not.toContain('NG9 2AB');
  });

  it('guessed onto their only let home comes off it when they say only that it is not there', async () => {
    const phone = '+447700900643';
    await aLandlord(first, phone, '192 Test Road, Beeston, NG9 2AB', 'Sam');
    const placed = await writesIn(phone, 'Can you fix a fence panel for me?', working());
    expect((await jobRows(placed.partyId))[0]!.propertyId).not.toBeNull();

    const said = await writesIn(phone, 'It is not at Test Road', working());

    expect(said.stored.jobId).toBe(placed.stored.jobId);
    expect(await jobRows(said.partyId)).toEqual([
      expect.objectContaining({ propertyId: null, postcode: null }),
    ]);
    expect(said.stored.file.letHome).toBeUndefined();
  });

  // Intent: the captain's choice that a suggestion is confirmed only by a unique match among their
  // let homes: a street two of them share confirms neither.
  it('already carrying a suggested home is not recorded when what they say fits two of their homes', async () => {
    const phone = '+447700900671';
    const landlord = await aLandlord(first, phone, '95 Test Road, Beeston, NG9 2AB', 'Sam');
    const [other] = await withBusiness(t.db, first, async (scope) => [
      await addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '97 Test Road, Beeston, NG9 3CD',
        tenants: [{ name: 'Alex Example', phone: '+447700900972' }],
      }),
    ]);
    const unsaid = await writesIn(phone, 'Can you fix a fence panel for me?', working());
    await withBusiness(t.db, first, (scope) =>
      placeAtHome(scope, {
        jobId: unsaid.stored.jobId!,
        partyId: unsaid.partyId,
        propertyId: other!.propertyId,
        by,
        from: 'let_home',
        verified: false,
      }),
    );

    const named = await writesIn(phone, 'It is the one on Test Road', working());

    expect(await withBusiness(t.db, first, (scope) => repairRecordOf(scope, named.stored.jobId!))).toBeNull();
  });

  it('is no longer told of as at that home once its job has been moved elsewhere', async () => {
    const phone = '+447700900625';
    await aLandlord(first, phone, '78 Test Road, Beeston, NG9 2AB', 'Sam');
    const placed = await writesIn(phone, 'Can you fix a fence panel for me?', working());
    expect(placed.stored.file.letHome).toBeDefined();
    const other = await aLandlord(first, '+447700900631', '9 Other Street, Beeston, NG9 2AB', 'Alex');
    const [elsewhere] = await withBusiness(t.db, first, (scope) => homesOf(scope, other.partyId));
    await withBusiness(t.db, first, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ propertyId: elsewhere!.propertyId })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, placed.stored.jobId!)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: by,
        subjectId: placed.stored.jobId!,
        payload: { scopeVersion: 1 },
        idempotencyKey: `test:moved-away:${placed.stored.jobId}`,
        jobId: placed.stored.jobId!,
      });
    });

    const turn = await writesIn(phone, 'It is the panel by the gate', working());

    expect(turn.stored.jobId).toBe(placed.stored.jobId);
    expect(turn.stored.file.letHome).toBeUndefined();
  });

  // A home guessed because it is their only one must give way to what they say next.
  it('guessed onto their only let home moves once they say it is elsewhere and give its postcode', async () => {
    const phone = '+447700900628';
    await aLandlord(first, phone, '82 Test Road, Beeston, NG9 2AB', 'Sam');
    const placed = await writesIn(
      phone,
      'Can you fit three internal doors? I have the doors.',
      working('Thanks, got that.'),
    );
    expect(placed.stored.file.letHome).toBeDefined();
    const corrected = new FakeModelClient({
      // Read as carrying on with their one open case, not as new work.
      router: () => routerReading({ intent: 'unclear', entities: { job: null, location: null, when: null } }),
      specialist: (call) =>
        call.user.startsWith('Choose the job category')
          ? { category: 'odd_jobs' }
          : { error: 'not scripted' },
      lead: ({ messages }) =>
        messages?.at(-1)?.role === 'tool_results'
          ? { final: { rationale: 'Recorded.', outcome: 'replied', declined: false } }
          : {
              tools: [
                {
                  name: 'update_brief',
                  input: {
                    category: 'odd_jobs',
                    fields: [
                      { key: 'job_type', value: 'fit internal doors', confidence: 0.95, evidence_message: 1 },
                      {
                        key: 'customer_supplies_materials',
                        value: true,
                        confidence: 0.95,
                        evidence_message: 1,
                      },
                      { key: 'door_type__1', value: 'internal', confidence: 0.95, evidence_message: 1 },
                      { key: 'existing_frames__1', value: true, confidence: 0.95, evidence_message: 1 },
                      { key: 'postcode', value: 'NG7 4DU', confidence: 0.97, evidence_message: 3 },
                    ],
                  },
                },
                { name: 'transition', input: { to_stage: 'ready' } },
                says('Thanks, we will price it.'),
              ],
            },
    });

    await writesIn(phone, 'No, they are at my own house, NG7 4DU', corrected);
    const turn = await writesIn(phone, 'Thank you', corrected);

    expect(turn.stored.jobId).toBe(placed.stored.jobId);
    expect(turn.stored.file.letHome).toBeUndefined();
    expect(await jobRows(turn.partyId)).toEqual([expect.objectContaining({ postcode: 'NG7 4DU' })]);
  });

  // Said without a postcode, the guessed home still comes off, and the postcode is asked at once.
  it('guessed onto their only let home is asked its postcode once they say it is elsewhere', async () => {
    const phone = '+447700900629';
    await aLandlord(first, phone, '83 Test Road, Beeston, NG9 2AB', 'Sam');
    const placed = await writesIn(phone, 'My kitchen tap is dripping, can someone fix it?', working());
    expect(placed.stored.file.letHome).toBeDefined();
    const ask = "What's the postcode for that job?";
    const corrected = new FakeModelClient({
      router: () => routerReading({ intent: 'unclear', entities: { job: null, location: null, when: null } }),
      specialist: (call) =>
        call.user.startsWith('Choose the job category')
          ? { category: 'tap_replacement' }
          : { error: 'not scripted' },
      lead: ({ messages }) =>
        messages?.at(-1)?.role === 'tool_results'
          ? { final: { rationale: 'Asked.', outcome: 'replied', declined: false } }
          : {
              tools: [
                {
                  name: 'update_brief',
                  input: {
                    category: 'tap_replacement',
                    fields: [{ key: 'job_type', value: 'fix tap', confidence: 0.95, evidence_message: 1 }],
                  },
                },
                says(ask),
              ],
            },
    });

    const turn = await writesIn(phone, 'No, this is at my own house, not the place I let.', corrected);

    expect(turn.stored.jobId).toBe(placed.stored.jobId);
    expect(turn.stored.file.letHome).toBeUndefined();
    expect(turn.stored.file.job.location).toBeNull();
    expect(await jobRows(turn.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
    expect(turn.shown).toContain('they say this work is not at the home they let');
    expect(sentTo(phone).at(-1)).toBe(ask);

    // Their own house is never guessed back onto the home they let.
    const later = await writesIn(phone, 'It drips from the spout', working());
    expect(later.stored.file.letHome).toBeUndefined();
    expect(await jobRows(later.partyId)).toEqual([expect.objectContaining({ propertyId: null })]);
  });

  // The words that take a guess off can be about anything: the home they then name is still its repair.
  it('taken off their only let home goes back once they give its postcode', async () => {
    const phone = '+447700900630';
    await aLandlord(first, phone, '84 Test Road, Beeston, NG9 2AB', 'Sam');
    const placed = await writesIn(phone, 'My kitchen tap is dripping, can someone fix it?', working());
    const [atHome] = await jobRows(placed.partyId);
    const off = await writesIn(phone, 'I live in Leeds, by the way', working());
    expect(off.stored.file.letHome).toBeUndefined();

    const back = await writesIn(phone, 'The tap is at NG9 2AB', working());

    expect(back.stored.jobId).toBe(placed.stored.jobId);
    expect(back.stored.file.letHome?.propertyId).toBe(atHome!.propertyId);
    expect(back.stored.file.letHomeElsewhere).toBeUndefined();
    expect(await jobRows(back.partyId)).toEqual([atHome]);
  });

  it('after a question about their homes is opened at the home it names', async () => {
    const phone = '+447700900626';
    const landlord = await aLandlord(first, phone, '80 Test Road, Beeston, NG9 2AB', 'Sam');
    const [home] = await withBusiness(t.db, first, (scope) => homesOf(scope, landlord.partyId));
    await writesIn(phone, 'Who is in at my house?');

    const turn = await writesIn(
      phone,
      'Can you also put a shelf up at 80 Test Road?',
      lead([
        { name: 'flag_human', input: { reason: 'new_job', note: 'a shelf to put up' } },
        says('We will pick that up.'),
      ]),
    );

    expect(await jobRows(turn.partyId)).toEqual([
      expect.objectContaining({ propertyId: home!.propertyId, tenantPartyId: null }),
    ]);
  });
});

/** The reply each of the journey's questions gets from a lead that reads it off the record. */
const ANSWERS = [
  { reply: 'Your next visit is due on 20 October.', tools: [] },
  { reply: 'The repair at your house is with us, being priced.', tools: [] },
  {
    reply: 'Your gas safety record runs out on 30 November. Your link follows.',
    tools: [{ name: 'send_homes_link', input: { tab: 'home', property_id: '' } }],
  },
];

describe('the landlord journey', () => {
  it('plays landlord-asks-about-their-home from the first question to the link', async () => {
    const journey = loadJourneys().journeys.find((item) => item.id === 'landlord-asks-about-their-home')!;
    const phone = '+447700900608';
    const store = memoryObjectStore({ durability: 'stored' });
    clock = new Date('2026-10-20T10:00:00Z').getTime();
    let asked = 0;

    const door: JourneyDoor = {
      async prepare() {
        const landlord = await aLandlord(first, phone, '28 Test Road, Beeston, NG9 2AB', 'Sam');
        const [home] = await withBusiness(t.db, first, (scope) => homesOf(scope, landlord.partyId));
        const ids = { landlordId: landlord.landlordId, propertyId: home!.propertyId };
        await joinedPlan(t.db, first, {
          landlordId: ids.landlordId,
          propertyIds: [ids.propertyId],
          at: now(),
        });
        await withBusiness(t.db, first, (scope) => planHomeVisits(scope, by, now()));
        const bytes = Buffer.from('%PDF-1.4 gas safety');
        const granted = await withBusiness(t.db, first, (scope) =>
          preparePaper(
            scope,
            {
              ...ids,
              by,
              contentType: 'application/pdf',
              byteLength: bytes.length,
              sha256: createHash('sha256').update(bytes).digest('hex'),
            },
            store,
          ),
        );
        await store.receive(granted.url.split('/').pop()!, bytes, 'application/pdf');
        await withBusiness(t.db, first, (scope) =>
          addPaper(
            scope,
            { ...ids, by, kind: 'gas_safety', dueOn: '2026-11-30', documentId: granted.documentId },
            store,
            now(),
          ),
        );
        const jobId = await addTestJob(t.db, first, {
          customerPartyId: landlord.partyId,
          postcode: 'NG9 2AB',
          skills: ['plumbing'],
        });
        await withBusiness(t.db, first, async (scope) => {
          await scope.tx
            .update(schema.jobs)
            .set({ propertyId: ids.propertyId })
            .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
          await appendEvent(scope, {
            type: 'job.enquiry_projected',
            actor: by,
            subjectId: jobId,
            payload: { scopeVersion: 1 },
            idempotencyKey: `test:moved:${jobId}`,
            jobId,
          });
        });
      },
      async play(beat: Beat) {
        if (beat.do !== 'customer') throw new Error(`the landlord door does not play ${beat.do}`);
        const before = sentTo(phone).length;
        const answer = ANSWERS[asked++]!;
        await writesIn(phone, beat.text!, lead([...answer.tools, says(answer.reply)]));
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
  }, 120_000);
});

describe('the start of repairs being recorded at intake', () => {
  // Intent: the captain's choice to hold only unclear first links of jobs from before intake recorded
  // repairs: the start must be written by ordinary enquiries, not only by the routes that place a job.
  it('is written by the first ordinary enquiry in a business and kept by the next', async () => {
    const readStart = () => withBusiness(t.db, second, (scope) => repairIntakeStartedAt(scope));
    expect(await readStart()).toBeNull();
    await writesIn('+447700900691', 'Hello, can you fix a door?', lead([says('Let me look.')]), second);
    const started = await readStart();
    expect(started).toBeInstanceOf(Date);
    await writesIn('+447700900692', 'And a fence panel?', lead([says('Let me look.')]), second);
    expect((await readStart())?.toISOString()).toBe(started!.toISOString());
  });
});
