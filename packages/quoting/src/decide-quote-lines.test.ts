/**
 * The customer's answer to each line of the quote that stands (WP7, PRD requirement 20), through
 * the one price writer: the lines kept accepted and the rest declined, each with its event, answered
 * once, and his pay only for the lines kept. Of an either-or pair, drafted when the customer asks for
 * a price two ways, only the option kept is counted (the founder's choice for such asks: the quote
 * shows both and the customer keeps one). And what the lines kept cost at a date tier
 * (requirement 21). An embedded Postgres.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { and, eq } from 'drizzle-orm';
import { flexOptionsFor, flexOptionsOf, keptTierPrice } from './flex-options';
import {
  approveOrEditQuote,
  decideQuoteLines,
  draftAgentQuote,
  keptLinesPriced,
  QuoteEditRejectedError,
  QuoteLinesFixedError,
  reissueQuote,
  setQuoteFlexDays,
  StaleQuoteVersionError,
  type AgentDraftLine,
} from './price-writer';
import { recordQuoteOpened } from './quote-links';
import { payOf } from './pay';
import { loadQuoteVersion } from './quotes';
import { holdAsBefore } from './testing';
import { DEFAULT_FLEX_CONFIG } from './quote-agent-settings';

const TEST = systemActor('test');
let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

/** A job his, with the quote agent's draft of three lines: a tap, shelves and a door. */
async function drafted(
  minutes: { tap?: number; shelves?: number; door?: number } = {},
  only?: readonly string[],
  more: readonly AgentDraftLine[] = [],
  options: { heldForBen?: boolean } = {},
): Promise<{ jobId: string; versionId: string }> {
  const jobId = await withBusiness(t.db, business, async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Three small jobs',
      requestedByPartyId: business.parties.customer,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: TEST,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `test:objective:${objectiveId}`,
    });
    const id = randomUUID();
    await scope.tx.insert(schema.jobs).values({
      id,
      businessId: scope.businessId,
      objectiveId,
      customerPartyId: business.parties.customer,
      stage: 'scoping',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: TEST,
      subjectId: id,
      payload: { objectiveId, stage: 'scoping' },
      idempotencyKey: `test:job:${id}`,
      jobId: id,
    });
    const assignmentId = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id: assignmentId,
      businessId: scope.businessId,
      jobId: id,
      contractorPartyId: business.parties.contractor,
      role: 'lead',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: TEST,
      subjectId: assignmentId,
      payload: { jobId: id, contractorPartyId: business.parties.contractor, role: 'lead' },
      idempotencyKey: `test:assignment:${assignmentId}`,
      jobId: id,
    });
    return id;
  });
  const line = (
    lineKey: string,
    description: string,
    category: 'plumbing_minor' | 'shelving' | 'door_fitting',
    minutes: number,
  ) => ({
    lineKey,
    description,
    category,
    minutes,
    materials: [],
    confidence: 0.8,
    assumptions: [],
  });
  const draft = await draftAgentQuote(t.db, business, {
    jobId,
    pricedForPartyId: business.parties.contractor,
    lines: [
      ...[
        line('tap', 'Fix the tap', 'plumbing_minor', minutes.tap ?? 60),
        line('shelves', 'Put up shelves', 'shelving', minutes.shelves ?? 90),
        line('door', 'Ease the door', 'door_fitting', minutes.door ?? 45),
      ].filter((l) => !only || only.includes(l.lineKey)),
      ...more,
    ],
    openQuestions: [],
    explanation: 'Three small jobs in one visit.',
    flexDays: {},
    attemptKey: `test:${jobId}`,
    awaitingAnswers: options.heldForBen,
  });
  if (options.heldForBen) await holdAsBefore(t.db, business, draft.versionId);
  return { jobId, versionId: draft.versionId };
}

const linesOf = (versionId: string) =>
  withBusiness(t.db, business, async (scope) =>
    (await loadQuoteVersion(scope, versionId))!.lines.map((line) => [line.lineKey, line.status]),
  );
const lineEvents = (jobId: string) =>
  withBusiness(t.db, business, (scope) =>
    scope.tx
      .select({ actor: schema.events.actor, payload: schema.events.payload })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, scope.businessId),
          eq(schema.events.jobId, jobId),
          eq(schema.events.type, 'quote.line_status_set'),
        ),
      ),
  );
const decide = (versionId: string, declined: string[]) =>
  withBusiness(t.db, business, (scope) =>
    decideQuoteLines(scope, { versionId, declined, by: partyActor(business.parties.customer) }),
  );

