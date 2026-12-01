/**
 * Customer picks, the pricing side: the guide range and band from the setting, a handyman's own
 * price through the one price writer (refusals, pay at his price, one per handyman), the customer's
 * pick and a lapse, and the quote agent's instant-price verdict with Ben's override. An embedded
 * Postgres; no model is called.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  checkOwnPrice,
  fastTrackPremiumPence,
  judgeInstantPrice as judgeScope,
  priceBand,
} from '@handy-os/domain';
import { paymentPlan, pricedLinesOfQuote } from '@handy-os/money';
import { and, eq } from 'drizzle-orm';
import { listOpenExceptions, QUOTE_FROZEN, raiseConversationHolds, transitionJobStage } from '@handy-os/desk';
import {
  adoptOwnPrice,
  approveForPicks,
  repriceableVersion,
  revisableVersion,
  sameCharge,
  ownPricePayByPound,
  draftAgentQuote,
  PICKS_APPROVER,
  proposeOwnPrice,
  StaleQuoteVersionError,
  withdrawOwnPrice,
  type AgentDraftInput,
} from './price-writer';
import {
  fastTrackLineOf,
  fastTrackOf,
  fixedPriceCoverLineOf,
  fixedPriceCoverOf,
  fixedPriceCoverPence,
  guideRangeOf,
  instantFastTrackPrice,
  instantFeeLinesOf,
  instantPriceOf,
  listOwnPrices,
  overrideInstantPrice,
} from './picks';
import { quotePaymentTerms } from './economics';
import {
  DEFAULT_FAST_TRACK_CONFIG,
  DEFAULT_FIXED_PRICE_COVER_PERCENT,
  loadFastTrackConfig,
  loadFixedPriceCoverPercent,
  loadPriceBandPercent,
  QuotingSettingError,
  setQuotingSetting,
} from './quote-agent-settings';
import { loadQuoteVersion } from './quotes';
import { loadPriceLock, quoteLinkStandingOf, recordQuoteOpened } from './quote-links';
import { ownPriceOf, payOf } from './pay';
import { loadPricingSettings } from './settings';

const TEST = systemActor('test');
const BEN = systemActor('ben-test');
let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  for (const business of [seeded.first, seeded.second]) await addCarpentry(business);
}, 120_000);
afterAll(() => t.close());

/**
 * The seed's handyman puts up shelves as well as doing plumbing, so a job here has someone vetted
 * to take it and Handy's price goes out (`eligibleForJob` in @handy-os/scheduling).
 */
async function addCarpentry(business: SeededBusiness): Promise<void> {
  await withBusiness(t.db, business, async (scope) => {
    const [profile] = await scope.tx
      .update(schema.contractorProfiles)
      .set({ skills: ['plumbing', 'carpentry'] })
      .where(
        and(
          eq(schema.contractorProfiles.businessId, scope.businessId),
          eq(schema.contractorProfiles.partyId, business.parties.contractor),
        ),
      )
      .returning({ id: schema.contractorProfiles.id });
    await appendEvent(scope, {
      type: 'contractor.profile_set',
      actor: TEST,
      subjectId: profile!.id,
      payload: { partyId: business.parties.contractor },
      idempotencyKey: `test:profile:${profile!.id}:carpentry`,
      partyId: business.parties.contractor,
    });
  });
}

async function newJob(business: SeededBusiness): Promise<string> {
  return withBusiness(t.db, business, async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Dripping tap and shelves',
      requestedByPartyId: business.parties.customer,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: TEST,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `test:objective:${objectiveId}`,
    });
    const jobId = randomUUID();
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      customerPartyId: business.parties.customer,
      stage: 'scoping',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: TEST,
      subjectId: jobId,
      payload: { objectiveId, stage: 'scoping' },
      idempotencyKey: `test:job:${jobId}`,
      jobId,
    });
    return jobId;
  });
}

function draftInput(jobId: string, overrides: Partial<AgentDraftInput> = {}): AgentDraftInput {
  return {
    jobId,
    pricedForPartyId: null,
    lines: [
      {
        lineKey: 'line-1',
        description: 'Replace kitchen tap cartridge',
        category: 'plumbing_minor',
        minutes: 90,
        materials: [{ ref: 'sku:MAT-TAP-CART-35', quantity: 1 }],
        confidence: 0.9,
        assumptions: ['The isolation valve works'],
      },
      {
        lineKey: 'line-2',
        description: 'Put up three shelves',
        category: 'carpentry',
        minutes: 120,
        materials: [],
        confidence: 0.9,
        assumptions: ['Brackets supplied by the customer'],
      },
    ],
    openQuestions: [],
    explanation: 'We will replace the worn cartridge and put up your shelves.',
    flexDays: {},
    attemptKey: `test:${jobId}:${randomUUID()}`,
    scopeConfident: true,
    scopeNote: 'A standard cartridge swap and three shelves on brick.',
    ...overrides,
  };
}

const at =
  (business: SeededBusiness) =>
  <T>(work: Parameters<typeof withBusiness<T>>[2]) =>
    withBusiness(t.db, business, work);

