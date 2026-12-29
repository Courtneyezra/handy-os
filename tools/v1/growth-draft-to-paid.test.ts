/**
 * Intent: HAO-1300's signed journey growth-draft-to-paid, played through the real routes and the real
 * worker. The measuring agent's weekly job is queued, the worker runs it and dispatches `growth.weekly`,
 * which drafts a page and an offer; the founder approves both; a job from the offer reaches
 * `invoice.paid` and the skill's next read counts it under that offer. It lives here because this is the
 * one place that imports both the API and the worker. The drafter is scripted: it words what code chose.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  offerGiftRevision,
  partyActor,
  systemActor,
  type ApiRouteKey,
  type GrowthDrafter,
  type PageDraftFields,
} from '@handy-os/contracts';
import { readOffers } from '@handy-os/desk';
import { appendEvent, enqueueJob, schema, withBusiness } from '@handy-os/db';
import { lapseGrowthDrafts, memoryObjectStore, readGrowth } from '@handy-os/orchestration';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { loadJourneys, playJourney, type BeatObservation, type JourneyDoor } from '@handy-os/evals';
import { createStubAuthProvider, linkLogin, type AuthIdentity } from '@handy-os/identity';
import { issueInvoice, pricedLine, recordCustomerPayment } from '@handy-os/money';
import { setOffers, tagJobWithOffer } from '@handy-os/quoting';
import { setStandingDay, ukDay } from '@handy-os/scheduling';
import { createApp } from '@handy-os/api';
import { runDueQueue } from '@handy-os/worker/testing';

const ORIGIN = 'https://api.handy-os.example.invalid';
/** A Monday, the day the weekly clock wakes the skill. */
const MONDAY = new Date('2026-12-14T07:00:00Z');
let clock = MONDAY;
let t: TestDatabase;
let seeded: SeededBusinesses;
let auth: Parameters<typeof createApp>[0]['auth'];

const identity = (subject: string): AuthIdentity => ({
  provider: 'clerk',
  subject,
  expiresAt: new Date('2030-01-01T00:00:00Z'),
});

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  const business = seeded.first;
  for (const dayOfWeek of [1, 2, 3, 4, 5])
    await withBusiness(t.db, business, (scope) =>
      setStandingDay(
        scope,
        {
          partyId: business.parties.contractor,
          dayOfWeek,
          startTime: '09:00',
          endTime: '18:00',
          isActive: true,
          by: partyActor(business.parties.owner),
        },
        MONDAY,
      ),
    );
  await withBusiness(t.db, business, async (scope) => {
    await setOffers(scope, { offers: [] }, systemActor('test'));
    await linkLogin(scope, {
      partyId: business.parties.owner,
      provider: 'clerk',
      subject: 'owner_one',
      by: systemActor('test'),
    });
  });
  // The seed's own waiting draft lapses, so the journey starts from none.
  await withBusiness(t.db, business, (scope) =>
    lapseGrowthDrafts(scope, new Date(MONDAY.getTime() + 400 * 86_400_000)),
  );
  auth = {
    db: t.db,
    provider: createStubAuthProvider({ owner: identity('owner_one') }),
    clerkWebhookSigningSecret: null,
    now: () => clock,
  };
}, 180_000);
afterAll(() => t.close());

const app = () => createApp({ auth, photos: memoryObjectStore() });

const ask = (key: ApiRouteKey, params: Record<string, string> = {}, body?: unknown) => {
  const route = API_ROUTES[key];
  const path = route.path.replace(/:([a-zA-Z]+)/g, (_, name: string) => params[name]!);
  const post = 'method' in route && route.method === 'POST';
  return app().request(`${ORIGIN}${path}`, {
    method: post ? 'POST' : 'GET',
    headers: {
      authorization: 'Bearer owner',
      [BUSINESS_HEADER]: seeded.first.businessId,
      ...(post ? { 'content-type': 'application/json' } : {}),
    },
    ...(post ? { body: JSON.stringify(body ?? {}) } : {}),
  });
};

