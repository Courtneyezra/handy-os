/**
 * The knowledge base (rulings 11, 168, 182, 184, 267): the business's own answers about itself,
 * which Ben writes and signs on his desk and the agents read.
 *
 * An entry answers one question. Its words are versions: a new entry starts as a draft, and new
 * words for an approved entry are a new draft beside the approved ones, so the agents go on reading
 * the approved words until the draft is approved in their place, and never read a draft. Approving
 * supersedes the old words, which stay as history. A retired entry reaches no agent until a new
 * draft of it is approved.
 *
 * Who signs is the entry's topic (`KB_TOPIC_TABLE`; rulings 140, 226, 249), asked by the caller of
 * whoever approves through `canSign`, so this module never knows a role. Every change is a row and
 * its event in the caller's `withBusiness` transaction; the events carry ids and state, never the
 * question or the words.
 */
import { randomUUID } from 'node:crypto';
import {
  offerDeskWords,
  areaSummaryWords,
  cancellationWords,
  DATE_CHANGE_FEE_PENCE,
  DATE_CHANGE_FREE_HOURS,
  KB_TOKENS,
  kbSigner,
  KnowledgeBaseSeed,
  MONEY_SETTINGS,
  systemActor,
  tokensIn,
  unknownToken,
  type Actor,
  type KbEntryStatus,
  type KbFactCheck,
  type KbToken,
  type KbSigner,
  type KbTopic,
  type KbVersionStatus,
} from '@handy-os/contracts';
import { REISSUE_UPLIFT_BPS } from '@handy-os/domain';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, asc, desc, eq, ne } from 'drizzle-orm';
import { readLiveOffer } from './offers';
import { OFFICE_HOURS } from './uk-clock';
import { readCancellationPolicy, readServiceAreas } from './business-policy';

const { knowledgeBaseEntries: entries, knowledgeBaseVersions: versions } = schema;

export type KnowledgeRefusal =
  | 'not_found'
  | 'key_taken'
  | 'no_draft'
  | 'stale_draft'
  | 'not_signer'
  | 'topic_fixed'
  | 'already_retired'
  | 'needs_fact_check'
  | 'not_for_fact_check'
  | 'unknown_token';

/** A change the knowledge base refuses; the code says why. */
export class KnowledgeBaseRefusedError extends Error {
  constructor(readonly code: KnowledgeRefusal) {
    super(`knowledge base: ${code}`);
    this.name = 'KnowledgeBaseRefusedError';
  }
}

export interface KnowledgeVersion {
  versionId: string;
  version: number;
  status: KbVersionStatus;
  question: string;
  words: string;
  writtenBy: Actor;
  writtenAt: Date;
  approvedBy: Actor | null;
  approvedAt: Date | null;
}

export interface KnowledgeEntry {
  id: string;
  key: string;
  topic: KbTopic;
  question: string;
  status: KbEntryStatus;
  signs: KbSigner;
  source: string;
  factCheck: KbFactCheck;
  factCheckNote: string | null;
  approved: KnowledgeVersion | null;
  draft: KnowledgeVersion | null;
  /** Newest first. */
  history: KnowledgeVersion[];
  /** Each token the approved words or the draft name, with the value it is filled with now (null: none yet). */
  tokens: Record<string, string | null>;
}

/** What an agent is handed: an approved entry's words, and the key it cites them by. */
export interface ApprovedKnowledge {
  versionId: string;
  key: string;
  topic: KbTopic;
  question: string;
  words: string;
}

type VersionRow = typeof versions.$inferSelect;

const versionOf = (row: VersionRow): KnowledgeVersion => ({
  versionId: row.id,
  version: row.version,
  status: row.status,
  question: row.question,
  words: row.words,
  writtenBy: row.writtenBy as Actor,
  writtenAt: row.writtenAt,
  approvedBy: (row.approvedBy as Actor | null) ?? null,
  approvedAt: row.approvedAt ?? null,
});

