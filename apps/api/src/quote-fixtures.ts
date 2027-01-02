/**
 * Quote page fixtures: a handyman with a working week, and jobs with an approved quote and its
 * link, on top of the synthetic seed.
 *
 * For tests only. Everyone and everything here is invented, like the seed it builds on. The quote
 * is made the way a real one is: drafted by the engine from a scripted estimate (a fake model, no
 * network), or by the quote agent's path with its explanation and date tiers (WP5), and approved
 * by the system as the draft lands, or by Ben where it is over the line a person checks first.
 */
import { randomUUID } from 'node:crypto';
import { systemActor, type JobStage } from '@handy-os/contracts';
import { appendEvent, schema as s, withBusiness, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { setContractorProfile } from '@handy-os/orchestration';
import { assignRole } from '@handy-os/identity';
import {
  approveOrEditQuote,
  createQuoteLink,
  draftAgentQuote,
  draftQuoteFromIntake,
  loadQuoteVersion,
  setQuoteFlexDays,
  setHandymanRateCard,
  setQuotingSetting,
  type FlexDays,
} from '@handy-os/quoting';
import {
  createFakeModel,
  createFakeRunner,
  draftUnsent,
  holdAsBefore,
  holdPriceForBen,
} from '@handy-os/quoting/testing';
import { setStandingDay } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';

const FIXTURES = systemActor('fixtures');

/**
 * Price this business's quotes with each task at its own category minimum (category_floor version
 * 1), as a business with that stored setting is. For tests about the quote page's steps, tiers and
 * checkout whose fixture totals were worked out under it; the visit minimum is proved in the
 * pricing tests and `decide-quote-lines.test.ts`.
 */
export const useEachTaskMinimum = (db: Database, seeded: SeededBusiness) =>
  withBusiness(db, seeded, (scope) =>
    setQuotingSetting(
      scope,
      'quoting.price_factors',
      { category_floor: { enabled: true, version: 1 } },
      FIXTURES,
    ),
  );

/** A handyman who works the weekdays, nine to six, and is assigned to nothing yet. */
export async function seedFixtureHandyman(
  db: Database,
  seeded: SeededBusiness,
  displayName = 'Sam Sample',
  now: Date = new Date(),
): Promise<string> {
  return withBusiness(db, seeded, async (scope) => {
    const partyId = randomUUID();
    await scope.tx.insert(s.parties).values({
      id: partyId,
      businessId: scope.businessId,
      kind: 'person',
      displayName,
      createdFrom: 'seed',
    });
    await appendEvent(scope, {
      type: 'party.created',
      actor: FIXTURES,
      subjectId: partyId,
      payload: { kind: 'person', createdFrom: 'seed' },
      idempotencyKey: `fixtures:party.created:${partyId}`,
      partyId,
    });
    await setHandymanRateCard(scope, {
      partyId,
      hourlyPence: 1000,
      minimumChargePence: 6000,
      materialsMarkupBps: 2700,
      by: FIXTURES,
    });
    await assignRole(scope, { partyId, role: 'contractor', by: FIXTURES });
    await setContractorProfile(
      scope,
      { partyId, skills: ['plumbing_minor', 'silicone_sealant'], radiusMiles: 10, by: FIXTURES },
      now,
    );
    for (const dayOfWeek of [1, 2, 3, 4, 5])
      await setStandingDay(
        scope,
        { partyId, dayOfWeek, startTime: '09:00', endTime: '18:00', isActive: true, by: FIXTURES },
        now,
      );
    return partyId;
  });
}

/**
 * A customer the business has had no job from: an invented person with no history, for the welcome
 * gift (the seeded customer already has a paid job, so is a returning one).
 */
export async function seedFixtureCustomer(
  db: Database,
  seeded: SeededBusiness,
  displayName = 'Nia Newcomer',
): Promise<string> {
  return withBusiness(db, seeded, async (scope) => {
    const partyId = randomUUID();
    await scope.tx.insert(s.parties).values({
      id: partyId,
      businessId: scope.businessId,
      kind: 'person',
      displayName,
      createdFrom: 'seed',
    });
    await appendEvent(scope, {
      type: 'party.created',
      actor: FIXTURES,
      subjectId: partyId,
      payload: { kind: 'person', createdFrom: 'seed' },
      idempotencyKey: `fixtures:party.created:${partyId}`,
      partyId,
    });
    return partyId;
  });
}

export interface QuoteFixture {
  jobId: string;
  quoteId: string;
  /** The version that stands: approved, unless the fixture was asked to hold it for Ben. */
  versionId: string;
  /** The quote link's token. */
  token: string;
}

/**
 * A quoted job for the seeded customer, led by the handyman given: a dripping tap and three shelves.
 * The engine prices it at £204 (£90 and £120 of labour less 8% for one visit, and an £11 cartridge),
 * for 180 minutes on site, so it takes a morning or an afternoon.
 */
export async function seedQuoteFixture(
  db: Database,
  seeded: SeededBusiness,
  options: {
    handyman: string;
    /** The job's customer: the seeded one, a returning customer, unless another is given. */
    customer?: string;
    title?: string;
    /** The stage the job stands at, `quoted` unless given. The desk opens a job at `enquiry`. */
    stage?: JobStage;
    /**
     * False: nobody holds the job, as under customer picks. Either way the system approves the draft
     * and queues its link to go (`quote.send_link`).
     */
    lead?: boolean;
    /** The draft is held for Ben's check, as a big or complex one was before AI approval sent them. */
    heldForBen?: boolean;
    assumptions?: string[];
    reviewNote?: string;
    notIncluded?: string[];
    /** A third line, so the customer has lines to choose between: a sticking door eased (WP7). */
    threeLines?: boolean;
    tapMinutes?: number;
    /**
     * The three lines drafted as the quote agent drafts them (WP5), with the plain-English
     * explanation the page leads with and the date tiers from config, priced at the rate card. The
     * tiers offer no suggested day until `offerFlexDays` gives them some (WP7).
     */
    choice?: {
      explanation: string;
      now?: Date;
      /** The tap line's "What we'll do", as the quote agent drafts it. Absent drafts none. */
      steps?: string[];
      /**
       * A second way of doing the door, either-or with the third line: the customer keeps one. Naming
       * a category makes it another trade's work.
       */
      doorOption?: boolean | { category?: 'carpentry'; minutes?: number; allowances?: never[] };
      /** The back door alone, without the tap and the shelves. */
      doorOnly?: boolean;
      /** The tap line alone, the one with a part we supply. */
      tapOnly?: boolean;
      /** One hour of general fixing alone: the default job at the business's tariff, with no part. */
      generalFixing?: boolean;
      /** The tap line also needs a part the price list does not hold. */
      partToOrder?: boolean;
    };
  },
): Promise<QuoteFixture> {
  const jobId = await withBusiness(db, seeded, async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(s.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: options.title ?? 'Fix the tap and put up shelves',
      requestedByPartyId: options.customer ?? seeded.parties.customer,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: FIXTURES,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `fixtures:objective.created:${objectiveId}`,
    });
    const id = randomUUID();
    await scope.tx.insert(s.jobs).values({
      id,
      businessId: scope.businessId,
      objectiveId,
      propertyId: seeded.propertyId,
      customerPartyId: options.customer ?? seeded.parties.customer,
      stage: options.stage ?? 'quoted',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: FIXTURES,
      subjectId: id,
      payload: { objectiveId, stage: options.stage ?? 'quoted' },
      idempotencyKey: `fixtures:job.created:${id}`,
      jobId: id,
    });
    if (options.lead === false) return id;
    const assignmentId = randomUUID();
    await scope.tx.insert(s.assignments).values({
      id: assignmentId,
      businessId: scope.businessId,
      jobId: id,
      contractorPartyId: options.handyman,
      role: 'lead',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: FIXTURES,
      subjectId: assignmentId,
      payload: { jobId: id, contractorPartyId: options.handyman, role: 'lead' },
      idempotencyKey: `fixtures:assignment.made:${assignmentId}`,
      jobId: id,
    });
    return id;
  });

  if (options.heldForBen) await withBusiness(db, seeded, (scope) => holdPriceForBen(scope, jobId));
  const drafted = options.choice
    ? await draftAgentQuote(
        db,
        seeded,
        {
          jobId,
          pricedForPartyId: options.handyman,
          lines: [
            ...(options.choice.generalFixing
              ? [GENERAL_FIXING_LINE]
              : CHOICE_LINES.slice(options.choice.doorOnly ? 2 : 0, options.choice.tapOnly ? 1 : undefined)
            ).map((line) =>
              line.lineKey !== 'line_1'
                ? line
                : {
                    ...line,
                    ...(options.tapMinutes !== undefined ? { minutes: options.tapMinutes } : {}),
                    ...(options.choice!.steps ? { scopeSteps: options.choice!.steps } : {}),
                    ...(options.choice!.partToOrder ? { allowances: [PART_TO_ORDER] } : {}),
                  },
            ),
            ...(options.choice.doorOption
              ? [
                  {
                    ...DOOR_OPTION,
                    ...(typeof options.choice.doorOption === 'object' ? options.choice.doorOption : {}),
                  },
                ]
              : []),
          ],
          openQuestions: [],
          explanation: options.choice.explanation,
          flexDays: {},
          attemptKey: `fixtures:${jobId}`,
          awaitingAnswers: options.heldForBen,
        },
        options.choice.now,
      )
    : await (options.heldForBen ? draftUnsent : draftQuoteFromIntake)(
        db,
        seeded,
        {
          jobId,
          intakeLines: [
            {
              lineId: 'line_1',
              title: 'Fix the dripping kitchen tap',
              category: 'plumbing_minor',
              assumptions: options.assumptions,
              reviewNote: options.reviewNote,
              notIncluded: options.notIncluded,
            },
            { lineId: 'line_2', title: 'Put up three shelves', category: 'shelving' },
            ...(options.threeLines
              ? [
                  {
                    lineId: 'line_3',
                    title: 'Ease the sticking back door',
                    category: 'door_fitting' as const,
                  },
                ]
              : []),
          ],
        },
        {
          llm: createFakeModel({
            priceFor: (id) => (id === 'line_1' ? 9_000 : id === 'line_3' ? 6_000 : 12_000),
          }),
          runner: createFakeRunner(async (call) => {
            await call('submit_build', {
              lines: [
                {
                  lineIndex: 0,
                  time: { minutes: options.tapMinutes ?? 60, confidence: 'high' },
                  materials: [{ skuCode: 'MAT-TAP-CART-35', quantity: 1 }],
                },
                { lineIndex: 1, time: { minutes: 90, confidence: 'medium' } },
                ...(options.threeLines
                  ? [{ lineIndex: 2, time: { minutes: 45, confidence: 'medium' } }]
                  : []),
              ],
            });
          }),
          retryDelayMs: 0,
        },
      );
  if (options.heldForBen) await holdAsBefore(db, seeded, drafted.versionId);
  let versionId = drafted.versionId;
  // AI approval can leave a draft standing on a job somebody holds; the fixture's one is then approved.
  if (!options.heldForBen && options.lead !== false) {
    const landed = await withBusiness(db, seeded, (scope) => loadQuoteVersion(scope, versionId));
    if (landed!.status === 'draft')
      ({ versionId } = await approveOrEditQuote(db, seeded, {
        versionId,
        byPartyId: seeded.parties.operator,
      }));
  }
  const link = await withBusiness(db, seeded, (scope) =>
    createQuoteLink(scope, { quoteId: drafted.quoteId, by: FIXTURES }),
  );
  return { jobId, quoteId: drafted.quoteId, versionId, token: link.token };
}

