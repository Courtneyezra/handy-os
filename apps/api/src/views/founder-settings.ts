/**
 * The founder’s settings, read only: the taste and policy settings of the settings design
 * (`FOUNDER_SETTINGS` in @handy-os/contracts), each as the system runs on it today, in plain words,
 * with its last change. A setting the business has not set shows its default; one still fixed in code
 * says so, and shows the value the code holds. Nothing here writes.
 */
import {
  isProfileReviewUrl,
  reviewUrlForPlace,
  callRuleWords,
  emojiRuleWords,
  FOUNDER_SETTING_CAPABILITY,
  TREG_DEFAULT_CAP_USD,
  FOUNDER_SETTING_GROUPS,
  type Capability,
  FOUNDER_SETTINGS,
  isFounderSettingEditId,
  QUOTE_PAGE_EXPERIMENT_NAMES,
  QUOTE_PAGE_TEST_WORDS,
  WEBSITE_PAGE_TESTS,
  WEBSITE_PAGE_TEST_WORDS,
  type FounderSettingEntry,
  type FounderSettingSource,
  type FounderSettingsView,
  type FounderSettingView,
  type SettingProposalView,
} from '@handy-os/contracts';
import { spamTagFloorOf } from '@handy-os/comms';
import { schema, type BusinessScope } from '@handy-os/db';
import {
  approvedKnowledge,
  knowledgeTokenValues,
  listPendingProposals,
  readCancellationPolicy,
  readHouseRules,
  readRefundLimit,
  readServiceAreas,
  type CosignSigner,
  type SettingProposal,
  readTailoring,
} from '@handy-os/desk';
import { loadPaymentTerms } from '@handy-os/money';
import { readAllocationSettings, readGooglePlaceId, readReviewUrl } from '@handy-os/orchestration';
import {
  loadEmergencyRate,
  loadFlexConfig,
  loadPriceCard,
  loadPricingSettings,
  loadServiceOptionsConfig,
  loadQuotePageConfig,
  loadWebsiteTestsConfig,
  loadWelcomeGiftConfig,
  tvMountMinimumPence,
} from '@handy-os/quoting';
import { CONTACT_HOURS, OFFICE_HOURS, type WorkingClock } from '@handy-os/scheduling';
import { and, count, eq, inArray, like, or } from 'drizzle-orm';
import { currentEdit } from '../founder-setting-edits';

const { businesses, parties, settings, settingVersions } = schema;

const pounds = (pence: number) => (pence % 100 === 0 ? `£${pence / 100}` : `£${(pence / 100).toFixed(2)}`);
const percent = (value: number) => `${Number.isInteger(value) ? value : value.toFixed(1)}%`;
const bpsPercent = (bps: number) => percent(bps / 100);

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const hour = (h: number) => `${String(h).padStart(2, '0')}:00`;
function clockLabel(clock: WorkingClock): string {
  const days = [...clock.days].sort((a, b) => a - b);
  const run = days.every((day, i) => i === 0 || day === days[i - 1]! + 1);
  const span =
    days.length === 7
      ? 'every day'
      : run && days.length > 1
        ? `${DAY_NAMES[days[0]!]} to ${DAY_NAMES[days.at(-1)!]}`
        : days.map((day) => DAY_NAMES[day]).join(', ');
  return `${span}, ${hour(clock.startHour)} to ${hour(clock.endHour)}`;
}

interface Stated {
  summary: string;
  facts?: { label: string; value: string }[];
  /** Overrides the source the keys give, for a setting read another way. */
  source?: FounderSettingSource;
}

/** The profile's address for a business that has set its place id, while it is not already saved. */
function preparedReviewLink(placeId: string | null, saved: string | null) {
  const url = reviewUrlForPlace(placeId);
  return url && !(saved && isProfileReviewUrl(saved, placeId)) ? { url } : null;
}

