/**
 * Changing a founder setting from the settings page: the settings that can be changed in the app
 * (`FOUNDER_SETTING_EDITS`), each read as the page edits it, held to its guardrails, previewed with
 * nothing written, and saved through its owning package's setter (and so the one settings writer).
 *
 * A change goes live only after its preview (the captain's answer D1 of 25 Oct 2026): the preview
 * re-prices recent quotes through the price rules where the change moves a price, and returns a key
 * made from the setting, the value asked for and the value it replaces. A save must bring that key,
 * so it is the value that was previewed, over the value that was there when it was.
 *
 * Co-sign persistence and eligibility are documented in packages/desk/README.md under
 * "Founder setting changes waiting for a co-sign".
 */
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  areaSummaryWords,
  districtWords,
  callRuleWords,
  cancellationWords,
  emojiRuleWords,
  QUOTE_CALL_LINE,
  QUOTE_PAGE_EXPERIMENT_NAMES,
  QUOTE_PAGE_TEST_WORDS,
  WEBSITE_PAGE_TESTS,
  WEBSITE_PAGE_TEST_WORDS,
  isProfileReviewUrl,
  FOUNDER_SETTING_EDITS,
  FOUNDER_SETTINGS,
  refundAssignee,
  type Actor,
  type FounderSettingEdit,
  type FounderSettingEditId,
  type FounderSettingPreview,
} from '@handy-os/contracts';
import { lowestSpamTagFloorOf, setSpamTagFloor, spamTagFloorOf } from '@handy-os/comms';
import { schema, type BusinessScope } from '@handy-os/db';
import {
  growthDraftingOn,
  isOpenableReviewUrl,
  readGooglePlaceId,
  readReviewUrl,
  reviewWords,
  setGrowthDrafting,
  setTregCapUsd,
  tregCapUsd,
  setReviewUrl,
} from '@handy-os/orchestration';
import {
  closeProposal,
  lockProposal,
  proposeSettingChange,
  readCancellationPolicy,
  readHouseRules,
  readRefundLimit,
  readServiceAreas,
  refundedOnJob,
  setCancellationPolicy,
  setHouseRule,
  readTailoring,
  setRefundLimit,
  setTailoring,
  setServiceAreas,
  type CosignSigner,
} from '@handy-os/desk';
import {
  ALLOCATION_SETTING_KEYS,
  jobsNobodyCouldTake,
  readAllocationSettings,
  setAllocationSetting,
} from '@handy-os/orchestration';
import { depositFor, loadPaymentTerms, paymentPlan, paymentTermsOf, pricedLine } from '@handy-os/money';
import {
  flexTierPrices,
  labourAtRate,
  priceAtRateCard,
  serviceOptionPence,
  PRICE_FACTOR_PIPELINE,
  replayPriceFactors,
  serviceAreaProblems,
  type PriceFactorBasis,
} from '@handy-os/domain';
import {
  loadEmergencyRate,
  loadFlexConfig,
  loadPriceCard,
  loadPricingSettings,
  loadQuotePageConfig,
  loadWebsiteTestsConfig,
  loadServiceOptionsConfig,
  loadWelcomeGiftConfig,
  setPricingSetting,
  setQuotingSetting,
  tvMountMinimumPence,
} from '@handy-os/quoting';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { loadJobs } from './views/jobs';

const { exceptions, quotes, quoteVersions } = schema;

/** A change the guardrails refuse, in words the founder reads. */
export class SettingEditRefused extends Error {
  constructor(readonly reasons: string[]) {
    super(reasons.join(' '));
    this.name = 'SettingEditRefused';
  }
}

/** The preview a save brought is not the preview of this value over the setting as it now stands. */
export class StalePreviewError extends Error {
  constructor() {
    super('the setting changed, or the value is not the one previewed: preview it again');
    this.name = 'StalePreviewError';
  }
}

const pounds = (pence: number) => (pence % 100 === 0 ? `£${pence / 100}` : `£${(pence / 100).toFixed(2)}`);
const RECENT_QUOTES = 20;

type Change = FounderSettingPreview['changes'][number];
type Quote = FounderSettingPreview['quotes'][number];

interface Editable<K extends FounderSettingEditId> {
  current(scope: BusinessScope): Promise<FounderSettingEdit<K>>;
  dependencies?(scope: BusinessScope): Promise<unknown>;
  /** Guardrails beyond the shape: what the value cannot be, given what it is now. */
  check(edit: FounderSettingEdit<K>, current: FounderSettingEdit<K>, dependencies?: unknown): string[];
  changes(before: FounderSettingEdit<K>, after: FounderSettingEdit<K>): Change[];
  effects?(scope: BusinessScope, edit: FounderSettingEdit<K>): Promise<{ quotes: Quote[]; notes: string[] }>;
  /** `cosignedBy` is the person who co-signed it, where the setting needs a co-sign. */
  apply(
    scope: BusinessScope,
    edit: FounderSettingEdit<K>,
    by: Actor,
    reason: string | null,
    cosignedBy?: Actor | null,
  ): Promise<void>;
}

const changed = (label: string, before: string, after: string): Change[] =>
  before === after ? [] : [{ label, before, after }];

/** The latest version of each of the business's recent quotes, priced by the price rules, with its basis. */
async function recentPricedQuotes(scope: BusinessScope) {
  const rows = await scope.tx
    .selectDistinctOn([quoteVersions.quoteId], {
      jobId: quotes.jobId,
      createdAt: quotes.createdAt,
      pricing: quoteVersions.pricing,
    })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(and(eq(quoteVersions.businessId, scope.businessId), sql`${quoteVersions.pricing} ? 'factorBasis'`))
    .orderBy(quoteVersions.quoteId, desc(quoteVersions.versionNo));
  const recent = rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, RECENT_QUOTES);
  const jobs = await loadJobs(
    scope,
    recent.map((row) => row.jobId),
  );
  return recent.flatMap((row) => {
    const basis = (row.pricing as { factorBasis?: PriceFactorBasis }).factorBasis;
    const title = jobs.get(row.jobId)?.card.title;
    return basis && basis.pipeline === PRICE_FACTOR_PIPELINE && title ? [{ title, basis }] : [];
  });
}