/** Every entry of the business with its versions, by topic then question. */
export async function listKnowledgeBase(
  scope: BusinessScope,
  now: Date = new Date(),
): Promise<KnowledgeEntry[]> {
  const values = await knowledgeTokenValues(scope, now);
  const rows = await scope.tx
    .select()
    .from(entries)
    .where(eq(entries.businessId, scope.businessId))
    .orderBy(asc(entries.topic), asc(entries.question), asc(entries.id));
  const all = await scope.tx
    .select()
    .from(versions)
    .where(eq(versions.businessId, scope.businessId))
    .orderBy(desc(versions.version));
  return rows.map((row) => {
    const history = all.filter((v) => v.entryId === row.id).map(versionOf);
    const named = history
      .filter((v) => v.status !== 'superseded')
      .flatMap((v) => tokensIn(v.words))
      .filter((token): token is KbToken => token in KB_TOKENS);
    return {
      id: row.id,
      key: row.key,
      topic: row.topic,
      question: row.question,
      status: row.status,
      signs: kbSigner(row.topic, row.key),
      source: row.source,
      factCheck: row.factCheck,
      factCheckNote: row.factCheckNote ?? null,
      approved: history.find((v) => v.status === 'approved') ?? null,
      draft: history.find((v) => v.status === 'draft') ?? null,
      history,
      tokens: Object.fromEntries(named.map((token) => [token, values[token]])),
    };
  });
}

export async function knowledgeEntry(scope: BusinessScope, entryId: string): Promise<KnowledgeEntry | null> {
  return (await listKnowledgeBase(scope)).find((entry) => entry.id === entryId) ?? null;
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const clock = (hour: number) => (hour === 12 ? '12pm' : hour > 12 ? `${hour - 12}pm` : `${hour}am`);
const pounds = (pence: number) => `£${pence % 100 ? (pence / 100).toFixed(2) : pence / 100}`;

/** OFFICE_HOURS in words: "Monday to Friday, 8am to 6pm". */
function officeHoursWords(): string {
  const days = [...OFFICE_HOURS.days].sort();
  const run = days.every((d, i) => i === 0 || d === days[i - 1]! + 1);
  const named =
    run && days.length > 2
      ? `${DAY_NAMES[days[0]!]} to ${DAY_NAMES[days.at(-1)!]}`
      : days.map((d) => DAY_NAMES[d]).join(', ');
  return `${named}, ${clock(OFFICE_HOURS.startHour)} to ${clock(OFFICE_HOURS.endHour)}`;
}

/** The insurance policy setting in words, while it is current; null when unset or lapsed. */
async function insuranceCover(scope: BusinessScope, now: Date): Promise<string | null> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, 'insurance.policy')),
    );
  const policy = row ? MONEY_SETTINGS['insurance.policy'].safeParse(row.value) : null;
  if (!policy?.success) return null;
  const today = now.toISOString().slice(0, 10);
  if (today < policy.data.validFrom || today > policy.data.validUntil) return null;
  return `${policy.data.limits.join(' and ')}, underwritten by ${policy.data.insurer}`;
}

/** The area in words, from the same areas the coverage check reads (Nottingham and Derby until set). */
async function areaSummary(scope: BusinessScope): Promise<string> {
  return areaSummaryWords(await readServiceAreas(scope));
}

/** The live offer in words for the `current_offer` token; null when none is live, so the entry is not said. */
async function currentOfferWords(scope: BusinessScope, now: Date): Promise<string | null> {
  const offer = await readLiveOffer(scope, now);
  return offer ? offerDeskWords(offer) : null;
}

/** Each token's value now (`KB_TOKENS`); null where it has none yet. */
export async function knowledgeTokenValues(
  scope: BusinessScope,
  now: Date = new Date(),
): Promise<Record<KbToken, string | null>> {
  return {
    office_hours: officeHoursWords(),
    reschedule_terms: `free up to ${DATE_CHANGE_FREE_HOURS} hours before your booked day; inside ${DATE_CHANGE_FREE_HOURS} hours there's a ${pounds(DATE_CHANGE_FEE_PENCE)} reschedule fee`,
    reissue_uplift: `${REISSUE_UPLIFT_BPS / 100}%`,
    insurance_cover: await insuranceCover(scope, now),
    area_summary: await areaSummary(scope),
    cancellation_terms: cancellationWords(await readCancellationPolicy(scope)),
    current_offer: await currentOfferWords(scope, now),
  };
}