type Waiting = {
  id: string;
  kind: 'page' | 'offer';
  reason: { figures: unknown[] };
  fields: object;
  gift: never;
};
const waiting = async () => ((await (await ask('growthDrafts')).json()) as { waiting: Waiting[] }).waiting;

/** Words what code chose; the trade, place and dates are never the drafter's. */
const drafter: GrowthDrafter = {
  draftPage: async (brief): Promise<PageDraftFields> => ({
    pageKind: 'trade_city',
    trade: brief.trade,
    city: brief.city,
    suburb: null,
    title: `${brief.trade} repairs in ${brief.city}`,
    metaDescription: 'Tidy repairs by a vetted handyman, quoted for the job and covered by {guarantee}.',
    intro: `We put right ${brief.trade} faults in ${brief.city} homes, with the right parts for the job.`,
    benefits: ['A vetted handyman', 'A tidy finish', 'Covered by {guarantee}'],
    sections: [{ heading: 'How a visit goes', body: 'We look, fix and clear up before we leave.' }],
    faq: [
      { q: 'Do you bring parts?', a: 'Yes, for the job you have.' },
      { q: 'How is a price given?', a: 'Each job is quoted for its own work.' },
      { q: 'Who does the work?', a: 'A handyman we have vetted.' },
    ],
  }),
  draftOffer: async (brief) => ({
    name: 'Winter catch-up jobs',
    pageWords: 'Book a job over {minimum} and get one small job on us.',
    whatsappWords: 'Hi Handy, I would like the winter offer',
    startDay: brief.startDay,
    endDay: brief.endDay,
    snow: false,
  }),
};

const AI_WORDS = /\b(ai|a\.i\.|artificial|chatbot|bot|language model|gpt|machine learning)\b/i;