const priceCard: Editable<'price_card'> = {
  async current(scope) {
    const card = await loadPriceCard(scope);
    const emergency = await loadEmergencyRate(scope);
    return {
      hourlyPence: card.hourlyPence,
      minimumChargePence: card.minimumChargePence,
      materialsMarkupPercent: card.materialsMarkupBps / 100,
      tvMountMinimumPence: tvMountMinimumPence(card),
      emergency: emergency
        ? { hourlyPence: emergency.hourlyPence, minimumChargePence: emergency.minimumChargePence }
        : null,
    };
  },
  check(edit, current) {
    const refused: string[] = [];
    if (current.emergency && !edit.emergency)
      refused.push('An emergency rate, once set, can be changed but not taken off.');
    if (edit.emergency && edit.emergency.hourlyPence < edit.hourlyPence)
      refused.push('The emergency hourly rate cannot be below the standard one.');
    return refused;
  },
  changes(before, after) {
    const rate = (e: FounderSettingEdit<'price_card'>['emergency']) =>
      e ? `${pounds(e.hourlyPence)} an hour, ${pounds(e.minimumChargePence)} minimum` : 'not set';
    return [
      ...changed('Hourly rate', pounds(before.hourlyPence), pounds(after.hourlyPence)),
      ...changed('Minimum charge', pounds(before.minimumChargePence), pounds(after.minimumChargePence)),
      ...changed('Materials markup', `${before.materialsMarkupPercent}%`, `${after.materialsMarkupPercent}%`),
      ...changed(
        'TV mounting minimum',
        pounds(before.tvMountMinimumPence),
        pounds(after.tvMountMinimumPence),
      ),
      ...changed('Emergency rate', rate(before.emergency), rate(after.emergency)),
    ];
  },
  async effects(scope, edit) {
    const quotes = (await recentPricedQuotes(scope)).map(({ title, basis }) => ({
      title,
      beforePence: replayPriceFactors(basis).totalPence,
      afterPence: replayPriceFactors({
        ...basis,
        // A basis holds each line's minimum as it was priced, so the new one is put on the line.
        lines: basis.lines.map((line) =>
          line.category === 'tv_mounting'
            ? { ...line, categoryMinimumPence: edit.tvMountMinimumPence }
            : line,
        ),
        card: {
          ...basis.card,
          hourlyPence: edit.hourlyPence,
          minimumChargePence: edit.minimumChargePence,
          materialsMarkupBps: edit.materialsMarkupPercent * 100,
        },
      }).totalPence,
    }));
    const current = await this.current(scope);
    if (!quotes.length) {
      const workedPrice = (card: FounderSettingEdit<'price_card'>) =>
        priceAtRateCard(
          [
            {
              key: 'worked',
              minutes: 120,
              materials: [{ ref: 'worked', quantity: 1, unitCostPence: 4_000 }],
            },
          ],
          { ...card, materialsMarkupBps: card.materialsMarkupPercent * 100 },
        ).totalPence;
      quotes.push({
        title: 'Worked quote: two hours of labour and £40 of materials',
        beforePence: workedPrice(current),
        afterPence: workedPrice(edit),
      });
    }
    if (edit.tvMountMinimumPence !== current.tvMountMinimumPence) {
      const card = await loadPriceCard(scope);
      const oneHour = (value: FounderSettingEdit<'price_card'>) =>
        Math.max(
          labourAtRate(60, card.categoryHourlyPence.tv_mounting ?? value.hourlyPence),
          value.tvMountMinimumPence,
          value.minimumChargePence,
        );
      quotes.push({
        title: 'TV mounting: one hour of labour',
        beforePence: oneHour(current),
        afterPence: oneHour(edit),
      });
    }
    if (edit.emergency) {
      const before = current.emergency ?? current;
      quotes.push({
        title: 'Emergency attendance: 90 minutes of labour',
        beforePence: Math.max(labourAtRate(90, before.hourlyPence), before.minimumChargePence),
        afterPence: Math.max(labourAtRate(90, edit.emergency.hourlyPence), edit.emergency.minimumChargePence),
      });
    }
    return {
      quotes,
      notes: [
        ...(!current.emergency && edit.emergency
          ? [
              'Emergency quoting is currently off; the emergency example compares with the current standard rate.',
            ]
          : []),
        'Recent quotes re-priced at the new card, before any date tier the customer picks. Quotes already sent keep their price.',
      ],
    };
  },
  async apply(scope, edit, by, reason) {
    const card = await loadPriceCard(scope);
    const tvMoved = tvMountMinimumPence(card) !== edit.tvMountMinimumPence;
    if (
      card.hourlyPence !== edit.hourlyPence ||
      card.minimumChargePence !== edit.minimumChargePence ||
      tvMoved
    ) {
      // The markup is the business's one markup, not the card's: the card names its labour only.
      await setQuotingSetting(
        scope,
        'quoting.price_card',
        {
          categoryHourlyPence: card.categoryHourlyPence,
          categoryMinimumPence: tvMoved
            ? { ...card.categoryMinimumPence, tv_mounting: edit.tvMountMinimumPence }
            : card.categoryMinimumPence,
          areas: card.areas,
          version: card.version + 1,
          hourlyPence: edit.hourlyPence,
          minimumChargePence: edit.minimumChargePence,
        },
        by,
        reason,
      );
    }
    if (card.materialsMarkupBps !== edit.materialsMarkupPercent * 100)
      await setPricingSetting(scope, 'materialsMarginPercent', edit.materialsMarkupPercent, by, reason);
    const emergency = await loadEmergencyRate(scope);
    if (
      edit.emergency &&
      (emergency?.hourlyPence !== edit.emergency.hourlyPence ||
        emergency.minimumChargePence !== edit.emergency.minimumChargePence)
    )
      await setQuotingSetting(
        scope,
        'quoting.emergency_rate',
        { version: (emergency?.version ?? 0) + 1, ...edit.emergency },
        by,
        reason,
      );
  },
};

/** The worked example the date options are shown on: a job of £240, £200 of it labour. */
const EXAMPLE = { totalPence: 24_000, labourPence: 20_000 };