/** What each setting is now. Keyed by `FounderSettingEntry.id`. */
async function statements(
  scope: BusinessScope,
  stored: Map<string, unknown>,
): Promise<Record<string, Stated>> {
  const [business] = await scope.tx
    .select({ tradingName: businesses.tradingName })
    .from(businesses)
    .where(eq(businesses.id, scope.businessId));
  const card = await loadPriceCard(scope);
  const emergency = await loadEmergencyRate(scope);
  const flex = await loadFlexConfig(scope);
  const gift = await loadWelcomeGiftConfig(scope);
  const quotePage = await loadQuotePageConfig(scope);
  const { checkout } = quotePage;
  const runningTests = QUOTE_PAGE_EXPERIMENT_NAMES.filter((test) => quotePage.experiments[test]);
  const websiteConfig = await loadWebsiteTestsConfig(scope);
  const websiteTests = WEBSITE_PAGE_TESTS.map((test) => ({ test, ...websiteConfig.tests[test] }));
  const options = await loadServiceOptionsConfig(scope);
  const terms = await loadPaymentTerms(scope);
  const { settings: pricing } = await loadPricingSettings(scope);
  const autonomy = [...stored.keys()].filter((key) => key.startsWith('autonomy.level:')).length;
  const callFirst = stored.get('call.first_enabled') !== false;
  const knowledge = await approvedKnowledge(scope);
  const approved = knowledge.length;
  const botLineSigned = knowledge.some((entry) => entry.key === 'are_you_a_bot');
  const told = await knowledgeTokenValues(scope);
  const areas = await readServiceAreas(scope);
  const cancelling = await readCancellationPolicy(scope);
  const offered = Object.values(options).filter((option) => option.enabled);
  const rules = await readHouseRules(scope);
  const reviewUrl = await readReviewUrl(scope);

  return {
    voice: { summary: 'As the desk’s instructions set it: “we”, for the business (ruling 269)' },
    emoji: { summary: emojiRuleWords(rules.emoji) },
    signer: {
      summary: `Ben, ${business?.tradingName ?? 'the business'}, Nottingham`,
      facts: [
        { label: 'Signer', value: 'Ben' },
        { label: 'Trading name', value: business?.tradingName ?? 'not set' },
        { label: 'Home town', value: 'Nottingham' },
      ],
    },
    signed_lines: {
      summary: botLineSigned
        ? `${approved} approved ${approved === 1 ? 'answer' : 'answers'} in the knowledge base, the bot line you signed among them`
        : `${approved} approved ${approved === 1 ? 'answer' : 'answers'} in the knowledge base; the bot line waits for your signature`,
      facts: [
        { label: 'Where they are signed', value: 'The Knowledge base page on the desk' },
        {
          label: 'The bot line',
          value: botLineSigned
            ? 'Signed'
            : 'Drafted in the captain’s words, waiting for its facts checked and your signature',
        },
      ],
    },
    call_offer: {
      summary: callFirst ? callRuleWords(rules) : 'Switched off: a call only when the customer asks',
      facts: [
        {
          label: 'When',
          value:
            rules.callOffer === 'selective'
              ? 'Only when chat can’t get there'
              : rules.callOffer === 'every_new_job'
                ? 'Every new job'
                : 'Only when asked',
        },
      ],
    },
    quote_call: {
      summary: rules.quoteCallLine
        ? `Quotes of ${pounds(rules.callThresholdPence)} or more offer a call`
        : 'Quotes offer no call',
      facts: [{ label: 'Big job from', value: pounds(rules.callThresholdPence) }],
    },
    growth_drafts: {
      summary:
        stored.get('growth.drafting') === true
          ? 'On: the agent drafts a page and an offer each week for your yes'
          : 'Off: nothing is drafted until you switch it on',
    },
    growth_treg_cap: {
      summary: `At most $${stored.get('growth.treg_cap_usd') ?? TREG_DEFAULT_CAP_USD} a month on calls through the treg caller, which the Maps rank check is not one of; a call that would pass it is not sent`,
    },
    review_link: {
      summary: reviewUrl
        ? `Happy customers are asked once to review at ${reviewUrl}`
        : 'No link set: the agent asks for no review',
      ...(reviewUrl ? { facts: [{ label: 'Link', value: reviewUrl }] } : {}),
    },
    ring_line: {
      summary: rules.ringLinePence
        ? `Ben rings once when a customer hesitates over a quote of ${pounds(rules.ringLinePence)} or more`
        : 'Ben rings nobody over a quote',
    },
    hours: {
      summary: `Calls ${clockLabel(OFFICE_HOURS)}; messages ${clockLabel(CONTACT_HOURS)}`,
      facts: [
        { label: 'Office and call hours', value: clockLabel(OFFICE_HOURS) },
        { label: 'Messages we start', value: clockLabel(CONTACT_HOURS) },
      ],
    },
    price_card: {
      summary: `${pounds(card.hourlyPence)} an hour, ${pounds(card.minimumChargePence)} minimum, ${bpsPercent(card.materialsMarkupBps)} on materials`,
      facts: [
        { label: 'Hourly rate', value: pounds(card.hourlyPence) },
        { label: 'Minimum charge', value: pounds(card.minimumChargePence) },
        { label: 'Materials markup', value: bpsPercent(card.materialsMarkupBps) },
        { label: 'TV mounting minimum', value: pounds(tvMountMinimumPence(card)) },
        {
          label: 'Emergency rate',
          value: emergency
            ? `${pounds(emergency.hourlyPence)} an hour, ${pounds(emergency.minimumChargePence)} minimum`
            : 'not set: emergency quoting is off',
        },
        ...Object.entries(card.categoryHourlyPence).flatMap(([category, pence]) =>
          pence === undefined
            ? []
            : [{ label: `Hourly: ${category.replaceAll('_', ' ')}`, value: pounds(pence) }],
        ),
      ],
    },
    date_options: {
      summary: flex.tiers.map((tier) => tier.label).join(', '),
      facts: flex.tiers.map((tier) => ({
        label: tier.label,
        value: tier.premium
          ? `${bpsPercent(tier.premium.labourBps)} on labour, ${pounds(tier.premium.minPence)} to ${pounds(tier.premium.maxPence)}`
          : tier.discountBps
            ? `${bpsPercent(tier.discountBps)} off labour`
            : 'full price',
      })),
    },
    quote_page: {
      summary: checkout.readyToPay
        ? 'Book opens one ready-to-pay sheet'
        : 'Book opens two panels: the day choices, then review and pay',
      facts: [
        { label: 'Ready-to-pay sheet', value: checkout.readyToPay ? 'on' : 'off' },
        {
          label: 'Ways to book',
          value: checkout.ways === 'three_ways' ? 'three ways on the price card' : 'one Book',
        },
        {
          label: 'Extras before paying',
          value: {
            one_then_after: 'one suggested extra',
            all_before: 'every extra on offer',
            after_only: 'none',
          }[checkout.extrasOffered],
        },
        {
          label: 'Day already chosen',
          value:
            checkout.dayPreset === 'soonest_cheaper' ? 'the soonest cheaper day' : 'the soonest standard day',
        },
        { label: 'Priority in its own row', value: checkout.priorityRow ? 'yes' : 'no' },
      ],
    },
    quote_page_tests: {
      summary: runningTests.length
        ? `Running: ${runningTests.map((test) => QUOTE_PAGE_TEST_WORDS[test]).join(', ')}`
        : 'No test running: every quote link shows the standard page',
      facts: QUOTE_PAGE_EXPERIMENT_NAMES.map((test) => ({
        label: QUOTE_PAGE_TEST_WORDS[test],
        value: quotePage.experiments[test] ? 'running' : 'off',
      })),
    },
    website_page_tests: {
      summary: websiteTests.some((test) => test.state !== 'off')
        ? `Live: ${websiteTests
            .filter((test) => test.state !== 'off')
            .map((test) => WEBSITE_PAGE_TEST_WORDS[test.test])
            .join('; ')}`
        : 'No test running: every visitor sees the standard page',
      facts: websiteTests.map((test) => ({
        label: WEBSITE_PAGE_TEST_WORDS[test.test],
        value:
          test.state === 'running'
            ? `running, ${test.share}% see the price-first page`
            : test.state === 'locked'
              ? `locked to the ${test.lockedTo === 'standard' ? 'standard' : 'price-first'} page`
              : 'off',
      })),
    },
    welcome_gift: {
      summary: gift.enabled
        ? `On: a job up to ${gift.maxMinutes} minutes free on quotes of ${pounds(gift.minQuotePence)} or more`
        : 'Off',
      facts: [
        { label: 'Offered', value: gift.enabled ? 'yes' : 'no' },
        { label: 'First-time customers only', value: gift.firstTimeOnly ? 'yes' : 'no' },
        { label: 'Smallest quote', value: pounds(gift.minQuotePence) },
        { label: 'Longest gift job', value: `${gift.maxMinutes} minutes` },
      ],
    },
    service_options: {
      summary: offered.length ? `${offered.length} offered` : 'None offered',
      facts: offered.map((option) => ({
        label: option.label,
        value: option.percentBps
          ? `${pounds(option.fixedPence)} plus ${bpsPercent(option.percentBps)}`
          : pounds(option.fixedPence),
      })),
    },
    deposit: {
      summary: `All of the materials and ${bpsPercent(terms.depositLabourBps)} of the labour; ${bpsPercent(terms.payInFullDiscountBps)} off paid in full`,
      facts: [
        { label: 'Deposit on labour', value: bpsPercent(terms.depositLabourBps) },
        { label: 'Deposit on materials', value: bpsPercent(terms.depositMaterialsBps) },
        { label: 'Paid in full', value: `${bpsPercent(terms.payInFullDiscountBps)} off` },
      ],
    },
    pay_share: { summary: `${percent(pricing.handymanLabourSharePercent)} of the labour` },
    service_area: {
      summary: `${areas.map((area) => area.name).join(', ')}${
        stored.has('area.coverage') ? '' : ' (the starting areas, until you set your own)'
      }`,
      facts: [
        ...areas.map((area) => ({
          label: area.name,
          value: `${area.districts.length} ${area.districts.length === 1 ? 'district' : 'districts'}, ${area.places.length} ${area.places.length === 1 ? 'place' : 'places'}`,
        })),
        ...(told.area_summary
          ? [{ label: 'What customers are told', value: `We cover ${told.area_summary}.` }]
          : []),
      ],
    },
    work_we_cover: {
      summary: 'Gas, electrical installation, regulated, structural and outside work are turned away',
    },
    cancellation: {
      summary: `Free until ${cancelling.freeHours} hours before; ${
        cancelling.after === 'keep_deposit'
          ? 'after that the deposit is kept'
          : cancelling.after === 'keep_part'
            ? `after that ${pounds(cancelling.keptPence!)} of the deposit is kept`
            : 'the deposit is always refunded'
      }`,
      facts: [
        ...(told.cancellation_terms ? [{ label: 'Cancelling', value: told.cancellation_terms }] : []),
        ...(told.reschedule_terms ? [{ label: 'Moving the date', value: told.reschedule_terms }] : []),
      ],
    },
    refund_limit: { summary: `Ben decides refunds up to ${pounds(await readRefundLimit(scope))} on a job` },
    spam_floor: {
      summary: `A stranger the desk is ${Math.round((await spamTagFloorOf(scope)) * 100)}% sure is selling to you is tagged: no reply, and calls go to voicemail`,
    },
    allocation: await allocationView(scope),
    tailoring: {
      summary: await tailoringSummary(scope),
    },
    autonomy: {
      summary: autonomy ? `${autonomy} action levels moved from launch` : 'Every action at its launch level',
      source: autonomy ? 'set' : 'default',
    },
  };
}