/** A part the price list does not hold, so the quote carries an allowance for it. */
const PART_TO_ORDER = { name: 'Basin waste for an old basin', quantity: 1, unitCostPence: 1500 };

const GENERAL_FIXING_LINE = {
  lineKey: 'line_1',
  description: 'Fix a loose cupboard door',
  category: 'general_fixing' as const,
  minutes: 60,
  materials: [],
  confidence: 0.9,
  assumptions: [],
};

/** The choice fixture's lines: the tap, the shelves and the back door, as the quote agent drafts them. */
const CHOICE_LINES = [
  {
    lineKey: 'line_1',
    description: 'Fix the dripping kitchen tap',
    category: 'plumbing_minor' as const,
    minutes: 60,
    materials: [{ ref: 'sku:MAT-TAP-CART-35', quantity: 1 }],
    confidence: 0.9,
    assumptions: [],
  },
  {
    lineKey: 'line_2',
    description: 'Put up three shelves',
    category: 'shelving' as const,
    minutes: 90,
    materials: [],
    confidence: 0.8,
    assumptions: [],
  },
  {
    lineKey: 'line_3',
    description: 'Ease the sticking back door',
    category: 'door_fitting' as const,
    minutes: 45,
    materials: [],
    confidence: 0.8,
    assumptions: [],
  },
];