const dateOptions: Editable<'date_options'> = {
  async current(scope) {
    const flex = await loadFlexConfig(scope);
    return {
      tiers: flex.tiers.map((tier) => ({
        tier: tier.tier,
        discountPercent: tier.discountBps / 100,
        premium: tier.premium
          ? {
              labourPercent: tier.premium.labourBps / 100,
              minPence: tier.premium.minPence,
              maxPence: tier.premium.maxPence,
            }
          : null,
      })),
    };
  },
  check(edit, current) {
    const refused: string[] = [];
    const now = new Map(current.tiers.map((tier) => [tier.tier, tier]));
    if (edit.tiers.length !== now.size || edit.tiers.some((tier) => !now.has(tier.tier)))
      refused.push('The date options are changed in their amounts; which options there are stays as it is.');
    for (const tier of edit.tiers) {
      const was = now.get(tier.tier);
      if (tier.tier === 'pick_a_day' && (tier.discountPercent !== 0 || tier.premium))
        refused.push('Pick a Day stays at full price.');
      if (was && !was.premium !== !tier.premium)
        refused.push('Only the priority option carries a premium, and it keeps one.');
      if (tier.premium && tier.discountPercent !== 0)
        refused.push('An option with a premium takes nothing off.');
      if (tier.premium && tier.premium.minPence > tier.premium.maxPence)
        refused.push('A premium’s least cannot be more than its most.');
    }
    return [...new Set(refused)];
  },
  changes(before, after) {
    const label = (tier: FounderSettingEdit<'date_options'>['tiers'][number]) =>
      tier.premium
        ? `${tier.premium.labourPercent}% on labour, ${pounds(tier.premium.minPence)} to ${pounds(tier.premium.maxPence)}`
        : tier.discountPercent
          ? `${tier.discountPercent}% off labour`
          : 'full price';
    const was = new Map(before.tiers.map((tier) => [tier.tier, tier]));
    return after.tiers.flatMap((tier) =>
      changed(
        tier.tier.replaceAll('_', ' '),
        was.has(tier.tier) ? label(was.get(tier.tier)!) : 'none',
        label(tier),
      ),
    );
  },
  async effects(scope, edit) {
    const flex = await loadFlexConfig(scope);
    const next = {
      ...flex,
      tiers: flex.tiers.map((rule) => {
        const tier = edit.tiers.find((t) => t.tier === rule.tier)!;
        return {
          ...rule,
          discountBps: tier.discountPercent * 100,
          premium: tier.premium
            ? {
                labourBps: tier.premium.labourPercent * 100,
                minPence: tier.premium.minPence,
                maxPence: tier.premium.maxPence,
              }
            : undefined,
        };
      }),
    };
    const before = flexTierPrices(flex, EXAMPLE.totalPence, EXAMPLE.labourPence);
    const after = flexTierPrices(next, EXAMPLE.totalPence, EXAMPLE.labourPence);
    return {
      quotes: flex.tiers.map((rule, i) => ({
        title: `${rule.label} on a £240 job, £200 of it labour`,
        beforePence: before[i]!.totalPence,
        afterPence: after[i]!.totalPence,
      })),
      notes: ['Quotes already sent keep the options they were sent with.'],
    };
  },
  async apply(scope, edit, by, reason) {
    const flex = await loadFlexConfig(scope);
    await setQuotingSetting(
      scope,
      'quoting.flex_tiers',
      {
        ...flex,
        tiers: flex.tiers.map((rule) => {
          const tier = edit.tiers.find((t) => t.tier === rule.tier)!;
          const rest = { ...rule };
          delete rest.premium;
          return {
            ...rest,
            discountBps: tier.discountPercent * 100,
            ...(tier.premium
              ? {
                  premium: {
                    labourBps: tier.premium.labourPercent * 100,
                    minPence: tier.premium.minPence,
                    maxPence: tier.premium.maxPence,
                  },
                }
              : {}),
          };
        }),
      },
      by,
      reason,
    );
  },
};

const EXTRAS_WORDS = {
  one_then_after: 'one suggested extra',
  all_before: 'every extra on offer',
  after_only: 'none',
} as const;
const PRESET_WORDS = {
  soonest_cheaper: 'the soonest cheaper day',
  soonest_standard: 'the soonest standard day',
} as const;

const WAYS_WORDS = {
  three_ways: 'three ways: Let us pick, Pick a day and Priority',
  one_book: 'one Book on the day already chosen',
} as const;

const quotePage: Editable<'quote_page'> = {
  async current(scope) {
    return (await loadQuotePageConfig(scope)).checkout;
  },
  check: () => [],
  changes(before, after) {
    const sheet = (e: FounderSettingEdit<'quote_page'>) =>
      e.readyToPay ? 'one ready-to-pay sheet' : 'two panels';
    return [
      ...changed('Book opens', sheet(before), sheet(after)),
      ...changed(
        'Extras before paying',
        EXTRAS_WORDS[before.extrasOffered],
        EXTRAS_WORDS[after.extrasOffered],
      ),
      ...changed('Ways to book', WAYS_WORDS[before.ways], WAYS_WORDS[after.ways]),
      ...changed('Day already chosen', PRESET_WORDS[before.dayPreset], PRESET_WORDS[after.dayPreset]),
      ...changed(
        'Priority in its own row',
        before.priorityRow ? 'yes' : 'no',
        after.priorityRow ? 'yes' : 'no',
      ),
    ];
  },
  async effects(_scope, edit) {
    return {
      quotes: [],
      notes: [
        'No price changes. Open quotes show the new checkout the next time the page is read.',
        ...(edit.readyToPay
          ? []
          : [
              'With two panels the extras, the day already chosen and the Priority row wait until the sheet is back on. Ways to book does not.',
            ]),
      ],
    };
  },
  async apply(scope, edit, by, reason) {
    const config = await loadQuotePageConfig(scope);
    await setQuotingSetting(scope, 'quoting.quote_page', { ...config, checkout: edit }, by, reason);
  },
};

// Shares the `quoting.quote_page` key with `quotePage` above: each edits its own part and keeps the
// other's, so the two never overwrite one another's half.
const quotePageTests: Editable<'quote_page_tests'> = {
  async current(scope) {
    return { ...(await loadQuotePageConfig(scope)).experiments };
  },
  check: () => [],
  changes: (before, after) =>
    QUOTE_PAGE_EXPERIMENT_NAMES.flatMap((test) =>
      changed(QUOTE_PAGE_TEST_WORDS[test], before[test] ? 'running' : 'off', after[test] ? 'running' : 'off'),
    ),
  async effects(_scope, edit) {
    const running = QUOTE_PAGE_EXPERIMENT_NAMES.filter((test) => edit[test]);
    return {
      quotes: [],
      notes: [
        'No price changes: a test sets out the page, and the price, deposit and days are the same under every variant.',
        running.length
          ? 'Each running test splits quote links by a stable hash of the link, evenly until the measuring agent moves the split, so a link keeps its variant. A test switched off shows every link, opened or not, the standard page the next time it is read.'
          : 'Every quote link shows the standard page.',
      ],
    };
  },
  async apply(scope, edit, by, reason) {
    const config = await loadQuotePageConfig(scope);
    await setQuotingSetting(scope, 'quoting.quote_page', { ...config, experiments: edit }, by, reason);
  },
};

