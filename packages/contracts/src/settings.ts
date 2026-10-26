/**
 * The settings registry: every key a business's `settings` table may hold, and the package that owns
 * its shape. The one settings writer (`writeSetting` in @handy-os/db) refuses a key that is not here,
 * so a row nothing reads cannot be written, and a key's history is kept from its first value.
 *
 * The value's shape is the owning package's to check before it writes (the money settings below,
 * `QUOTING_SETTINGS` and the pricing and materials schemas in @handy-os/quoting, the call settings in
 * @handy-os/comms, the routing settings in @handy-os/orchestration); the registry names the key and
 * its kind for the writer and a future founder settings page.
 */
import { z } from 'zod';
import type { SettingKind } from './vocabulary';

export interface SettingEntry {
  /** The package whose reader gives the key its meaning and checks its value. */
  readonly owner: string;
  /** A switch is on or off; a value is anything else. */
  readonly kind: SettingKind;
}

const value = (owner: string): SettingEntry => ({ owner, kind: 'value' });
const flag = (owner: string): SettingEntry => ({ owner, kind: 'switch' });

/** The pricing engine's settings: `pricing.<name>` for each of @handy-os/quoting's `PricingSettings`. */
const PRICING = [
  'materials_margin_percent',
  'deposit_percent',
  'pay_in_full_discount_percent',
  'reference_contingency_percent',
  'deposit_split_threshold_pence',
  'max_batch_discount_percent',
  'min_margin_pence_per_hour',
  'attendance_fee_pence',
  'material_collection_fee_pence',
  'travel_bands',
  'bracket_ceiling_multiplier',
  'setup_minutes',
  'cleanup_minutes',
  'time_steps',
  'handyman_max_steps',
  'handyman_labour_share_percent',
  'vat_standard_rate_bps',
] as const;

/** The materials catalogue's settings: `materials.<name>` for each of @handy-os/quoting's `MaterialsSettings`. */
const MATERIALS = [
  'reprice_interval_days',
  'category_crawl_interval_days',
  'stale_after_days',
  'sourcing',
  'screwfix_categories',
  'seed_keywords',
  'max_results_per_keyword',
  'apify_max_charge_usd',
  'catalogue_limit',
] as const;

export const SETTINGS_REGISTRY: Readonly<Record<string, SettingEntry>> = {
  ...Object.fromEntries(PRICING.map((name) => [`pricing.${name}`, value('quoting')])),
  'pricing.decomposed_pricing_enabled': flag('quoting'),
  ...Object.fromEntries(MATERIALS.map((name) => [`materials.${name}`, value('quoting')])),
  'quoting.flex_tiers': value('quoting'),
  'quoting.rate_card': value('quoting'),
  'quoting.drafter': value('quoting'),
  'quoting.welcome_gift': value('quoting'),
  'quoting.price_factors': value('quoting'),
  'quoting.price_card': value('quoting'),
  'quoting.emergency_rate': value('quoting'),
  'quoting.service_options': value('quoting'),

  'vat.scheme': value('money'),
  'vat.flat_rate_bps': value('money'),
  'cis.employer_reference': value('money'),
  'invoice.whatsapp_template': value('money'),
  'invoice.reminder_whatsapp_template': value('money'),
  'invoice.public_liability': value('money'),
  'invoice.review_summary': value('money'),
  'invoice.dbs': value('money'),
  'invoice.insured': value('money'),
  'invoice.next_day_slots': value('money'),
  'insurance.policy': value('money'),

  'call.bridge_enabled': flag('comms'),
  'call.recording': flag('comms'),
  'call.recording_notice': value('comms'),
  'call.business_fallback_e164': value('comms'),
  'call.ben_e164': value('comms'),
  'call.missed_call_text': value('comms'),
  'call.customer_missed_text': value('comms'),
  'call.voice': value('comms'),
  'call.pool_numbers': value('comms'),
  'call.masked_grace_days': value('comms'),
  'call.callback_target_minutes': value('comms'),
  'call.keyterms': value('comms'),
  'call.first_enabled': flag('comms'),
  'call.speed_to_lead_minutes': value('api'),
  'comms.approved_templates': value('comms'),
  'router.known_suppliers': value('comms'),
  'router.low_confidence': value('worker'),
  'app.public_origin': value('comms'),

  'routing.day_aim_pence': value('orchestration'),
  'routing.max_drive_minutes': value('orchestration'),
  'routing.grouped_days_first': flag('orchestration'),
  'routing.outside_provider': value('orchestration'),
  'matching.offer_timeout_minutes': value('orchestration'),

  'policy.refund_limit_pence': value('desk'),
  'policy.cancellation': value('desk'),
  'area.districts': value('desk'),

  'compliance.marketing_requires_consent': flag('identity'),
  'compliance.retention_enabled': flag('compliance'),
  ...Object.fromEntries(
    ['call_recording', 'transcript', 'customer_media', 'conversation', 'transient', 'fixture'].map((kind) => [
      `compliance.retention.${kind}_days`,
      value('compliance'),
    ]),
  ),
};

