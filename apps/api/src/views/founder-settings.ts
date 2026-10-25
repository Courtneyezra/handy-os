/**
 * The founder's settings, read only: the eighteen taste and policy settings of the settings design
 * (`FOUNDER_SETTINGS` in @handy-os/contracts), each as the system runs on it today, in plain words,
 * with its last change. A setting the business has not set shows its default; one still fixed in code
 * says so, and shows the value the code holds. Nothing here writes.
 */
import {
  FOUNDER_SETTING_GROUPS,
  FOUNDER_SETTINGS,
  isFounderSettingEditId,
  type FounderSettingEntry,
  type FounderSettingSource,
  type FounderSettingsView,
  type FounderSettingView,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { approvedKnowledge, knowledgeTokenValues, readRefundLimit } from '@handy-os/desk';
import { loadPaymentTerms } from '@handy-os/money';
import {
  loadEmergencyRate,
  loadFlexConfig,
  loadPriceCard,
  loadPricingSettings,
  loadServiceOptionsConfig,
  loadWelcomeGiftConfig,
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
  const options = await loadServiceOptionsConfig(scope);
  const terms = await loadPaymentTerms(scope);
  const { settings: pricing } = await loadPricingSettings(scope);
  const autonomy = [...stored.keys()].filter((key) => key.startsWith('autonomy.level:')).length;
  const callFirst = stored.get('call.first_enabled') !== false;
  const approved = (await approvedKnowledge(scope)).length;
  const told = await knowledgeTokenValues(scope);
  const offered = Object.values(options).filter((option) => option.enabled);

  return {
    voice: { summary: 'As the desk’s instructions set it: Ben’s own first person' },
    emoji: {
      summary: 'A wave, a smile or a laugh where it fits, at most one a reply, none in a serious message',
    },
    signer: {
      summary: `Ben, ${business?.tradingName ?? 'the business'}, Nottingham`,
      facts: [
        { label: 'Signer', value: 'Ben' },
        { label: 'Trading name', value: business?.tradingName ?? 'not set' },
        { label: 'Home town', value: 'Nottingham' },
      ],
    },
    signed_lines: {
      summary: `${approved} approved ${approved === 1 ? 'answer' : 'answers'} in the knowledge base; the lines you sign join them in a later release`,
    },
    call_offer: {
      summary: callFirst
        ? 'Offered to a new job enquiry once every job is described'
        : 'Switched off: a call only when the customer asks',
    },
    quote_call: { summary: 'Not offered yet' },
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
      summary: 'Not set: each handyman’s own radius decides who is offered a job',
      facts: told.area_summary ? [{ label: 'What customers are told', value: told.area_summary }] : [],
    },
    work_we_cover: {
      summary: 'Gas, electrical installation, regulated, structural and outside work are turned away',
    },
    cancellation: {
      summary: 'As the knowledge base tells customers, until it is a setting',
      facts: [
        ...(told.cancellation_terms ? [{ label: 'Cancelling', value: told.cancellation_terms }] : []),
        ...(told.reschedule_terms ? [{ label: 'Moving the date', value: told.reschedule_terms }] : []),
      ],
    },
    refund_limit: { summary: `Ben decides refunds up to ${pounds(await readRefundLimit(scope))} on a job` },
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

/** One founder setting as it stands; null for an id that is not one. */
export async function founderSetting(scope: BusinessScope, id: string): Promise<FounderSettingView | null> {
  const view = await founderSettings(scope);
  return view.groups.flatMap((group) => group.settings).find((setting) => setting.id === id) ?? null;
}

export async function founderSettings(scope: BusinessScope): Promise<FounderSettingsView> {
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
      edit: isFounderSettingEditId(entry.id) ? await currentEdit(scope, entry.id) : null,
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