const websitePageTests: Editable<'website_page_tests'> = {
  async current(scope) {
    return { ...(await loadWebsiteTestsConfig(scope)).tests };
  },
  check: (edit) =>
    WEBSITE_PAGE_TESTS.flatMap((test) =>
      edit[test].state === 'locked' && edit[test].lockedTo === 'standard'
        ? [`Locking ${WEBSITE_PAGE_TEST_WORDS[test]} to the standard page is the same as switching it off.`]
        : [],
    ),
  changes: (before, after) =>
    WEBSITE_PAGE_TESTS.flatMap((test) => {
      const words = (e: typeof before.home) =>
        e.state === 'running'
          ? `running, ${e.share}% see the price-first page`
          : e.state === 'locked'
            ? `locked: everyone sees the ${e.lockedTo === 'standard' ? 'standard' : 'price-first'} page`
            : 'off';
      return changed(WEBSITE_PAGE_TEST_WORDS[test], words(before[test]), words(after[test]));
    }),
  async effects(_scope, edit) {
    const live = WEBSITE_PAGE_TESTS.filter((test) => edit[test].state !== 'off');
    return {
      quotes: [],
      notes: [
        'No price changes: a version changes the page’s opening words only.',
        live.length
          ? 'A visitor keeps the version they were first shown on that browser. Search engines and bots always see the standard page. The website reads this within about a minute, with no new build.'
          : 'Every visitor sees the standard page.',
      ],
    };
  },
  async apply(scope, edit, by, reason) {
    await setQuotingSetting(scope, 'quoting.website_tests', { tests: edit }, by, reason);
  },
};

const welcomeGift: Editable<'welcome_gift'> = {
  async current(scope) {
    const gift = await loadWelcomeGiftConfig(scope);
    return { enabled: gift.enabled, minQuotePence: gift.minQuotePence, maxMinutes: gift.maxMinutes };
  },
  check: () => [],
  changes(before, after) {
    return [
      ...changed('Offered', before.enabled ? 'yes' : 'no', after.enabled ? 'yes' : 'no'),
      ...changed('Smallest quote', pounds(before.minQuotePence), pounds(after.minQuotePence)),
      ...changed('Longest gift job', `${before.maxMinutes} minutes`, `${after.maxMinutes} minutes`),
    ];
  },
  async effects(scope, edit) {
    const current = await this.current(scope);
    const totals = (await recentPricedQuotes(scope)).map(({ basis }) => replayPriceFactors(basis).totalPence);
    const qualifying = (gift: FounderSettingEdit<'welcome_gift'>) =>
      gift.enabled ? totals.filter((total) => total >= gift.minQuotePence).length : 0;
    return {
      quotes: [],
      notes: totals.length
        ? [
            `${qualifying(edit)} of the last ${totals.length} quotes would offer it to a first-time customer (${qualifying(current)} now).`,
          ]
        : [],
    };
  },
  async apply(scope, edit, by, reason) {
    const gift = await loadWelcomeGiftConfig(scope);
    await setQuotingSetting(scope, 'quoting.welcome_gift', { ...gift, ...edit }, by, reason);
  },
};

const serviceOptions: Editable<'service_options'> = {
  async current(scope) {
    const options = await loadServiceOptionsConfig(scope);
    return {
      options: Object.entries(options).map(([option, rule]) => ({
        option: option as keyof typeof options,
        enabled: rule.enabled,
        fixedPence: rule.fixedPence,
        percent: rule.percentBps / 100,
      })),
    };
  },
  check(edit, current) {
    const known = new Set(current.options.map((o) => o.option));
    return edit.options.length !== known.size || edit.options.some((o) => !known.has(o.option))
      ? [
          'The service options are changed in their prices and whether they are offered; which there are stays as it is.',
        ]
      : [];
  },
  changes(before, after) {
    const was = new Map(before.options.map((o) => [o.option, o]));
    const label = (o: FounderSettingEdit<'service_options'>['options'][number]) =>
      o.enabled
        ? o.percent
          ? `${pounds(o.fixedPence)} plus ${o.percent}%`
          : pounds(o.fixedPence)
        : 'not offered';
    return after.options.flatMap((o) =>
      changed(
        o.option.replaceAll('_', ' '),
        was.has(o.option) ? label(was.get(o.option)!) : 'none',
        label(o),
      ),
    );
  },
  async effects(scope, edit) {
    const current = await this.current(scope);
    const was = new Map(current.options.map((option) => [option.option, option]));
    const price = (option: FounderSettingEdit<'service_options'>['options'][number]) =>
      serviceOptionPence(
        { fixedPence: option.fixedPence, percentBps: option.percent * 100 },
        EXAMPLE.totalPence,
      );
    return {
      quotes: edit.options.map((option) => ({
        title: `${option.option.replaceAll('_', ' ')} on a £240 quote`,
        beforePence: price(was.get(option.option)!),
        afterPence: price(option),
      })),
      notes: [
        'These are option prices added to the quote; disabled options are not offered. The new prices and offered options apply to every quote not yet booked, including quotes already sent.',
      ],
    };
  },
  async apply(scope, edit, by, reason) {
    const options = await loadServiceOptionsConfig(scope);
    await setQuotingSetting(
      scope,
      'quoting.service_options',
      Object.fromEntries(
        edit.options.map((o) => [
          o.option,
          { ...options[o.option], enabled: o.enabled, fixedPence: o.fixedPence, percentBps: o.percent * 100 },
        ]),
      ),
      by,
      reason,
    );
  },
};