/**
 * Keys made from a name the owner holds: a sender's switch (`senderSwitchKey` in @handy-os/comms) and
 * an action's autonomy level (`autonomySettingKey`).
 */
const SETTING_FAMILIES: readonly { readonly pattern: RegExp; readonly entry: SettingEntry }[] = [
  { pattern: /^comms\.senders\.[a-z][a-z0-9_.]*\.enabled$/, entry: flag('comms') },
  { pattern: /^autonomy\.level:[a-z][a-z0-9_.]*:(?:\*|[a-z0-9_]+)$/, entry: value('desk') },
];

/** The registry's entry for a key, or null when the key is not one a business may hold. */
export function settingEntry(key: string): SettingEntry | null {
  if (Object.hasOwn(SETTINGS_REGISTRY, key)) return SETTINGS_REGISTRY[key]!;
  return SETTING_FAMILIES.find((family) => family.pattern.test(key))?.entry ?? null;
}

export const isRegisteredSettingKey = (key: string): boolean => settingEntry(key) !== null;

/**
 * The founder's settings: the small set of taste and policy a business owner tunes (the settings
 * design, data/hos-settings-design/report.md, and the captain's answers of 25 Oct 2026). Each names
 * its explicit registry keys (dynamic families are resolved by the reader), and who signs a change:
 * the founder alone, the founder with Ben's co-sign where it touches his working day or money, or
 * the founder with a second staff signer where it changes what handymen are paid.
 */
export const FOUNDER_SETTING_GROUPS = [
  { id: 'voice', title: 'Voice and wording' },
  { id: 'calls', title: 'Calls' },
  { id: 'prices', title: 'Quotes and prices' },
  { id: 'area', title: 'Where we work and what we do' },
  { id: 'policies', title: 'Customer policies' },
] as const;
export type FounderSettingGroup = (typeof FOUNDER_SETTING_GROUPS)[number]['id'];

export const FOUNDER_SETTING_SIGNERS = ['founder', 'ben', 'second_signer'] as const;
export type FounderSettingSigner = (typeof FOUNDER_SETTING_SIGNERS)[number];

export interface FounderSettingEntry {
  readonly id: string;
  readonly group: FounderSettingGroup;
  readonly label: string;
  /** Explicit registry keys; empty entries may use dynamic families or other reader sources. */
  readonly keys: readonly string[];
  readonly signer: FounderSettingSigner;
}