/** Words with every token filled; null when a token has no value, so the words are not said. */
export function fillKnowledgeTokens(words: string, values: Record<KbToken, string | null>): string | null {
  let missing = false;
  const filled = words.replace(/\{([a-z_]+)\}/g, (_, token: string) => {
    const value = token in values ? values[token as KbToken] : null;
    if (value === null) missing = true;
    return value ?? '';
  });
  return missing ? null : filled;
}

/**
 * The approved entries, each in its approved words with their tokens filled: all an agent may say
 * about the business. A draft, a retired entry, an entry never approved and one naming a token with
 * no value yet are never in it. Ordered by key, so the block an agent is shown stays the same from
 * turn to turn until an approval or a value changes it.
 */
export async function approvedKnowledge(
  scope: BusinessScope,
  now: Date = new Date(),
): Promise<ApprovedKnowledge[]> {
  const values = await knowledgeTokenValues(scope, now);
  const rows = await scope.tx
    .select({
      versionId: versions.id,
      key: entries.key,
      topic: entries.topic,
      question: versions.question,
      words: versions.words,
    })
    .from(entries)
    .innerJoin(versions, and(eq(versions.businessId, entries.businessId), eq(versions.entryId, entries.id)))
    .where(
      and(
        eq(entries.businessId, scope.businessId),
        eq(entries.status, 'approved'),
        eq(versions.status, 'approved'),
      ),
    )
    .orderBy(asc(entries.key));
  const approvals = await scope.tx
    .select({ subjectId: schema.events.subjectId, payload: schema.events.payload })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.type, 'knowledge_base_version.approved'),
      ),
    );
  const founderSigned = new Set(
    approvals
      .filter((event) => (event.payload as { signs?: string }).signs === 'founder')
      .map((event) => event.subjectId),
  );
  return rows.flatMap((row) => {
    if (row.key === 'are_you_a_bot' && !founderSigned.has(row.versionId)) return [];
    const words = fillKnowledgeTokens(row.words, values);
    return words === null ? [] : [{ ...row, words }];
  });
}

/** A key made from the question: its first words, lower case, joined by underscores. */
export function keyFor(question: string): string {
  const words = question
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 5)
    .join('_');
  const key = /^[a-z]/.test(words) ? words : `kb_${words}`;
  return key.slice(0, 40).replace(/_+$/, '') || 'kb_entry';
}

async function freeKey(scope: BusinessScope, wanted: string): Promise<string> {
  const taken = new Set(
    (
      await scope.tx
        .select({ key: entries.key })
        .from(entries)
        .where(eq(entries.businessId, scope.businessId))
    ).map((r) => r.key),
  );
  if (!taken.has(wanted)) return wanted;
  for (let n = 2; ; n++) if (!taken.has(`${wanted}_${n}`)) return `${wanted}_${n}`;
}

async function lockEntry(scope: BusinessScope, entryId: string) {
  const [row] = await scope.tx
    .select()
    .from(entries)
    .where(and(eq(entries.businessId, scope.businessId), eq(entries.id, entryId)))
    .for('update');
  if (!row) throw new KnowledgeBaseRefusedError('not_found');
  return row;
}

async function versionsOf(scope: BusinessScope, entryId: string): Promise<VersionRow[]> {
  return scope.tx
    .select()
    .from(versions)
    .where(and(eq(versions.businessId, scope.businessId), eq(versions.entryId, entryId)))
    .orderBy(desc(versions.version));
}

async function insertDraft(
  scope: BusinessScope,
  entryId: string,
  version: number,
  question: string,
  words: string,
  by: Actor,
  at: Date,
): Promise<string> {
  const [row] = await scope.tx
    .insert(versions)
    .values({
      businessId: scope.businessId,
      entryId,
      version,
      question,
      words,
      status: 'draft',
      writtenBy: by,
      writtenAt: at,
    })
    .returning({ id: versions.id });
  await appendEvent(scope, {
    type: 'knowledge_base_version.drafted',
    actor: by,
    subjectId: row!.id,
    payload: { entryId, version },
    idempotencyKey: `knowledge_base_version.drafted:${row!.id}`,
    occurredAt: at,
  });
  return row!.id;
}