describe('the band', () => {
  it('rounds inward to whole pounds and is inclusive', () => {
    expect(priceBand(16_500, 10)).toEqual({ lowPence: 14_900, highPence: 18_100 });
    expect(checkOwnPrice({ handyPricePence: 20_000, pricePence: 18_000, bandPercent: 10 })).toMatchObject({
      ok: true,
      deltaPence: -2_000,
    });
    expect(checkOwnPrice({ handyPricePence: 20_000, pricePence: 22_000, bandPercent: 10 }).ok).toBe(true);
    expect(checkOwnPrice({ handyPricePence: 20_000, pricePence: 22_100, bandPercent: 10 })).toMatchObject({
      ok: false,
      reason: 'above_band',
    });
    expect(checkOwnPrice({ handyPricePence: 20_000, pricePence: 17_900, bandPercent: 10 })).toMatchObject({
      ok: false,
      reason: 'below_band',
    });
    expect(checkOwnPrice({ handyPricePence: 20_000, pricePence: 19_950, bandPercent: 10 })).toMatchObject({
      ok: false,
      reason: 'not_whole_pounds',
    });
  });

  it('is a business setting, 10% by default, written through the quoting setter', async () => {
    const business = seeded.second;
    expect(await at(business)((scope) => loadPriceBandPercent(scope))).toBe(10);
    await at(business)((scope) => setQuotingSetting(scope, 'quoting.price_band_percent', 15, TEST));
    expect(await at(business)((scope) => loadPriceBandPercent(scope))).toBe(15);
    await expect(
      at(business)((scope) => setQuotingSetting(scope, 'quoting.price_band_percent', 80, TEST)),
    ).rejects.toThrow();
    await at(business)((scope) => setQuotingSetting(scope, 'quoting.price_band_percent', 10, TEST));
  });
});

describe('the instant-price verdict', () => {
  it('is the model’s, and the rule only ever takes instant away', () => {
    const sure = {
      lineConfidences: [0.9, 0.85],
      openQuestionImpacts: [] as Array<'high' | 'medium' | 'low'>,
    };
    expect(judgeScope({ modelConfident: true, ...sure })).toEqual({
      instant: true,
      reason: 'confident_scope',
    });
    expect(judgeScope({ modelConfident: false, ...sure })).toEqual({
      instant: false,
      reason: 'model_unsure',
    });
    expect(judgeScope({ modelConfident: true, ...sure, openQuestionImpacts: ['medium'] })).toEqual({
      instant: false,
      reason: 'open_questions',
    });
    expect(judgeScope({ modelConfident: true, ...sure, openQuestionImpacts: ['low'] }).instant).toBe(true);
    expect(judgeScope({ modelConfident: true, ...sure, lineConfidences: [0.9, 0.6] })).toEqual({
      instant: false,
      reason: 'line_unsure',
    });
  });

  it('is recorded on the quote with the draft, for its scope, and Ben may override it', async () => {
    const business = seeded.first;
    const jobId = await newJob(business);
    expect((await at(business)((scope) => instantPriceOf(scope, jobId))).reason).toBe('not_judged');
    await draftAgentQuote(t.db, business, draftInput(jobId));
    const judged = await at(business)((scope) => instantPriceOf(scope, jobId));
    expect(judged).toMatchObject({ instant: true, reason: 'confident_scope', overriddenBy: null });
    expect(judged.note).toMatch(/cartridge/);

    const guide = await at(business)((scope) =>
      overrideInstantPrice(scope, { jobId, instant: false, by: BEN }),
    );
    expect(guide).toMatchObject({ instant: false, reason: 'ben_guide', overriddenBy: BEN });
    const back = await at(business)((scope) =>
      overrideInstantPrice(scope, { jobId, instant: null, by: BEN }),
    );
    expect(back).toMatchObject({ instant: true, reason: 'confident_scope', overriddenBy: null });

    // A new scope is not judged until its own draft is, and Ben's word on the old one lapses.
    await at(business)((scope) => overrideInstantPrice(scope, { jobId, instant: true, by: BEN }));
    await at(business)(async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ scopeVersion: 2 })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: TEST,
        subjectId: jobId,
        payload: { scopeVersion: 2 },
        idempotencyKey: `test:scope:${jobId}:2`,
        jobId,
      });
    });
    expect(await at(business)((scope) => instantPriceOf(scope, jobId))).toMatchObject({
      instant: false,
      reason: 'not_judged',
      scopeVersion: 2,
    });
  });

  it('sells an unclear job at once all the same, checked first (Handy AI always bookable)', async () => {
    const business = seeded.first;
    const jobId = await newJob(business);
    await draftAgentQuote(
      t.db,
      business,
      draftInput(jobId, {
        scopeConfident: false,
        scopeNote: 'The cause of the damp is not known until the bath panel is off.',
        openQuestions: [{ question: 'Is the bath sealant failing?', impact: 'high', field: null }],
      }),
    );
    expect(await at(business)((scope) => instantPriceOf(scope, jobId))).toMatchObject({
      instant: true,
      checkFirst: true,
      reason: 'model_unsure',
    });
  });

  it('keeps a job not judged yet to the guide range, and a confident one is not checked first', async () => {
    const business = seeded.first;
    const jobId = await newJob(business);
    await draftAgentQuote(t.db, business, draftInput(jobId, { scopeConfident: undefined }));
    expect(await at(business)((scope) => instantPriceOf(scope, jobId))).toMatchObject({
      instant: false,
      checkFirst: false,
      reason: 'not_judged',
    });
    const sure = await newJob(business);
    await draftAgentQuote(t.db, business, draftInput(sure));
    expect(await at(business)((scope) => instantPriceOf(scope, sure))).toMatchObject({
      instant: true,
      checkFirst: false,
    });
  });
});

