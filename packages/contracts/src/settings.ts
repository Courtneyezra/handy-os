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
  { id: 'service_area', group: 'area', label: 'Service area', keys: [], signer: 'ben' },
  { id: 'work_we_cover', group: 'area', label: 'Work we cover', keys: [], signer: 'ben' },
  { id: 'cancellation', group: 'policies', label: 'Cancellation', keys: [], signer: 'ben' },
  {
    id: 'refund_limit',
    group: 'policies',
    label: 'Refund limit for Ben',
    keys: ['policy.refund_limit_pence'],
    signer: 'founder',
  },
  { id: 'autonomy', group: 'policies', label: 'How much the AI does', keys: [], signer: 'founder' },
];