describe('the lines kept, priced as if they were the whole quote', () => {
  const load = (versionId: string) =>
    withBusiness(t.db, business, async (scope) => (await loadQuoteVersion(scope, versionId))!);
  const sum = (lines: readonly { linePence: number }[]) => lines.reduce((total, l) => total + l.linePence, 0);
  /** The time block's percentage on a version's own record. */
  const timeBlock = (pricing: unknown) =>
    (pricing as { factors?: { name: string; inputs: { percent?: number } }[] }).factors?.find(
      (f) => f.name === 'time_block',
    )?.inputs.percent ?? 0;

  /** Crosses `declined` out of a quote of these minutes; compares with a quote of only the jobs kept. */
  async function cross(minutes: { tap: number; shelves: number; door: number }, declined: string[]) {
    let { versionId } = await drafted(minutes);
    // Over a day on site is Ben's to check before it goes, so he passes it here.
    if ((await load(versionId)).status === 'draft')
      ({ versionId } = await approveOrEditQuote(t.db, business, {
        versionId,
        byPartyId: business.parties.operator,
      }));
    const before = await load(versionId);
    const keys = ['tap', 'shelves', 'door'].filter((key) => !declined.includes(key));
    const charged = withBusiness(t.db, business, async (scope) =>
      keptLinesPriced((await loadQuoteVersion(scope, versionId))!, keys),
    );
    const pricedNow = await charged;
    await decide(versionId, declined);
    const after = await load(versionId);
    const kept = after.lines.filter((line) => line.status === 'accepted');
    const alone = await load((await drafted(minutes, keys)).versionId);
    return { before, after, kept, pricedNow, alone };
  }

  it('drops the 5% when the jobs kept fall under four hours on site', async () => {
    const { before, kept, pricedNow, alone } = await cross({ tap: 150, shelves: 100, door: 60 }, ['shelves']);
    expect(timeBlock(before.pricing)).toBe(5);
    expect(timeBlock(alone.pricing)).toBe(0);
    // What the charge reads and what is written are one price: the kept jobs' own quote's.
    expect(sum(kept)).toBe(sum(alone.lines));
    expect(sum(pricedNow)).toBe(sum(alone.lines));
    const keptBefore = before.lines.filter((line) => line.lineKey !== 'shelves');
    expect(sum(kept)).toBeGreaterThan(sum(keptBefore));
    // Labour and materials are each line's own: only the adjustment moves.
    for (const line of kept) {
      const was = before.lines.find((l) => l.lineKey === line.lineKey)!;
      expect([line.labourPence, line.materialsPence]).toEqual([was.labourPence, was.materialsPence]);
    }
  });

  // HAO-1046 part 1: the visit minimum is shared over the whole quote, so crossing out the big
  // jobs must hold what is kept to its own visit's minimum, as a quote of only those jobs does.
  it('holds the jobs kept to the visit minimum when the larger jobs are crossed out', async () => {
    const { before, kept, pricedNow, alone } = await cross({ tap: 30, shelves: 90, door: 45 }, [
      'shelves',
      'door',
    ]);
    // Plumbing's £102 minimum binds a lone half-hour tap; beside the others it did not.
    expect(alone.lines.map((l) => l.labourPence)).toEqual([10_200]);
    expect(before.lines.find((l) => l.lineKey === 'tap')!.labourPence).toBeLessThan(10_200);
    expect(sum(pricedNow)).toBe(sum(alone.lines));
    expect(sum(kept)).toBe(sum(alone.lines));
    // The floor's move is the line's labour, which his pay and the date tiers read.
    expect(kept.map((l) => l.labourPence)).toEqual([10_200]);
    // The event says what moved: the labour as well as the adjustment.
    const repriced = await withBusiness(t.db, business, (scope) =>
      scope.tx
        .select({ payload: schema.events.payload })
        .from(schema.events)
        .where(
          and(
            eq(schema.events.businessId, scope.businessId),
            eq(schema.events.jobId, before.jobId),
            eq(schema.events.type, 'quote.line_kept_repriced'),
          ),
        ),
    );
    expect(repriced.map((e) => e.payload)).toMatchObject([
      { fromLabourPence: before.lines.find((l) => l.lineKey === 'tap')!.labourPence, toLabourPence: 10_200 },
    ]);
  });

  it('keeps the 5% when the jobs kept are still over four hours', async () => {
    const { before, kept, alone } = await cross({ tap: 150, shelves: 100, door: 60 }, ['door']);
    expect(timeBlock(before.pricing)).toBe(5);
    expect(timeBlock(alone.pricing)).toBe(5);
    expect(sum(kept)).toBe(sum(alone.lines));
  });

  it('takes 10% to 5% when the jobs kept fall from over eight hours to between four and eight', async () => {
    const { before, kept, alone } = await cross({ tap: 300, shelves: 180, door: 60 }, ['shelves']);
    expect(timeBlock(before.pricing)).toBe(10);
    expect(timeBlock(alone.pricing)).toBe(5);
    expect(sum(kept)).toBe(sum(alone.lines));
  });

  it('prices a quote with nothing crossed exactly as it was stored', async () => {
    const { versionId } = await drafted({ tap: 150, shelves: 100, door: 60 });
    const before = await load(versionId);
    expect(keptLinesPriced(before, ['tap', 'shelves', 'door'])).toEqual(before.lines);
    await decide(versionId, []);
    const after = await load(versionId);
    expect(after.lines.map((l) => [l.lineKey, l.linePence])).toEqual(
      before.lines.map((l) => [l.lineKey, l.linePence]),
    );
  });

  it('pays the handyman on the labour kept, whatever the time block does', async () => {
    const { before, after } = await cross({ tap: 150, shelves: 100, door: 60 }, ['shelves']);
    expect(payOf(after, 70)).toBe(
      payOf({ ...before, lines: before.lines.filter((line) => line.lineKey !== 'shelves') }, 70),
    );
  });
});