export interface NewKnowledgeEntry {
  topic: KbTopic;
  question: string;
  words: string;
  /** Absent, made from the question (`keyFor`), with a number on the end when that key is taken. */
  key?: string;
  /** Where it came from. Absent, the desk. */
  source?: string;
  /** `needed` for a draft whose facts must be checked before approval (a seeded one). Absent, not needed. */
  factCheck?: KbFactCheck;
  factCheckNote?: string;
}

/** A new entry, as a draft: no agent reads it until it is approved. A key already in use is refused. */
export async function createKnowledgeEntry(
  scope: BusinessScope,
  input: NewKnowledgeEntry,
  by: Actor,
  at: Date = new Date(),
): Promise<KnowledgeEntry> {
  if (unknownToken(input.words)) throw new KnowledgeBaseRefusedError('unknown_token');
  const key = input.key ?? (await freeKey(scope, keyFor(input.question)));
  const [row] = await scope.tx
    .insert(entries)
    .values({
      businessId: scope.businessId,
      key,
      topic: input.topic,
      question: input.question.trim(),
      status: 'draft',
      source: input.source ?? 'the desk',
      factCheck: input.factCheck ?? 'not_needed',
      factCheckNote: input.factCheckNote ?? null,
      createdBy: by,
      createdAt: at,
      changedBy: by,
      changedAt: at,
    })
    .onConflictDoNothing({ target: [entries.businessId, entries.key] })
    .returning({ id: entries.id });
  if (!row) throw new KnowledgeBaseRefusedError('key_taken');
  await appendEvent(scope, {
    type: 'knowledge_base_entry.created',
    actor: by,
    subjectId: row.id,
    payload: { topic: input.topic, status: 'draft', factCheck: input.factCheck ?? 'not_needed' },
    idempotencyKey: `knowledge_base_entry.created:${row.id}`,
    occurredAt: at,
  });
  await insertDraft(scope, row.id, 1, input.question.trim(), input.words.trim(), by, at);
  return (await knowledgeEntry(scope, row.id))!;
}

/** Where a knowledge gap's draft came from: a customer's question no approved entry answered. */
export const KNOWLEDGE_GAP_SOURCE = "a customer's question the knowledge base could not answer";

/**
 * The topics a knowledge gap is keyed on (the founder, 26 Nov 2026): a gap is the business question,
 * never the customer's raw words. The list had filled with entries keyed on whatever was said
 * ("de23_8ql", "getting_new_vinyl_put_in", "the_panel_should_arrive_thursday"). Each topic asks its
 * question in the seed's own words where the seed has one, so a gap on a topic the seed already
 * drafts is that entry and adds nothing.
 */
export const KNOWLEDGE_GAP_TOPICS: readonly { topic: KbTopic; question: string; match: RegExp }[] = [
  {
    topic: 'other',
    question: 'Am I talking to a bot or a real person?',
    match: /\b(?:bot|robot|ai|a\.i\.|automated|real (?:person|human)|human being)\b/i,
  },
  {
    topic: 'services',
    question: 'Are your handymen qualified?',
    match:
      /\b(?:qualif\w*|certif\w*|accredit\w*|licen[cs]\w*|trained|dbs|vetted|background check\w*|experienced)\b/i,
  },
  {
    topic: 'insurance',
    question: 'Are you insured?',
    match: /\b(?:insur\w*|public liability|liability cover)\b/i,
  },
  {
    topic: 'guarantee',
    question: 'Do you guarantee your work?',
    match: /\b(?:guarantee\w*|warrant(?:y|ies)|come back if|put it right)\b/i,
  },
  {
    topic: 'coverage',
    question: 'Which areas do you cover?',
    match:
      /\b(?:(?:do|does|whether) (?:you|we) (?:cover|come (?:out )?to|go to|work in|travel)|cover (?:my|our|the|this) area|areas? (?:do )?you cover|how far)\b/i,
  },
  {
    topic: 'hours',
    question: 'What days and hours do you work? Do you work weekends?',
    match:
      /\b(?:weekends?|saturdays?|sundays?|evenings?|opening hours|what (?:time|hours) do you|bank holiday)\b/i,
  },
  {
    topic: 'lead_time',
    question: 'How soon can you come?',
    match:
      /\b(?:how soon|earliest|how quickly|how long (?:until|before|till)|when (?:can|could) you (?:come|start|do))\b/i,
  },
  {
    topic: 'deposit_refund',
    question: 'Do I get my deposit back if I cancel?',
    match: /\b(?:cancel\w*|refund\w*|deposit back)\b/i,
  },
  {
    topic: 'payment',
    question: 'How and when do I pay?',
    match: /\b(?:pay(?:ment)?s?|deposit|card|cash|bank transfer|invoice|vat|klarna|finance|instal\w*)\b/i,
  },
  {
    topic: 'materials',
    question: 'Do I need to buy the parts, or do you bring them?',
    match: /\b(?:materials?|parts?|supply|supplies|bring (?:the|your own)|buy (?:the|it))\b/i,
  },
  {
    topic: 'pricing',
    question: 'How does your pricing work?',
    match: /\b(?:hourly rate|day rate|call[- ]?out|how do you (?:price|charge)|pricing|free quote)\b/i,
  },
  {
    topic: 'other',
    question: 'Do you tidy up afterwards?',
    match: /\b(?:tidy|clean up|rubbish|waste|debris|take (?:it )?away)\b/i,
  },
];