/** Who changed it, by name where they are a person in the business. */
async function changedByLabel(scope: BusinessScope, actor: string): Promise<string> {
  const partyId = actor.startsWith('party:') ? actor.slice('party:'.length) : null;
  if (partyId) {
    const [party] = await scope.tx
      .select({ name: parties.displayName })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)));
    if (party) return party.name;
  }
  return actor.startsWith('system:') ? 'The system' : actor;
}

/** Whether the viewer holds the right a setting needs beyond reading it. */
export const mayEdit = (settingId: string, viewer: SettingsViewer): boolean => {
  const needed = FOUNDER_SETTING_CAPABILITY[settingId];
  return needed === undefined || viewer.may(needed);
};

/** Who is looking: whether they may co-sign a waiting change is theirs to know. */
export interface SettingsViewer {
  actor: string;
  mayCosign: (signer: CosignSigner) => boolean;
  /** Whether they hold a capability: a setting may need more than `settings.manage`. */
  may: (capability: Capability) => boolean;
}

/** A waiting change as the queue and the settings page show it. */
async function proposalView(
  scope: BusinessScope,
  proposal: SettingProposal,
  viewer: SettingsViewer,
): Promise<SettingProposalView> {
  const preview = proposal.preview as { changes?: SettingProposalView['changes']; notes?: string[] };
  return {
    id: proposal.id,
    settingId: proposal.settingId,
    label: FOUNDER_SETTINGS.find((entry) => entry.id === proposal.settingId)?.label ?? proposal.settingId,
    signer: proposal.signer,
    changes: preview.changes ?? [],
    notes: preview.notes ?? [],
    reason: proposal.reason,
    proposedBy: await changedByLabel(scope, proposal.proposedBy),
    proposedAt: proposal.proposedAt.toISOString(),
    canDecide: proposal.proposedBy !== viewer.actor && viewer.mayCosign(proposal.signer),
  };
}