describe('the fixed-price guarantee', () => {
  const business = () => seeded.first;
  const unclearDraft = (jobId: string) =>
    draftInput(jobId, {
      scopeConfident: false,
      openQuestions: [{ question: 'Is the sealant failing?', impact: 'high', field: null }],
    });
  const handyVersion = async (jobId: string) => {
    const range = await at(business())((scope) => guideRangeOf(scope, jobId));
    return (await at(business())((scope) => loadQuoteVersion(scope, range!.versionId)))!;
  };
  const recorded = (jobId: string) =>
    t.admin<{ payload: { coverPence: number } }>(
      `select payload from events where business_id = $1 and job_id = $2 and type = 'quote.fixed_price_cover_set'`,
      [business().businessId, jobId],
    );

  it('is its own setting, 15% by default, to the nearest pound: £204 carries £31', async () => {
    expect(DEFAULT_FIXED_PRICE_COVER_PERCENT).toBe(15);
    expect(await at(seeded.second)((scope) => loadFixedPriceCoverPercent(scope))).toBe(15);
    expect(fixedPriceCoverPence(20_400, 15)).toBe(3_100);
    expect(fixedPriceCoverPence(20_000, 15)).toBe(3_000);
    expect(fixedPriceCoverPence(19_950, 0)).toBe(0);
    for (const bad of [51, -1, 12.5])
      await expect(
        at(seeded.second)((scope) => setQuotingSetting(scope, 'quoting.fixed_price_cover_percent', bad, BEN)),
      ).rejects.toThrow(QuotingSettingError);
  });

  it('prices an unsure job with the guarantee on top: its own fee line, pay and band on the base', async () => {
    const jobId = await newJob(business());
    await draftAgentQuote(t.db, business(), unclearDraft(jobId));
    const range = (await at(business())((scope) => guideRangeOf(scope, jobId)))!;
    const cover = fixedPriceCoverPence(range.handyPricePence, 15);
    expect(cover).toBeGreaterThan(0);
    expect(await at(business())((scope) => fixedPriceCoverOf(scope, jobId))).toBe(cover);
    expect((await recorded(jobId)).map((e) => e.payload)).toEqual([{ coverPence: cover }]);

    const version = await handyVersion(jobId);
    const work = pricedLinesOfQuote(version.lines);
    const line = await at(business())((scope) => fixedPriceCoverLineOf(scope, version, work));
    const rate = work.reduce((top, l) => (l.vatRateBps > top.vatRateBps ? l : top), work[0]!);
    expect(line).toEqual({
      category: 'fixed_price_cover_fee',
      kind: 'fee',
      grossPence: cover,
      vatRate: rate.vatRate,
      vatRateBps: rate.vatRateBps,
    });
    const price = await at(business())((scope) => instantFastTrackPrice(scope, version));
    const terms = await at(business())((scope) => quotePaymentTerms(scope, version.pricing));
    expect(price).toEqual({
      totalPence: range.handyPricePence + cover,
      depositPence: paymentPlan([...work, line!], 'deposit_then_balance', terms).dueOnAcceptancePence,
      premiumPence: null,
      coverPence: cover,
    });

    // His pay stays his share of the base price: the guarantee is Handy's fee, never his labour.
    const { settings } = await at(business())(loadPricingSettings);
    expect(range.handyPricePence).toBe(version.totalPence);
    expect(range.handyPayPence).toBe(payOf(version, settings.handymanLabourSharePercent));
    expect(line!.kind).not.toBe('labour');

    // A handyman's own price, or a price a person approved, never carries it.
    expect(
      await at(business())((scope) =>
        fixedPriceCoverLineOf(
          scope,
          { ...version, approvedBy: partyActor(business().parties.contractor) },
          work,
        ),
      ),
    ).toBeNull();
  });

  it('is fixed once: a later setting or a second visit never moves it', async () => {
    const jobId = await newJob(business());
    await draftAgentQuote(t.db, business(), unclearDraft(jobId));
    const fixed = await at(business())((scope) => fixedPriceCoverOf(scope, jobId));
    await at(business())((scope) => setQuotingSetting(scope, 'quoting.fixed_price_cover_percent', 30, TEST));
    try {
      await at(business())((scope) => overrideInstantPrice(scope, { jobId, instant: false, by: BEN }));
      await at(business())((scope) => overrideInstantPrice(scope, { jobId, instant: null, by: BEN }));
      expect(await at(business())((scope) => fixedPriceCoverOf(scope, jobId))).toBe(fixed);
      expect(await recorded(jobId)).toHaveLength(1);
      const version = await handyVersion(jobId);
      expect((await at(business())((scope) => instantFastTrackPrice(scope, version))).coverPence).toBe(fixed);
    } finally {
      await at(business())((scope) =>
        setQuotingSetting(scope, 'quoting.fixed_price_cover_percent', 15, TEST),
      );
    }
  });

  it('gives way to Ben: guide only sells nothing at once, instant sells the base price unchecked', async () => {
    const jobId = await newJob(business());
    await draftAgentQuote(t.db, business(), unclearDraft(jobId));
    const version = await handyVersion(jobId);
    const work = pricedLinesOfQuote(version.lines);

    const guide = await at(business())((scope) =>
      overrideInstantPrice(scope, { jobId, instant: false, by: BEN }),
    );
    expect(guide).toMatchObject({ instant: false, checkFirst: false, reason: 'ben_guide' });
    expect(await at(business())((scope) => instantFeeLinesOf(scope, version, work))).toEqual([]);

    const sold = await at(business())((scope) =>
      overrideInstantPrice(scope, { jobId, instant: true, by: BEN }),
    );
    expect(sold).toMatchObject({ instant: true, checkFirst: false, reason: 'ben_instant' });
    expect(await at(business())((scope) => fixedPriceCoverLineOf(scope, version, work))).toBeNull();
    expect(await at(business())((scope) => instantFastTrackPrice(scope, version))).toMatchObject({
      totalPence: version.totalPence,
      coverPence: null,
    });
  });

  it('is never set on a job Ben sells at once before any verdict, nor on a confident one', async () => {
    const manual = await newJob(business());
    await draftAgentQuote(t.db, business(), draftInput(manual, { scopeConfident: undefined }));
    await at(business())((scope) => overrideInstantPrice(scope, { jobId: manual, instant: true, by: BEN }));
    expect(await at(business())((scope) => fixedPriceCoverOf(scope, manual))).toBeNull();
    const sure = await newJob(business());
    await draftAgentQuote(t.db, business(), draftInput(sure));
    expect(await at(business())((scope) => fixedPriceCoverOf(scope, sure))).toBeNull();
  });
});