export const FOUNDER_SETTINGS: readonly FounderSettingEntry[] = [
  { id: 'voice', group: 'voice', label: 'Voice', keys: [], signer: 'founder' },
  { id: 'emoji', group: 'voice', label: 'Emoji', keys: [], signer: 'founder' },
  { id: 'signer', group: 'voice', label: 'Signs as', keys: [], signer: 'founder' },
  { id: 'signed_lines', group: 'voice', label: 'Lines you sign', keys: [], signer: 'founder' },
  { id: 'call_offer', group: 'calls', label: 'Call offer', keys: ['call.first_enabled'], signer: 'founder' },
  { id: 'quote_call', group: 'calls', label: 'Call on big quotes', keys: [], signer: 'founder' },
  { id: 'hours', group: 'calls', label: 'Hours', keys: [], signer: 'ben' },
  {
    id: 'price_card',
    group: 'prices',
    label: 'Price card',
    keys: ['quoting.price_card', 'pricing.materials_margin_percent', 'quoting.emergency_rate'],
    signer: 'founder',
  },
  {
    id: 'date_options',
    group: 'prices',
    label: 'Date options',
    keys: ['quoting.flex_tiers'],
    signer: 'founder',
  },
  {
    id: 'welcome_gift',
    group: 'prices',
    label: 'Welcome gift',
    keys: ['quoting.welcome_gift'],
    signer: 'founder',
  },
  {
    id: 'service_options',
    group: 'prices',
    label: 'Service options',
    keys: ['quoting.service_options'],
    signer: 'founder',
  },
  {
    id: 'deposit',
    group: 'prices',
    label: 'Deposit',
    keys: ['pricing.deposit_percent', 'pricing.pay_in_full_discount_percent'],
    signer: 'ben',
  },
  {
    id: 'pay_share',
    group: 'prices',
    label: 'Handyman pay share',
    keys: ['pricing.handyman_labour_share_percent'],
    signer: 'second_signer',
  },
  { id: 'service_area', group: 'area', label: 'Service area', keys: ['area.districts'], signer: 'ben' },
  { id: 'work_we_cover', group: 'area', label: 'Work we cover', keys: [], signer: 'ben' },
  {
    id: 'cancellation',
    group: 'policies',
    label: 'Cancellation',
    keys: ['policy.cancellation'],
    signer: 'ben',
  },
  {
    id: 'refund_limit',
    group: 'policies',
    label: 'Refund limit for Ben',
    keys: ['policy.refund_limit_pence'],
    signer: 'founder',
  },
  { id: 'autonomy', group: 'policies', label: 'How much the AI does', keys: [], signer: 'founder' },
];

/**
 * The business's cancellation terms (the captain's answer D2, 25 Oct 2026): free to cancel until
 * `freeHours` before the booked day; after that, the deposit is kept, a fixed part of it is kept, or
 * nothing is. They are what customers are told (the knowledge base's `{cancellation_terms}`) and what
 * Ben goes by; a refund is still decided on the desk. Moving a date is a separate rule (rulings 136,
 * 230): free until 24 hours before, then £15. Statutory cancellation rights are not overridden by
 * this and still need a legal check.
 */
export const CANCELLATION_AFTER = ['keep_deposit', 'keep_part', 'refund_all'] as const;
export type CancellationAfter = (typeof CANCELLATION_AFTER)[number];
export const CancellationPolicy = z
  .strictObject({
    freeHours: z.number().int().min(0).max(168),
    after: z.enum(CANCELLATION_AFTER),
    /** For `keep_part`: what is kept of the deposit, in pence. */
    keptPence: z.number().int().min(100).max(100_000).nullable(),
  })
  .refine((p) => (p.after === 'keep_part') === (p.keptPence !== null), {
    message: 'a kept part is named exactly when part of the deposit is kept',
    path: ['keptPence'],
  });
export type CancellationPolicy = z.infer<typeof CancellationPolicy>;
export const DEFAULT_CANCELLATION_POLICY: CancellationPolicy = {
  freeHours: 48,
  after: 'keep_deposit',
  keptPence: null,
};

const wholePounds = (pence: number) =>
  pence % 100 === 0 ? `£${pence / 100}` : `£${(pence / 100).toFixed(2)}`;

/** The terms in the words customers are told, as a clause: "cancel more than 48 hours before ...". */
export function cancellationWords(policy: CancellationPolicy): string {
  if (policy.after === 'refund_all') return 'you get your full deposit back whenever you cancel';
  const before = `cancel more than ${policy.freeHours} hours before your booked day and you get your full deposit back`;
  return policy.after === 'keep_deposit'
    ? `${before}; inside ${policy.freeHours} hours the deposit is kept`
    : `${before}; inside ${policy.freeHours} hours we keep ${wholePounds(policy.keptPence!)} of it to cover the slot`;
}

/**
 * The business's service area (the captain's answer D3): the postcode districts it works in, picked on
 * a map. What customers are told of it (the knowledge base's `{area_summary}`) is made from the list.
 */
export const POSTCODE_DISTRICT_PATTERN = /^[A-Z]{1,2}[0-9][0-9A-Z]?$/;
export const ServiceAreaDistricts = z
  .array(z.string().regex(POSTCODE_DISTRICT_PATTERN))
  .min(1)
  .max(200)
  .refine((all) => new Set(all).size === all.length, { message: 'a district is listed twice' });