const refundLimit: Editable<'refund_limit'> = {
  async current(scope) {
    return { pence: await readRefundLimit(scope) };
  },
  check: () => [],
  changes: (before, after) => changed('Ben may refund on a job', pounds(before.pence), pounds(after.pence)),
  async effects(scope, edit) {
    const since = new Date(Date.now() - 90 * 24 * 60 * 60_000);
    const rows = await scope.tx
      .select({ context: exceptions.context, jobId: exceptions.jobId, raisedAt: exceptions.raisedAt })
      .from(exceptions)
      .where(
        and(
          eq(exceptions.businessId, scope.businessId),
          eq(exceptions.kind, 'refund'),
          gte(exceptions.raisedAt, since),
        ),
      );
    // A guarantee refund, for a job we cancelled, goes back at any amount: no limit would have moved it.
    const requests = rows.flatMap((row) => {
      const { amountPence: amount, guarantee } = row.context as {
        amountPence?: unknown;
        guarantee?: unknown;
      };
      return typeof amount === 'number' && row.jobId && guarantee !== true
        ? [{ ...row, amount, jobId: row.jobId }]
        : [];
    });
    const refunds: { amount: number; prior: number }[] = [];
    for (const request of requests)
      refunds.push({
        amount: request.amount,
        prior: await refundedOnJob(scope, request.jobId, request.raisedAt),
      });
    const current = await readRefundLimit(scope);
    const over = (limit: number) =>
      refunds.filter(({ amount, prior }) => refundAssignee(amount, prior, limit) === 'founder').length;
    return {
      quotes: [],
      notes: refunds.length
        ? [
            `${over(edit.pence)} of the ${refunds.length} refunds asked for in the last 90 days would have come to you (${over(current)} would have at the current limit).`,
          ]
        : ['No refund was asked for in the last 90 days.'],
    };
  },
  async apply(scope, edit, by, reason) {
    await setRefundLimit(scope, { pence: edit.pence, by, reason });
  },
};

const tailoring: Editable<'tailoring'> = {
  async current(scope) {
    const { enabled, standardPercent } = await readTailoring(scope);
    return { enabled, standardPercent };
  },
  check: () => [],
  changes: (before, after) => [
    ...changed('The test', before.enabled ? 'on' : 'off', after.enabled ? 'on' : 'off'),
    ...changed(
      'New customers who see the standard version',
      `${before.standardPercent}%`,
      `${after.standardPercent}%`,
    ),
  ],
  async effects(_scope, edit) {
    return {
      quotes: [],
      notes: [
        'No price changes. A customer is placed once, when their first conversation opens, and keeps that version for every job; only customers who have not yet written are placed by the new share.',
        !edit.enabled
          ? 'Off: no new customer is placed, and a customer already placed keeps their version.'
          : edit.standardPercent === 0
            ? "With none on the standard version there is nothing to compare today's tailoring against."
            : 'The standard version has the standard page order and opening, no lines for what a customer said, replies not matched to how they write, and your fixed reminder words.',
      ],
    };
  },
  async apply(scope, edit, by, reason) {
    await setTailoring(scope, { enabled: edit.enabled, percent: edit.standardPercent, by, reason });
  },
};

const allocation: Editable<'allocation'> = {
  async current(scope) {
    return readAllocationSettings(scope);
  },
  check: () => [],
  // The rules in force, not the saved values: while as built, everyone hears at once and a late hand-back bars.
  changes: (before, after) => {
    const headStart = (a: typeof after) =>
      a.strategy === 'as_built'
        ? 'everyone at once'
        : a.headStartMinutes > 0
          ? `${a.headStartMinutes} min`
          : 'everyone at once';
    const lateRule = (a: typeof after) =>
      a.strategy === 'as_built' || a.lateHandback === 'bar' ? 'bars him' : 'last in line';
    return [
      ...changed('Who gets a booked day', before.strategy, after.strategy),
      ...changed('Head start on the Feed', headStart(before), headStart(after)),
      ...changed('A hand-back inside 48 hours', lateRule(before), lateRule(after)),
    ];
  },
  async effects(scope, edit) {
    const now = new Date();
    // A job asking two sub-categories sits in two buckets: count each job once.
    const stuck = [...new Set((await jobsNobodyCouldTake(scope, now)).flatMap((row) => row.jobIds))];
    return {
      quotes: [],
      notes: [
        edit.strategy === 'as_built'
          ? 'As built is the way back: new bookings go to the nearest handyman who is free at once, and the nightly re-pack and sick-day cover stop. A booking already made stays where it is.'
          : 'New bookings, Priority recoveries, held flexible places and the nightly re-pack choose the handyman by this strategy; a sick day is covered by another handyman on the same day when one is free (the customer is asked for another day when nobody is). A booking already made does not move except through the nightly re-pack of a held place and a sick day.',
        `${stuck.length} priced job${stuck.length === 1 ? '' : 's'} sit${stuck.length === 1 ? 's' : ''} unsent now because no handyman fits (the count to watch once this is on).`,
      ],
    };
  },
  async apply(scope, edit, by) {
    await setAllocationSetting(scope, ALLOCATION_SETTING_KEYS.strategy, edit.strategy, by);
    await setAllocationSetting(scope, ALLOCATION_SETTING_KEYS.headStartMinutes, edit.headStartMinutes, by);
    await setAllocationSetting(scope, ALLOCATION_SETTING_KEYS.lateHandback, edit.lateHandback, by);
  },
};

const spamFloor: Editable<'spam_floor'> = {
  async current(scope) {
    return { percent: Math.round((await spamTagFloorOf(scope)) * 100) };
  },
  async dependencies(scope) {
    return { lowest: Math.round((await lowestSpamTagFloorOf(scope)) * 100) };
  },
  check(edit, _current, dependencies) {
    const { lowest } = dependencies as { lowest: number };
    return edit.percent < lowest
      ? [`Under ${lowest}% the desk is too unsure to tag anyone: the message comes to Ben instead.`]
      : [];
  },
  changes: (before, after) =>
    changed('The desk tags spam when it is this sure', `${before.percent}%`, `${after.percent}%`),
  async apply(scope, edit, by) {
    await setSpamTagFloor(scope, edit.percent / 100, by);
  },
};

/** The worked job the deposit and pay share are shown on: £200 of labour and £40 of materials. */
const WORKED_JOB = [pricedLine('carpentry', 'labour', 20_000), pricedLine('carpentry', 'materials', 4_000)];
const percentOf = (bps: number) => Math.round(bps) / 100;

