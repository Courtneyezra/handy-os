/**
 * EXTRA_WORK: work a handyman found on site, and agreed work he found must change or come off, from
 * his video of it to a price he can send.
 *
 * He films it, saying what is wanted, with words and photos if he likes, and never gives a time, a
 * part or a price. Handy reads the video (the worker's `extra.price`) and may ask him once about
 * what it cannot price without. It drafts the new lines, the agreed lines they redo and those that
 * come off; he reads the changes, the time and his pay, and sends them to the customer, who is asked
 * as for any extra work (./job-progress). The operator prices it instead when Handy has no price in
 * time, when a check every quote gets holds it or it does not cover its costs, when nothing of the
 * job would be left, or when the handyman says twice that the reading is wrong. Handy never prices
 * gas work or asbestos: the operator has it as soon as it is read, and the handyman is told that gas
 * needs a Gas Safe registered engineer and that asbestos is not to be disturbed. A job has one such
 * find open at a time. Whichever price is sent first stands.
 */
import { randomUUID } from 'node:crypto';
import { emergencyIn } from '@handy-os/agents';
import {
  exceptionKey,
  FOUND_WORK_MAX_QUESTIONS,
  FOUND_WORK_PRICE_WAIT_MS,
  isUuid,
  partyActor,
  systemActor,
  type Actor,
  type FoundWorkBenReason,
  type FoundWorkPriceRequest,
  type JobSheetExtraWork,
} from '@handy-os/contracts';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import {
  caseFileOfJob,
  namesAsbestos,
  namesGasWork,
  raiseException,
  recordRun,
  resolveException,
  saveCaseFile,
  type ModelCallRecord,
} from '@handy-os/desk';
import { can, loadPrincipal, PermissionDeniedError } from '@handy-os/identity';
import { liveAgreedPayOf, loadPaidCheckout, totalOf, workOutPay } from '@handy-os/money';
import {
  decideHeldQuote,
  foundWorkReviewReasons,
  loadQuoteForJob,
  loadQuoteVersion,
  offerFoundWorkWithin,
  priceFoundWorkWithin,
  withdrawOfferWithin,
  type AgentDraftLine,
  type QuoteLineView,
  type QuoteVersionView,
} from '@handy-os/quoting';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import {
  askCustomer,
  assignedJob,
  changePence,
  changesOf,
  JobCommandError,
  lockJob,
  openExtra,
  requireBooked,
  standingExtra,
  type ExtraWorkNotices,
} from './job-progress';

const { assignments, documents, extraWork } = schema;

/** The software itself, for the clock and the checks that send found work to the operator. */
const FOUND_WORK = systemActor('found_work');

type ExtraRow = typeof extraWork.$inferSelect;
export type FoundWorkStanding = 'pricing' | 'asking' | 'checking' | 'held' | 'proposed';

export interface FoundWorkResult {
  extraWorkId: string;
  status: FoundWorkStanding;
}

const standingOf = (status: string): FoundWorkStanding =>
  status === 'pricing' || status === 'asking' || status === 'checking' || status === 'proposed'
    ? status
    : 'held';

const repliesOf = (row: Pick<ExtraRow, 'questions'>) =>
  row.questions.flatMap(({ question, answer }) => (answer === null ? [] : [{ question, answer }]));

type Told = Pick<ExtraRow, 'description' | 'videoWords' | 'questions'>;

/**
 * What he typed, said on the video and answered. What the video only shows is left out: a boiler in
 * the background of a kitchen is not work on it.
 */
const toldBy = (row: Told): string =>
  [row.description, row.videoWords?.split(/\bShown:/)[0], ...repliesOf(row).map((reply) => reply.answer)]
    .filter(Boolean)
    .join('\n');

/** What Handy never prices. */
type NeverPriced = Extract<FoundWorkBenReason, 'gas' | 'asbestos'>;

/** Asbestos counts where the video only shows it too: work beside it can disturb it. */
const asbestosIn = (row: Told): boolean => namesAsbestos(`${toldBy(row)}\n${row.videoWords ?? ''}`);

/** Where a find names both, the operator's card says gas: a leak cannot wait. */
const neverPricedIn = (row: Told): NeverPriced | null =>
  namesGasWork(toldBy(row)) ? 'gas' : asbestosIn(row) ? 'asbestos' : null;

/** The safety step for what he told of, when it is a gas smell or carbon monoxide. */
function gasSafety(row: Told): string | undefined {
  const emergency = emergencyIn(toldBy(row));
  return emergency?.safety === 'gas' || emergency?.safety === 'carbon_monoxide'
    ? emergency.advice
    : undefined;
}

/**
 * Which asking of Handy this is. It changes with each correction and with the handyman's answers,
 * so a price or a clock from before either does nothing. With no answers it is the count of
 * corrections, which is what work queued before there were questions carries.
 */
const roundOf = (row: Pick<ExtraRow, 'corrections' | 'questions'>): number =>
  row.corrections + (repliesOf(row).length ? 2 : 0);

async function rowOf(scope: BusinessScope, extraWorkId: string): Promise<ExtraRow | null> {
  if (!isUuid(extraWorkId)) return null;
  const [row] = await scope.tx
    .select()
    .from(extraWork)
    .where(and(eq(extraWork.businessId, scope.businessId), eq(extraWork.id, extraWorkId)));
  return row ?? null;
}

/** The described find, read again behind its job's lock: everything that answers it takes that lock. */
async function lockedFind(scope: BusinessScope, extraWorkId: string) {
  const first = await rowOf(scope, extraWorkId);
  if (!first) return null;
  await lockJob(scope, first.jobId);
  const row = await rowOf(scope, extraWorkId);
  return row?.description != null && row.foundBy ? { ...row, description: row.description } : null;
}

async function setRow(scope: BusinessScope, id: string, values: Partial<ExtraRow>) {
  await scope.tx
    .update(extraWork)
    .set(values)
    .where(and(eq(extraWork.businessId, scope.businessId), eq(extraWork.id, id)));
}

/** A row with no price, as it stands before one and between two. */
const UNPRICED = { quoteVersionId: null, lineKey: null, minutes: 0 } as const;