/**
 * The business question a gap is about, from the customer's words and the agent's note, in the
 * topic's own question; null where neither asks the business anything (a postcode, a job's details, a
 * delivery day): no gap at all.
 */
export function knowledgeGapTopic(input: {
  question: string;
  note?: string;
}): { topic: KbTopic; question: string } | null {
  for (const text of [input.question, input.note ?? '']) {
    const found = KNOWLEDGE_GAP_TOPICS.find((t) => t.match.test(text));
    if (found) return { topic: found.topic, question: found.question };
  }
  return null;
}

/** What a draft's question must never carry: a postcode, an email address or a phone number. */
const RE_PERSONAL = /\b[a-z]{1,2}\d[a-z\d]?\s*\d[a-z]{2}\b|\S+@\S+|\+?\d[\d\s-]{8,}\d/i;

/**
 * A question the agent flagged as a business question (`asked`) that no topic names still becomes a
 * draft for Ben (K4, HAO-952 part 6), in the agent's own note of it and under "other", so the list
 * learns every question the desk could not answer. A note carrying a postcode or contact detail adds nothing.
 */
function askedGap(note: string | undefined): { topic: KbTopic; question: string } | null {
  const question = note?.replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!question || RE_PERSONAL.test(question)) return null;
  return { topic: 'other', question };
}

/** A review item for Ben in his own words (the seed's staff-change note): no customer gap, so not keyed on a topic. */
async function recordReviewItem(
  scope: BusinessScope,
  input: { question: string },
  by: Actor,
  at: Date,
): Promise<void> {
  const question = input.question.trim().slice(0, 300);
  const same = (
    await scope.tx
      .select({ question: entries.question })
      .from(entries)
      .where(and(eq(entries.businessId, scope.businessId), ne(entries.status, 'retired')))
  ).some((row) => row.question.trim().toLowerCase() === question.toLowerCase());
  if (same) return;
  await createKnowledgeEntry(
    scope,
    { topic: 'other', question, words: '', source: KNOWLEDGE_GAP_SOURCE },
    by,
    at,
  );
}

/**
 * A business question no approved entry answers, put on Ben's knowledge-gaps list (ruling 277): a
 * draft entry asking the topic's question, keyed on it, with no words yet, for him to write and
 * approve. Nothing is held. A question on no topic (a postcode, a job's details) is no gap and adds
 * nothing (the founder, 26 Nov 2026), nor is one already on the list, as a draft or an entry.
 */
export async function recordKnowledgeGap(
  scope: BusinessScope,
  input: { question: string; note?: string; asked?: boolean },
  by: Actor,
  at: Date = new Date(),
): Promise<{ added: boolean }> {
  const gap = knowledgeGapTopic(input) ?? (input.asked ? askedGap(input.note) : null);
  if (!gap) return { added: false };
  const question = gap.question;
  const same = (
    await scope.tx
      .select({ question: entries.question })
      .from(entries)
      .where(and(eq(entries.businessId, scope.businessId), ne(entries.status, 'retired')))
  ).some((row) => row.question.trim().toLowerCase() === question.toLowerCase());
  if (same) return { added: false };
  await createKnowledgeEntry(
    scope,
    { topic: gap.topic, question, words: '', source: KNOWLEDGE_GAP_SOURCE },
    by,
    at,
  );
  return { added: true };
}