/** The changes waiting for a co-sign, oldest first. */
export async function settingProposals(
  scope: BusinessScope,
  viewer: SettingsViewer,
): Promise<{ proposals: SettingProposalView[] }> {
  const proposals: SettingProposalView[] = [];
  for (const proposal of await listPendingProposals(scope))
    proposals.push(await proposalView(scope, proposal, viewer));
  return { proposals };
}

/** One founder setting as it stands; null for an id that is not one. */
export async function founderSetting(
  scope: BusinessScope,
  id: string,
  viewer: SettingsViewer,
): Promise<FounderSettingView | null> {
  const view = await founderSettings(scope, viewer);
  return view.groups.flatMap((group) => group.settings).find((setting) => setting.id === id) ?? null;
}

export async function founderSettings(
  scope: BusinessScope,
  viewer: SettingsViewer,
): Promise<FounderSettingsView> {
  const waiting = new Map((await listPendingProposals(scope)).map((p) => [p.settingId, p]));
  const keys = FOUNDER_SETTINGS.flatMap((entry) => entry.keys);
  const rows = await scope.tx
    .select({
      id: settings.id,
      key: settings.key,
      value: settings.value,
      changedBy: settings.changedBy,
      changedAt: settings.changedAt,
    })
    .from(settings)
    .where(
      and(
        eq(settings.businessId, scope.businessId),
        or(inArray(settings.key, keys), like(settings.key, 'autonomy.level:%')),
      ),
    );
  const versions = rows.length
    ? await scope.tx
        .select({ settingId: settingVersions.settingId, n: count() })
        .from(settingVersions)
        .where(
          and(
            eq(settingVersions.businessId, scope.businessId),
            inArray(
              settingVersions.settingId,
              rows.map((row) => row.id),
            ),
          ),
        )
        .groupBy(settingVersions.settingId)
    : [];
  const versionCount = new Map(versions.map((v) => [v.settingId, v.n]));
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const stated = await statements(scope, new Map(rows.map((row) => [row.key, row.value])));

  const view = async (entry: FounderSettingEntry): Promise<FounderSettingView> => {
    const own =
      entry.id === 'autonomy'
        ? rows.filter((row) => row.key.startsWith('autonomy.level:'))
        : entry.keys.flatMap((key) => (byKey.has(key) ? [byKey.get(key)!] : []));
    const latest = own.sort((a, b) => b.changedAt.getTime() - a.changedAt.getTime())[0];
    const it = stated[entry.id]!;
    return {
      id: entry.id,
      label: entry.label,
      signer: entry.signer,
      source: it.source ?? (entry.keys.length === 0 ? 'code' : own.length ? 'set' : 'default'),
      summary: it.summary,
      facts: it.facts ?? [],
      edit:
        isFounderSettingEditId(entry.id) && mayEdit(entry.id, viewer)
          ? await currentEdit(scope, entry.id)
          : null,
      prepared:
        entry.id === 'review_link' && isFounderSettingEditId(entry.id) && mayEdit(entry.id, viewer)
          ? preparedReviewLink(await readGooglePlaceId(scope), await readReviewUrl(scope))
          : null,
      pending: waiting.has(entry.id) ? await proposalView(scope, waiting.get(entry.id)!, viewer) : null,
      lastChange: latest
        ? {
            by: await changedByLabel(scope, latest.changedBy),
            at: latest.changedAt.toISOString(),
            versions: own.reduce((sum, row) => sum + (versionCount.get(row.id) ?? 0), 0),
          }
        : null,
    };
  };

  const groups: FounderSettingsView['groups'] = [];
  for (const group of FOUNDER_SETTING_GROUPS) {
    const settingsOf: FounderSettingView[] = [];
    for (const entry of FOUNDER_SETTINGS.filter((e) => e.group === group.id))
      settingsOf.push(await view(entry));
    groups.push({ id: group.id, title: group.title, settings: settingsOf });
  }
  return { groups };
}