/** Each document named is this job's, of the kind a find carries, and still held. */
async function requireMedia(
  scope: BusinessScope,
  jobId: string,
  kind: 'extra_work_video' | 'extra_work_voice' | 'extra_work_photo',
  ids: readonly string[],
) {
  if (!ids.length) return;
  const found = await scope.tx
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        eq(documents.jobId, jobId),
        eq(documents.kind, kind),
        isNull(documents.erasedAt),
        inArray(documents.id, [...ids]),
      ),
    );
  if (found.length !== new Set(ids).size) throw new JobCommandError('invalid');
}

/** Gas work and asbestos are the operator's, with no price of Handy's. Answers their card. */
async function holdUnpriced(
  scope: BusinessScope,
  row: { id: string; jobId: string },
  reason: NeverPriced,
  now: Date,
  by: Actor = FOUND_WORK,
) {
  await setRow(scope, row.id, { status: 'held', benReason: reason });
  return askOperator(scope, row, reason, by, now);
}

/**
 * Ask Handy for a price, and put the operator's clock on it. Where the find names gas work or asbestos,
 * the operator is asked at once instead.
 */
async function askForPrice(
  scope: BusinessScope,
  row: Told & { id: string; jobId: string },
  round: number,
  now: Date,
  key: string,
): Promise<'pricing' | 'held'> {
  const hold = neverPricedIn(row);
  if (hold) {
    await holdUnpriced(scope, row, hold, now);
    return 'held';
  }
  const extraWorkId = row.id;
  await enqueueJob(
    scope,
    { type: 'extra.price', payload: { extraWorkId, round }, dedupeKey: `extra.price:${key}` },
    now,
  );
  await enqueueJob(
    scope,
    {
      type: 'extra.chase',
      payload: { extraWorkId, round },
      dedupeKey: `extra.chase:${key}`,
      runAt: new Date(now.getTime() + FOUND_WORK_PRICE_WAIT_MS),
    },
    now,
  );
  return 'pricing';
}

/** Put the find on the operator's queue, and message them at once. A card already up stays as it is. */
async function askOperator(
  scope: BusinessScope,
  row: { id: string; jobId: string },
  reason: FoundWorkBenReason,
  by: Actor,
  now: Date,
): Promise<string> {
  const raised = await raiseException(scope, {
    jobId: row.jobId,
    kind: 'found_work',
    reason,
    context: { extraWorkId: row.id },
    key: exceptionKey.foundWork(row.id),
    by,
    at: now,
  });
  await enqueueJob(
    scope,
    { type: 'extra.alert', payload: { exceptionId: raised.id }, dedupeKey: `extra.alert:${raised.id}` },
    now,
  );
  await appendEvent(scope, {
    type: 'extra.work_sent_to_operator',
    actor: by,
    subjectId: row.id,
    payload: { jobId: row.jobId, reason },
    idempotencyKey: `extra.work_sent_to_operator:${row.id}:${reason}`,
    jobId: row.jobId,
  });
  return raised.id;
}

/** The job's handyman, on site, on a booked job. */
async function onSite(scope: BusinessScope, partyId: string, jobId: string) {
  await lockJob(scope, jobId);
  const job = await assignedJob(scope, partyId, jobId, 'jobs.report_progress');
  requireBooked(job);
  if (job.progressStep !== 'arrived') throw new JobCommandError('out_of_order');
  return job;
}

/**
 * The handyman shows work he found. It is saved and Handy is asked for its price in one
 * transaction. While extra work on the job is still unanswered, that one is returned: a second tap
 * adds nothing.
 */
export async function reportFoundWork(
  db: Database,
  context: BusinessContext,
  input: {
    jobId: string;
    byPartyId: string;
    /** His video of it, or his voice note of it with its length: one of the two. */
    videoId?: string;
    voiceId?: string;
    voiceSeconds?: number;
    description?: string;
    photoIds?: readonly string[];
    /**
     * One per draft on his phone, and the find's own id: a draft sent twice (a reply lost in a tunnel)
     * finds the first one and adds nothing.
     */
    effectKey?: string;
    /** The approved quote's version he made the draft against; refused once a newer one stands. */
    scopeVersion?: number;
  },
  now: Date = new Date(),
): Promise<FoundWorkResult> {
  if ((input.videoId === undefined) === (input.voiceId === undefined)) throw new JobCommandError('invalid');
  if (input.voiceId !== undefined && !input.voiceSeconds) throw new JobCommandError('invalid');
  return withBusiness(db, context, async (scope) => {
    await lockJob(scope, input.jobId);
    await assignedJob(scope, input.byPartyId, input.jobId, 'jobs.report_progress');
    if (input.effectKey) {
      // Asked for before, whatever has happened since: the find stands and nothing is added.
      const sent = await rowOf(scope, input.effectKey);
      if (sent) {
        if (sent.jobId !== input.jobId || sent.foundBy !== input.byPartyId)
          throw new JobCommandError('invalid');
        return { extraWorkId: sent.id, status: standingOf(sent.status) };
      }
    }
    const job = await onSite(scope, input.byPartyId, input.jobId);
    const open = await openExtra(scope, input.jobId);
    if (open) {
      // A draft on his phone is a recording nowhere else: it is never swallowed by the find ahead of it.
      if (input.effectKey) throw new JobCommandError('extra_open');
      return { extraWorkId: open.id, status: standingOf(open.status) };
    }
    const quote = await loadQuoteForJob(scope, input.jobId);
    if (!quote?.current || quote.current.status !== 'approved')
      throw new JobCommandError('quote_not_approved');
    if (input.scopeVersion !== undefined && input.scopeVersion !== quote.current.versionNo)
      throw new JobCommandError('scope_changed');
    const photoIds = [...new Set(input.photoIds ?? [])];
    if (input.videoId) await requireMedia(scope, input.jobId, 'extra_work_video', [input.videoId]);
    if (input.voiceId) await requireMedia(scope, input.jobId, 'extra_work_voice', [input.voiceId]);
    await requireMedia(scope, input.jobId, 'extra_work_photo', photoIds);
    const extraWorkId = input.effectKey ?? randomUUID();
    const description = input.description?.trim() ?? '';
    await scope.tx.insert(extraWork).values({
      id: extraWorkId,
      businessId: scope.businessId,
      jobId: input.jobId,
      status: 'pricing',
      description,
      videoId: input.videoId ?? null,
      voiceId: input.voiceId ?? null,
      voiceSeconds: input.voiceSeconds ?? null,
      photoIds,
      foundBy: input.byPartyId,
      bookedMinutes: job.bookingMinutes,
    });
    await appendEvent(scope, {
      type: 'extra.work_found',
      actor: partyActor(input.byPartyId),
      subjectId: extraWorkId,
      payload: { jobId: input.jobId },
      idempotencyKey: `extra.work_found:${extraWorkId}`,
      jobId: input.jobId,
    });
    const told = { id: extraWorkId, jobId: input.jobId, description, videoWords: null, questions: [] };
    return { extraWorkId, status: await askForPrice(scope, told, 0, now, `${extraWorkId}:0`) };
  });
}