export interface KnowledgeEdit {
  topic?: KbTopic;
  question?: string;
  words?: string;
}

/**
 * Change an entry. New words rewrite the draft waiting, or start one beside the approved words, which
 * the agents keep reading until it is approved. The topic decides
 * who signs, so it can change only while the entry has never been approved.
 */
export async function editKnowledgeEntry(
  scope: BusinessScope,
  entryId: string,
  edit: KnowledgeEdit,
  by: Actor,
  at: Date = new Date(),
): Promise<KnowledgeEntry> {
  const row = await lockEntry(scope, entryId);
  const history = await versionsOf(scope, entryId);
  const topic = edit.topic ?? row.topic;
  const question = edit.question?.trim() ?? row.question;
  if (topic !== row.topic && history.some((v) => v.status !== 'draft'))
    throw new KnowledgeBaseRefusedError('topic_fixed');
  if (topic !== row.topic || question !== row.question) {
    await scope.tx
      .update(entries)
      .set({ topic, question, changedBy: by, changedAt: at })
      .where(and(eq(entries.businessId, scope.businessId), eq(entries.id, entryId)));
    await appendEvent(scope, {
      type: 'knowledge_base_entry.changed',
      actor: by,
      subjectId: entryId,
      payload: { topic },
      idempotencyKey: `knowledge_base_entry.changed:${entryId}:${randomUUID()}`,
      occurredAt: at,
    });
  }
  const current = history.find((v) => v.status === 'draft') ?? history.find((v) => v.status === 'approved');
  const words = edit.words?.trim() ?? current?.words;
  if (words && unknownToken(words)) throw new KnowledgeBaseRefusedError('unknown_token');
  if (words && (edit.words !== undefined || edit.question !== undefined)) {
    const draft = history.find((v) => v.status === 'draft');
    const approved = history.find((v) => v.status === 'approved');
    if (draft && (draft.words !== words || draft.question !== question)) {
      await scope.tx
        .update(versions)
        .set({ question, words, writtenBy: by, writtenAt: at })
        .where(and(eq(versions.businessId, scope.businessId), eq(versions.id, draft.id)));
      await appendEvent(scope, {
        type: 'knowledge_base_version.revised',
        actor: by,
        subjectId: draft.id,
        payload: { entryId, version: draft.version },
        idempotencyKey: `knowledge_base_version.revised:${draft.id}:${randomUUID()}`,
        occurredAt: at,
      });
    } else if (!draft && (approved?.words !== words || approved?.question !== question)) {
      await insertDraft(scope, entryId, (history[0]?.version ?? 0) + 1, question, words, by, at);
    }
  }
  return (await knowledgeEntry(scope, entryId))!;
}

/**
 * Approve the draft named: its words become the ones the agents read, and the words they replace are
 * superseded. `canSign` answers whether the approver signs an entry of this kind (`kbApproveCapability`).
 * A draft rewritten since it was read (another version id) is refused, so nobody approves words unseen.
 */