describe('a handyman’s own price', () => {
  it('stands beside Handy’s price inside the band, pays his share of his price, and is picked', async () => {
    const business = seeded.first;
    const dev = business.parties.contractor;
    const joel = business.parties.vatContractor;
    const jobId = await newJob(business);
    await draftAgentQuote(t.db, business, draftInput(jobId));
    const range = (await at(business)((scope) => guideRangeOf(scope, jobId)))!;
    expect(range.bandPercent).toBe(10);
    expect(range.lowPence).toBeLessThan(range.handyPricePence);
    expect(range.highPence).toBeGreaterThan(range.handyPricePence);
    const handy = range.handyPricePence;
    const fivePercent = (p: number) => Math.round((handy * (100 + p)) / 100 / 100) * 100;

    const above = await at(business)((scope) =>
      proposeOwnPrice(scope, {
        jobId,
        handymanPartyId: dev,
        pricePence: range.highPence + 100,
        by: partyActor(dev),
      }),
    );
    expect(above).toMatchObject({ ok: false, reason: 'above_band', band: { highPence: range.highPence } });

    const devOffer = await at(business)((scope) =>
      proposeOwnPrice(scope, {
        jobId,
        handymanPartyId: dev,
        pricePence: fivePercent(-5),
        by: partyActor(dev),
      }),
    );
    if (!devOffer.ok) throw new Error(`refused: ${devOffer.reason}`);
    expect(devOffer.totalPence).toBe(fivePercent(-5));
    expect(devOffer.payPence).toBeLessThan(range.handyPayPence);

    const version = (await at(business)((scope) => loadQuoteVersion(scope, devOffer.versionId)))!;
    expect(version.status).toBe('proposed');
    expect(version.pricedFor).toBe(partyActor(dev));
    expect(version.lines.reduce((sum, line) => sum + line.linePence, 0)).toBe(fivePercent(-5));
    expect(ownPriceOf(version.pricing)?.handyPricePence).toBe(handy);
    // Handy's price still stands for everyone else.
    expect((await at(business)((scope) => guideRangeOf(scope, jobId)))?.handyPricePence).toBe(handy);

    // His second price replaces his first.
    const devAgain = await at(business)((scope) =>
      proposeOwnPrice(scope, {
        jobId,
        handymanPartyId: dev,
        pricePence: fivePercent(-3),
        by: partyActor(dev),
      }),
    );
    if (!devAgain.ok) throw new Error('refused');
    const joelOffer = await at(business)((scope) =>
      proposeOwnPrice(scope, {
        jobId,
        handymanPartyId: joel,
        pricePence: fivePercent(5),
        by: partyActor(joel),
      }),
    );
    if (!joelOffer.ok) throw new Error(`refused: ${joelOffer.reason}`);
    expect(joelOffer.payPence).toBeGreaterThan(range.handyPayPence);
    const standing = await at(business)((scope) => listOwnPrices(scope, jobId));
    expect(standing.map((s) => s.versionId)).toEqual([devAgain.versionId, joelOffer.versionId]);

    // She picks Joel: his price stands, Handy's and Dev's do not.
    await at(business)((scope) =>
      adoptOwnPrice(scope, { versionId: joelOffer.versionId, by: partyActor(business.parties.customer) }),
    );
    const picked = (await at(business)((scope) => loadQuoteVersion(scope, joelOffer.versionId)))!;
    expect(picked.status).toBe('approved');
    const { settings } = await at(business)((scope) => loadPricingSettings(scope));
    expect(payOf(picked, settings.handymanLabourSharePercent)).toBe(joelOffer.payPence);
    expect((await at(business)((scope) => loadQuoteVersion(scope, devAgain.versionId)))?.status).toBe(
      'superseded',
    );
    expect((await at(business)((scope) => loadQuoteVersion(scope, range.versionId)))?.status).toBe(
      'superseded',
    );
    expect(await at(business)((scope) => listOwnPrices(scope, jobId))).toEqual([]);
    // Withdrawing a price that no longer stands does nothing.
    expect(
      await at(business)((scope) => withdrawOwnPrice(scope, { versionId: devAgain.versionId, by: TEST })),
    ).toEqual({ withdrawn: false });
  });

  it('shows his pay at every whole pound of the band, as his offer would be written', async () => {
    const business = seeded.first;
    const dev = business.parties.contractor;
    const jobId = await newJob(business);
    await draftAgentQuote(t.db, business, draftInput(jobId));
    const range = (await at(business)((scope) => guideRangeOf(scope, jobId)))!;
    const shown = (await at(business)((scope) =>
      ownPricePayByPound(scope, { jobId, handymanPartyId: dev }),
    ))!;
    expect(shown).toMatchObject({ minPence: range.lowPence, maxPence: range.highPence });
    expect(shown.payByPound).toHaveLength((range.highPence - range.lowPence) / 100 + 1);
    // More to the customer is never less for him.
    for (let i = 1; i < shown.payByPound.length; i++)
      expect(shown.payByPound[i]).toBeGreaterThanOrEqual(shown.payByPound[i - 1]!);
    // What he is shown is what his offer pays, at the low end, the top and in between.
    for (const index of [0, Math.floor(shown.payByPound.length / 2), shown.payByPound.length - 1]) {
      const pricePence = shown.minPence + index * 100;
      const offer = await at(business)((scope) =>
        proposeOwnPrice(scope, { jobId, handymanPartyId: dev, pricePence, by: partyActor(dev) }),
      );
      if (!offer.ok) throw new Error(`refused at ${pricePence}: ${offer.reason}`);
      expect(offer.payPence, `pay at ${pricePence}`).toBe(shown.payByPound[index]);
    }
    expect(
      await at(business)((scope) => ownPricePayByPound(scope, { jobId: randomUUID(), handymanPartyId: dev })),
    ).toBeNull();
  });

  it('lapses, and is refused against a price that has changed or a job with none', async () => {
    const business = seeded.first;
    const dev = business.parties.contractor;
    const noPrice = await newJob(business);
    expect(
      await at(business)((scope) =>
        proposeOwnPrice(scope, {
          jobId: noPrice,
          handymanPartyId: dev,
          pricePence: 10_000,
          by: partyActor(dev),
        }),
      ),
    ).toEqual({ ok: false, reason: 'no_handy_price', band: null });

    const jobId = await newJob(business);
    const first = await draftAgentQuote(t.db, business, draftInput(jobId));
    const range = (await at(business)((scope) => guideRangeOf(scope, jobId)))!;
    const offer = await at(business)((scope) =>
      proposeOwnPrice(scope, {
        jobId,
        handymanPartyId: dev,
        pricePence: range.handyPricePence,
        by: partyActor(dev),
      }),
    );
    if (!offer.ok) throw new Error('refused');
    expect(
      await at(business)((scope) => withdrawOwnPrice(scope, { versionId: offer.versionId, by: TEST })),
    ).toEqual({ withdrawn: true });
    expect((await at(business)((scope) => loadQuoteVersion(scope, offer.versionId)))?.status).toBe(
      'declined',
    );

    // Handy's price is redrafted after he priced it: his price cannot be picked.
    const second = await at(business)((scope) =>
      proposeOwnPrice(scope, {
        jobId,
        handymanPartyId: dev,
        pricePence: range.lowPence,
        by: partyActor(dev),
      }),
    );
    if (!second.ok) throw new Error('refused');
    await draftAgentQuote(
      t.db,
      business,
      draftInput(jobId, { sourceVersionId: first.versionId, attemptKey: `test:${jobId}:redraft` }),
    );
    await expect(
      at(business)((scope) => adoptOwnPrice(scope, { versionId: second.versionId, by: TEST })),
    ).rejects.toBeInstanceOf(StaleQuoteVersionError);
  });
});