const deposit: Editable<'deposit'> = {
  async current(scope) {
    const terms = await loadPaymentTerms(scope);
    return {
      labourPercent: Math.round(percentOf(terms.depositLabourBps)),
      payInFullPercent: Math.round(percentOf(terms.payInFullDiscountBps)),
    };
  },
  check: () => [],
  changes: (before, after) => [
    ...changed('Deposit on labour', `${before.labourPercent}%`, `${after.labourPercent}%`),
    ...changed('Off for paying in full', `${before.payInFullPercent}%`, `${after.payInFullPercent}%`),
  ],
  async effects(scope, edit) {
    const before = await this.current(scope);
    const terms = (e: FounderSettingEdit<'deposit'>) => paymentTermsOf(e.labourPercent, e.payInFullPercent);
    const full = (e: FounderSettingEdit<'deposit'>) =>
      paymentPlan(WORKED_JOB, 'pay_in_full', terms(e)).totalGrossPence;
    return {
      quotes: [
        {
          title: 'Deposit on a £240 job, £200 of it labour',
          beforePence: depositFor(WORKED_JOB, terms(before)),
          afterPence: depositFor(WORKED_JOB, terms(edit)),
        },
        { title: 'The same job paid in full', beforePence: full(before), afterPence: full(edit) },
      ],
      notes: [
        'All of the materials always come with the deposit. A checkout already opened keeps the terms it was opened under.',
      ],
    };
  },
  async apply(scope, edit, by, reason, cosignedBy) {
    await setPricingSetting(scope, 'depositPercent', edit.labourPercent, by, reason, cosignedBy);
    await setPricingSetting(scope, 'payInFullDiscountPercent', edit.payInFullPercent, by, reason, cosignedBy);
  },
};

const payShare: Editable<'pay_share'> = {
  async current(scope) {
    return { percent: Math.round((await loadPricingSettings(scope)).settings.handymanLabourSharePercent) };
  },
  check: () => [],
  changes: (before, after) => changed('Handyman pay share', `${before.percent}%`, `${after.percent}%`),
  async effects(scope, edit) {
    const before = await this.current(scope);
    return {
      quotes: [
        {
          title: 'The handyman’s pay on £200 of labour',
          beforePence: Math.round((20_000 * before.percent) / 100),
          afterPence: Math.round((20_000 * edit.percent) / 100),
        },
      ],
      notes: ['A quote already approved keeps the share it was priced with.'],
    };
  },
  async apply(scope, edit, by, reason, cosignedBy) {
    await setPricingSetting(scope, 'handymanLabourSharePercent', edit.percent, by, reason, cosignedBy);
  },
};

/** An area in a line of the preview: its districts, then its places. */
const areaLine = (area: { districts: readonly string[]; places: readonly string[] }) =>
  `${districtWords(area.districts)}${area.places.length ? `; ${area.places.join(', ')}` : ''}`;

const serviceArea: Editable<'service_area'> = {
  async current(scope) {
    return { areas: await readServiceAreas(scope) };
  },
  check: (edit) => serviceAreaProblems(edit.areas),
  changes: (before, after) => {
    const names = [...new Set([...before.areas, ...after.areas].map((area) => area.name))];
    return names.flatMap((name) => {
      const was = before.areas.find((area) => area.name === name);
      const now = after.areas.find((area) => area.name === name);
      if (!was || !now)
        return changed(name, was ? areaLine(was) : 'not covered', now ? areaLine(now) : 'removed');
      // An area kept: its districts as a whole, its places as what was added and taken out.
      const added = now.places.filter((place) => !was.places.includes(place));
      const dropped = was.places.filter((place) => !now.places.includes(place));
      const count = (n: number) => `${n} ${n === 1 ? 'place' : 'places'}`;
      return [
        ...changed(`${name} districts`, districtWords(was.districts), districtWords(now.districts)),
        ...(added.length || dropped.length
          ? changed(
              `${name} places`,
              count(was.places.length),
              [
                count(now.places.length),
                ...(added.length ? [`added ${added.join(', ')}`] : []),
                ...(dropped.length ? [`taken out ${dropped.join(', ')}`] : []),
              ].join('; '),
            )
          : []),
      ];
    });
  },
  async effects(_scope, edit) {
    return {
      quotes: [],
      notes: [
        `Customers asking where we work are told: we cover ${areaSummaryWords(edit.areas)}.`,
        'A postcode, district or place on these lists is answered as covered; a postcode in a district not listed gets the honest no and no quote. Each handyman’s radius is an additional matching constraint.',
      ],
    };
  },
  async apply(scope, edit, by, reason, cosignedBy) {
    await setServiceAreas(scope, edit.areas, { by, reason, cosignedBy });
  },
};

const cancellation: Editable<'cancellation'> = {
  async current(scope) {
    return readCancellationPolicy(scope);
  },
  check: () => [],
  changes: (before, after) => changed('Cancelling', cancellationWords(before), cancellationWords(after)),
  async effects(_scope, edit) {
    return {
      quotes: [],
      notes: [
        `Customers asking about cancelling are told: if you need to, ${cancellationWords(edit)}.`,
        'A refund is still decided on the desk, and these terms do not override statutory cancellation rights, which still need a legal check.',
      ],
    };
  },
  async apply(scope, edit, by, reason, cosignedBy) {
    await setCancellationPolicy(scope, edit, { by, reason, cosignedBy });
  },
};

/**
 * The house rules change how the desk's agent behaves rather than a price, so their preview is the
 * rule in the words the agent is given, before and after; the golden conversations that depend on the
 * setting replay against it before a release (`pnpm conversations --settings`).
 */
const AGENT_RULE_NOTE =
  'The desk follows this from its next reply. Conversations already under way keep what was said in them.';

const emoji: Editable<'emoji'> = {
  async current(scope) {
    return { style: (await readHouseRules(scope)).emoji };
  },
  check: () => [],
  changes: (before, after) =>
    changed('The desk is told', emojiRuleWords(before.style), emojiRuleWords(after.style)),
  async effects() {
    return { quotes: [], notes: [AGENT_RULE_NOTE] };
  },
  async apply(scope, edit, by, reason) {
    await setHouseRule(scope, 'voice.emoji', edit.style, { by, reason });
  },
};

