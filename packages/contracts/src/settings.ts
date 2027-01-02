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
import type { Capability } from './roles';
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
  'quoting.pay_tiers': value('quoting'),
  'quoting.drafter': value('quoting'),
  'quoting.auto_send.enabled': flag('desk'),
  'quoting.auto_send.max_value_pence': value('desk'),
  'quoting.auto_send.review_every': value('desk'),
  'quoting.welcome_gift': value('quoting'),
  'quoting.quote_page': value('quoting'),
  'quoting.measuring_agent': value('quoting'),
  'quoting.send_wait': value('quoting'),
  /** Whether the growth skill's weekly run drafts pages and offers. Off until the founder switches it on (HAO-1300). */
  'growth.drafting': flag('orchestration'),
  /** The most a month of Google Maps rank checks may cost at DataForSEO, in US dollars (2). */
  'growth.maps_rank_cap_usd': value('orchestration'),
  /** The most a month of treg calls of every kind may cost, in US dollars: 5 by default, 0 to 50. */
  'growth.treg_cap_usd': value('orchestration'),
  /** Whether the daily read of Google reviews drafts a reply to each new one for a person to approve. Off until the founder switches it on (HAO-2130). */
  'growth.review_replies': flag('orchestration'),
  /** The day a daily Google reviews read stopped at its page limit with reviews unread, else false: the founder is told until a read reaches the end. */
  'growth.reviews_incomplete': value('orchestration'),
  'quoting.website_tests': value('quoting'),
  'quoting.customer_price': value('quoting'),
  'quoting.reviews': value('quoting'),
  'quoting.work_gallery': value('quoting'),
  'quoting.hero_image': value('quoting'),
  'quoting.team': value('quoting'),
  'quoting.videos': value('quoting'),
  'quoting.price_factors': value('quoting'),
  'quoting.price_card': value('quoting'),
  'quoting.emergency_rate': value('quoting'),
  'quoting.service_options': value('quoting'),
  'quoting.cost_assumptions': value('quoting'),
  'quoting.price_band_percent': value('quoting'),
  'quoting.fast_track': value('quoting'),
  'quoting.evening_fee_pence': value('quoting'),
  'quoting.evening_priority_fee_pence': value('quoting'),
  /** Whether the second quote follow-up goes. Off until the business switches it on (HAO-1956). */
  'quoting.second_follow_up.enabled': flag('quoting'),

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
  'proof.invoice_records': value('money'),
  'proof.proof_of_work': value('money'),
  'insurance.policy': value('money'),

  'call.bridge_enabled': flag('comms'),
  'call.recording': flag('comms'),
  'call.recording_notice': value('comms'),
  'call.business_fallback_e164': value('comms'),
  'call.ben_e164': value('comms'),
  'call.office_sip': value('comms'),
  'call.inbound_hours': value('comms'),
  'call.new_caller_screen': value('comms'),
  'call.missed_call_text': value('comms'),
  'call.customer_missed_text': value('comms'),
  'call.voice': value('comms'),
  'call.pool_numbers': value('comms'),
  'call.masked_grace_days': value('comms'),
  'call.callback_target_minutes': value('comms'),
  'call.keyterms': value('comms'),
  'call.first_enabled': flag('comms'),
  'call.task_on_new_lead': flag('comms'),
  'call.ringback_minutes': value('comms'),
  'call.min_talk_seconds': value('comms'),
  'call.alert_pushover_keys': value('comms'),
  'call.office_ring_seconds': value('comms'),
  'call.heads_up_seconds': value('comms'),
  'call.line_wait_minutes': value('comms'),
  'calls.offer_policy': value('desk'),
  'calls.offer_threshold_pence': value('desk'),
  'calls.quote_call_line': flag('desk'),
  'calls.ring_line_pence': value('desk'),
  'voice.emoji': value('desk'),
  'call.speed_to_lead_minutes': value('api'),
  'comms.approved_templates': value('comms'),
  /** The staff mailboxes whose inbound mail the desk's email log keeps (`EMAIL_LOG_ADDRESSES_SETTING`). */
  'comms.email_log_addresses': value('comms'),
  /** When the email log imported the mail the provider already stored: set once, on the first production run. */
  'comms.email_log_imported_at': value('comms'),
  'router.known_suppliers': value('comms'),
  'router.low_confidence': value('worker'),
  'router.spam_tag_floor': value('comms'),
  'app.public_origin': value('comms'),
  'desk.waiting_notice.approver_minutes': value('comms'),
  'desk.waiting_notice.owner_minutes': value('comms'),
  'desk.waiting_notice.owner_e164': value('comms'),

  'availability.vouch_days': value('scheduling'),
  'availability.nudge_weekday': value('scheduling'),
  'availability.nudge_uk_time': value('scheduling'),
  'scheduling.between_jobs_minutes': value('scheduling'),
  'scheduling.collection_minutes': value('scheduling'),

  'routing.day_aim_pence': value('orchestration'),
  'routing.max_drive_minutes': value('orchestration'),
  'routing.grouped_days_first': flag('orchestration'),
  'routing.outside_provider': value('orchestration'),
  'matching.offer_timeout_minutes': value('orchestration'),
  'night.accept_minutes': value('orchestration'),
  'night.make_safe_minutes': value('orchestration'),
  'matching.fill_first_below_percent': value('orchestration'),
  'matching.offer_floor_days': value('orchestration'),
  'matching.soft_radius_miles': value('orchestration'),
  // Customer picks: Handy's list of free extras a handyman's offer may name, one each, at his cost.
  'picks.free_extras': value('orchestration'),
  // How long a handyman booked straight in by a payment may hand the job back with no bar.
  'picks.hand_back_minutes': value('orchestration'),
  'routing.new_day_cost_minutes': value('orchestration'),
  // A small job alone on an empty day is offered with a customer charge that lifts the handyman's visit to the floor (HAO-876 Part 2); off until switched on.
  'routing.lone_visit_charge': flag('orchestration'),
  'routing.lone_visit_floor_pence': value('orchestration'),
  // The day packer chooses the handyman at every booking step (HAO-876): as_built is today's rules.
  'allocation.strategy': value('orchestration'),
  // Minutes the packer's pick has to himself before the Feed alerts everyone else; 0 alerts all at once.
  'allocation.head_start_minutes': value('orchestration'),
  // What a hand-back inside 48 hours costs under the packer: last_in_line for 7 days, or bar (today's).
  'allocation.late_handback': value('orchestration'),
  // Two handymen on one day, only when no single handyman can do a job in the customer's time frame (HAO-876).
  'allocation.team_days': value('orchestration'),
  'quote_wait.promise_minutes': value('orchestration'),
  'quote_wait.update_minutes': value('orchestration'),
  'quote_wait.alert_minutes': value('orchestration'),
  'quote_wait.line': value('orchestration'),
  'quote_wait.update_line': value('orchestration'),
  'quote_wait.closed_line': value('orchestration'),
  'quote_wait.no_handyman_line': value('orchestration'),
  'quote_wait.review_line': value('orchestration'),
  'aftercare.review_url': value('orchestration'),
  'aftercare.google_place_id': value('orchestration'),

  // The business's seasonal offers, each with the dates it is live (`OffersSetting`); read through @handy-os/desk, set through @handy-os/quoting.
  'marketing.offers': value('quoting'),
  // Which words of each offer the code filled the gift's minimum into (`OfferFilledWords`), kept beside the offers so a release that reads only them is untouched.
  'marketing.offer_filled_words': value('quoting'),

  'policy.refund_limit_pence': value('desk'),
  'desk.tailoring': value('desk'),
  /** Working minutes a customer waits on a chat staff hold before the AI answers them (`staffHandbackMinutes`). */
  'desk.staff_handback_minutes': value('desk'),
  'policy.cancellation': value('desk'),
  // The areas the business works in, each with its postcode districts and places (`ServiceAreas`).
  // It replaced `area.districts` (a bare district list) on 26 Nov 2026; nothing reads that key.
  'area.coverage': value('desk'),

  // Off until the business switches it on: the tenant's upkeep score is an evaluation of a person.
  'visits.upkeep_score_enabled': flag('orchestration'),
  // Off until the business switches it on: the outreach skill writes to people who have not written to us.
  'outreach.enabled': flag('orchestration'),
  // Off until the captain switches it on: HandyCam's centre button in the handyman app. On in staging.
  'handyman.handycam': flag('orchestration'),
  'compliance.marketing_requires_consent': flag('identity'),
  // Off until every running build reads scoped grants: no grant is issued while it is off.
  'identity.scoped_grants': flag('identity'),
  'compliance.retention_enabled': flag('compliance'),
  'compliance.privacy_contact': value('compliance'),
  ...Object.fromEntries(
    [
      'call_recording',
      'transcript',
      'customer_media',
      'conversation',
      'transient',
      'visit_video',
      'fixture',
      'google_review',
    ].map((kind) => [`compliance.retention.${kind}_days`, value('compliance')]),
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

/**
 * How a booked day picks its handyman. `as_built` is the rules before the day packer, and the way
 * back. The domain package holds the same names for the packer's order; a test holds the two equal.
 */
export const ALLOCATION_STRATEGY_NAMES = [
  'as_built',
  'full_days',
  'short_drives',
  'soonest',
  'fair_share',
] as const;
/** What a hand-back inside 48 hours costs while the packer is on: last in line for 7 days, or the bar. */
export const LATE_HANDBACK_RULE_NAMES = ['last_in_line', 'bar'] as const;
/** Whether a job no single handyman can do in the customer's time frame may be booked to two handymen on one day. */
export const TEAM_DAYS_NAMES = ['off', 'only_when_needed'] as const;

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
  { id: 'emoji', group: 'voice', label: 'Emoji', keys: ['voice.emoji'], signer: 'founder' },
  { id: 'signer', group: 'voice', label: 'Signs as', keys: [], signer: 'founder' },
  { id: 'signed_lines', group: 'voice', label: 'Lines you sign', keys: [], signer: 'founder' },
  {
    id: 'call_offer',
    group: 'calls',
    label: 'Call offer',
    keys: ['call.first_enabled', 'calls.offer_policy', 'calls.offer_threshold_pence'],
    signer: 'founder',
  },
  {
    id: 'quote_call',
    group: 'calls',
    label: 'Call on big quotes',
    keys: ['calls.quote_call_line'],
    signer: 'founder',
  },
  {
    id: 'ring_line',
    group: 'calls',
    label: 'Ring on big quotes',
    keys: ['calls.ring_line_pence'],
    signer: 'founder',
  },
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
    id: 'quote_page',
    group: 'prices',
    label: 'Quote page checkout',
    keys: ['quoting.quote_page'],
    signer: 'founder',
  },
  {
    id: 'quote_page_tests',
    group: 'prices',
    label: 'Quote page tests',
    keys: ['quoting.quote_page'],
    signer: 'founder',
  },
  {
    id: 'website_page_tests',
    group: 'prices',
    label: 'Website page tests',
    keys: ['quoting.website_tests'],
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
  { id: 'service_area', group: 'area', label: 'Service area', keys: ['area.coverage'], signer: 'ben' },
  { id: 'work_we_cover', group: 'area', label: 'Work we cover', keys: [], signer: 'ben' },
  {
    id: 'allocation',
    group: 'area',
    label: 'Who gets a booked day',
    keys: [
      'allocation.strategy',
      'allocation.head_start_minutes',
      'allocation.late_handback',
      'allocation.team_days',
    ],
    signer: 'ben',
  },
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
  {
    id: 'spam_floor',
    group: 'policies',
    label: 'Spam tagging',
    keys: ['router.spam_tag_floor'],
    signer: 'founder',
  },
  {
    id: 'tailoring',
    group: 'policies',
    label: 'Customers who see the standard version',
    keys: ['desk.tailoring'],
    signer: 'founder',
  },
  {
    id: 'growth_drafts',
    group: 'policies',
    label: 'Growth drafts',
    keys: ['growth.drafting'],
    signer: 'founder',
  },
  {
    id: 'growth_treg_cap',
    group: 'policies',
    label: 'Monthly cap on calls through the treg caller',
    keys: ['growth.treg_cap_usd'],
    signer: 'founder',
  },
  {
    id: 'review_link',
    group: 'policies',
    label: 'Review link',
    keys: ['aftercare.review_url'],
    signer: 'founder',
  },
  { id: 'autonomy', group: 'policies', label: 'How much the AI does', keys: [], signer: 'founder' },
];