export interface FoundWorkToPrice {
  jobId: string;
  /** What he typed; empty when he sent only the video. */
  description: string;
  video: { documentId: string; storageKey: string } | null;
  /** His voice note in its place, with the seconds his phone counted. */
  voice: { documentId: string; storageKey: string; seconds: number } | null;
  /** What Handy has already heard (and seen, of a video) on it. */
  videoWords: string | null;
  photos: Array<{ documentId: string; storageKey: string }>;
  /** What he was asked and answered. */
  replies: Array<{ question: string; answer: string }>;
  /** Whether Handy may still ask him: it asks once. */
  mayAsk: boolean;
  /** The quote that stands: its work is already priced. */
  standing: QuoteVersionView;
  /** The job's handyman, whose pay the new lines are priced for. */
  leadPartyId: string | null;
}

/** The lines of a version that are work on the job. */
const agreedLines = (version: QuoteVersionView): QuoteLineView[] =>
  version.lines.filter((line) => line.status !== 'declined');

async function storedMedia(scope: BusinessScope, ids: readonly string[]) {
  return ids.length
    ? scope.tx
        .select({ documentId: documents.id, storageKey: documents.storageKey })
        .from(documents)
        .where(
          and(
            eq(documents.businessId, scope.businessId),
            inArray(documents.id, [...ids]),
            isNull(documents.erasedAt),
          ),
        )
    : [];
}