/**
 * The approximate middle of each district the map shows to pick from: the Nottingham districts and the
 * Derbyshire ones near them. Approximate centres, for placing a dot, not addresses; a district not
 * here is added by typing it.
 */
export const POSTCODE_DISTRICT_POINTS: Readonly<Record<string, { latitude: number; longitude: number }>> = {
  NG1: { latitude: 52.9536, longitude: -1.1505 },
  NG2: { latitude: 52.9376, longitude: -1.1319 },
  NG3: { latitude: 52.9653, longitude: -1.1317 },
  NG4: { latitude: 52.9711, longitude: -1.0845 },
  NG5: { latitude: 52.987, longitude: -1.1563 },
  NG6: { latitude: 53.0021, longitude: -1.1976 },
  NG7: { latitude: 52.9449, longitude: -1.1858 },
  NG8: { latitude: 52.9601, longitude: -1.2118 },
  NG9: { latitude: 52.9257, longitude: -1.2185 },
  NG10: { latitude: 52.8994, longitude: -1.2713 },
  NG11: { latitude: 52.8998, longitude: -1.1675 },
  NG12: { latitude: 52.9132, longitude: -1.0714 },
  NG13: { latitude: 52.9531, longitude: -0.9504 },
  NG14: { latitude: 53.0124, longitude: -1.0662 },
  NG15: { latitude: 53.0402, longitude: -1.2051 },
  NG16: { latitude: 53.0109, longitude: -1.2696 },
  DE1: { latitude: 52.9225, longitude: -1.4746 },
  DE3: { latitude: 52.9059, longitude: -1.5456 },
  DE7: { latitude: 52.9706, longitude: -1.3094 },
  DE21: { latitude: 52.9353, longitude: -1.4216 },
  DE22: { latitude: 52.9477, longitude: -1.4935 },
  DE23: { latitude: 52.9006, longitude: -1.4908 },
  DE24: { latitude: 52.8945, longitude: -1.4436 },
  DE72: { latitude: 52.8879, longitude: -1.3659 },
};

/** The postcode areas named in words, in the order they are said; any other area is said by its letters, after them. */
const AREA_NAMES: Readonly<Record<string, string>> = { NG: 'Nottingham', DE: 'Derby', LE: 'Leicester' };
const areaOrder = (prefix: string) => {
  const at = Object.keys(AREA_NAMES).indexOf(prefix);
  return at < 0 ? Object.keys(AREA_NAMES).length : at;
};

/** A run of three or more districts in a row as "NG1 to NG3"; anything shorter, district by district. */
function runs(numbers: number[], prefix: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < numbers.length;) {
    let j = i;
    while (j + 1 < numbers.length && numbers[j + 1] === numbers[j]! + 1) j += 1;
    if (j - i >= 2) out.push(`${prefix}${numbers[i]} to ${prefix}${numbers[j]}`);
    else out.push(...numbers.slice(i, j + 1).map((n) => `${prefix}${n}`));
    i = j + 1;
  }
  return out;
}

const listWords = (items: string[]) =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/** The districts in the words customers are told: "Nottingham postcodes NG1 to NG16, and Derby postcodes DE7 and DE72". */
export function areaWords(districts: readonly string[]): string {
  const byArea = new Map<string, string[]>();
  for (const district of districts) {
    const prefix = /^[A-Z]+/.exec(district)![0];
    byArea.set(prefix, [...(byArea.get(prefix) ?? []), district]);
  }
  const parts = [...byArea.entries()]
    .sort(([a], [b]) => areaOrder(a) - areaOrder(b) || a.localeCompare(b))
    .map(([prefix, all]) => {
      const numbered = all
        .filter((d) => /^[A-Z]+[0-9]+$/.test(d))
        .map((d) => Number(d.slice(prefix.length)))
        .sort((a, b) => a - b);
      const other = all.filter((d) => !/^[A-Z]+[0-9]+$/.test(d)).sort();
      const named = [...runs(numbered, prefix), ...other];
      return `${AREA_NAMES[prefix] ?? prefix} postcodes ${listWords(named)}`;
    });
  return parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}`;
}