/**
 * The right a setting needs beyond `settings.manage`. Growth drafts starts weekly paid model calls, so
 * only the one who may approve a growth draft (the owner) turns it on or off; an admin cannot.
 */
export const FOUNDER_SETTING_CAPABILITY: Readonly<Record<string, Capability>> = {
  growth_drafts: 'growth.approve',
  growth_treg_cap: 'growth.approve',
};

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
 * The business's service area (the captain's answer D3; the founder, 26 Nov 2026): the areas it works
 * in, each named as customers name it ("Nottingham", "Derby") and holding its postcode districts and
 * the towns, villages and neighbourhoods in it, so a full postcode, a district or a place name can be
 * checked against it (`coverageOf` in @handy-os/domain). What customers are told of it (the knowledge
 * base's `{area_summary}`, the out-of-area line) is made from the same list.
 */
export const POSTCODE_DISTRICT_PATTERN = /^[A-Z]{1,2}[0-9][0-9A-Z]?$/;
const RE_PLACE_NAME = /^[\p{L}][\p{L}\p{N} '&.()-]*$/u;
export const ServiceAreaEntry = z.strictObject({
  name: z.string().trim().min(1).max(60).regex(RE_PLACE_NAME, 'an area is named in words'),
  districts: z
    .array(z.string().regex(POSTCODE_DISTRICT_PATTERN, 'a district is an outward code such as NG7 or DE23'))
    .min(1, 'an area holds at least one postcode district')
    .max(200),
  places: z
    .array(z.string().trim().min(1).max(60).regex(RE_PLACE_NAME, 'a place is named in words'))
    .max(300),
});
export type ServiceAreaEntry = z.infer<typeof ServiceAreaEntry>;
export const ServiceAreas = z
  .array(ServiceAreaEntry)
  .min(1)
  .max(20)
  .refine((all) => new Set(all.map((a) => a.name.toLowerCase())).size === all.length, {
    message: 'an area is named twice',
  });
export type ServiceAreas = z.infer<typeof ServiceAreas>;

const numbered = (prefix: string, numbers: readonly number[]) => numbers.map((n) => `${prefix}${n}`);

/**
 * The areas until the founder sets them: Nottingham and Derby, with the districts within about 20
 * miles and the places the website named (Beeston, West Bridgford, Arnold, Carlton, Hucknall,
 * Allestree, Mickleover) first, so production answers well before anyone edits it.
 */
export const DEFAULT_SERVICE_AREAS: ServiceAreas = [
  {
    name: 'Nottingham',
    districts: numbered('NG', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]),
    places: [
      'Beeston',
      'West Bridgford',
      'Arnold',
      'Carlton',
      'Hucknall',
      'Clifton',
      'Bulwell',
      'Basford',
      'Sherwood',
      'Mapperley',
      'Gedling',
      'Netherfield',
      'Sneinton',
      'Lenton',
      'Radford',
      'Wollaton',
      'Aspley',
      'Bilborough',
      'Bramcote',
      'Stapleford',
      'Chilwell',
      'Toton',
      'Long Eaton',
      'Ruddington',
      'Wilford',
      'Keyworth',
      'Radcliffe on Trent',
      'Bingham',
      'Burton Joyce',
      'Calverton',
      'Ravenshead',
      'Eastwood',
      'Kimberley',
      'Nuthall',
    ],
  },
  {
    name: 'Derby',
    districts: [...numbered('DE', [1, 3, 7, 21, 22, 23, 24, 56, 65, 72, 73, 74])],
    places: [
      'Allestree',
      'Mickleover',
      'Littleover',
      'Darley Abbey',
      'Chaddesden',
      'Spondon',
      'Oakwood',
      'Alvaston',
      'Chellaston',
      'Sinfin',
      'Normanton',
      'Mackworth',
      'Ilkeston',
      'Duffield',
      'Belper',
      'Borrowash',
      'Breaston',
      'Draycott',
      'Castle Donington',
      'Melbourne',
      'Hilton',
      'Etwall',
    ],
  },
];

/**
 * The approximate middle of each district Handy can place without a lookup: the Nottingham districts
 * and the Derbyshire ones near them. Approximate centres, for placing a dot, not addresses.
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

const listWords = (items: readonly string[]) =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/** An area's districts in words, its own letters first: "DE1, DE3, DE21 to DE24 and NG10". */
export function districtWords(districts: readonly string[]): string {
  const byPrefix = new Map<string, string[]>();
  for (const district of districts) {
    const prefix = /^[A-Z]+/.exec(district)![0];
    byPrefix.set(prefix, [...(byPrefix.get(prefix) ?? []), district]);
  }
  const firstPrefix = /^[A-Z]+/.exec(districts[0] ?? '')?.[0];
  return listWords(
    [...byPrefix.entries()]
      .sort(([a], [b]) => Number(b === firstPrefix) - Number(a === firstPrefix) || a.localeCompare(b))
      .flatMap(([prefix, all]) => {
        const numbered = all
          .filter((d) => /^[A-Z]+[0-9]+$/.test(d))
          .map((d) => Number(d.slice(prefix.length)))
          .sort((x, y) => x - y);
        const other = all.filter((d) => !/^[A-Z]+[0-9]+$/.test(d)).sort();
        return [...runs(numbered, prefix), ...other];
      }),
  );
}

/** The areas' postcodes in words: "Nottingham postcodes NG1 to NG16, and Derby postcodes DE1, DE3 and DE72". */
export function areaPostcodeWords(areas: readonly ServiceAreaEntry[]): string {
  const parts = areas.map((area) => `${area.name} postcodes ${districtWords(area.districts)}`);
  return parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}`;
}

/** How many places the area summary names, taken from each area in turn. */
const SUMMARY_PLACES = 8;

/**
 * The area as customers are told it (the knowledge base's `{area_summary}`): the areas by name, then
 * a few of their places, each area's first-listed places first, in turn. A postcode is answered by
 * the coverage check (`check_area`), so the districts are not read out here.
 */
export function areaSummaryWords(areas: readonly ServiceAreaEntry[]): string {
  const places: string[] = [];
  const seen = new Set(areas.map((a) => a.name.toLowerCase()));
  for (let i = 0; places.length < SUMMARY_PLACES && areas.some((a) => i < a.places.length); i += 1)
    for (const area of areas) {
      const place = area.places[i];
      if (place && !seen.has(place.toLowerCase()) && places.length < SUMMARY_PLACES) {
        seen.add(place.toLowerCase());
        places.push(place);
      }
    }
  const named = `${areas.map((area) => area.name).join(', ')} and the surrounding areas`;
  return places.length ? `${named}, including ${listWords(places)}` : named;
}

/**
 * The house rules: the business's taste and policy the desk's agent works to, each one setting read
 * over its default and rendered into the agent's instructions (the settings design's PR4; the
 * captain's answers D1 and D4, rulings 264 and 270).
 *
 *   emoji        `friendly`: a wave, a smile or a laugh where it fits, at most one a reply and none in
 *                a serious message (ruling 264); `none`: no emoji at all.
 *   callOffer    when the desk offers a call unprompted: `selective`, only when the chat cannot get what the price needs: a customer struggling to explain, or a
 *                job still unnamed after a question and a video ask; ruling 289); `every_new_job`, once every new job is described (ruling 266); or
 *                `on_request`, only when the customer asks. A customer who asks is always rung, and the
 *                emergency call is untouched, whatever the choice.
 *   callThresholdPence  the quote total from which
 *                the quote message offers a call (D4): one number, one meaning.
 *   quoteCallLine  whether a quote at or over the threshold offers a call.
 */
export const CALL_OFFER_POLICIES = ['selective', 'every_new_job', 'on_request'] as const;
export type CallOfferPolicy = (typeof CALL_OFFER_POLICIES)[number];
export const EMOJI_STYLES = ['friendly', 'none'] as const;
export type EmojiStyle = (typeof EMOJI_STYLES)[number];

export const HOUSE_RULE_SETTINGS = {
  'voice.emoji': z.enum(EMOJI_STYLES),
  'calls.offer_policy': z.enum(CALL_OFFER_POLICIES),
  'calls.offer_threshold_pence': z.number().int().min(10_000).max(200_000).multipleOf(5_000),
  'calls.quote_call_line': z.boolean(),
  /** The quote total from which Ben rings a customer who hesitates; 0 means he rings nobody. */
  'calls.ring_line_pence': z.number().int().min(0).max(500_000).multipleOf(5_000),
} as const;
export type HouseRuleKey = keyof typeof HOUSE_RULE_SETTINGS;

export interface HouseRules {
  emoji: EmojiStyle;
  callOffer: CallOfferPolicy;
  callThresholdPence: number;
  quoteCallLine: boolean;
  /** The quote total from which Ben rings once when the customer hesitates; 0 is off. */
  ringLinePence: number;
}

export const DEFAULT_HOUSE_RULES: HouseRules = {
  emoji: 'friendly',
  callOffer: 'selective',
  callThresholdPence: 30_000,
  quoteCallLine: true,
  ringLinePence: 100_000,
};

/** The house rules from stored values by key, each read over its default; a value that is not valid is ignored. */
export function houseRulesFrom(stored: Readonly<Record<string, unknown>>): HouseRules {
  const read = <K extends HouseRuleKey>(key: K): z.infer<(typeof HOUSE_RULE_SETTINGS)[K]> | undefined => {
    const parsed = HOUSE_RULE_SETTINGS[key].safeParse(stored[key]);
    return parsed.success ? (parsed.data as z.infer<(typeof HOUSE_RULE_SETTINGS)[K]>) : undefined;
  };
  return {
    emoji: read('voice.emoji') ?? DEFAULT_HOUSE_RULES.emoji,
    callOffer: read('calls.offer_policy') ?? DEFAULT_HOUSE_RULES.callOffer,
    callThresholdPence: read('calls.offer_threshold_pence') ?? DEFAULT_HOUSE_RULES.callThresholdPence,
    quoteCallLine: read('calls.quote_call_line') ?? DEFAULT_HOUSE_RULES.quoteCallLine,
    ringLinePence: read('calls.ring_line_pence') ?? DEFAULT_HOUSE_RULES.ringLinePence,
  };
}

const poundsOf = (pence: number) => `£${(pence / 100).toLocaleString('en-GB')}`;

/** The call rule in the words of the agent's instructions, for the house rules block and the preview. */
export function callRuleWords(rules: Pick<HouseRules, 'callOffer' | 'callThresholdPence'>): string {
  if (rules.callOffer === 'on_request')
    return 'Offer a call only when the customer asks for one; never offer it unprompted.';
  if (rules.callOffer === 'every_new_job')
    return 'Offer a call on every new job enquiry, once the customer has described every job they want done.';
  return "Offer a call only when the chat can't get there: the customer is struggling to explain the job, or it stays unclear after we ask what it is and ask for a video. Never once a photo or video is in. A customer who asks is always rung.";
}

/** The emoji rule in the words of the agent's instructions. */
export const emojiRuleWords = (emoji: EmojiStyle): string =>
  emoji === 'none'
    ? 'Use no emoji at all.'
    : 'Emojis: only a wave, a smile or a laugh where it fits, at most one a reply, none in a serious message.';

/**
 * The line a quote message carries at or over the threshold (D4): the customer may reply for a call.
 * It names nobody (the owner's rule): before they pay Ben rings, and once paid their message goes to
 * the handyman who holds the job, who rings them.
 */
export const QUOTE_CALL_LINE = "If it helps to talk it through, just reply here and we'll arrange a call.";

/**
 * Where a quote message picks up for a customer who has already spoken to us on the phone. It stands
 * in for the call line: they have had their call, and the message repeats nothing they covered.
 */
export const QUOTE_SPOKE_LINE = 'It was good to speak with you.';

/**
 * The months the quote page's guarantee runs for (apps/web/src/quote/Protection.tsx: "put it right at
 * no charge within 12 months of the job"; ruling 140's guarantee row), so the desk, the quote
 * engine's guarantee claim and the public website say the same.
 */
export const QUOTE_GUARANTEE_MONTHS = 12;

/**
 * THE QUOTE WAIT: what a customer is told once their job is scoped and a handyman has to price it,
 * and what follows when the price is slow. Fixed lines, never model-written, each a setting read
 * over its default here (`quoteWaitFrom`; the reader and the setter are @handy-os/orchestration's).
 *
 *   line            the wait message on the handyman path, in working hours with someone to offer
 *                   the job to. It replaces "We'll get your price over shortly." on that path; a
 *                   quote that sends itself (a matched SKU) keeps the shorter line.
 *   closedLine      the same moment when the promised time does not fit inside working hours: no
 *                   "within the hour" and no morning either (the founder, 24 Nov 2026). Under
 *                   customer picks the link still goes at once at any hour, so the line says the
 *                   price is on its way and promises no time.
 *   noHandymanLine  no handyman fits the job yet: the desk comes back to the customer when one does.
 *   reviewLine      the price is held for a person's check: one of ruling 273's no-promise lines,
 *                   with no time and no fee.
 *   updateLine      the one update when the price has not gone `updateMinutes` after the wait message.
 *
 * `promiseMinutes` is the time `line` promises (its words say "within the hour", so the two change
 * together): the promise is made only when that long from now is still inside working hours.
 * `alertMinutes` after the wait message with no price sent, Ben has a card naming the job and how
 * long the customer has waited. Neither clock runs behind `noHandymanLine` or `reviewLine`. Every
 * count is working minutes on the offer clock.
 */
export const QUOTE_WAIT_LINE = "We'll have your price over within the hour.";
export const QUOTE_WAIT_CLOSED_LINE = 'Your price is on its way.';
export const QUOTE_WAIT_NO_HANDYMAN_LINE = "We'll come back to you.";
/**
 * What the unsent-quote sweep tells a customer it found nobody, or no day, for. It reaches them on its
 * own, weeks later perhaps, so unlike the desk's `noHandymanLine` it says what is missing.
 */
export const QUOTE_NO_HANDYMAN_NOTICE_WORDS =
  "We don't have a handyman free to take your job yet. We'll message you as soon as we do.";
export const QUOTE_NO_DAY_NOTICE_WORDS =
  "There's no day free for your job just now. We'll message you as soon as one opens.";
/** What a customer told no day was free hears once one opens. */
export const QUOTE_DAY_OPEN_WORDS = 'A day has opened for your job. You can pick it on your quote: {{1}}';
export const QUOTE_WAIT_UPDATE_LINE = "We're still working on your price. It's nearly there.";
// Says what is being checked (the scope against what they sent, and the price) rather than a bare
// "looking at it" the customer cannot act on; it carries no time and no figure, by ruling 273.
export const QUOTE_WAIT_REVIEW_LINE =
  "We're checking the job details and the price against what you've sent. We'll message you here once that's done.";

/** One customer line: a sentence or two, on one line, short enough to be a single bubble. */
const waitLine = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\r\n]+$/, 'a customer line is one line');

export const QUOTE_WAIT_SETTINGS = {
  'quote_wait.promise_minutes': z.number().int().min(15).max(240),
  'quote_wait.update_minutes': z.number().int().min(5).max(240),
  'quote_wait.alert_minutes': z.number().int().min(15).max(720),
  'quote_wait.line': waitLine,
  'quote_wait.update_line': waitLine,
  'quote_wait.closed_line': waitLine,
  'quote_wait.no_handyman_line': waitLine,
  'quote_wait.review_line': waitLine,
} as const;
export type QuoteWaitSettingKey = keyof typeof QUOTE_WAIT_SETTINGS;

export interface QuoteWaitSettings {
  promiseMinutes: number;
  updateMinutes: number;
  alertMinutes: number;
  line: string;
  updateLine: string;
  closedLine: string;
  noHandymanLine: string;
  reviewLine: string;
}

export const DEFAULT_QUOTE_WAIT: QuoteWaitSettings = {
  promiseMinutes: 60,
  updateMinutes: 45,
  alertMinutes: 90,
  line: QUOTE_WAIT_LINE,
  updateLine: QUOTE_WAIT_UPDATE_LINE,
  closedLine: QUOTE_WAIT_CLOSED_LINE,
  noHandymanLine: QUOTE_WAIT_NO_HANDYMAN_LINE,
  reviewLine: QUOTE_WAIT_REVIEW_LINE,
};

/** The quote-wait settings from stored values by key, each read over its default; a value that is not valid is ignored. */
export function quoteWaitFrom(stored: Readonly<Record<string, unknown>>): QuoteWaitSettings {
  const read = <K extends QuoteWaitSettingKey>(
    key: K,
  ): z.infer<(typeof QUOTE_WAIT_SETTINGS)[K]> | undefined => {
    const parsed = QUOTE_WAIT_SETTINGS[key].safeParse(stored[key]);
    return parsed.success ? (parsed.data as z.infer<(typeof QUOTE_WAIT_SETTINGS)[K]>) : undefined;
  };
  return {
    promiseMinutes: read('quote_wait.promise_minutes') ?? DEFAULT_QUOTE_WAIT.promiseMinutes,
    updateMinutes: read('quote_wait.update_minutes') ?? DEFAULT_QUOTE_WAIT.updateMinutes,
    alertMinutes: read('quote_wait.alert_minutes') ?? DEFAULT_QUOTE_WAIT.alertMinutes,
    line: read('quote_wait.line') ?? DEFAULT_QUOTE_WAIT.line,
    updateLine: read('quote_wait.update_line') ?? DEFAULT_QUOTE_WAIT.updateLine,
    closedLine: read('quote_wait.closed_line') ?? DEFAULT_QUOTE_WAIT.closedLine,
    noHandymanLine: read('quote_wait.no_handyman_line') ?? DEFAULT_QUOTE_WAIT.noHandymanLine,
    reviewLine: read('quote_wait.review_line') ?? DEFAULT_QUOTE_WAIT.reviewLine,
  };
}

/**
 * THE WAITING NOTICE: when Ben, and then the owner, is told that a card which blocks a customer is
 * still open on the desk (the reader, the setter and the sender are @handy-os/comms's
 * `waiting-notice.ts`). Both counts are working minutes inside contact hours, from when the card
 * was raised. Ben is told at `call.ben_e164`; the owner at `owner_e164`, and not at all until it is set.
 */
export const WAITING_NOTICE_STEPS = ['approver', 'owner'] as const;
export type WaitingNoticeStep = (typeof WAITING_NOTICE_STEPS)[number];

export const WAITING_NOTICE_SETTINGS = {
  'desk.waiting_notice.approver_minutes': z.number().int().min(1).max(240),
  'desk.waiting_notice.owner_minutes': z.number().int().min(2).max(720),
  'desk.waiting_notice.owner_e164': z.string().trim().min(1).max(32),
} as const;
export type WaitingNoticeSettingKey = keyof typeof WAITING_NOTICE_SETTINGS;

export interface WaitingNoticeSettings {
  approverMinutes: number;
  ownerMinutes: number;
  /** The owner's handset in E.164, or null: no owner notice is sent. */
  ownerPhone: string | null;
}

export const DEFAULT_WAITING_NOTICE: WaitingNoticeSettings = {
  approverMinutes: 5,
  ownerMinutes: 20,
  ownerPhone: null,
};

/** The waiting-notice settings from stored values by key, each read over its default; a value that is not valid is ignored. */
export function waitingNoticeFrom(stored: Readonly<Record<string, unknown>>): WaitingNoticeSettings {
  const read = <K extends WaitingNoticeSettingKey>(
    key: K,
  ): z.infer<(typeof WAITING_NOTICE_SETTINGS)[K]> | undefined => {
    const parsed = WAITING_NOTICE_SETTINGS[key].safeParse(stored[key]);
    return parsed.success ? (parsed.data as z.infer<(typeof WAITING_NOTICE_SETTINGS)[K]>) : undefined;
  };
  const approverMinutes =
    read('desk.waiting_notice.approver_minutes') ?? DEFAULT_WAITING_NOTICE.approverMinutes;
  const ownerMinutes = read('desk.waiting_notice.owner_minutes') ?? DEFAULT_WAITING_NOTICE.ownerMinutes;
  const ownerPhone = read('desk.waiting_notice.owner_e164');
  return {
    approverMinutes,
    // A stored pair that no longer reads in order keeps the owner after Ben.
    ownerMinutes: Math.max(ownerMinutes, approverMinutes + 1),
    ownerPhone: ownerPhone && /^\+[1-9]\d{6,14}$/.test(ownerPhone) ? ownerPhone : null,
  };
}

/**
 * The honest no for an address outside the service area (Q6a): said as written, with no quote, no
 * call offered and no promise to look into it.
 */
export const outOfAreaWords = (district: string, areas: readonly ServiceAreaEntry[]): string =>
  `Sorry, we don't cover ${district}. We work in ${areaPostcodeWords(areas)}, so we can't take this one on.`;

/** The house rules in the words of the agent's instructions: rendered, cached, the same every turn until a rule changes. */
export function houseRulesWords(rules: HouseRules): string {
  return [
    'House rules: the business has set these, and they settle anything above that they touch.',
    `- ${callRuleWords(rules)} A customer who asks for a call is always rung, and an emergency call is offered as before.`,
    `- ${emojiRuleWords(rules.emoji)}`,
    rules.quoteCallLine
      ? `- A quote of ${poundsOf(rules.callThresholdPence)} or more goes out offering a call. A customer who takes it up is asking for a call: offer it with offer_call, in the words it gives.`
      : '- A quote message offers no call; a customer who asks for one is rung as usual.',
    '- An address outside the area we cover gets the honest line the tools give, as written: no call, no promise to check, no quote.',
  ].join('\n');
}

/** SKU quote autonomy policy. These bounds keep the launch's £300 / 50-case limits. */
export const SkuAutoSendPolicy = z.strictObject({
  enabled: z.boolean(),
  maxValuePence: z.number().int().min(1).max(30_000),
  reviewEvery: z.number().int().min(1).max(5),
});
export type SkuAutoSendPolicy = z.infer<typeof SkuAutoSendPolicy>;

/** The Google place id of a business's Business Profile, as `ChIJ...`. Kept per business, in `aftercare.google_place_id`. */
export const GOOGLE_PLACE_ID_PATTERN = /^ChIJ[A-Za-z0-9_-]{10,60}$/;

/**
 * A business's Google write-a-review address from its place id; null with none set. For Handy Services
 * (Radford, Nottingham; Maps place 0x4879c102572baf41:0x71a831b9eb6dc1a4) the place id is that pair of
 * 64-bit numbers as Google encodes one, and Google Maps resolves it to the Handy Services listing (read
 * on 1 Jan 2027). That the link opens the review form is checked by a signed-in read outside this code.
 */
export const reviewUrlForPlace = (placeId: string | null): string | null =>
  placeId ? `https://search.google.com/local/writereview?placeid=${placeId}` : null;

/**
 * Whether a saved link is recognized as the write-a-review address of that place: Google's own origin on
 * the default port, that path and exactly one place id, the business's. Other parameters are ignored;
 * any other link is unrecognized, which is not the same as wrong.
 */
export function isProfileReviewUrl(value: string, placeId: string | null): boolean {
  if (!placeId) return false;
  try {
    const url = new URL(value);
    const placeIds = url.searchParams.getAll('placeid');
    return (
      url.origin === 'https://search.google.com' &&
      !url.username &&
      !url.password &&
      url.pathname === '/local/writereview' &&
      placeIds.length === 1 &&
      placeIds[0] === placeId
    );
  } catch {
    return false;
  }
}