/** What Handy is to price, or null when this round no longer waits for a price. */
export async function foundWorkToPrice(
  scope: BusinessScope,
  input: { extraWorkId: string; round: number },
): Promise<FoundWorkToPrice | null> {
  const row = await rowOf(scope, input.extraWorkId);
  if (row?.status !== 'pricing' || roundOf(row) !== input.round || row.description == null) return null;
  const standing = (await loadQuoteForJob(scope, row.jobId))?.current;
  if (standing?.status !== 'approved') return null;
  const [video] = await storedMedia(scope, row.videoId ? [row.videoId] : []);
  const [voice] = await storedMedia(scope, row.voiceId ? [row.voiceId] : []);
  const [lead] = await scope.tx
    .select({ partyId: assignments.contractorPartyId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, row.jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  return {
    jobId: row.jobId,
    description: row.description,
    video: video ?? null,
    voice: voice && row.voiceSeconds ? { ...voice, seconds: row.voiceSeconds } : null,
    videoWords: row.videoWords,
    photos: await storedMedia(scope, row.photoIds),
    replies: repliesOf(row),
    mayAsk: !row.questions.length,
    standing,
    leadPartyId: lead?.partyId ?? null,
  };
}

/**
 * Keep what Handy heard and saw on the video with the find: the record of what it priced from. Where
 * it names gas work or asbestos, the operator is asked at once, and their card is answered.
 */
export async function recordVideoWords(
  db: Database,
  context: BusinessContext,
  input: {
    extraWorkId: string;
    round: number;
    words: string;
    /** The reader's model call, kept on the job's case file with the find's other model work. */
    call?: ModelCallRecord;
  },
  now: Date = new Date(),
): Promise<string | null> {
  return withBusiness(db, context, async (scope) => {
    const row = await lockedFind(scope, input.extraWorkId);
    if (row?.status !== 'pricing' || roundOf(row) !== input.round || row.videoWords !== null) return null;
    await setRow(scope, row.id, { videoWords: input.words });
    if (input.call) {
      const held = await caseFileOfJob(scope, row.jobId);
      if (held) {
        const runId = `found-work-read:${row.id}:${input.round}`;
        const kept = recordRun(
          held.file,
          { runId, turnId: null, kind: 'found_work_read', decision: null, calls: [input.call] },
          { now: () => now },
        );
        if (!kept.ok) throw new Error(`the reading of find ${row.id} could not be kept: ${kept.reason}`);
        await saveCaseFile(scope, held, { by: FOUND_WORK, runId, now });
      }
    }
    await appendEvent(scope, {
      type: 'extra.video_read',
      actor: FOUND_WORK,
      subjectId: row.id,
      payload: { jobId: row.jobId },
      idempotencyKey: `extra.video_read:${row.id}:${input.round}`,
      jobId: row.jobId,
    });
    const hold = neverPricedIn({ ...row, videoWords: input.words });
    return hold ? holdUnpriced(scope, row, hold, now) : null;
  });
}

/**
 * Handy read gas work or asbestos in a find whose words did not name it. The operator has it; null
 * when this round no longer waits for a price.
 */
export async function recordFoundNeverPriced(
  db: Database,
  context: BusinessContext,
  input: { extraWorkId: string; round: number; reason: NeverPriced },
  now: Date = new Date(),
): Promise<string | null> {
  return withBusiness(db, context, async (scope) => {
    const row = await lockedFind(scope, input.extraWorkId);
    if (row?.status !== 'pricing' || roundOf(row) !== input.round) return null;
    return holdUnpriced(scope, row, input.reason, now);
  });
}

/**
 * Handy's reading of a find: its questions, or its price. A price waits for the handyman to send
 * it, or goes to the operator when it does not cover its costs, a check every quote gets holds it,
 * or nothing of the job would be left. One for an earlier round, or for work already answered, is
 * dropped.
 */
export async function recordFoundPrice(
  db: Database,
  context: BusinessContext,
  input: {
    extraWorkId: string;
    round: number;
    lines: Array<AgentDraftLine & { replaces?: string }>;
    /** Agreed lines that come off, whether or not a new line redoes them. */
    removeLineKeys?: readonly string[];
    /** What Handy cannot price without. Taken only the one time it may ask. */
    questions?: readonly string[];
    /** Handy's draft names asbestos, in a question it will not ask him or anywhere else. */
    asbestos?: boolean;
    surveyNeeded?: boolean;
  },
  now: Date = new Date(),
): Promise<FoundWorkStanding | null> {
  return withBusiness(db, context, async (scope) => {
    const row = await lockedFind(scope, input.extraWorkId);
    if (row?.status !== 'pricing' || roundOf(row) !== input.round) return null;
    const standing = (await loadQuoteForJob(scope, row.jobId))?.current;
    if (standing?.status !== 'approved') return null;
    const questions = (input.questions ?? []).slice(0, FOUND_WORK_MAX_QUESTIONS);
    // Whatever words he used. He is never asked about asbestos: he cannot tell by looking.
    const hold = input.lines.some((line) => namesGasWork(line.description))
      ? 'gas'
      : input.asbestos
        ? 'asbestos'
        : null;
    if (hold) {
      await holdUnpriced(scope, row, hold, now);
      return 'held';
    }
    if (questions.length && !row.questions.length) {
      await setRow(scope, row.id, {
        status: 'asking',
        questions: questions.map((question) => ({ question, answer: null })),
      });
      await appendEvent(scope, {
        type: 'extra.work_questions_asked',
        actor: FOUND_WORK,
        subjectId: row.id,
        payload: { jobId: row.jobId, questions: questions.length },
        idempotencyKey: `extra.work_questions_asked:${row.id}`,
        jobId: row.jobId,
      });
      return 'asking';
    }
    const replacedLines: Record<string, string> = {};
    const lines = input.lines.map(({ replaces, ...line }, index) => {
      const lineKey = `extra-${row.id}-${input.round}-${index}`;
      if (replaces) replacedLines[lineKey] = replaces;
      // An either-or option has no place on work the customer answers whole.
      return { ...line, lineKey, insteadOf: undefined };
    });
    const removed = [...new Set([...(input.removeLineKeys ?? []), ...Object.values(replacedLines)])];
    const agreed = agreedLines(standing);
    if (!lines.length && !removed.length) throw new JobCommandError('invalid');
    if (!lines.length && agreed.every((line) => removed.includes(line.lineKey))) {
      // A job with nothing left to do is no change to its quote: the operator decides what it is.
      await setRow(scope, row.id, { status: 'held', benReason: 'checks' });
      await askOperator(scope, row, 'checks', FOUND_WORK, now);
      return 'held';
    }
    const priced = await priceFoundWorkWithin(
      scope,
      {
        versionId: standing.id,
        lines,
        ...(removed.length ? { removeLineKeys: removed } : {}),
        ...(input.surveyNeeded ? { surveyNeeded: true } : {}),
      },
      now,
    );
    const version = (await loadQuoteVersion(scope, priced.versionId))!;
    const keys = lines.map((line) => line.lineKey);
    const words = [row.description, row.videoWords, ...repliesOf(row).map((reply) => reply.answer)]
      .filter(Boolean)
      .join('\n');
    const reason: FoundWorkBenReason | null = !priced.coversCosts
      ? 'margin'
      : keys.length && (await foundWorkReviewReasons(scope, version, keys, words)).length
        ? 'checks'
        : null;
    const status = reason ? 'held' : 'checking';
    await setRow(scope, row.id, {
      quoteVersionId: priced.versionId,
      lineKey: keys[0] ?? removed[0]!,
      replacedLines,
      minutes: lines.reduce((sum, line) => sum + line.minutes, 0),
      status,
      benReason: reason ?? row.benReason,
    });
    await appendEvent(scope, {
      type: 'extra.work_priced',
      actor: FOUND_WORK,
      subjectId: row.id,
      payload: { jobId: row.jobId, quoteVersionId: priced.versionId, standing: status },
      idempotencyKey: `extra.work_priced:${priced.versionId}`,
      jobId: row.jobId,
    });
    if (reason) await askOperator(scope, row, reason, FOUND_WORK, now);
    return status;
  });
}

/**
 * The handyman answers what Handy asked, and it prices the work with his answers. The operator's
 * clock starts again: the wait for him was not Handy's.
 */
export async function answerFoundQuestions(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; byPartyId: string; extraWorkId: string; answers: readonly string[] },
  now: Date = new Date(),
): Promise<{ extraWorkId: string; status: 'pricing' | 'held' }> {
  return withBusiness(db, context, async (scope) => {
    await onSite(scope, input.byPartyId, input.jobId);
    const row = await openExtra(scope, input.jobId);
    if (row?.id !== input.extraWorkId) throw new JobCommandError('out_of_order');
    // The same answers sent twice find it being priced already, or held for what they named.
    if (row.status === 'pricing' && repliesOf(row).length) return { extraWorkId: row.id, status: 'pricing' };
    if ((row.benReason === 'gas' || row.benReason === 'asbestos') && repliesOf(row).length)
      return { extraWorkId: row.id, status: 'held' };
    if (row.status !== 'asking') throw new JobCommandError('out_of_order');
    const answers = input.answers.map((answer) => answer.trim());
    if (answers.length !== row.questions.length || answers.some((answer) => !answer))
      throw new JobCommandError('invalid');
    const questions = row.questions.map(({ question }, index) => ({ question, answer: answers[index]! }));
    await setRow(scope, row.id, { status: 'pricing', questions });
    await appendEvent(scope, {
      type: 'extra.work_questions_answered',
      actor: partyActor(input.byPartyId),
      subjectId: row.id,
      payload: { jobId: input.jobId },
      idempotencyKey: `extra.work_questions_answered:${row.id}`,
      jobId: input.jobId,
    });
    const round = roundOf({ ...row, questions });
    const status = await askForPrice(scope, { ...row, questions }, round, now, `${row.id}:${round}`);
    return { extraWorkId: row.id, status };
  });
}

/**
 * Handy has had its time: with no price yet, the operator is asked. A later price from Handy still
 * counts. Answers the operator's new card, or null when there is nothing to ask.
 */
export async function chaseFoundWork(
  db: Database,
  context: BusinessContext,
  input: { extraWorkId: string; round: number },
  now: Date = new Date(),
): Promise<string | null> {
  return withBusiness(db, context, async (scope) => {
    const row = await lockedFind(scope, input.extraWorkId);
    if (row?.status !== 'pricing' || roundOf(row) !== input.round || row.benReason) return null;
    await setRow(scope, row.id, { benReason: 'no_price' });
    return askOperator(scope, row, 'no_price', FOUND_WORK, now);
  });
}

/**
 * The handyman sends Handy's price on, and the customer is asked. Sent already, they are asked again
 * and nothing is written. A price that can no longer be offered goes back to Handy or to the operator.
 */
export async function sendFoundWork(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; byPartyId: string; extraWorkId: string },
  notices?: ExtraWorkNotices | null,
): Promise<FoundWorkResult> {
  const now = notices?.now?.() ?? new Date();
  const sent = await withBusiness(db, context, async (scope) => {
    await onSite(scope, input.byPartyId, input.jobId);
    const row = await openExtra(scope, input.jobId);
    if (row?.id !== input.extraWorkId) throw new JobCommandError('out_of_order');
    const asked = () => standingExtra(scope, input.jobId, row, partyActor(input.byPartyId), now);
    if (row.status === 'proposed') return { status: 'proposed' as const, extra: await asked() };
    if (row.status === 'held') throw new JobCommandError('waiting_for_operator');
    if (row.status !== 'checking' || !row.quoteVersionId) throw new JobCommandError('out_of_order');
    if (!notices) throw new JobCommandError('notices_not_configured');
    const offered = await offerFoundWorkWithin(scope, {
      versionId: row.quoteVersionId,
      byPartyId: input.byPartyId,
    });
    if (offered === 'uncovered') {
      await setRow(scope, row.id, { status: 'held', benReason: 'margin' });
      await askOperator(scope, row, 'margin', FOUND_WORK, now);
      return { status: 'held' as const, extra: null };
    }
    if (offered === 'reassigned') {
      await setRow(scope, row.id, { ...UNPRICED, status: 'pricing' });
      await withdrawOfferWithin(scope, { versionId: row.quoteVersionId, byPartyId: input.byPartyId });
      const key = `${row.id}:after:${row.quoteVersionId}`;
      return { status: await askForPrice(scope, row, roundOf(row), now, key), extra: null };
    }
    const proposed = (await openExtra(scope, input.jobId))!;
    return {
      status: 'proposed' as const,
      extra: await standingExtra(scope, input.jobId, proposed, partyActor(input.byPartyId), now),
    };
  });
  if (sent.extra) await askCustomer(db, context, input.jobId, sent.extra, notices);
  return { extraWorkId: input.extraWorkId, status: sent.status };
}

