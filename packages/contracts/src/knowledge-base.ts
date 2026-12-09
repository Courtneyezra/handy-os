/**
 * The knowledge base's vocabulary: the business's own answers about itself (insurance, payment and
 * the deposit, the area we cover, what we do and do not do, guarantees, how pricing works, booking),
 * written and signed off on Ben's desk (rulings 11, 168, 182, 267) and read by the agents.
 *
 * An entry answers one question in the words it was signed off in. Its words live in versions: a new
 * entry is a draft, and an edit to an approved entry is a new draft beside it, so the agents keep the
 * approved words until the draft is approved in its place. Only approved words ever reach an agent.
 *
 * Who signs is the topic's (rulings 140, 217, 226, 249): any admin signs an ordinary topic; a topic
 * that claims money, a guarantee, insurance or safety, and a topic on no line of the table, is Ben's.
 */
import { z } from 'zod';
import seedSource from './knowledge-base-seed.json' with { type: 'json' };
import type { Capability } from './roles';

/** What an entry is about: the page's table of topics, each with who signs it. */
export const KB_TOPICS = [
  'insurance',
  'coverage',
  'guarantee',
  'hours',
  'lead_time',
  'payment',
  'deposit_refund',
  'pricing',
  'booking',
  'materials',
  'services',
  'other',
] as const;
export type KbTopic = (typeof KB_TOPICS)[number];

/** Who signs an entry on a topic: any admin, or Ben (the reserved subjects, and a topic the table does not name). */
export const KB_SIGNERS = ['any_admin', 'ben', 'founder'] as const;
export type KbSigner = (typeof KB_SIGNERS)[number];

export const KB_TOPIC_TABLE: Readonly<Record<KbTopic, { label: string; signs: KbSigner }>> = {
  insurance: { label: 'Insurance', signs: 'ben' },
  coverage: { label: 'Area we cover', signs: 'any_admin' },
  guarantee: { label: 'Guarantee', signs: 'ben' },
  hours: { label: 'Working hours', signs: 'any_admin' },
  lead_time: { label: 'How soon we can come', signs: 'any_admin' },
  payment: { label: 'Payment', signs: 'ben' },
  deposit_refund: { label: 'Deposit and refunds', signs: 'ben' },
  pricing: { label: 'How pricing works', signs: 'ben' },
  booking: { label: 'Booking and rescheduling', signs: 'ben' },
  materials: { label: 'Materials', signs: 'any_admin' },
  services: { label: "What we do and don't do", signs: 'ben' },
  other: { label: 'Other', signs: 'ben' },
};

/** The capability that signs an entry on this topic, asked of `can`. */
export const kbSigner = (topic: KbTopic, key?: string): KbSigner =>
  key === 'are_you_a_bot' ? 'founder' : KB_TOPIC_TABLE[topic].signs;

export const kbApproveCapability = (topic: KbTopic, key?: string): Capability =>
  kbSigner(topic, key) === 'founder'
    ? 'business.manage'
    : KB_TOPIC_TABLE[topic].signs === 'ben'
      ? 'knowledge.approve_reserved'
      : 'knowledge.approve';

/** An entry: being written (never approved), approved (its approved words reach the agents), or retired (nothing does). */
export const KB_ENTRY_STATUSES = ['draft', 'approved', 'retired'] as const;
export type KbEntryStatus = (typeof KB_ENTRY_STATUSES)[number];

/**
 * Whether an entry's facts must be checked before it is approved: `needed` on a seeded draft, whose
 * sources (the rulings, the old website) may disagree or be out of date; `checked` once a person has
 * checked them against what the business does now; `not_needed` on an entry written on the desk.
 */
export const KB_FACT_CHECKS = ['not_needed', 'needed', 'checked'] as const;
export type KbFactCheck = (typeof KB_FACT_CHECKS)[number];

/** A version of an entry's words: the draft waiting, the approved words, or approved words a later approval replaced. */
export const KB_VERSION_STATUSES = ['draft', 'approved', 'superseded'] as const;
export type KbVersionStatus = (typeof KB_VERSION_STATUSES)[number];

/**
 * The values an entry's words may name as `{token}` instead of typing them: a setting or a rule the
 * business acts on, filled in from its current value whenever the words are read (@handy-os/desk
 * `knowledgeTokenValues`). One fact, one home: Ben cannot type a figure that contradicts the rule,
 * and a change to the rule never leaves a stale entry. A token with no value yet keeps its entry from
 * every agent.
 */
export const KB_TOKENS = {
  office_hours: 'The working week and hours the desk keeps (OFFICE_HOURS)',
  reschedule_terms:
    'When moving a booked date is free, and the late fee (DATE_CHANGE_FREE_HOURS, DATE_CHANGE_FEE_PENCE)',
  reissue_uplift: 'What a lapsed quote goes up by when it is reissued (REISSUE_UPLIFT_BPS)',
  insurance_cover: 'The insurance policy setting, while it is current (insurance.policy)',
  area_summary: 'The area we cover (area.coverage; Nottingham and Derby until the business sets its own)',
  cancellation_terms: 'What cancelling a booking costs (policy.cancellation)',
  current_offer:
    'The seasonal offer on now (marketing.offers); empty when none is live, so its entry is not said',
} as const;
export type KbToken = keyof typeof KB_TOKENS;

/** The `{token}`s words name, each once. */
export const tokensIn = (words: string): string[] => [
  ...new Set(Array.from(words.matchAll(/\{([a-z_]+)\}/g), (m) => m[1]!)),
];

/** A token the vocabulary does not hold, or null. */
export const unknownToken = (words: string): string | null =>
  tokensIn(words).find((token) => !(token in KB_TOKENS)) ?? null;

/** An entry's key: the short id an agent cites. */
export const KB_KEY_PATTERN = /^[a-z][a-z0-9_]{1,47}$/;
export const KbKey = z.string().regex(KB_KEY_PATTERN);

/** The longest answer an entry holds: a couple of WhatsApp bubbles. */
export const KB_WORDS_MAX = 600;
export const KB_QUESTION_MAX = 160;

/**
 * The seed the store is filled from (`knowledge-base-seed.json`): draft entries for Ben to review,
 * from the business facts the rulings record and the public website's copy (and one,
 * `fixed_price_cover`, from what the pricing code and the quote page do). An entry carries
 * `approvedBy` only where a ruling or dated captain decision signed its words, naming that authority.
 */
export const KnowledgeBaseSeed = z.strictObject({
  version: z.literal(1),
  note: z.string().min(1),
  entries: z.array(
    z.strictObject({
      key: KbKey,
      topic: z.enum(KB_TOPICS),
      question: z.string().trim().min(1).max(KB_QUESTION_MAX),
      words: z
        .string()
        .trim()
        .min(1)
        .max(KB_WORDS_MAX)
        .refine((words) => !unknownToken(words), { message: 'names a token the vocabulary does not hold' }),
      source: z.string().min(1),
      factCheck: z.enum(KB_FACT_CHECKS).optional(),
      /** What to check: where the sources disagree. */
      factCheckNote: z.string().min(1).max(KB_WORDS_MAX).optional(),
      approvedBy: z
        .string()
        .regex(/^(?:ruling:\d+|captain:\d{4}-\d{2}-\d{2})$/)
        .optional(),
    }),
  ),
});
export type KnowledgeBaseSeed = z.infer<typeof KnowledgeBaseSeed>;

/** The repository's seed, checked against its schema. Imported, so a bundle carries it. */
export const KNOWLEDGE_BASE_SEED: KnowledgeBaseSeed = KnowledgeBaseSeed.parse(seedSource);