describe('the customer’s answer to each line', () => {
  it('accepts the lines kept and declines the rest, each with its event, once', async () => {
    const { jobId, versionId } = await drafted();
    const load = () => withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, versionId));
    const before = (await load())!;
    await decide(versionId, ['door']);
    // His pay is for the lines kept: the declined door is not in it.
    const after = (await load())!;
    expect(payOf(after, 70)).toBeLessThan(payOf(before, 70));
    expect(payOf(after, 70)).toBe(
      payOf({ ...before, lines: before.lines.filter((line) => line.lineKey !== 'door') }, 70),
    );
    expect(await linesOf(versionId)).toEqual([
      ['tap', 'accepted'],
      ['shelves', 'accepted'],
      ['door', 'declined'],
    ]);
    const answers = (await lineEvents(jobId)).filter(
      (event) => event.actor === partyActor(business.parties.customer),
    );
    expect(answers.map((event) => event.payload)).toEqual(
      expect.arrayContaining([
        { quoteVersionId: versionId, from: 'proposed', to: 'accepted' },
        { quoteVersionId: versionId, from: 'proposed', to: 'declined' },
      ]),
    );
    expect(answers).toHaveLength(3);

    // The same answers again write nothing; different ones are refused.
    await decide(versionId, ['door']);
    expect(
      (await lineEvents(jobId)).filter((event) => event.actor === partyActor(business.parties.customer)),
    ).toHaveLength(3);
    await expect(decide(versionId, [])).rejects.toBeInstanceOf(QuoteLinesFixedError);
  });

  it.each([false, true])('answers only a new line once (declined: %s)', async (declineNew) => {
    const { jobId, versionId } = await drafted();
    await decide(versionId, ['door']);
    const revised = await approveOrEditQuote(t.db, business, {
      versionId: versionId,
      byPartyId: business.parties.operator,
      edit: {
        lines: [{ lineKey: 'patch', add: { title: 'Paint a patch', category: 'painting', minutes: 20 } }],
      },
    });
    expect(await linesOf(revised.versionId)).toEqual([
      ['tap', 'accepted'],
      ['shelves', 'accepted'],
      ['door', 'declined'],
      ['patch', 'approved_by_handyman'],
    ]);
    const before = await lineEvents(jobId);
    await expect(decide(revised.versionId, ['tap', 'door'])).rejects.toBeInstanceOf(QuoteLinesFixedError);
    expect(await lineEvents(jobId)).toEqual(before);
    const declines = declineNew ? ['door', 'patch'] : ['door'];
    await decide(revised.versionId, declines);
    expect(await linesOf(revised.versionId)).toEqual([
      ['tap', 'accepted'],
      ['shelves', 'accepted'],
      ['door', 'declined'],
      ['patch', declineNew ? 'declined' : 'accepted'],
    ]);
    expect(await lineEvents(jobId)).toHaveLength(before.length + 1);
    await decide(revised.versionId, declines);
    expect(await lineEvents(jobId)).toHaveLength(before.length + 1);
    await expect(decide(revised.versionId, declineNew ? ['door'] : ['door', 'patch'])).rejects.toBeInstanceOf(
      QuoteLinesFixedError,
    );
  });

  it('refuses a draft, a line the quote does not have, and answers that keep nothing', async () => {
    const { versionId } = await drafted({}, undefined, [], { heldForBen: true });
    await expect(decide(versionId, [])).rejects.toBeInstanceOf(StaleQuoteVersionError);
    const approved = await approveOrEditQuote(t.db, business, {
      versionId,
      byPartyId: business.parties.operator,
    });
    await expect(decide(approved.versionId, ['garden'])).rejects.toBeInstanceOf(QuoteLinesFixedError);
    await expect(decide(approved.versionId, ['tap', 'shelves', 'door'])).rejects.toBeInstanceOf(
      QuoteLinesFixedError,
    );
    expect((await linesOf(approved.versionId)).map(([, status]) => status)).toEqual([
      'approved_by_handyman',
      'approved_by_handyman',
      'approved_by_handyman',
    ]);
  });
});