/**
 * The handyman says Handy's reading is not right. The first time he gives a new video, words, photos
 * or all of them and Handy prices it afresh; the second time it is the operator's.
 */
export async function correctFoundWork(
  db: Database,
  context: BusinessContext,
  input: {
    jobId: string;
    byPartyId: string;
    extraWorkId: string;
    videoId?: string;
    voiceId?: string;
    voiceSeconds?: number;
    description?: string;
    photoIds?: readonly string[];
  },
  now: Date = new Date(),
): Promise<{ extraWorkId: string; status: 'pricing' | 'held' }> {
  if (input.videoId !== undefined && input.voiceId !== undefined) throw new JobCommandError('invalid');
  if ((input.voiceId === undefined) !== (input.voiceSeconds === undefined))
    throw new JobCommandError('invalid');
  return withBusiness(db, context, async (scope) => {
    await onSite(scope, input.byPartyId, input.jobId);
    const row = await openExtra(scope, input.jobId);
    if (row?.id !== input.extraWorkId || row.status !== 'checking' || !row.quoteVersionId)
      throw new JobCommandError('out_of_order');
    const again = {
      description: input.description?.trim() || row.description!,
      photoIds: input.photoIds ? [...new Set(input.photoIds)] : row.photoIds,
      // A new video or voice note is read afresh, and replaces whichever he gave before.
      ...(input.videoId
        ? { videoId: input.videoId, voiceId: null, voiceSeconds: null, videoWords: null }
        : input.voiceId
          ? { voiceId: input.voiceId, voiceSeconds: input.voiceSeconds!, videoId: null, videoWords: null }
          : {}),
    };
    if (input.videoId) await requireMedia(scope, input.jobId, 'extra_work_video', [input.videoId]);
    if (input.voiceId) await requireMedia(scope, input.jobId, 'extra_work_voice', [input.voiceId]);
    await requireMedia(scope, input.jobId, 'extra_work_photo', again.photoIds);
    const actor = partyActor(input.byPartyId);
    if (row.corrections > 0) {
      const hold = neverPricedIn({ ...row, ...again });
      if (hold) {
        // Handy's price comes off too: it is not to be sent for what Handy never prices.
        await setRow(scope, row.id, { ...UNPRICED, ...again, status: 'held' });
        await withdrawOfferWithin(scope, { versionId: row.quoteVersionId, byPartyId: input.byPartyId });
        await holdUnpriced(scope, row, hold, now, actor);
        return { extraWorkId: row.id, status: 'held' };
      }
      await setRow(scope, row.id, { status: 'held', benReason: 'corrected', ...again });
      await askOperator(scope, row, 'corrected', actor, now);
      return { extraWorkId: row.id, status: 'held' };
    }
    const corrections = row.corrections + 1;
    // Taken off the price first, so withdrawing that price leaves the find open.
    await setRow(scope, row.id, { ...UNPRICED, status: 'pricing', corrections, ...again });
    await withdrawOfferWithin(scope, { versionId: row.quoteVersionId, byPartyId: input.byPartyId });
    await appendEvent(scope, {
      type: 'extra.work_corrected',
      actor,
      subjectId: row.id,
      payload: { jobId: input.jobId, round: corrections },
      idempotencyKey: `extra.work_corrected:${row.id}:${corrections}`,
      jobId: input.jobId,
    });
    const round = roundOf({ ...row, corrections });
    const status = await askForPrice(scope, { ...row, ...again }, round, now, `${row.id}:${round}`);
    return { extraWorkId: row.id, status };
  });
}