describe('Handy’s price goes out with nobody approving it', () => {
  const queued = async (business: SeededBusiness, versionId: string) =>
    t.admin<{ type: string; payload: { versionId: string } }>(
      `select type, payload from queue.jobs where business_id = $1 and payload->>'versionId' = $2`,
      [business.businessId, versionId],
    );

  it('approves the draft as the system on a job nobody holds and queues its link, confident or not', async () => {
    const business = seeded.second;
    for (const scopeConfident of [true, false]) {
      const jobId = await newJob(business);
      const drafted = await draftAgentQuote(
        t.db,
        business,
        draftInput(jobId, {
          scopeConfident,
          ...(scopeConfident
            ? {}
            : { openQuestions: [{ question: 'Is the sealant failing?', impact: 'high', field: null }] }),
        }),
      );
      const version = await at(business)((scope) => loadQuoteVersion(scope, drafted.versionId));
      expect(version).toMatchObject({ status: 'approved', approvedBy: PICKS_APPROVER });
      expect((version!.pricing as { picksSend?: boolean }).picksSend).toBe(true);
      const work = (await queued(business, drafted.versionId)).map((job) => job.type);
      expect(work).toContain('quote.send_link');
      expect(work).not.toContain('offer.start');
      // Handy AI always bookable: sold at once either way, an unsure scope checked first.
      expect(await at(business)((scope) => instantPriceOf(scope, jobId))).toMatchObject({
        instant: true,
        checkFirst: !scopeConfident,
      });
    }
  });

  it('holds it on Ben’s card while no vetted handyman does all the job’s trades', async () => {
    const business = seeded.second;
    const jobId = await newJob(business);
    const input = draftInput(jobId);
    const drafted = await draftAgentQuote(t.db, business, {
      ...input,
      lines: input.lines.map((line, index) =>
        index === 1 ? { ...line, category: 'tiling' as const } : line,
      ),
    });
    const version = await at(business)((scope) => loadQuoteVersion(scope, drafted.versionId));
    expect(version).toMatchObject({ status: 'draft', approvedBy: null });
    expect((await queued(business, drafted.versionId)).map((job) => job.type)).not.toContain(
      'quote.send_link',
    );
    expect(
      (await at(business)(listOpenExceptions))
        .filter((card) => card.jobId === jobId)
        .map((card) => [card.kind, card.reason]),
    ).toEqual([['unassigned', 'nobody_to_offer']]);
  });

  it('is refused by the database without its recorded authorization', async () => {
    const business = seeded.second;
    const jobId = await newJob(business);
    const drafted = await draftAgentQuote(t.db, business, draftInput(jobId));
    // Its approval by `agent:picks` stands only with its recorded authorization.
    const refused = await t
      .admin(`update quote_versions set pricing = pricing - 'picksSend' where id = $1`, [drafted.versionId])
      .then(
        () => '',
        (error: Error) => error.message,
      );
    expect(refused).toMatch(/quote_versions_approver_check/);
    expect(await at(business)((scope) => approveForPicks(scope, drafted.versionId))).toBe(true);
  });
});