export async function approveKnowledgeEntry(
  scope: BusinessScope,
  entryId: string,
  reviewed: Pick<KnowledgeVersion, 'versionId' | 'question' | 'words'>,
  by: Actor,
  canSign: (signs: KbSigner, topic: KbTopic, key: string) => boolean,
  at: Date = new Date(),
): Promise<KnowledgeEntry> {
  const row = await lockEntry(scope, entryId);
  const signs = kbSigner(row.topic, row.key);
  if (!canSign(signs, row.topic, row.key)) throw new KnowledgeBaseRefusedError('not_signer');
  if (row.factCheck === 'needed') throw new KnowledgeBaseRefusedError('needs_fact_check');
  const history = await versionsOf(scope, entryId);
  const draft = history.find((v) => v.status === 'draft');
  if (!draft) throw new KnowledgeBaseRefusedError('no_draft');
  if (
    draft.id !== reviewed.versionId ||
    draft.question !== reviewed.question ||
    draft.words !== reviewed.words
  )
    throw new KnowledgeBaseRefusedError('stale_draft');
  const approved = history.find((v) => v.status === 'approved');
  if (approved) {
    await scope.tx
      .update(versions)
      .set({ status: 'superseded' })
      .where(and(eq(versions.businessId, scope.businessId), eq(versions.id, approved.id)));
    await appendEvent(scope, {
      type: 'knowledge_base_version.superseded',
      actor: by,
      subjectId: approved.id,
      payload: { entryId, version: approved.version, byVersionId: draft.id },
      idempotencyKey: `knowledge_base_version.superseded:${approved.id}`,
      occurredAt: at,
    });
  }
  await scope.tx
    .update(versions)
    .set({ status: 'approved', approvedBy: by, approvedAt: at })
    .where(and(eq(versions.businessId, scope.businessId), eq(versions.id, draft.id)));
  await appendEvent(scope, {
    type: 'knowledge_base_version.approved',
    actor: by,
    subjectId: draft.id,
    payload: { entryId, version: draft.version, signs },
    idempotencyKey: `knowledge_base_version.approved:${draft.id}`,
    occurredAt: at,
  });
  await scope.tx
    .update(entries)
    .set({ status: 'approved', changedBy: by, changedAt: at })
    .where(and(eq(entries.businessId, scope.businessId), eq(entries.id, entryId)));
  await appendEvent(scope, {
    type: 'knowledge_base_entry.approved',
    actor: by,
    subjectId: entryId,
    payload: { versionId: draft.id, version: draft.version },
    idempotencyKey: `knowledge_base_entry.approved:${draft.id}`,
    occurredAt: at,
  });
  return (await knowledgeEntry(scope, entryId))!;
}

/** Retire an entry: no agent reads it from now. Its versions stay; a new draft approved brings it back. */
export async function retireKnowledgeEntry(
  scope: BusinessScope,
  entryId: string,
  by: Actor,
  at: Date = new Date(),
): Promise<KnowledgeEntry> {
  const row = await lockEntry(scope, entryId);
  if (row.status === 'retired') throw new KnowledgeBaseRefusedError('already_retired');
  await scope.tx
    .update(entries)
    .set({ status: 'retired', changedBy: by, changedAt: at })
    .where(and(eq(entries.businessId, scope.businessId), eq(entries.id, entryId)));
  await appendEvent(scope, {
    type: 'knowledge_base_entry.retired',
    actor: by,
    subjectId: entryId,
    payload: { from: row.status },
    idempotencyKey: `knowledge_base_entry.retired:${entryId}:${randomUUID()}`,
    occurredAt: at,
  });
  return (await knowledgeEntry(scope, entryId))!;
}

/**
 * A person has checked a seeded entry's facts against what the business does now: it may be approved.
 * Only an entry that needs a check can be marked.
 */
export async function markKnowledgeFactChecked(
  scope: BusinessScope,
  entryId: string,
  by: Actor,
  at: Date = new Date(),
): Promise<KnowledgeEntry> {
  const row = await lockEntry(scope, entryId);
  if (row.factCheck !== 'needed') throw new KnowledgeBaseRefusedError('not_for_fact_check');
  await scope.tx
    .update(entries)
    .set({ factCheck: 'checked', changedBy: by, changedAt: at })
    .where(and(eq(entries.businessId, scope.businessId), eq(entries.id, entryId)));
  await appendEvent(scope, {
    type: 'knowledge_base_entry.fact_checked',
    actor: by,
    subjectId: entryId,
    payload: { from: row.factCheck },
    idempotencyKey: `knowledge_base_entry.fact_checked:${entryId}`,
    occurredAt: at,
  });
  return (await knowledgeEntry(scope, entryId))!;
}

/** Records repository seed writes; signed wording derives from the seed's named approval authority. */
export const KNOWLEDGE_SEED_ACTOR = systemActor('knowledge-base-seed');

/** Seed keys the repository no longer carries: a store seeded earlier still holds them, so loading retires them. */
const RETIRED_SEED_KEYS = ['fixed_price_cover'];