async function requireOperator(scope: BusinessScope, partyId: string) {
  const principal = isUuid(partyId) ? await loadPrincipal(scope, partyId) : null;
  if (!principal || !can(principal, 'approvals.decide'))
    throw new PermissionDeniedError(partyId, 'approvals.decide');
}

/** The lines the find's price added to the quote that stands. */
const addedLines = (version: QuoteVersionView, standing: QuoteVersionView): QuoteLineView[] => {
  const stood = new Set(standing.lines.map((line) => line.lineKey));
  return version.lines.filter((line) => !stood.has(line.lineKey));
};

/** The statuses of a find no price of which has reached the customer. */
const UNSENT: ReadonlySet<string> = new Set(['pricing', 'asking', 'checking', 'held']);

/** The operator's lines as drafted ones: a part of Handy's is named as Handy named it, at its allowance. */
function operatorLines(
  extraWorkId: string,
  asked: FoundWorkPriceRequest['lines'],
  handys: readonly QuoteLineView[],
): AgentDraftLine[] {
  return asked.map((line, index) => {
    const was = line.lineKey ? handys.find((old) => old.lineKey === line.lineKey) : undefined;
    if (line.lineKey && !was) throw new JobCommandError('invalid');
    const materials: AgentDraftLine['materials'] = [];
    const allowances: NonNullable<AgentDraftLine['allowances']> = [];
    for (const part of line.parts) {
      if ('skuCode' in part) {
        const held = was?.materials.find((material) => material.skuCode === part.skuCode);
        materials.push({
          ref: `sku:${part.skuCode}`,
          quantity: part.quantity,
          ...(held?.customerSupplies ? { customerSupplies: true } : {}),
        });
        continue;
      }
      const allowed = was?.materials.find((material) => material.estimate && material.name === part.name);
      if (!allowed) throw new JobCommandError('invalid');
      allowances.push({
        name: allowed.name,
        quantity: part.quantity,
        unitCostPence: allowed.unitCostPence,
        ...(allowed.customerSupplies ? { customerSupplies: true } : {}),
      });
    }
    return {
      lineKey: `extra-${extraWorkId}-operator-${index}`,
      description: line.title,
      category: line.category,
      minutes: line.minutes,
      materials,
      allowances,
      confidence: 1,
      assumptions: (was?.assumptions as string[] | undefined) ?? [],
      notIncluded: (was?.notIncluded as string[] | undefined) ?? [],
    };
  });
}

/**
 * The operator prices a described find, and it goes straight to the customer. Refused once a price
 * has been sent: the first one stands.
 */
export async function priceFoundWork(
  db: Database,
  context: BusinessContext,
  input: {
    extraWorkId: string;
    byPartyId: string;
    lines: FoundWorkPriceRequest['lines'];
    removeLineKeys?: readonly string[];
  },
  notices?: ExtraWorkNotices | null,
): Promise<{ jobId: string; versionId: string; pricePence: number }> {
  const now = notices?.now?.() ?? new Date();
  const priced = await withBusiness(db, context, async (scope) => {
    await requireOperator(scope, input.byPartyId);
    const row = await lockedFind(scope, input.extraWorkId);
    if (!row || !UNSENT.has(row.status)) throw new JobCommandError('out_of_order');
    if (!notices) throw new JobCommandError('notices_not_configured');
    const standing = (await loadQuoteForJob(scope, row.jobId))?.current;
    if (standing?.status !== 'approved') throw new JobCommandError('quote_not_approved');
    const handys = row.quoteVersionId ? await loadQuoteVersion(scope, row.quoteVersionId) : null;
    const lines = operatorLines(row.id, input.lines, handys ? addedLines(handys, standing) : []);
    const replacedLines = Object.fromEntries(
      input.lines.flatMap((line, index) => (line.replaces ? [[lines[index]!.lineKey, line.replaces]] : [])),
    );
    const removed = [...new Set([...(input.removeLineKeys ?? []), ...Object.values(replacedLines)])];
    const agreed = new Set(agreedLines(standing).map((line) => line.lineKey));
    if (
      removed.some((key) => !agreed.has(key)) ||
      (!lines.length && removed.length === agreed.size) ||
      new Set(Object.values(replacedLines)).size !== Object.keys(replacedLines).length
    )
      throw new JobCommandError('invalid');
    // Taken off Handy's price first, so replacing that price leaves the find open.
    await setRow(scope, row.id, { ...UNPRICED, status: 'held' });
    const written = await priceFoundWorkWithin(
      scope,
      {
        versionId: standing.id,
        lines,
        ...(removed.length ? { removeLineKeys: removed } : {}),
        byPartyId: input.byPartyId,
      },
      now,
    );
    await setRow(scope, row.id, {
      quoteVersionId: written.versionId,
      lineKey: lines[0]?.lineKey ?? removed[0]!,
      replacedLines,
      minutes: lines.reduce((sum, line) => sum + line.minutes, 0),
      status: 'proposed',
    });
    const by = partyActor(input.byPartyId);
    await appendEvent(scope, {
      type: 'extra.work_proposed',
      actor: by,
      subjectId: row.id,
      payload: { jobId: row.jobId, quoteVersionId: written.versionId, standing: 'proposed' },
      idempotencyKey: `extra.work_proposed:${row.id}:offered`,
      jobId: row.jobId,
    });
    await resolveException(scope, { key: exceptionKey.foundWork(row.id), resolution: 'approved', by });
    const version = (await loadQuoteVersion(scope, written.versionId))!;
    const open = (await openExtra(scope, row.jobId))!;
    return {
      jobId: row.jobId,
      versionId: written.versionId,
      pricePence: changesOf(version, standing, replacedLines).reduce(
        (sum, change) => sum + changePence(change),
        0,
      ),
      extra: await standingExtra(scope, row.jobId, open, by, now),
    };
  });
  await askCustomer(db, context, priced.jobId, priced.extra, notices);
  return { jobId: priced.jobId, versionId: priced.versionId, pricePence: priced.pricePence };
}