describe('fast-track', () => {
  const business = () => seeded.first;
  const setFastTrack = (mode: 'off' | 'on', premiumBps = 1000) =>
    at(business())((scope) => setQuotingSetting(scope, 'quoting.fast_track', { mode, premiumBps }, BEN));
  const handyVersion = async (jobId: string) => {
    const range = await at(business())((scope) => guideRangeOf(scope, jobId));
    return at(business())((scope) => loadQuoteVersion(scope, range!.versionId));
  };
  const recorded = (jobId: string) =>
    t.admin<{ payload: { premiumBps: number } }>(
      `select payload from events where business_id = $1 and job_id = $2 and type = 'quote.fast_track_set'`,
      [business().businessId, jobId],
    );

  it('is off with a 10% premium by default, and refuses a value out of range', async () => {
    expect(DEFAULT_FAST_TRACK_CONFIG).toEqual({ mode: 'off', premiumBps: 1000 });
    expect(await at(seeded.second)((scope) => loadFastTrackConfig(scope))).toEqual({
      mode: 'off',
      premiumBps: 1000,
    });
    for (const bad of [
      { mode: 'on', premiumBps: 5001 },
      { mode: 'on', premiumBps: -1 },
      { mode: 'on', premiumBps: 10.5 },
      { mode: 'test', premiumBps: 1000 },
    ])
      await expect(
        at(seeded.second)((scope) => setQuotingSetting(scope, 'quoting.fast_track', bad as never, BEN)),
      ).rejects.toThrow(QuotingSettingError);
  });

  it('sells nothing fast-track while off: the instant price is the base price, and stays so once on', async () => {
    await setFastTrack('off');
    const jobId = await newJob(business());
    await draftAgentQuote(t.db, business(), draftInput(jobId));
    expect(await at(business())((scope) => fastTrackOf(scope, jobId))).toBeNull();
    const version = (await handyVersion(jobId))!;
    const base = {
      totalPence: version.totalPence,
      depositPence: version.depositPence,
      premiumPence: null,
      coverPence: null,
    };
    expect(await at(business())((scope) => instantFastTrackPrice(scope, version))).toEqual(base);
    // Turned on later, a job already on sale at its price keeps it, even when Ben sells it at once again.
    await setFastTrack('on');
    await at(business())((scope) => overrideInstantPrice(scope, { jobId, instant: true, by: BEN }));
    expect(await at(business())((scope) => fastTrackOf(scope, jobId))).toBeNull();
    expect(await at(business())((scope) => instantFastTrackPrice(scope, version))).toEqual(base);
    await setFastTrack('off');
  });

  it('sells an instant job fast-track once on: the premium its own fee line, pay and band on the base', async () => {
    await setFastTrack('on', 1000);
    const jobId = await newJob(business());
    await draftAgentQuote(t.db, business(), draftInput(jobId));
    expect(await at(business())((scope) => fastTrackOf(scope, jobId))).toEqual({ premiumBps: 1000 });
    expect((await recorded(jobId)).map((e) => e.payload)).toEqual([{ premiumBps: 1000 }]);

    const version = (await handyVersion(jobId))!;
    const premium = fastTrackPremiumPence(version.totalPence, 1000);
    expect(premium).toBeGreaterThan(0);
    const work = pricedLinesOfQuote(version.lines);
    const fee = await at(business())((scope) => fastTrackLineOf(scope, version, work));
    expect(fee).toMatchObject({ category: 'fast_track_fee', kind: 'fee', grossPence: premium });
    const price = await at(business())((scope) => instantFastTrackPrice(scope, version));
    const terms = await at(business())((scope) => quotePaymentTerms(scope, version.pricing));
    expect(price).toEqual({
      totalPence: version.totalPence + premium,
      depositPence: paymentPlan([...work, fee!], 'deposit_then_balance', terms).dueOnAcceptancePence,
      premiumPence: premium,
      coverPence: null,
    });

    // The handymen's band and his pay stay on the base price: Handy keeps the premium.
    const range = (await at(business())((scope) => guideRangeOf(scope, jobId)))!;
    expect(range.handyPricePence).toBe(version.totalPence);
    // The band is on labour only: the materials in the price do not move with it.
    expect(range).toMatchObject(
      priceBand(version.totalPence, await at(business())(loadPriceBandPercent), version.materialsPence),
    );
    const { settings } = await at(business())(loadPricingSettings);
    expect(range.handyPayPence).toBe(payOf(version, settings.handymanLabourSharePercent));

    // Fixed: a later setting moves neither the premium nor the price.
    await setFastTrack('off', 3000);
    expect(await at(business())((scope) => fastTrackOf(scope, jobId))).toEqual({ premiumBps: 1000 });
    expect(await at(business())((scope) => instantFastTrackPrice(scope, version))).toEqual(price);
    await at(business())((scope) => overrideInstantPrice(scope, { jobId, instant: true, by: BEN }));
    expect(await recorded(jobId)).toHaveLength(1);

    // Ben keeping it to the guide range takes the premium away with the instant price.
    await at(business())((scope) => overrideInstantPrice(scope, { jobId, instant: false, by: BEN }));
    expect(await at(business())((scope) => fastTrackLineOf(scope, version, work))).toBeNull();
  });

  it('never adds a premium to a price a handyman or a person approved; an unclear job carries both fees', async () => {
    await setFastTrack('on', 1000);
    const jobId = await newJob(business());
    await draftAgentQuote(t.db, business(), draftInput(jobId));
    const version = (await handyVersion(jobId))!;
    const work = pricedLinesOfQuote(version.lines);
    expect(
      await at(business())((scope) =>
        fastTrackLineOf(scope, { ...version, approvedBy: partyActor(business().parties.contractor) }, work),
      ),
    ).toBeNull();
    const unclear = await newJob(business());
    await draftAgentQuote(
      t.db,
      business(),
      draftInput(unclear, {
        scopeConfident: false,
        openQuestions: [{ question: 'Is the sealant failing?', impact: 'high', field: null }],
      }),
    );
    // Handy AI always bookable: an unclear job is sold at once too, fast-track on the work and the
    // fixed-price guarantee on top.
    expect(await at(business())((scope) => fastTrackOf(scope, unclear))).toEqual({ premiumBps: 1000 });
    const unclearVersion = (await handyVersion(unclear))!;
    const unclearWork = pricedLinesOfQuote(unclearVersion.lines);
    const fees = await at(business())((scope) => instantFeeLinesOf(scope, unclearVersion, unclearWork));
    expect(fees.map((fee) => fee.category)).toEqual(['fast_track_fee', 'fixed_price_cover_fee']);
    expect(fees[0]!.grossPence).toBe(fastTrackPremiumPence(unclearVersion.totalPence, 1000));
    const range = (await at(business())((scope) => guideRangeOf(scope, unclear)))!;
    expect(fees[1]!.grossPence).toBe(fixedPriceCoverPence(range.handyPricePence, 15));
    await setFastTrack('off');
  });
});