const callOffer: Editable<'call_offer'> = {
  async current(scope) {
    const rules = await readHouseRules(scope);
    return { policy: rules.callOffer, thresholdPence: rules.callThresholdPence };
  },
  async dependencies(scope) {
    return (await readHouseRules(scope)).quoteCallLine;
  },
  check: () => [],
  changes: (before, after) => [
    ...changed(
      'The desk is told',
      callRuleWords({ callOffer: before.policy, callThresholdPence: before.thresholdPence }),
      callRuleWords({ callOffer: after.policy, callThresholdPence: after.thresholdPence }),
    ),
    ...changed('Quotes offer a call from', pounds(before.thresholdPence), pounds(after.thresholdPence)),
  ],
  async effects(scope, edit) {
    const rules = await readHouseRules(scope);
    return {
      quotes: [],
      notes: [
        AGENT_RULE_NOTE,
        'A customer who asks for a call is always rung, and an emergency is handled as before, whatever this says.',
        ...(rules.quoteCallLine && edit.thresholdPence !== rules.callThresholdPence
          ? [`Quotes of ${pounds(edit.thresholdPence)} or more will offer a call.`]
          : []),
      ],
    };
  },
  async apply(scope, edit, by, reason) {
    await setHouseRule(scope, 'calls.offer_policy', edit.policy, { by, reason });
    await setHouseRule(scope, 'calls.offer_threshold_pence', edit.thresholdPence, { by, reason });
  },
};

const quoteCall: Editable<'quote_call'> = {
  async current(scope) {
    return { enabled: (await readHouseRules(scope)).quoteCallLine };
  },
  async dependencies(scope) {
    return (await readHouseRules(scope)).callThresholdPence;
  },
  check: () => [],
  changes: (before, after) =>
    changed(
      'Call on big quotes',
      before.enabled ? 'Offered' : 'Not offered',
      after.enabled ? 'Offered' : 'Not offered',
    ),
  async effects(scope, edit) {
    const threshold = (await readHouseRules(scope)).callThresholdPence;
    return {
      quotes: [],
      notes: edit.enabled
        ? [
            `A quote of ${pounds(threshold)} or more goes out with: “${QUOTE_CALL_LINE}”`,
            'A customer who asks for the call before paying is rung by Ben. Once they have paid, their message goes to the handyman who holds the job. Outside the 24-hour window only the approved quote template is sent.',
          ]
        : ['A customer who asks for a call is still rung.'],
    };
  },
  async apply(scope, edit, by, reason) {
    await setHouseRule(scope, 'calls.quote_call_line', edit.enabled, { by, reason });
  },
};

const ringLine: Editable<'ring_line'> = {
  async current(scope) {
    return { pence: (await readHouseRules(scope)).ringLinePence };
  },
  check: () => [],
  changes: (before, after) =>
    changed(
      'Ben rings from',
      before.pence ? pounds(before.pence) : 'Nobody',
      after.pence ? pounds(after.pence) : 'Nobody',
    ),
  async effects(_scope, edit) {
    return {
      quotes: [],
      notes: edit.pence
        ? [
            `When a customer opens a quote of ${pounds(edit.pence)} or more and has not booked, Ben gets one customer to ring on his Today screen and in his 8am brief. It holds nothing and sends nothing.`,
            'A customer who asks for a call is still rung, whatever this says.',
          ]
        : ['Ben is given nobody to ring. A customer who asks for a call is still rung.'],
    };
  },
  async apply(scope, edit, by, reason) {
    await setHouseRule(scope, 'calls.ring_line_pence', edit.pence, { by, reason });
  },
};

const growthDrafts: Editable<'growth_drafts'> = {
  async current(scope) {
    return { enabled: await growthDraftingOn(scope) };
  },
  check: () => [],
  changes: (before, after) =>
    changed('Growth drafts', before.enabled ? 'On' : 'Off', after.enabled ? 'On' : 'Off'),
  async effects(_scope, edit) {
    return {
      quotes: [],
      notes: edit.enabled
        ? [
            'Each Monday, after the weekly price check, the agent drafts at most one page and one offer for a trade and place with room in the diary. Nothing reaches a customer until you approve it in Waiting for your yes.',
            'It never drafts what you turned down, and never an offer for dates with no room.',
          ]
        : ['No page or offer is drafted. Drafts already waiting stay for your answer.'],
    };
  },
  async apply(scope, edit, by) {
    await setGrowthDrafting(scope, edit.enabled, by, new Date());
  },
};

const growthTregCap: Editable<'growth_treg_cap'> = {
  async current(scope) {
    return { usd: await tregCapUsd(scope) };
  },
  check: () => [],
  changes: (before, after) =>
    changed('Monthly cap on calls through the treg caller', `$${before.usd}`, `$${after.usd}`),
  async effects(_scope, edit) {
    return {
      quotes: [],
      notes: [
        edit.usd === 0
          ? 'No call through the treg caller is sent until you raise this. The Maps rank check is not one of them and keeps its own cap.'
          : `Each call is held at its ceiling before it is sent, and one that would take the calendar month's treg spend past $${edit.usd} is not sent; the growth page says so until you have seen it. A charge counts in the month its call is sent, and a call whose answer was lost counts at its most and is not sent again. The Maps rank check is not one of these calls and keeps its own cap.`,
      ],
    };
  },
  async apply(scope, edit, by) {
    await setTregCapUsd(scope, edit.usd, by, new Date());
  },
};

const reviewLink: Editable<'review_link'> = {
  async current(scope) {
    return { url: (await readReviewUrl(scope)) ?? '' };
  },
  check: (edit) =>
    edit.url === '' || isOpenableReviewUrl(edit.url) ? [] : ['The review link is an https address.'],
  changes: (before, after) => changed('Review link', before.url || 'None', after.url || 'None'),
  async effects(scope, edit) {
    const placeId = await readGooglePlaceId(scope);
    return {
      quotes: [],
      notes: edit.url
        ? [
            `Once a customer whose job went well has answered the check after it, the agent sends one message: “${reviewWords('Sam', edit.url)}”`,
            'It goes once per job, and only while the customer’s answer still holds the conversation open.',
            ...(placeId && !isProfileReviewUrl(edit.url, placeId)
              ? ['This link is not recognized as this business’s Google profile write-a-review address.']
              : []),
          ]
        : ['No review is asked for: the agent still checks in after a job, then stops.'],
    };
  },
  async apply(scope, edit, by) {
    await setReviewUrl(scope, edit.url, by);
  },
};