export async function loadKnowledgeBaseSeed(
  scope: BusinessScope,
  seed: KnowledgeBaseSeed,
  at: Date = new Date(),
): Promise<{ added: number }> {
  const parsed = KnowledgeBaseSeed.parse(seed);
  const rows = await scope.tx
    .select({ id: entries.id, key: entries.key, status: entries.status })
    .from(entries)
    .where(eq(entries.businessId, scope.businessId));
  for (const row of rows)
    if (RETIRED_SEED_KEYS.includes(row.key) && row.status !== 'retired')
      await retireKnowledgeEntry(scope, row.id, KNOWLEDGE_SEED_ACTOR, at);
  const held = new Set(rows.map((r) => r.key));
  let added = 0;
  for (const item of parsed.entries) {
    if (held.has(item.key)) {
      if (item.key !== 'payment' || item.factCheck !== 'checked' || !item.approvedBy) continue;
      const existing = (await listKnowledgeBase(scope)).find((entry) => entry.key === item.key)!;
      const row = await lockEntry(scope, existing.id);
      const current = (await knowledgeEntry(scope, row.id))!;
      if (
        current.status === 'approved' &&
        current.approved?.words === item.words &&
        current.factCheck === 'checked' &&
        !current.draft
      )
        continue;
      const history = await versionsOf(scope, row.id);
      const changes = await scope.tx
        .select({ type: schema.events.type })
        .from(schema.events)
        .where(and(eq(schema.events.businessId, scope.businessId), eq(schema.events.subjectId, row.id)));
      const draft = history[0];
      const untouched =
        row.status === 'draft' &&
        row.topic === 'payment' &&
        row.factCheck === 'needed' &&
        row.question === 'How and when do I pay?' &&
        row.source ===
          "The quote page's book-and-pay (packages/money, packages/domain deposit.ts: the materials plus a share of the labour) and ruling 246 (the balance link)." &&
        row.factCheckNote ===
          'The website says the deposit is 30% of the quoted total; the quote page works it out as the materials plus a share of the labour.' &&
        [KNOWLEDGE_SEED_ACTOR, systemActor('seed')].includes(row.createdBy as Actor) &&
        row.changedBy === row.createdBy &&
        history.length === 1 &&
        draft?.status === 'draft' &&
        draft.writtenBy === row.createdBy &&
        draft.writtenAt.getTime() === row.createdAt.getTime() &&
        draft.question === row.question &&
        draft.words ===
          "You pay a deposit by card to book your day when you accept your quote, and the balance once the job's done. The deposit covers the materials and part of the labour, and the exact figure is on your quote." &&
        changes.every((event) => event.type === 'knowledge_base_entry.created');
      if (!untouched) {
        await recordReviewItem(
          scope,
          {
            question:
              'Review the payment knowledge entry against the 4 November 2026 captain decision: all materials plus a share of labour upfront. Staff changes were preserved; see docs/payment-terms-fact-check.md.',
          },
          KNOWLEDGE_SEED_ACTOR,
          at,
        );
        continue;
      }
      const updated = await editKnowledgeEntry(
        scope,
        row.id,
        { words: item.words },
        KNOWLEDGE_SEED_ACTOR,
        at,
      );
      await markKnowledgeFactChecked(scope, row.id, KNOWLEDGE_SEED_ACTOR, at);
      await approveKnowledgeEntry(scope, row.id, updated.draft!, KNOWLEDGE_SEED_ACTOR, () => true, at);
      continue;
    }
    const entry = await createKnowledgeEntry(
      scope,
      {
        key: item.key,
        topic: item.topic,
        question: item.question,
        words: item.words,
        source: item.source,
        ...(item.factCheck
          ? { factCheck: item.factCheck === 'checked' ? ('needed' as const) : item.factCheck }
          : {}),
        ...(item.factCheckNote ? { factCheckNote: item.factCheckNote } : {}),
      },
      KNOWLEDGE_SEED_ACTOR,
      at,
    );
    if (item.factCheck === 'checked')
      await markKnowledgeFactChecked(scope, entry.id, KNOWLEDGE_SEED_ACTOR, at);
    if (item.approvedBy)
      await approveKnowledgeEntry(scope, entry.id, entry.draft!, KNOWLEDGE_SEED_ACTOR, () => true, at);
    added++;
  }
  return { added };
}