describe('a re-price after the customer changed the work (the founder, 24 Nov 2026)', () => {
  const business = () => seeded.second;
  const versionsOf = (jobId: string) =>
    t.admin<{ id: string; status: string; version_no: number }>(
      `select v.id, v.status, v.version_no from quote_versions v
         join quotes q on q.business_id = v.business_id and q.id = v.quote_id
        where q.job_id = $1 order by v.version_no`,
      [jobId],
    );

  it('keeps the standing version, its price lock and its events when the redraft charges the same', async () => {
    const jobId = await newJob(business());
    const first = await draftAgentQuote(t.db, business(), draftInput(jobId));
    const standing = (await at(business())((scope) => loadQuoteVersion(scope, first.versionId)))!;
    expect(await at(business())((scope) => repriceableVersion(scope, jobId))).toMatchObject({
      versionId: first.versionId,
    });
    // Handy's own price is re-priced, never revised for a handyman (the captain, 30 Nov 2026).
    expect(await at(business())((scope) => revisableVersion(scope, jobId))).toBeNull();
    const lock = await at(business())((scope) => recordQuoteOpened(scope, standing));
    expect(lock.state).toBe('live');
    const eventsBefore = await t.admin<{ n: number }>(
      'select count(*)::int as n from events where job_id = $1',
      [jobId],
    );

    // The same work said differently: the wording of a line is not a charge.
    const input = draftInput(jobId);
    const again = await draftAgentQuote(t.db, business(), {
      ...input,
      lines: input.lines.map((line) => ({ ...line, description: `${line.description} (customer supplies)` })),
      attemptKey: `${jobId}:redraft:${first.versionId}`,
      sourceVersionId: first.versionId,
      keepIfUnchanged: true,
    });

    expect(again).toMatchObject({ versionId: first.versionId, created: false, unchanged: true });
    expect(await versionsOf(jobId)).toEqual([
      expect.objectContaining({ id: first.versionId, status: 'approved' }),
    ]);
    expect(await at(business())((scope) => loadPriceLock(scope, first.versionId))).toMatchObject({
      state: 'live',
      lockedUntil: lock.lockedUntil,
    });
    // Nothing was written: no supersession, no closed checkout, no new event on the job.
    expect(
      await t.admin<{ n: number }>('select count(*)::int as n from events where job_id = $1', [jobId]),
    ).toEqual(eventsBefore);
    expect(await at(business())((scope) => quoteLinkStandingOf(scope, jobId))).toMatchObject({
      standing: 'open',
      versionId: first.versionId,
    });
  });

  it('replaces the standing version, approved as Handy’s price is, when the redraft charges differently', async () => {
    const jobId = await newJob(business());
    const first = await draftAgentQuote(t.db, business(), draftInput(jobId));
    const standing = (await at(business())((scope) => loadQuoteVersion(scope, first.versionId)))!;
    await at(business())((scope) => recordQuoteOpened(scope, standing));

    const input = draftInput(jobId);
    const again = await draftAgentQuote(t.db, business(), {
      ...input,
      lines: input.lines.map((line, index) => (index === 0 ? { ...line, minutes: line.minutes + 60 } : line)),
      attemptKey: `${jobId}:redraft:${first.versionId}`,
      sourceVersionId: first.versionId,
      keepIfUnchanged: true,
    });

    expect(again).toMatchObject({ created: true });
    expect(again.unchanged).toBeUndefined();
    expect(again.versionId).not.toBe(first.versionId);
    const replaced = (await at(business())((scope) => loadQuoteVersion(scope, again.versionId)))!;
    expect(replaced).toMatchObject({
      status: 'approved',
      approvedBy: PICKS_APPROVER,
      supersedesVersionId: first.versionId,
    });
    expect(replaced.totalPence).toBeGreaterThan(standing.totalPence);
    expect(sameCharge(standing, replaced)).toBe(false);
    expect((await versionsOf(jobId)).map((v) => v.status)).toEqual(['superseded', 'approved']);
    // A price lock holds one version's price: the new version's starts when she next opens it.
    expect(await at(business())((scope) => loadPriceLock(scope, again.versionId))).toMatchObject({
      state: 'unopened',
    });
    const queued = await t.admin<{ type: string }>(
      `select type from queue.jobs where business_id = $1 and payload->>'versionId' = $2`,
      [business().businessId, again.versionId],
    );
    expect(queued.map((job) => job.type)).toContain('quote.send_link');
  });

  it('names no version to re-price once a person stands behind the quote or the job is booked', async () => {
    const jobId = await newJob(business());
    await draftAgentQuote(t.db, business(), draftInput(jobId));
    await at(business())(async (scope) => {
      for (const to of ['quoted', 'accepted'] as const) {
        const [job] = await scope.tx
          .select({ stage: schema.jobs.stage })
          .from(schema.jobs)
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
        if (job!.stage !== to) await transitionJobStage(scope, { jobId, to, by: TEST, evidence: 'test' });
      }
    });
    expect(await at(business())((scope) => repriceableVersion(scope, jobId))).toBeNull();
    expect(await at(business())((scope) => quoteLinkStandingOf(scope, jobId))).toMatchObject({
      standing: 'accepted',
    });
    expect(await at(business())((scope) => repriceableVersion(scope, randomUUID()))).toBeNull();
  });
});