/** The operator turns the described find down: the booking stands as it is. */
export async function declineFoundWork(
  db: Database,
  context: BusinessContext,
  input: { extraWorkId: string; byPartyId: string },
): Promise<void> {
  const by = partyActor(input.byPartyId);
  const priced = await withBusiness(db, context, async (scope) => {
    await requireOperator(scope, input.byPartyId);
    const row = await lockedFind(scope, input.extraWorkId);
    if (!row || !UNSENT.has(row.status)) throw new JobCommandError('out_of_order');
    if (row.quoteVersionId) return row.quoteVersionId;
    await setRow(scope, row.id, { status: 'declined' });
    await appendEvent(scope, {
      type: 'extra.work_declined',
      actor: by,
      subjectId: row.id,
      payload: {},
      idempotencyKey: `extra.work_declined:${row.id}`,
      jobId: row.jobId,
    });
    await resolveException(scope, { key: exceptionKey.foundWork(row.id), resolution: 'declined', by });
    return null;
  });
  if (priced)
    await decideHeldQuote(db, context, {
      versionId: priced,
      byPartyId: input.byPartyId,
      decision: 'decline',
    });
}

const partsOf = (lines: readonly QuoteLineView[]) =>
  lines.flatMap((line) =>
    line.materials.map((material) => ({
      lineKey: line.lineKey,
      name: material.name,
      quantity: material.quantity,
      ...(material.skuCode ? { skuCode: material.skuCode } : {}),
      ...(material.customerSupplies ? { customerSupplies: true as const } : {}),
    })),
  );

/**
 * The job's unanswered extra work as its handyman reads it: what Handy asks, or the changes as
 * understood, their time and parts and what they do to his pay. Never the customer's price.
 */
export async function extraWorkForHandyman(
  scope: BusinessScope,
  jobId: string,
  /** The handyman reading it: what he holds is his own agreement, never another lead's. */
  partyId: string,
): Promise<JobSheetExtraWork | undefined> {
  const row = await openExtra(scope, jobId);
  if (!row) return undefined;
  const standing = (await loadQuoteForJob(scope, jobId))?.current;
  const version = row.quoteVersionId ? await loadQuoteVersion(scope, row.quoteVersionId) : null;
  const status = standingOf(row.status);
  let priced: JobSheetExtraWork['priced'];
  const changes = version && standing ? changesOf(version, standing, row.replacedLines) : [];
  // A price the operator has to look at is not his to read: they may change it.
  if (version && standing && changes.length && (status === 'checking' || status === 'proposed')) {
    const gift = (await loadPaidCheckout(scope, jobId))?.welcomeGift ?? null;
    // What he holds is his stored row; a lead with none yet holds what the standing version works out to.
    const heldPence = (await liveAgreedPayOf(scope, jobId, partyId))?.totalPence;
    const payWas = workOutPay(standing, gift, true);
    const payIs = workOutPay(version, gift, true);
    const done = changes.filter((c) => c.change !== 'removed').map((c) => c.line);
    const onSite = (lines: readonly QuoteLineView[]) =>
      agreedLines({ ...version, lines: [...lines] }).reduce((sum, line) => sum + line.minutes, 0);
    priced = {
      title: (done.length ? done : changes.map((c) => c.line)).map((line) => line.description).join(', '),
      changes: changes.map((c) => ({
        change: c.change,
        title: c.line.description,
        ...(c.was ? { was: c.was.description } : {}),
        minutes: c.line.minutes,
      })),
      minutesChange: onSite(version.lines) - onSite(standing.lines),
      parts: partsOf(done).map(({ name, quantity, customerSupplies }) => ({
        name,
        quantity,
        ...(customerSupplies ? { customerSupplies } : {}),
      })),
      // The change he is told is the figure he would agree to less the one he holds: the same sum the
      // agreed pay record writes when the customer approves this version.
      payChangePence: (payIs ? totalOf(payIs) : 0) - (heldPence ?? (payWas ? totalOf(payWas) : 0)),
    };
  }
  const asked = row.status === 'asking' ? row.questions.map(({ question }) => question) : [];
  return {
    extraWorkId: row.id,
    status,
    ...(row.description ? { description: row.description } : {}),
    hasVideo: row.videoId !== null,
    ...(row.voiceId ? { hasVoice: true } : {}),
    photoCount: row.photoIds.length,
    ...(asked.length ? { questions: asked } : {}),
    withBen: row.benReason !== null,
    ...(row.benReason === 'gas' ? { gas: { safety: gasSafety(row) } } : {}),
    ...(row.benReason === 'asbestos' || (row.benReason === 'gas' && asbestosIn(row))
      ? { asbestos: true as const }
      : {}),
    canCorrect: status === 'checking' && row.corrections === 0,
    ...(priced ? { priced } : {}),
  };
}

export interface FoundWorkForOperator {
  extraWorkId: string;
  jobId: string;
  status: string;
  /** What he typed; empty when he sent only the video. */
  description: string;
  videoId: string | null;
  videoWords: string | null;
  questions: Array<{ question: string; answer: string | null }>;
  /** The handyman who described it. */
  foundBy: string;
  photoIds: string[];
  reason: FoundWorkBenReason | null;
  corrections: number;
  /** The work agreed beside which this was found. */
  agreed: Array<{ lineKey: string; title: string; pricePence: number }>;
  /** The agreed lines Handy would take off outright. */
  removeLineKeys: string[];
  /** Handy's reading and price of it, when it made one. */
  estimate: Array<{
    lineKey: string;
    replaces?: string;
    title: string;
    category: QuoteLineView['category'];
    minutes: number;
    pricePence: number;
    parts: Array<{ name: string; quantity: number; skuCode?: string }>;
  }>;
}