/** The other way of doing the choice fixture's door: a little longer, with new hinges. */
const DOOR_OPTION = {
  lineKey: 'line_4',
  insteadOf: 'line_3',
  description: 'Rehang the back door on new hinges',
  category: 'door_fitting' as const,
  minutes: 60,
  materials: [],
  allowances: [{ name: 'Steel butt hinge 100mm', quantity: 3, unitCostPence: 350 }],
  confidence: 0.8,
  assumptions: [],
};

/**
 * The days the route suggests for a choice fixture's tiers, best first, each with its reason, as
 * `suggest_slots` gives them (WP5). Kept on the version through the one price writer, once; a day
 * the handyman's diary cannot take is left out.
 */
export async function offerFlexDays(
  db: Database,
  seeded: SeededBusiness,
  fixture: QuoteFixture,
  days: FlexDays,
  now: Date,
): Promise<void> {
  const version = await withBusiness(db, seeded, (scope) => loadQuoteVersion(scope, fixture.versionId));
  if (!version?.pricedFor) throw new Error('the fixture quote is not priced for a handyman');
  const minutes = version.lines.reduce((sum, line) => sum + line.minutes + line.allowanceMinutes, 0);
  const set = await setQuoteFlexDays(
    db,
    seeded,
    { versionId: version.id, pricedFor: version.pricedFor, minutes, days },
    now,
  );
  if (!set) throw new Error('the fixture quote took no flex days');
}

/**
 * Moves a job to a property that holds only a postcode, as an enquiry that never gave the door
 * leaves it. `near` is the point the postcode was placed at, where a test needs the job on the map.
 */
export async function givePostcodeOnly(
  db: Database,
  seeded: SeededBusiness,
  jobId: string,
  postcode: string,
  near?: { latitude: number; longitude: number },
): Promise<void> {
  await withBusiness(db, seeded, async (scope) => {
    const propertyId = randomUUID();
    await scope.tx.insert(s.properties).values({
      id: propertyId,
      businessId: scope.businessId,
      dedupeKey: `enquiry:${jobId}:postcode-only`,
      postcode,
      ...near,
    });
    await appendEvent(scope, {
      type: 'property.created',
      actor: FIXTURES,
      subjectId: propertyId,
      payload: {},
      idempotencyKey: `fixtures:property.created:${propertyId}`,
    });
    await scope.tx
      .update(s.jobs)
      .set({ propertyId })
      .where(and(eq(s.jobs.businessId, scope.businessId), eq(s.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: FIXTURES,
      subjectId: jobId,
      payload: { scopeVersion: 1 },
      idempotencyKey: `fixtures:postcode-only:${propertyId}`,
      jobId,
    });
  });
}