describe('Ben’s card for a quote frozen by a change held for a person (the founder, 24 Nov 2026)', () => {
  const business = () => seeded.second;
  const cardsOf = async (jobId: string) =>
    (await at(business())(listOpenExceptions))
      .filter((card) => card.jobId === jobId)
      .map((card) => ({ reason: card.reason, urgency: card.urgency, kind: card.kind }));
  const hold = (jobId: string, held: { id: string; reason: string }[], released: typeof held = []) =>
    at(business())((scope) =>
      raiseConversationHolds(scope, {
        jobId,
        conversationId: business().conversationId,
        held: held.map((item) => ({ ...item, exception: null, asked: 'words' })),
        released: released.map((item) => ({ itemId: item.id, reason: item.reason })),
        by: TEST,
      }),
    );

  it('says the quote is frozen with a customer waiting to book, once a job, and clears when the item is released', async () => {
    const jobId = await newJob(business());
    await draftAgentQuote(t.db, business(), draftInput(jobId));
    const first = { id: `held_${randomUUID()}`, reason: `scope_changed:${randomUUID()}: possible amendment` };
    const second = {
      id: `held_${randomUUID()}`,
      reason: `scope_changed:${randomUUID()}: possible amendment`,
    };
    const other = { id: `held_${randomUUID()}`, reason: 'to ben, pricing: asks for instalments' };

    await hold(jobId, [first, second, other]);
    await hold(jobId, [first, second, other]);
    // One frozen-quote card a job, ranked above an ordinary held message; the other hold keeps its own.
    expect((await cardsOf(jobId)).sort((a, b) => b.urgency - a.urgency)).toEqual([
      { reason: QUOTE_FROZEN.reason, urgency: 80, kind: 'held' },
      { reason: 'communication_unresolved_hold', urgency: 60, kind: 'held' },
    ]);

    // Released, the quote is open again and the card clears by itself; the item still held takes it up.
    await hold(jobId, [second, other], [first]);
    expect((await cardsOf(jobId)).filter((card) => card.reason === QUOTE_FROZEN.reason)).toHaveLength(1);
    await hold(jobId, [other], [second]);
    expect((await cardsOf(jobId)).map((card) => card.reason)).toEqual(['communication_unresolved_hold']);
  });

  it('stays an ordinary held message on a job whose customer has no quote to book', async () => {
    const jobId = await newJob(business());
    const item = { id: `held_${randomUUID()}`, reason: `scope_changed:${randomUUID()}: possible amendment` };
    await hold(jobId, [item]);
    expect(await cardsOf(jobId)).toEqual([
      { reason: 'communication_unresolved_hold', urgency: 60, kind: 'held' },
    ]);
  });
});