describe('the signed growth journey', () => {
  it('plays growth-draft-to-paid', async () => {
    const loaded = loadJourneys();
    expect(loaded.problems).toEqual([]);
    const journey = loaded.journeys.find((candidate) => candidate.id === 'growth-draft-to-paid')!;
    let offerKey: string | null = null;
    let offerName: string | null = null;
    let offerDays: { startDay: string; endDay: string } | null = null;
    let paidJobId: string | null = null;

    const draftState = async (kind: 'page' | 'offer') =>
      (
        await t.admin<{ state: string }>(
          `select state from growth_drafts where business_id = $1 and kind = $2 and state <> 'lapsed' order by created_at desc limit 1`,
          [seeded.first.businessId, kind],
        )
      )[0]?.state;

    const door: JourneyDoor = {
      prepare: async () => undefined,
      play: async (beat) => {
        if (beat.do === 'growth_wake') {
          // The founder's own path: the preview of what switching on does, then the save it keys.
          const preview = (await (
            await ask('founderSettingPreview', { settingId: 'growth_drafts' }, { enabled: true })
          ).json()) as { previewKey: string };
          const on = await ask(
            'founderSettingSave',
            { settingId: 'growth_drafts' },
            { edit: { enabled: true }, previewKey: preview.previewKey },
          );
          expect(on.status).toBe(200);
          // The weekly clock's own job: the worker runs it, and its handler queues the growth week.
          await withBusiness(t.db, seeded.first, (scope) =>
            enqueueJob(
              scope,
              {
                type: 'measuring_agent.weekly',
                payload: { runOn: ukDay(clock) },
                dedupeKey: `journey:measuring:${ukDay(clock)}`,
                runAt: clock,
              },
              clock,
            ),
          );
          await runDueQueue(t.db, { clock: () => clock, growthDrafter: drafter });
          const queued = await t.admin<{ status: string }>(
            `select status from queue.jobs where business_id = $1 and type = 'growth.weekly'`,
            [seeded.first.businessId],
          );
          expect(queued.map((job) => job.status)).toEqual(['done']);
          const drafted = (await waiting()).find((d) => d.kind === 'offer')!;
          offerName = (drafted.fields as { name: string }).name;
          offerDays = drafted.fields as { startDay: string; endDay: string };
          // Before the founder's yes the offer is not in the Offers record.
          const before = await withBusiness(
            t.db,
            seeded.first,
            async (scope) => (await readOffers(scope)).offers,
          );
          expect(before.some((candidate) => candidate.name === offerName)).toBe(false);
        }
        if (beat.do === 'growth_founder_approves') {
          const draft = (await waiting()).find((d) => d.kind === beat.draft)!;
          const gift = (draft as unknown as { gift: Parameters<typeof offerGiftRevision>[0] | null }).gift;
          const res = await ask(
            'growthDraftApprove',
            { id: draft.id },
            gift ? { giftRevision: offerGiftRevision(gift) } : {},
          );
          expect(res.status).toBe(200);
        }
        if (beat.do === 'growth_offer_job_paid') {
          const offers = await withBusiness(
            t.db,
            seeded.first,
            async (scope) => (await readOffers(scope)).offers,
          );
          const offer = offers.find((candidate) => candidate.name === offerName)!;
          // The record holds the draft the founder answered, on the dates code chose.
          expect(ukDay(new Date(offer.start))).toBe(offerDays!.startDay);
          offerKey = offer.key;
          // The offer is live from its start day: the customer comes then, is tagged, quoted and pays.
          clock = new Date(Date.parse(offer.start) + 3_600_000);
          const jobId = randomUUID();
          await withBusiness(t.db, seeded.first, async (scope) => {
            await scope.tx.insert(schema.jobs).values({
              id: jobId,
              businessId: seeded.first.businessId,
              objectiveId: seeded.first.objectiveId,
              customerPartyId: seeded.first.parties.customer,
              propertyId: seeded.first.propertyId,
              stage: 'accepted',
              firstTouch: { via: 'form' },
            });
            await appendEvent(scope, {
              type: 'job.created',
              actor: systemActor('test'),
              subjectId: jobId,
              payload: { objectiveId: seeded.first.objectiveId, stage: 'accepted' },
              idempotencyKey: `journey:growth:job:${jobId}`,
              jobId,
            });
            const tagged = await tagJobWithOffer(scope, {
              jobId,
              offerKey: offer.key,
              source: 'form',
              by: systemActor('test'),
              at: clock,
              whileLive: true,
            });
            expect(tagged.tagged).toBe(true);
            const invoice = await issueInvoice(scope, {
              jobId,
              lines: [
                pricedLine('general_repairs', 'labour', 8600),
                pricedLine('general_repairs', 'materials', 1500),
              ],
              paymentOption: 'pay_in_full',
              issuedAt: clock,
              by: systemActor('test'),
            });
            await recordCustomerPayment(scope, {
              invoiceId: invoice.invoiceId,
              amountPence: invoice.dueOnAcceptancePence,
              provider: 'fake',
              providerReference: `journey_${jobId}`,
              receivedAt: new Date(clock.getTime() + 60_000),
              by: systemActor('test'),
            });
          });
          clock = new Date(clock.getTime() + 3_600_000);
          paidJobId = jobId;
        }

        const shown = await waiting();
        const offers = await withBusiness(
          t.db,
          seeded.first,
          async (scope) => (await readOffers(scope)).offers,
        );
        const read = await withBusiness(t.db, seeded.first, (scope) => readGrowth(scope, clock));
        return {
          received: [],
          channel: null,
          template: null,
          growthDrafted: shown.map((d) => d.kind),
          growthLive: [
            ...((await draftState('page')) === 'approved' ? (['page'] as const) : []),
            ...(offers.some((o) => o.name === offerName) ? (['offer'] as const) : []),
          ],
          growthWordsClean:
            shown.length > 0
              ? shown.every((d) => d.reason.figures.length > 0 && !AI_WORDS.test(JSON.stringify(d.fields)))
              : undefined,
          // Only the paid job this journey made, under the offer the founder approved and that is now live.
          growthPaidUnderOffer:
            read.liveOffer?.key === offerKey
              ? (read.paidByOffer
                  .find((line) => line.group === offerKey)
                  ?.jobIds.filter((id) => id === paidJobId).length ?? 0)
              : 0,
        } as unknown as BeatObservation;
      },
    };
    const report = await playJourney(door, journey);
    expect(report.failures).toEqual([]);
  });
});