describe('an either-or pair', () => {
  const refit: AgentDraftLine = {
    lineKey: 'refit',
    description: 'Refit the loose floorboards',
    category: 'flooring',
    minutes: 90,
    materials: [],
    confidence: 0.8,
    assumptions: [],
  };
  /** The other way of doing it: longer, with boards, and enough to take a visit with the tap past four hours. */
  const replace: AgentDraftLine = {
    lineKey: 'replace',
    description: 'Replace the damaged floorboards',
    category: 'flooring',
    minutes: 210,
    materials: [],
    allowances: [{ name: 'Softwood floorboard 2.4m', quantity: 3, unitCostPence: 900 }],
    confidence: 0.8,
    assumptions: [],
  };
  const option = { ...replace, insteadOf: 'refit' };
  const load = (versionId: string) =>
    withBusiness(t.db, business, async (scope) => (await loadQuoteVersion(scope, versionId))!);
  /** An approved quote of the tap and these lines. */
  const quoted = async (...more: AgentDraftLine[]) => {
    const draft = await drafted({}, ['tap'], more, { heldForBen: true });
    const approved = await approveOrEditQuote(t.db, business, {
      versionId: draft.versionId,
      byPartyId: business.parties.operator,
    });
    return { jobId: draft.jobId, versionId: approved.versionId };
  };
  const keysOf = (lines: readonly { lineKey: string }[]) => lines.map((l) => l.lineKey);
  const charged = (v: {
    totalPence: number;
    depositPence: number;
    lines: readonly { linePence: number }[];
  }) => [v.totalPence, v.depositPence, v.lines.reduce((sum, l) => sum + l.linePence, 0)];

  it('counts one of the two in the total and the deposit, and offers days for the longer', async () => {
    const both = await load((await quoted(refit, option)).versionId);
    const alone = await load((await quoted(refit)).versionId);
    expect(keysOf(both.lines)).toEqual(['tap', 'refit']);
    expect(keysOf(both.alternatives)).toEqual(['replace']);
    expect(charged(both)).toEqual(charged(alone));
    // The tap's hour and the longer option's three and a half.
    const days = (minutes: number) =>
      setQuoteFlexDays(
        t.db,
        business,
        { versionId: both.id, pricedFor: both.pricedFor!, minutes, days: {} },
        new Date(),
      );
    expect(await days(150)).toBe(false);
    expect(await days(270)).toBe(true);
  });

  it('charges the other one, as a quote of only that work would, when the customer keeps it', async () => {
    const { jobId, versionId } = await quoted(refit, option);
    const alone = await load((await quoted(replace)).versionId);
    await decide(versionId, ['refit']);
    const after = await load(versionId);
    expect(after.lines.map((l) => [l.lineKey, l.status])).toEqual([
      ['tap', 'accepted'],
      ['replace', 'accepted'],
    ]);
    expect(after.alternatives.map((l) => [l.lineKey, l.status])).toEqual([['refit', 'declined']]);
    expect(charged(after)).toEqual(charged(alone));
    const kept = await t.admin<{ payload: { toTotalPence: number } }>(
      `select payload from events where business_id = $1 and job_id = $2 and type = 'quote.version_option_kept'`,
      [business.businessId, jobId],
    );
    expect(kept.map((event) => event.payload.toTotalPence)).toEqual([alone.totalPence]);
    // The same answer again writes nothing, and naming no line leaves it standing; going back to the
    // other is refused.
    await decide(versionId, ['refit']);
    await decide(versionId, []);
    await expect(decide(versionId, ['replace'])).rejects.toBeInstanceOf(QuoteLinesFixedError);
    expect(charged(await load(versionId))).toEqual(charged(alone));
  });

  it('leaves the quote as it was when the counted one is kept', async () => {
    const { versionId } = await quoted(refit, option);
    const before = await load(versionId);
    await decide(versionId, []);
    const after = await load(versionId);
    expect(charged(after)).toEqual(charged(before));
    expect(after.alternatives.map((l) => [l.lineKey, l.status])).toEqual([['replace', 'declined']]);
  });

  it('is never answered by dropping both', async () => {
    const { versionId } = await quoted(refit, option);
    await expect(decide(versionId, ['refit', 'replace'])).rejects.toBeInstanceOf(QuoteLinesFixedError);
    expect((await load(versionId)).lines.map((l) => l.status)).toEqual([
      'approved_by_handyman',
      'approved_by_handyman',
    ]);
  });

  it('stays a pair when Ben changes another line’s time', async () => {
    const draft = await drafted({}, ['tap'], [refit, option]);
    const edited = await approveOrEditQuote(t.db, business, {
      versionId: draft.versionId,
      byPartyId: business.parties.operator,
      edit: { lines: [{ lineKey: 'tap', minutes: 75 }] },
    });
    const after = await load(edited.versionId);
    const alone = await load(
      (
        await approveOrEditQuote(t.db, business, {
          versionId: (await drafted({}, ['tap'], [refit])).versionId,
          byPartyId: business.parties.operator,
          edit: { lines: [{ lineKey: 'tap', minutes: 75 }] },
        })
      ).versionId,
    );
    expect(keysOf(after.alternatives)).toEqual(['replace']);
    expect(charged(after)).toEqual(charged(alone));
  });

  // The captain, 3 Dec 2026: only Handy's AI or Ben prices. The option is timed like any line.
  it('takes Ben’s time on the option, and charges for it when the customer keeps it', async () => {
    const draft = await drafted({}, ['tap'], [refit, option]);
    const edit = { lines: [{ lineKey: 'replace', minutes: 240 }] };
    const edited = await approveOrEditQuote(t.db, business, {
      versionId: draft.versionId,
      byPartyId: business.parties.operator,
      edit,
    });
    const after = await load(edited.versionId);
    expect(after.alternatives.map((l) => [l.lineKey, l.minutes])).toEqual([['replace', 240]]);
    // The counted quote is the one it was.
    expect(charged(after)).toEqual(charged(await load((await quoted(refit)).versionId)));
    const adjusted = await t.admin<{ line_key: string; ai_minutes: number; minutes: number }>(
      `select line_key, ai_minutes, minutes from estimate_adjustments where business_id = $1 and job_id = $2`,
      [business.businessId, draft.jobId],
    );
    expect(adjusted).toEqual([{ line_key: 'replace', ai_minutes: 210, minutes: 240 }]);

    const alone = await load(
      (
        await approveOrEditQuote(t.db, business, {
          versionId: (await drafted({}, ['tap'], [{ ...replace }])).versionId,
          byPartyId: business.parties.operator,
          edit,
        })
      ).versionId,
    );
    await decide(edited.versionId, ['refit']);
    expect(charged(await load(edited.versionId))).toEqual(charged(alone));
  });

  it('is reissued with each choice five per cent up, rounded up to the pound', async () => {
    const { versionId } = await quoted(refit, option);
    const alone = await load((await quoted(replace)).versionId);
    await withBusiness(t.db, business, async (scope) =>
      recordQuoteOpened(scope, (await loadQuoteVersion(scope, versionId))!, new Date()),
    );
    const reissued = await reissueQuote(
      t.db,
      business,
      { versionId, by: systemActor('test') },
      new Date(Date.now() + 60 * 24 * 60 * 60 * 1000),
    );
    await decide(reissued.versionId, ['refit']);
    expect((await load(reissued.versionId)).totalPence).toBe(
      Math.ceil((alone.totalPence * 105) / 10_000) * 100,
    );
  });

  it('refuses a draft whose option names no line of its own to replace', async () => {
    await expect(drafted({}, ['tap'], [refit, { ...replace, insteadOf: 'garden' }])).rejects.toBeInstanceOf(
      QuoteEditRejectedError,
    );
    await expect(
      drafted(
        {},
        ['tap'],
        [refit, option, { ...replace, lineKey: 'sand', description: 'Sand the boards', insteadOf: 'refit' }],
      ),
    ).rejects.toBeInstanceOf(QuoteEditRejectedError);
  });
});