async function tailoringSummary(scope: BusinessScope): Promise<string> {
  const { enabled, standardPercent, since } = await readTailoring(scope);
  return enabled
    ? `On: ${standardPercent}% of new customers see the standard version, so today's tailoring can be measured against it`
    : since
      ? 'Off: no new customer is placed; those already placed keep their version'
      : 'Off: every customer is tailored and nothing is compared';
}

export const STRATEGY_WORDS = {
  as_built: 'As built: the nearest handyman who is free',
  full_days: 'Full days: the handyman whose day it fills best',
  short_drives: 'Short drives: the least added driving',
  soonest: 'Soonest: the earliest day, then the best fit',
  fair_share: 'Fair share: the handyman longest without a job',
} as const;

async function allocationView(scope: BusinessScope) {
  const { strategy, headStartMinutes, lateHandback } = await readAllocationSettings(scope);
  return {
    summary:
      strategy === 'as_built'
        ? 'Off: a booked day goes to the nearest handyman who is free, as before the day packer'
        : `On: ${STRATEGY_WORDS[strategy]}`,
    facts: [
      { label: 'Strategy', value: STRATEGY_WORDS[strategy] },
      {
        label: 'Head start on the Feed',
        value:
          strategy === 'as_built'
            ? `Everyone at once while off (saved: ${headStartMinutes} minutes)`
            : `${headStartMinutes} minutes`,
      },
      {
        label: 'A hand-back inside 48 hours',
        value:
          strategy === 'as_built' || lateHandback === 'bar'
            ? 'bars him for 7 days'
            : 'puts him last in line for 7 days',
      },
    ],
  };
}