/** A described find as the operator's card shows it. Null when it is not one. */
export async function foundWorkForOperator(
  scope: BusinessScope,
  extraWorkId: string,
): Promise<FoundWorkForOperator | null> {
  const row = await rowOf(scope, extraWorkId);
  if (row?.description == null) return null;
  const version = row.quoteVersionId ? await loadQuoteVersion(scope, row.quoteVersionId) : null;
  // The version the find's price was made beside: it keeps its lines whatever has happened since.
  const standing = version?.supersedesVersionId
    ? await loadQuoteVersion(scope, version.supersedesVersionId)
    : ((await loadQuoteForJob(scope, row.jobId))?.current ?? null);
  const changes = version && standing ? changesOf(version, standing, row.replacedLines) : [];
  return {
    extraWorkId: row.id,
    jobId: row.jobId,
    status: row.status,
    description: row.description,
    videoId: row.videoId,
    videoWords: row.videoWords,
    questions: row.questions,
    foundBy: row.foundBy!,
    photoIds: row.photoIds,
    reason: row.benReason,
    corrections: row.corrections,
    agreed: (standing ? agreedLines(standing) : []).map((line) => ({
      lineKey: line.lineKey,
      title: line.description,
      pricePence: line.linePence,
    })),
    removeLineKeys: changes.filter((c) => c.change === 'removed').map((c) => c.line.lineKey),
    estimate: changes
      .filter((c) => c.change !== 'removed')
      .map(({ line, was }) => ({
        lineKey: line.lineKey,
        ...(was ? { replaces: was.lineKey } : {}),
        title: line.description,
        category: line.category,
        minutes: line.minutes,
        pricePence: line.linePence,
        parts: partsOf([line]).map(({ lineKey: _line, ...part }) => part),
      })),
  };
}

/** Where a find stands as HandyCam draws it. Handy reading it is `pricing`; the handyman's own read to confirm is `read`. */
export type HandycamStage = 'pricing' | 'asking' | 'read' | 'waiting' | 'approved' | 'declined';

export interface HandycamScopeLine {
  id: string;
  title: string;
  /** Said of a changed line: what it replaces or that it comes off. */
  detail?: string;
  minutes: number;
  status: 'agreed' | 'proposed' | 'waiting' | 'approved' | 'declined';
  /** False for agreed work that carries on, true for a line the find changed, added or took off. */
  changed: boolean;
}

/**
 * A job's latest find as its handyman reads it on HandyCam: the scope with agreed lines carrying on
 * and only changed ones waiting, and Handy's read of what he said. It has no field for a price, a
 * total or pay: a screen built from it cannot show one.
 */
export interface HandycamRead {
  extraWorkId: string;
  stage: HandycamStage;
  /** Set for a find Handy never prices; its safety words stay on today's Found Work screen. */
  neverPriced: NeverPriced | null;
  withBen: boolean;
  canCorrect: boolean;
  questions: string[];
  /** The scope version the find was made beside. */
  version: number;
  lines: HandycamScopeLine[];
  /** What he said, as Handy took it down. */
  heard?: string;
}

const HANDYCAM_STAGE: Record<string, HandycamStage> = {
  pricing: 'pricing',
  held: 'pricing',
  asking: 'asking',
  checking: 'read',
  proposed: 'waiting',
  accepted: 'approved',
  declined: 'declined',
};

/**
 * The find HandyCam shows for a job: the one open, else the newest the customer answered. Null when
 * the job has had none, or only a withdrawn one.
 */
export async function handycamFindOf(scope: BusinessScope, jobId: string): Promise<HandycamRead | null> {
  const open = await openExtra(scope, jobId);
  const [answered] = open
    ? []
    : await scope.tx
        .select()
        .from(extraWork)
        .where(
          and(
            eq(extraWork.businessId, scope.businessId),
            eq(extraWork.jobId, jobId),
            inArray(extraWork.status, ['accepted', 'declined']),
          ),
        )
        .orderBy(desc(extraWork.createdAt))
        .limit(1);
  const row = open ?? answered;
  if (!row) return null;
  const stage = HANDYCAM_STAGE[row.status]!;
  const version = row.quoteVersionId ? await loadQuoteVersion(scope, row.quoteVersionId) : null;
  // The version the find was made beside keeps its lines whatever has happened since.
  const base = version?.supersedesVersionId
    ? await loadQuoteVersion(scope, version.supersedesVersionId)
    : ((await loadQuoteForJob(scope, jobId))?.current ?? null);
  const changes = version && base ? changesOf(version, base, row.replacedLines) : [];
  const touched = new Set(changes.flatMap((c) => (c.change === 'added' ? [] : [(c.was ?? c.line).lineKey])));
  const changedStatus = { read: 'proposed', waiting: 'waiting', approved: 'approved', declined: 'declined' }[
    stage as 'read' | 'waiting' | 'approved' | 'declined'
  ] as HandycamScopeLine['status'] | undefined;
  const lines: HandycamScopeLine[] = [
    ...(base ? agreedLines(base) : [])
      .filter((line) => !touched.has(line.lineKey))
      .map((line): HandycamScopeLine => ({
        id: line.lineKey,
        title: line.description,
        minutes: line.minutes,
        status: 'agreed',
        changed: false,
      })),
    ...(changedStatus
      ? changes.map((c): HandycamScopeLine => ({
          id: c.line.lineKey,
          title: c.line.description,
          ...(c.change === 'removed'
            ? { detail: 'Comes off' }
            : c.was
              ? { detail: `Instead of ${c.was.description}` }
              : {}),
          minutes: c.line.minutes,
          status: changedStatus,
          changed: true,
        }))
      : []),
  ];
  const said = row.videoWords
    ?.split(/\bShown:/)[0]
    ?.replace(/^\s*Said:\s*/, '')
    .trim();
  const heard = [row.description, said].filter(Boolean).join(' ').slice(0, 400);
  const neverPriced =
    row.status === 'held' && row.benReason === 'gas'
      ? 'gas'
      : row.status === 'held' && (row.benReason === 'asbestos' || asbestosIn(row))
        ? 'asbestos'
        : null;
  return {
    extraWorkId: row.id,
    stage,
    neverPriced,
    withBen: row.benReason !== null,
    canCorrect: row.status === 'checking' && row.corrections === 0,
    questions: row.status === 'asking' ? row.questions.map(({ question }) => question) : [],
    version: (version ?? base)?.versionNo ?? 1,
    lines,
    ...(heard ? { heard } : {}),
  };
}
