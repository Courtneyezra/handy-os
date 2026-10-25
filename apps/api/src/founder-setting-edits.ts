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
 * Deposit and pay share are shown and not changed here: they need a co-sign (Ben's, or a second
 * staff signer's), which comes with the co-sign in the queue.
 */
import { createHash } from 'node:crypto';
import {
  FOUNDER_SETTING_EDITS,
  refundAssignee,
  type Actor,
  type FounderSettingEdit,
  type FounderSettingEditId,
  type FounderSettingPreview,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { readRefundLimit, refundedOnJob, setRefundLimit } from '@handy-os/desk';
import {
  flexTierPrices,
  labourAtRate,
  priceAtRateCard,
  serviceOptionPence,
  PRICE_FACTOR_PIPELINE,
  replayPriceFactors,
  type PriceFactorBasis,
} from '@handy-os/domain';
import {
  loadEmergencyRate,
  loadFlexConfig,
  loadPriceCard,
  loadServiceOptionsConfig,
  loadWelcomeGiftConfig,
  setPricingSetting,
  setQuotingSetting,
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
  /** Guardrails beyond the shape: what the value cannot be, given what it is now. */
  check(edit: FounderSettingEdit<K>, current: FounderSettingEdit<K>): string[];
  changes(before: FounderSettingEdit<K>, after: FounderSettingEdit<K>): Change[];
  effects?(scope: BusinessScope, edit: FounderSettingEdit<K>): Promise<{ quotes: Quote[]; notes: string[] }>;
  apply(scope: BusinessScope, edit: FounderSettingEdit<K>, by: Actor, reason: string | null): Promise<void>;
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
      ...changed('Emergency rate', rate(before.emergency), rate(after.emergency)),
    ];
  },
  async effects(scope, edit) {
    const quotes = (await recentPricedQuotes(scope)).map(({ title, basis }) => ({
      title,
      beforePence: replayPriceFactors(basis).totalPence,
      afterPence: replayPriceFactors({
        ...basis,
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
    if (card.hourlyPence !== edit.hourlyPence || card.minimumChargePence !== edit.minimumChargePence) {
      // The markup is the business's one markup, not the card's: the card names its labour only.
      await setQuotingSetting(
        scope,
        'quoting.price_card',
        {
          categoryHourlyPence: card.categoryHourlyPence,
          categoryMinimumPence: card.categoryMinimumPence,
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
    const requests = rows.flatMap((row) => {
      const amount = (row.context as { amountPence?: unknown }).amountPence;
      return typeof amount === 'number' && row.jobId ? [{ ...row, amount, jobId: row.jobId }] : [];
    });
    const refunds = await Promise.all(
      requests.map(async (request) => ({
        amount: request.amount,
        prior: await refundedOnJob(scope, request.jobId, request.raisedAt),
      })),
    );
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

const EDITABLE: { [K in FounderSettingEditId]: Editable<K> } = {
  price_card: priceCard,
  date_options: dateOptions,
  welcome_gift: welcomeGift,
  service_options: serviceOptions,
  refund_limit: refundLimit,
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

const keyOf = (id: string, edit: unknown, current: unknown) =>
  createHash('sha256').update(JSON.stringify({ id, edit, current })).digest('hex');

/** What changing the setting to this would do, with nothing written. */
export async function previewSettingEdit<K extends FounderSettingEditId>(
  scope: BusinessScope,
  id: K,
  raw: unknown,
): Promise<FounderSettingPreview> {
  const editable = EDITABLE[id] as Editable<K>;
  const edit = parsed(id, raw);
  const current = await editable.current(scope);
  const refused = editable.check(edit, current);
  if (refused.length) throw new SettingEditRefused(refused);
  const effects = editable.effects ? await editable.effects(scope, edit) : { quotes: [], notes: [] };
  return { previewKey: keyOf(id, edit, current), changes: editable.changes(current, edit), ...effects };
}

/** Change the setting to the value just previewed. */
export async function saveSettingEdit<K extends FounderSettingEditId>(
  scope: BusinessScope,
  id: K,
  input: { edit: unknown; previewKey: string; reason?: string; by: Actor },
): Promise<void> {
  const editable = EDITABLE[id] as Editable<K>;
  const edit = parsed(id, input.edit);
  await scope.tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${scope.businessId}), hashtext(${`founder-setting:${id}`}))`,
  );
  const current = await editable.current(scope);
  const refused = editable.check(edit, current);
  if (refused.length) throw new SettingEditRefused(refused);
  if (input.previewKey !== keyOf(id, edit, current)) throw new StalePreviewError();
  await editable.apply(scope, edit, input.by, input.reason?.trim() || null);
}