const EDITABLE: { [K in FounderSettingEditId]: Editable<K> } = {
  price_card: priceCard,
  date_options: dateOptions,
  quote_page: quotePage,
  quote_page_tests: quotePageTests,
  website_page_tests: websitePageTests,
  welcome_gift: welcomeGift,
  service_options: serviceOptions,
  refund_limit: refundLimit,
  spam_floor: spamFloor,
  allocation,
  tailoring,
  deposit,
  pay_share: payShare,
  service_area: serviceArea,
  cancellation,
  emoji,
  call_offer: callOffer,
  quote_call: quoteCall,
  growth_drafts: growthDrafts,
  growth_treg_cap: growthTregCap,
  ring_line: ringLine,
  review_link: reviewLink,
};

/** Who co-signs a change to the setting, or null when the founder decides alone. */
export const cosignerOf = (id: string): CosignSigner | null => {
  const signer = FOUNDER_SETTINGS.find((entry) => entry.id === id)?.signer ?? 'founder';
  return signer === 'founder' ? null : signer;
};

/** The setting's value as the settings page edits it. */
export const currentEdit = <K extends FounderSettingEditId>(scope: BusinessScope, id: K) =>
  (EDITABLE[id] as Editable<K>).current(scope);

function parsed<K extends FounderSettingEditId>(id: K, raw: unknown): FounderSettingEdit<K> {
  const result = FOUNDER_SETTING_EDITS[id].safeParse(raw);
  if (!result.success)
    throw new SettingEditRefused(
      result.error.issues.map((issue) => `${issue.path.join('.') || 'value'}: ${issue.message}.`),
    );
  return result.data as FounderSettingEdit<K>;
}

const keyOf = (id: string, edit: unknown, current: unknown, dependencies: unknown) =>
  createHash('sha256').update(JSON.stringify({ id, edit, current, dependencies })).digest('hex');

/** What changing the setting to this would do, with nothing written. */
export async function previewSettingEdit<K extends FounderSettingEditId>(
  scope: BusinessScope,
  id: K,
  raw: unknown,
): Promise<FounderSettingPreview> {
  const editable = EDITABLE[id] as Editable<K>;
  const edit = parsed(id, raw);
  const current = await editable.current(scope);
  const dependencies = await editable.dependencies?.(scope);
  const refused = editable.check(edit, current, dependencies);
  if (refused.length) throw new SettingEditRefused(refused);
  const effects = editable.effects ? await editable.effects(scope, edit) : { quotes: [], notes: [] };
  return {
    previewKey: keyOf(id, edit, current, dependencies),
    changes: editable.changes(current, edit),
    ...effects,
  };
}

const lockSetting = (scope: BusinessScope, id: string) =>
  scope.tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${scope.businessId}), hashtext(${`founder-setting:${id}`}))`,
  );

/**
 * Change the setting to the value just previewed. A setting the founder decides alone goes live now;
 * one that needs a co-sign waits for it, and the id of the waiting change is returned.
 */
export async function saveSettingEdit<K extends FounderSettingEditId>(
  scope: BusinessScope,
  id: K,
  input: { edit: unknown; previewKey: string; reason?: string; by: Actor },
): Promise<{ proposalId: string | null }> {
  const editable = EDITABLE[id] as Editable<K>;
  const edit = parsed(id, input.edit);
  await lockSetting(scope, id);
  const current = await editable.current(scope);
  const dependencies = await editable.dependencies?.(scope);
  const refused = editable.check(edit, current, dependencies);
  if (refused.length) throw new SettingEditRefused(refused);
  if (input.previewKey !== keyOf(id, edit, current, dependencies)) throw new StalePreviewError();
  const reason = input.reason?.trim() || null;
  const signer = cosignerOf(id);
  if (!signer) {
    await editable.apply(scope, edit, input.by, reason);
    return { proposalId: null };
  }
  const effects = editable.effects ? await editable.effects(scope, edit) : { quotes: [], notes: [] };
  const proposalId = await proposeSettingChange(scope, {
    settingId: id,
    signer,
    edit,
    base: current,
    preview: { changes: editable.changes(current, edit), ...effects },
    reason,
    by: input.by,
  });
  return { proposalId };
}

/** The co-sign was refused: by the person who asked, or by someone without the signer's right. */
export class CosignRefused extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'CosignRefused';
  }
}

/** The change no longer waits, or the setting changed since it was asked for. */
export class ProposalClosedError extends Error {
  constructor(readonly status: string) {
    super(`the change is ${status}`);
    this.name = 'ProposalClosedError';
  }
}

/**
 * Co-sign a waiting change, which makes it live, or decline it. `mayCosign` says whether the decider
 * holds the signer's right (Ben's `approvals.decide`, or a second signer's `settings.manage`). A change
 * asked for over a value the setting no longer holds goes stale instead of live.
 */
export async function decideProposal(
  scope: BusinessScope,
  proposalId: string,
  input: { decision: 'approve' | 'decline'; by: Actor; mayCosign: (signer: CosignSigner) => boolean },
): Promise<'approved' | 'declined' | 'stale'> {
  const [identified] = await scope.tx
    .select({ settingId: schema.settingProposals.settingId })
    .from(schema.settingProposals)
    .where(
      and(
        eq(schema.settingProposals.businessId, scope.businessId),
        eq(schema.settingProposals.id, proposalId),
      ),
    );
  if (!identified) throw new ProposalClosedError('not found');
  await lockSetting(scope, identified.settingId);
  const proposal = await lockProposal(scope, proposalId);
  if (!proposal) throw new ProposalClosedError('not found');
  if (proposal.status !== 'pending') throw new ProposalClosedError(proposal.status);
  if (proposal.proposedBy === input.by)
    throw new CosignRefused('a change is co-signed by someone other than the person who asked for it');
  if (!input.mayCosign(proposal.signer)) throw new CosignRefused('only its signer may co-sign this change');
  if (input.decision === 'decline') {
    await closeProposal(scope, proposal, 'declined', input.by);
    return 'declined';
  }
  const id = proposal.settingId as FounderSettingEditId;
  const editable = EDITABLE[id] as Editable<typeof id>;
  const current = await editable.current(scope);
  if (!isDeepStrictEqual(current, proposal.base)) {
    // Kept as stale, not thrown, so the record of it survives the transaction.
    await closeProposal(scope, proposal, 'stale', input.by);
    return 'stale';
  }
  await editable.apply(
    scope,
    parsed(id, proposal.edit),
    proposal.proposedBy as Actor,
    proposal.reason,
    input.by,
  );
  await closeProposal(scope, proposal, 'approved', input.by);
  return 'approved';
}