describe('what the lines kept cost at a tier', () => {
  it('is the stored price with every line kept, else the tier’s discount off the lines kept, to the pound', async () => {
    const { versionId } = await drafted();
    const version = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, versionId));
    const options = flexOptionsOf(version!.flexOptions)!;
    expect(options.tiers.map((option) => option.tier)).toEqual(['priority', 'pick_a_day', 'flex', 'relax']);
    const flex = options.tiers.find((option) => option.tier === 'flex')!;
    expect(flex.discountBasis).toBe('labour');
    expect(keptTierPrice(options, flex, options.baseTotalPence, 0, true)).toEqual({
      totalPence: flex.totalPence,
      discountPence: flex.discountPence,
      premiumPence: 0,
    });
    // £123.45 kept, £100 of it labour, Flex's published 10% off the labour: £113.45, to the pound £113.
    expect(keptTierPrice(options, flex, 12_345, 10_000, true)).toEqual({
      totalPence: 11_300,
      discountPence: 1_045,
      premiumPence: 0,
    });
    // Nothing off materials: kept lines that are all materials keep their price.
    expect(keptTierPrice(options, flex, 12_345, 0, true)).toEqual({
      totalPence: 12_345,
      discountPence: 0,
      premiumPence: 0,
    });
    const pickADay = options.tiers.find((option) => option.tier === 'pick_a_day')!;
    expect(keptTierPrice(options, pickADay, 12_345, 10_000, true)).toEqual({
      totalPence: 12_345,
      discountPence: 0,
      premiumPence: 0,
    });
    // Priority: 30% of the labour kept, at least £35 and at most £100, whoever the customer is.
    const priority = options.tiers.find((option) => option.tier === 'priority')!;
    expect(priority).toMatchObject({
      premium: { labourBps: 3_000, minPence: 3_500, maxPence: 10_000 },
      premiumLabel: '+30% on labour',
      discountPence: 0,
    });
    expect(priority.totalPence).toBe(options.baseTotalPence + priority.premiumPence);
    expect(keptTierPrice(options, priority, 20_000, 15_000, true)).toEqual({
      totalPence: 24_500,
      discountPence: 0,
      premiumPence: 4_500,
    });
    expect(keptTierPrice(options, priority, 12_345, 0, true)).toMatchObject({ premiumPence: 3_500 });
    expect(keptTierPrice(options, priority, 90_000, 80_000, true)).toMatchObject({ premiumPence: 10_000 });
  });

  it('uses legacy rounding for partial acceptance and recomputed successor options', () => {
    const options = flexOptionsFor(
      DEFAULT_FLEX_CONFIG,
      {
        finalPricePence: 20_110,
        totalMaterialsWithMarginPence: 10_000,
      },
      50,
      {},
      'total',
    );
    const flex = options.tiers.find((option) => option.tier === 'flex')!;
    const legacy: Partial<typeof flex> = { ...flex };
    delete legacy.discountBasis;
    delete legacy.discountLabel;
    const stored = flexOptionsOf({ ...options, tiers: [legacy] })!;
    expect(keptTierPrice(stored, stored.tiers[0]!, 10_055, 55, true)).toEqual({
      totalPence: 9_100,
      discountPence: 955,
      premiumPence: 0,
    });
    expect(keptTierPrice(stored, stored.tiers[0]!, 10_055, 55, false)).toEqual({
      totalPence: 9_050,
      discountPence: 1_005,
      premiumPence: 0,
    });
    const successor = flexOptionsFor(
      DEFAULT_FLEX_CONFIG,
      {
        finalPricePence: 10_055,
        totalMaterialsWithMarginPence: 10_000,
      },
      50,
      {},
      'total',
    );
    expect(successor.tiers.find((option) => option.tier === 'flex')).toMatchObject({
      discountBasis: 'total',
      totalPence: 9_100,
      discountPence: 955,
    });
  });

  it('reads no tiers from a version that offers none, or from what is not their shape', () => {
    expect(flexOptionsOf(null)).toBeNull();
    expect(flexOptionsOf({ tiers: 'flex' })).toBeNull();
    expect(flexOptionsOf({ baseTotalPence: 100, tiers: [{ tier: 'tomorrow' }] })).toEqual({
      baseTotalPence: 100,
      tiers: [],
    });
  });
});
