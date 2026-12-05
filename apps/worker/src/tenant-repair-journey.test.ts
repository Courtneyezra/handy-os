/**
 * The V1 journey `tenant-repair-landlord-approves` (ruling 26 as revised on 4 Dec 2026), played end
 * to end on the door of its `tenant-repair` fixture: a landlord already on Handy's record with their
 * home and its one tenant, and a vetted handyman who fits doors, so the price can go by itself once
 * the tenant's days are in. The tenant writes on WhatsApp; the desk and the queue run as the
 * production worker wires them, over the embedded database with fake providers and scripted models.
 * The lead agent's replies are adapted from what the real model said when a tenant's sticking back
 * door was played against it, cut to this journey's two messages. Everyone here is invented, on
 * Ofcom's drama numbers.
 */
import { FakeModelClient, routerReading } from '@handy-os/agents/testing';
import {
  CASE_ROUTER_SYSTEM,
  COMMUNICATION_SYSTEM,
  QUOTE_AGENT_SYSTEM,
  QUOTING_INTAKE_SYSTEM,
  type QuoteAgentOutput,
} from '@handy-os/agents';
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  loadV1Journeys,
  playJourney,
  type Beat,
  type BeatObservation,
  type Checkpoint,
  type JourneyDoor,
} from '@handy-os/evals';
import { addHome, addLandlord, partyForTypedPhone } from '@handy-os/identity';
import { createFakePaymentProvider } from '@handy-os/money';
import { vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { PRODUCTION_DESK_FLAGS, workDeskQueue, type DeskWorkerDeps } from './desk-worker';
import { deadQueueHandlers, queueHandlers } from './handlers';
import { createWorker } from './queue';

const by = systemActor('tenant-repair-journey');
const writing = { by, createdFrom: 'staff' as const };
const ORIGIN = 'https://quotes.example.invalid';
const QUIET_MS = 8_000;
/** Friday 4 December 2026, 10:00 in the UK; the Tuesday morning the tenant is in is the 8th. */
const START = Date.parse('2026-12-04T10:00:00Z');
const LANDLORD_PHONE = '+447700900971';
const TENANT_PHONE = '+447700900972';

const REPORT = /back door won't close/i;
const DAYS = /tuesday morning/i;

/**
 * What the scripted lead agent does with the tenant's words. The report names the fault, so it is
 * scoped and readied on its own turn (the real model asked one more question first, which this
 * journey does not play); the day they are in is noted as the tenant's days.
 */
function leadTurnFor(text: string) {
  if (REPORT.test(text))
    return [
      {
        name: 'update_brief',
        input: {
          category: 'door_repair',
          fields: [
            { key: 'job_type', value: "repair back door that won't close" },
            { key: 'door_type', value: 'external' },
            { key: 'fault', value: 'sticking' },
          ].map((field) => ({ ...field, confidence: 0.9, evidence_message: 1 })),
          settled_questions: ['q2.1'],
          typed_notes: [],
        },
      },
      { name: 'transition', input: { to_stage: 'ready' } },
      {
        name: 'send_message',
        input: {
          text: 'Sorry to hear that. Rubbing a bit of candle wax or soft pencil along the edge where it catches can ease it for now, but best not to force it shut.',
          template: null,
        },
      },
    ];
  if (DAYS.test(text))
    return [
      {
        name: 'update_brief',
        input: {
          category: 'door_repair',
          fields: [],
          settled_questions: ['q4.1'],
          typed_notes: [
            { fact: 'tenant_days', value: '2026-12-08 am', confidence: 0.95, evidence_message: 3 },
          ],
        },
      },
      {
        name: 'send_message',
        input: {
          text: "Lovely, thanks. That's noted.\n\nWe're sending the price to your landlord, and we'll tell you when it's booked.",
          template: null,
        },
      },
    ];
  throw new Error(`the tenant-repair door has no scripted reply to: ${text}`);
}

/** The quote agent's draft of the repair: sure of its scope, so Handy's price is bookable at once. */
const DOOR_DRAFT: QuoteAgentOutput = {
  lines: [
    {
      line_key: null,
      description: 'Ease and adjust the sticking back door',
      hours: 1,
      materials: [],
      confidence: 0.9,
      category: 'door_fitting',
      not_included: [],
      assumptions: ['The door and frame are sound'],
    },
  ],
  open_questions: [],
  no_catalogue_match: [],
  explanation: 'We will ease and adjust your back door so it closes without catching.',
  scope_confident: true,
  scope_confidence_reason: 'A back door catching at the bottom is a standard adjustment.',
};

/** What a checkpoint may ask of this door: what the tenant was sent, read from the words alone. */
const OBSERVED = new Set<keyof Checkpoint>([
  'id',
  'title',
  'rulings',
  'judge',
  'replied',
  'template',
  'channel',
  'withinSeconds',
  'asksQuestion',
  'maxQuestions',
  'says',
  'saysAny',
  'neverSays',
  'noPrice',
  'notDoubleSent',
  'hasQuoteLink',
]);

/**
 * The `tenant-repair` fixture's door. Only the tenant's WhatsApp messages are played; any other beat,
 * or a checkpoint on anything but what the tenant was sent, throws. `sentTo` reads every message the
 * door's providers sent to a number.
 */
function tenantRepairDoor(
  db: Database,
  business: SeededBusiness,
): JourneyDoor & { sentTo(phone: string): string[] } {
  const providers = createFakeProviders();
  const now = () => new Date();
  let text = '';
  const client = new FakeModelClient({
    router: (call) =>
      call.system === CASE_ROUTER_SYSTEM
        ? caseReading(call.user)
        : call.system === COMMUNICATION_SYSTEM
          ? { communication: { kind: 'none', confidence: 1 } }
          : routerReading(),
    specialist: (call) => {
      if (call.system.startsWith(QUOTE_AGENT_SYSTEM)) return DOOR_DRAFT;
      if (call.system !== QUOTING_INTAKE_SYSTEM)
        throw new Error(`the tenant-repair door has no scripted specialist for: ${call.system}`);
      return {
        lines: [
          {
            title: 'Ease and adjust the sticking back door',
            category: 'door_fitting',
            qty: 1,
            detail: null,
            assumptions: [],
            notIncluded: [],
          },
        ],
        missing: [],
      };
    },
    lead: ({ messages }) =>
      messages?.at(-1)?.role === 'tool_results'
        ? { final: { rationale: 'Answered the tenant.', outcome: 'replied', declined: false } }
        : { tools: leadTurnFor(text) },
  });
  // The worker's own quoting lane drafts the price, through the quote agent as production does.
  const desk: DeskWorkerDeps = {
    providers,
    now,
    publicBaseUrl: ORIGIN,
    desk: { client },
    ...PRODUCTION_DESK_FLAGS,
  };
  const worker = createWorker({
    db,
    clock: now,
    handlers: queueHandlers({
      db,
      providers,
      comms: { providers, now },
      payments: createFakePaymentProvider(),
      webBaseUrl: ORIGIN,
    }),
    deadHandlers: deadQueueHandlers({ db }),
  });

  return {
    sentTo: (phone) =>
      providers.messaging.sent.filter((message) => message.to.endsWith(phone)).map((message) => message.body),

    async prepare() {
      vi.setSystemTime(START);
      const handyman = await addTestHandyman(db, business, { skills: ['door_fitting'], now: now() });
      await withBusiness(db, business, async (scope) => {
        await vetHandyman(
          scope,
          { partyId: handyman, approved: true, insuredUntil: '2028-01-01', by },
          now(),
        );
        const landlord = await addLandlord(scope, {
          ...writing,
          name: 'Robin Example',
          phone: LANDLORD_PHONE,
          kind: 'landlord',
        });
        await addHome(scope, {
          ...writing,
          landlordId: landlord.landlordId,
          address: '14 Test Road, Beeston, NG9 2AB',
          tenants: [{ name: 'Maya Example', phone: TENANT_PHONE }],
        });
        await partyForTypedPhone(scope, { ...writing, name: 'Maya Example', phone: TENANT_PHONE });
      });
    },

    async play(beat: Beat): Promise<BeatObservation> {
      if (beat.do !== 'customer' || !beat.text || beat.media?.length || beat.burst || beat.channel)
        throw new Error(`the tenant-repair door plays only the tenant's WhatsApp words, not ${beat.do}`);
      for (const checkpoint of beat.checkpoints ?? [])
        for (const key of Object.keys(checkpoint) as Array<keyof Checkpoint>)
          if (!OBSERVED.has(key)) throw new Error(`the tenant-repair door does not observe ${key}`);
      const started = Date.now();
      const before = providers.messaging.sent.length;
      text = beat.text;
      const arrived = await receiveMessage(
        db,
        business,
        {
          channel: 'whatsapp',
          from: `whatsapp:${TENANT_PHONE}`,
          to: `whatsapp:${business.businessPhone}`,
          body: beat.text,
          providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
        },
        { now },
      );
      if (arrived.outcome !== 'recorded') throw new Error(`the tenant's message was ${arrived.outcome}`);
      vi.setSystemTime(Date.now() + QUIET_MS);
      await workDeskQueue(db, business, desk);
      // A minute of the queue, which sends a price that has all it waits for.
      vi.setSystemTime(Date.now() + 60_000);
      const ran = await worker.runDue();
      if (ran.dead) throw new Error(`the worker left ${ran.dead} jobs dead`);

      const mine = providers.messaging.sent
        .slice(before)
        .filter((message) => message.to.endsWith(TENANT_PHONE));
      const last = mine.at(-1);
      return {
        received: mine.map((message) => message.body),
        channel: last?.channel ?? null,
        template: last ? mine.some((message) => message.channel === 'whatsapp' && !!message.template) : null,
        elapsedMs: Date.now() - started,
        hasQuoteLink: mine.some((message) => message.body.includes(`${ORIGIN}/q/`)),
        // Not observed by this door: a checkpoint that asks for any of them throws above.
        quote: 'none',
        booked: false,
        forBen: false,
        notices: [],
        quoteLines: [],
        quoteAmounts: [],
        recordedOnJob: false,
      };
    },
  };
}

/** The case router's reading: the report is a new enquiry; what follows belongs to its one open case. */
function caseReading(user: string) {
  const [open] = [...user.split('\nMessage:\n')[0]!.matchAll(/^- (case:[^:\s]+): /gm)].map((m) => m[1]!);
  return {
    intent: 'new_enquiry',
    case_id: open ?? null,
    urgency: 'none',
    confidence: 0.9,
    entities: {
      job: open ? null : "back door won't close",
      location: null,
      when: open ? 'Tuesday morning' : null,
    },
    danger: 'none',
    anger_at_us: false,
    questions: [],
  };
}

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(async () => {
  await t.close();
  vi.useRealTimers();
});

it('plays the tenant repair from the report to the price going to the landlord, with no price to the tenant', async () => {
  const journey = loadV1Journeys().journeys.find((item) => item.id === 'tenant-repair-landlord-approves')!;
  const door = tenantRepairDoor(t.db, business);
  const report = await playJourney(door, journey);
  expect(report.pending).toBeNull();
  expect(report.failures).toEqual([]);
  // The second beat's title says the landlord has the price, which no checkpoint can observe.
  expect(door.sentTo(LANDLORD_PHONE)).toEqual([expect.stringContaining(`${ORIGIN}/q/`)]);
}, 120_000);
