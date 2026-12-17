/**
 * The handyman Feed: where a handyman sees a job a payment has just booked to him, the jobs up for
 * grabs and his flexible jobs he could do sooner, and where each job's post, with the times, reactions and comments kept on it, is held.
 *
 * A job posts itself as soon as it has a quote (`feed.post_job`, queued by the price writer with
 * the job's first quote version and run by the worker; a quote carried over from the old app waits
 * for its next version): its customer's photos and videos, its title, its lines (one part each) and
 * its postcode district. The real time, from its handyman's `arrived` tap to his `complete` tap, is
 * added when he marks it complete (`feed.post_job` again, queued with the completion). Never the
 * street, the customer's name, a price, or anything the customer wrote beyond the title and lines.
 * Ben posts Handy's own: a tip (words, optional media) or a staged job (media, a title and the time
 * Handy timed on camera). A past job from before Handy OS is brought in by the operator program
 * (`importPastJob`). Ben takes any post down; a customer's erasure takes theirs down
 * (@handy-os/compliance, `erasure.ts`).
 *
 * A customer's photos and videos are sent only to the desk and to a handyman who holds the job or may
 * claim it now; anyone else's post comes without them.
 *
 * An either-or option is a part of its own, left out of every total; once the customer keeps one of
 * the pair the post shows that one alone (./feed-kept).
 *
 * No handyman is asked for a time (the captain, December 2026), and no route sets one. The times,
 * reactions and comments already made are kept, still read with their post, and kept for estimates:
 * nothing prices from them. The writers here are what the operator program and the fixtures use.
 *
 * A job's post also says what the job knows about each part: its sizes, what it involves, who brings
 * the materials, what is and is not included, what is still to check on arrival, and a caption on
 * each picture. These are read from the job when the post is shown and never stored on it
 * (./feed-job).
 *
 * Proved by the journey `handyman-feed` (packages/evals/journeys/handyman-feed.json), played by
 * apps/api/src/feed-journey.test.ts.
 */
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  greetingFirstName,
  isUuid,
  partyActor,
  systemActor,
  type Actor,
  type DeskFeedPostRequest,
  type FeedPassReason,
  type FeedPostView,
  type FeedReaction,
  type FeedView,
  type ServiceOption,
} from '@handy-os/contracts';
import { jobContactPartyId, appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { postcodeDistrict } from '@handy-os/domain';
import { partsAsTimed, serviceOptionOfLine } from '@handy-os/quoting';
import type { ObjectStore } from '@handy-os/money';
import { and, asc, count, desc, eq, inArray, isNull, lt, ne, notInArray, or } from 'drizzle-orm';
import { arrivalWindowWords } from '@handy-os/scheduling';
import { jobPostWords, type JobPostWords } from './feed-job';
import { shownPost, titleOf, worded, type ShownPart } from './feed-kept';
import { jobsWithGap } from './gap-offers';
import { feedPicksOf, holdsOrMayTake, jobsToHandBack } from './picks';
import { profilePhotoUrls } from './profile-photo';
import { signDocumentRead } from './storage';
import { uploadedWorkExample, WorkGalleryError } from './work-gallery';

const {
  assignments,
  checkouts,
  documents,
  events,
  feedComments,
  feedGuesses,
  feedPasses,
  feedPosts,
  feedReactions,
  jobs,
  objectives,
  parties,
  properties,
  quoteLines,
  quoteVersions,
  quotes,
  tasks,
} = schema;

export type FeedRefusal = 'not_found' | 'locked' | 'guess_first' | 'own_job' | 'invalid' | 'not_uploaded';

export class FeedError extends Error {
  constructor(readonly refusal: FeedRefusal) {
    super(`the feed refused: ${refusal}`);
    this.name = 'FeedError';
  }
}

/** Who is reading: a handyman who plays (guesses), or the desk, which sees every post revealed. */
export interface FeedReader {
  partyId: string;
  plays: boolean;
}

/** Where the Feed's photos and videos are read from, and how a signed path becomes a link. */
export interface FeedFiles {
  store: ObjectStore;
  link?: (signed: string) => string;
}

type FeedPostPart = (typeof feedPosts.$inferSelect)['parts'][number];

const PAGE = 10;
const FEED = systemActor('feed');
const PAGE_MAX = 20;
const CUSTOMER_MEDIA = ['customer_photo', 'customer_video'] as const;

// ---------------------------------------------------------------- posting

/**
 * The real time of a finished job: the `arrived` tap of whoever finished it to his `complete` tap. A
 * handyman who gave it back arrived before him, so the last arrival is the one. Null while it is not
 * finished.
 */
async function realTime(
  scope: BusinessScope,
  jobId: string,
  progressStep: string | null,
): Promise<{ minutes: number; at: Date } | null> {
  if (progressStep !== 'complete') return null;
  const taps = await scope.tx
    .select({ payload: events.payload, at: events.occurredAt })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'job.progress_reported'),
        eq(events.subjectId, jobId),
      ),
    )
    .orderBy(asc(events.seq));
  const at = (step: string) =>
    taps.filter((tap) => (tap.payload as { step: string }).step === step).at(-1)?.at;
  const arrived = at('arrived');
  const complete = at('complete');
  if (!arrived || !complete) return null;
  const minutes = Math.round((complete.getTime() - arrived.getTime()) / 60_000);
  return minutes > 0 ? { minutes, at: complete } : null;
}

async function leadOf(scope: BusinessScope, jobId: string): Promise<string | null> {
  const [lead] = await scope.tx
    .select({ partyId: assignments.contractorPartyId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  return lead?.partyId ?? null;
}

/**
 * The parts to time, each with Handy's own estimate when there is one: the job's tasks once it is
 * booked; before that the lines of its newest quote version, less any the customer declined, each
 * followed by the either-or option beside it. A job with neither has nothing to time, and is not
 * posted.
 */
async function partsOf(scope: BusinessScope, jobId: string, versionId?: string): Promise<FeedPostPart[]> {
  const part = (title: string, minutes: number | null): FeedPostPart => ({
    title: worded(title),
    ...(minutes && minutes > 0 ? { estimateMinutes: minutes } : {}),
  });
  const [version] = await scope.tx
    .select({ id: quoteVersions.id })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quotes.businessId, scope.businessId),
        eq(quotes.jobId, jobId),
        ...(versionId ? [eq(quoteVersions.id, versionId)] : []),
      ),
    )
    .orderBy(desc(quoteVersions.versionNo))
    .limit(1);
  const lines = version
    ? await scope.tx
        .select({
          title: quoteLines.description,
          lineKey: quoteLines.lineKey,
          priceBasis: quoteLines.priceBasis,
          status: quoteLines.status,
          minutes: quoteLines.minutes,
          aiMinutes: quoteLines.aiMinutes,
          eitherOr: quoteLines.eitherOr,
          spare: quoteLines.spare,
        })
        .from(quoteLines)
        .where(and(eq(quoteLines.businessId, scope.businessId), eq(quoteLines.quoteVersionId, version.id)))
        .orderBy(asc(quoteLines.position), asc(quoteLines.id))
    : [];
  // A service option the customer added is its own line on the post (`extrasOf`), never a part to time.
  const titled = lines.filter((line) => line.title.trim() && !serviceOptionOfLine(line));
  const sold = titled.filter((line) => !line.spare && line.status !== 'declined');
  const booked = await scope.tx
    .select({ title: tasks.title, minutes: tasks.estimatedMinutes })
    .from(tasks)
    .where(and(eq(tasks.businessId, scope.businessId), eq(tasks.jobId, jobId), ne(tasks.status, 'cancelled')))
    .orderBy(asc(tasks.createdAt), asc(tasks.id));
  // Booking made a task of every quote line, the service options too: those are the post's extras line.
  const optionTitles = lines.filter((line) => serviceOptionOfLine(line)).map((line) => line.title);
  for (const title of optionTitles) {
    const at = booked.findIndex((task) => task.title === title);
    if (at >= 0) booked.splice(at, 1);
  }
  if (booked.length)
    return booked.map((task, index) =>
      // A task carries no estimate of its own until it is verified: its quote line's stands in.
      part(task.title, task.minutes ?? (booked.length === sold.length ? estimateOf(sold[index]!) : null)),
    );
  return partsAsTimed(
    sold,
    titled.filter((line) => line.spare),
  ).map(({ line, insteadOf }, at, all) => ({
    ...part(line.title, estimateOf(line)),
    ...(insteadOf === null ? {} : { insteadOf }),
    ...(insteadOf !== null || all.some((other) => other.insteadOf === at) ? { lineKey: line.lineKey } : {}),
  }));
}

/** Handy's estimate for a quote line: the one it made itself, before anyone changed it. */
const estimateOf = (line: { minutes: number; aiMinutes: number | null }): number =>
  line.aiMinutes ?? line.minutes;

/**
 * Put right a job's post that was made before the rules it is now held to: taken down when its job
 * has nothing to time, retitled when its title says nothing, and given Handy's estimates when its
 * parts are still the job's. The parts themselves are never changed.
 */
export async function tidyJobPost(
  scope: BusinessScope,
  input: { postId: string; by: Actor; now: Date },
): Promise<'taken_down' | 'revised' | 'unchanged'> {
  const post = await postRow(scope, input.postId, { forUpdate: true });
  if (post.kind !== 'job' || !post.jobId || post.status !== 'live' || post.redactedAt) return 'unchanged';
  const [job] = await scope.tx
    .select({ title: objectives.title })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, post.jobId)));
  const now = await partsOf(scope, post.jobId);
  if (!job || !now.length) {
    await takeDownFeedPost(scope, input);
    return 'taken_down';
  }
  const same = now.length === post.parts.length;
  const parts: FeedPostPart[] = post.parts.map((held, index) => ({
    title: worded(held.title),
    ...((held.estimateMinutes ?? (same ? now[index]!.estimateMinutes : undefined))
      ? { estimateMinutes: held.estimateMinutes ?? now[index]!.estimateMinutes }
      : {}),
    ...(held.insteadOf === undefined ? {} : { insteadOf: held.insteadOf }),
    ...(held.lineKey === undefined ? {} : { lineKey: held.lineKey }),
  }));
  const title = titleOf(job.title, same ? now : parts);
  // By value: the database returns a part's keys in its own order.
  if (title === post.title && isDeepStrictEqual(parts, post.parts)) return 'unchanged';
  await scope.tx
    .update(feedPosts)
    .set({ title, parts })
    .where(and(eq(feedPosts.businessId, scope.businessId), eq(feedPosts.id, post.id)));
  await appendEvent(scope, {
    type: 'feed_post.revised',
    actor: input.by,
    subjectId: post.id,
    payload: { parts: parts.length },
    idempotencyKey: `feed_post.revised:${post.id}:${input.now.toISOString()}`,
    jobId: post.jobId,
  });
  return 'revised';
}

/**
 * The customer changed the work and its quote was re-priced (the founder, 24 Nov 2026): the job's
 * live post is brought to the lines the quote now has, title and parts both, so handymen time and
 * offer on the work as it now is. The one case a post's parts change. A guess already set on a part
 * stays where it is, by position; nothing prices from a guess. A post that is finished, taken down
 * or redacted, or that already reads as the quote does, is left alone.
 */
export async function reviseJobPost(
  scope: BusinessScope,
  input: { jobId: string; versionId: string; by: Actor; now: Date },
): Promise<'revised' | 'unchanged'> {
  if (!isUuid(input.jobId) || !isUuid(input.versionId)) return 'unchanged';
  const [held] = await scope.tx
    .select({ id: feedPosts.id })
    .from(feedPosts)
    .where(and(eq(feedPosts.businessId, scope.businessId), eq(feedPosts.jobId, input.jobId)))
    .for('update');
  if (!held) return 'unchanged';
  const post = await postRow(scope, held.id, { forUpdate: true });
  if (post.kind !== 'job' || post.status !== 'live' || post.redactedAt || post.actualMinutes != null)
    return 'unchanged';
  const [job] = await scope.tx
    .select({ title: objectives.title })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
  const parts = await partsOf(scope, input.jobId, input.versionId);
  if (!job || !parts.length) return 'unchanged';
  const title = titleOf(job.title, parts);
  if (title === post.title && isDeepStrictEqual(parts, post.parts)) return 'unchanged';
  await scope.tx
    .update(feedPosts)
    .set({ title, parts })
    .where(and(eq(feedPosts.businessId, scope.businessId), eq(feedPosts.id, post.id)));
  await appendEvent(scope, {
    type: 'feed_post.revised',
    actor: input.by,
    subjectId: post.id,
    payload: { parts: parts.length },
    // The version is in the key: a post brought back to earlier work is a new change.
    idempotencyKey: `feed_post.revised:${post.id}:${input.versionId}:${createHash('sha256')
      .update(JSON.stringify([title, parts]))
      .digest('hex')
      .slice(0, 16)}`,
    jobId: input.jobId,
  });
  return 'revised';
}

/**
 * Put a job in the Feed, or bring its post up to date. It runs when the job first has a quote and
 * again when its handyman marks it complete (`feed.post_job`, both times).
 *
 * A job with no post gets one: its title, its parts, its district and the customer's media, and
 * its real time if it is already finished. A job whose post has no real time yet gets it, with the
 * handyman who did it, once it is finished. Anything else is left as it is: a post's parts never
 * change, because the guesses are held against them.
 */
export async function postJobToFeed(
  scope: BusinessScope,
  jobId: string,
  now: Date = new Date(),
): Promise<'posted' | 'timed' | 'skipped'> {
  if (!isUuid(jobId)) return 'skipped';
  const [job] = await scope.tx
    .select({
      customerPartyId: jobs.customerPartyId,
      contactPartyId: jobContactPartyId,
      progressStep: jobs.progressStep,
      title: objectives.title,
      postcode: properties.postcode,
    })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job) return 'skipped';
  const real = await realTime(scope, jobId, job.progressStep);

  const [held] = await scope.tx
    .select({ id: feedPosts.id, actualMinutes: feedPosts.actualMinutes, redactedAt: feedPosts.redactedAt })
    .from(feedPosts)
    .where(and(eq(feedPosts.businessId, scope.businessId), eq(feedPosts.jobId, jobId)))
    .for('update');
  if (held) {
    if (!real || held.actualMinutes != null || held.redactedAt) return 'skipped';
    await scope.tx
      .update(feedPosts)
      .set({ actualMinutes: real.minutes, doneByPartyId: await leadOf(scope, jobId) })
      .where(and(eq(feedPosts.businessId, scope.businessId), eq(feedPosts.id, held.id)));
    await appendEvent(scope, {
      type: 'feed_post.timed',
      actor: FEED,
      subjectId: held.id,
      payload: { jobId, actualMinutes: real.minutes },
      idempotencyKey: `feed_post.timed:${held.id}`,
      jobId,
    });
    return 'timed';
  }

  const media = await scope.tx
    .select({ documentId: documents.id, kind: documents.kind })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        eq(documents.jobId, jobId),
        // The photos are of the home, from whoever lives with the fault: a tenant on a tenant's repair.
        eq(documents.partyId, job.contactPartyId),
        inArray(documents.kind, [...CUSTOMER_MEDIA]),
        isNull(documents.erasedAt),
      ),
    )
    .orderBy(asc(documents.createdAt), asc(documents.id));
  const parts = await partsOf(scope, jobId);
  // A job with no line to time is not a post: it is asked again when it is finished.
  if (!parts.length) return 'skipped';
  const postId = randomUUID();
  const title = titleOf(job.title, parts);
  await scope.tx.insert(feedPosts).values({
    id: postId,
    businessId: scope.businessId,
    kind: 'job',
    jobId,
    customerPartyId: job.customerPartyId,
    doneByPartyId: real ? await leadOf(scope, jobId) : null,
    title,
    district: job.postcode ? postcodeDistrict(job.postcode) : null,
    parts,
    media: media.map((m) => ({
      documentId: m.documentId,
      media: m.kind === 'customer_video' ? ('video' as const) : ('photo' as const),
    })),
    actualMinutes: real?.minutes ?? null,
    postedBy: FEED,
    postedAt: real?.at ?? now,
  });
  await appendEvent(scope, {
    type: 'feed_post.posted',
    actor: FEED,
    subjectId: postId,
    payload: { kind: 'job', jobId, parts: parts.length, media: media.length },
    idempotencyKey: `feed_post.posted:job:${jobId}`,
    jobId,
  });
  return 'posted';
}

/** A job from the business's records before Handy OS, as it goes into the Feed. */
export interface PastJob {
  /** Its reference in those records: the same reference is imported once. */
  sourceRef: string;
  title: string;
  /** Each part, with the estimate the old records made for it when there is one. */
  parts: { title: string; estimateMinutes?: number }[];
  /** Its postcode district, never more. */
  district: string | null;
  postedAt: Date;
  files: { bytes: Uint8Array; contentType: string; media: 'photo' | 'video' }[];
}

/**
 * Put a past job in the Feed: a `past` post with its title, parts, district and the customer's
 * media, stored as documents of no job. There is no job row and no real time. Imported once per
 * reference; a second import of the same reference is skipped.
 */
export async function importPastJob(
  scope: BusinessScope,
  job: PastJob,
  by: Actor,
  store: ObjectStore,
): Promise<'posted' | 'revised' | 'skipped'> {
  const sourceRef = job.sourceRef.trim();
  const title = worded(job.title);
  const parts: FeedPostPart[] = job.parts
    .filter((part) => part.title.trim())
    .map((part) => ({
      title: worded(part.title),
      ...(part.estimateMinutes && part.estimateMinutes > 0 ? { estimateMinutes: part.estimateMinutes } : {}),
    }));
  if (!sourceRef || !title || !parts.length) throw new FeedError('invalid');
  const [held] = await scope.tx
    .select({ id: feedPosts.id, parts: feedPosts.parts, title: feedPosts.title })
    .from(feedPosts)
    .where(and(eq(feedPosts.businessId, scope.businessId), eq(feedPosts.sourceRef, sourceRef)))
    .for('update');
  if (held) {
    // Already in: its parts stay as they are, and gain an estimate where the list now has one.
    if (held.parts.length !== parts.length) return 'skipped';
    const revised = held.parts.map((part, index) => ({
      ...part,
      title: worded(part.title),
      ...(part.estimateMinutes == null && parts[index]!.estimateMinutes
        ? { estimateMinutes: parts[index]!.estimateMinutes }
        : {}),
    }));
    if (JSON.stringify(revised) === JSON.stringify(held.parts)) return 'skipped';
    await scope.tx
      .update(feedPosts)
      .set({ parts: revised })
      .where(and(eq(feedPosts.businessId, scope.businessId), eq(feedPosts.id, held.id)));
    await appendEvent(scope, {
      type: 'feed_post.revised',
      actor: by,
      subjectId: held.id,
      payload: { parts: revised.length },
      idempotencyKey: `feed_post.revised:${held.id}:${createHash('sha256').update(JSON.stringify(revised)).digest('hex').slice(0, 16)}`,
    });
    return 'revised';
  }
  if (!job.files.length) throw new FeedError('invalid');

  const media: { documentId: string; media: 'photo' | 'video' }[] = [];
  for (const file of job.files) {
    const contentHash = createHash('sha256').update(file.bytes).digest('hex');
    const storageKey = `${scope.businessId}/feed/past/${contentHash}`;
    const kind = file.media === 'video' ? ('customer_video' as const) : ('customer_photo' as const);
    const [known] = await scope.tx
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.businessId, scope.businessId), eq(documents.storageKey, storageKey)));
    let documentId = known?.id;
    if (!documentId) {
      await store.put(storageKey, file.bytes, file.contentType);
      documentId = randomUUID();
      await scope.tx.insert(documents).values({
        id: documentId,
        businessId: scope.businessId,
        kind,
        storageKey,
        durability: store.durability,
        contentHash,
        retentionClass: 'job_record',
      });
      await appendEvent(scope, {
        type: 'document.recorded',
        actor: by,
        subjectId: documentId,
        payload: { kind },
        idempotencyKey: `document.recorded:${storageKey}`,
      });
    }
    if (!media.some((held) => held.documentId === documentId)) media.push({ documentId, media: file.media });
  }
  const postId = randomUUID();
  await scope.tx.insert(feedPosts).values({
    id: postId,
    businessId: scope.businessId,
    kind: 'past',
    sourceRef,
    title,
    district: job.district,
    parts,
    media,
    actualMinutes: null,
    postedBy: by,
    postedAt: job.postedAt,
  });
  await appendEvent(scope, {
    type: 'feed_post.posted',
    actor: by,
    subjectId: postId,
    payload: { kind: 'past', jobId: null, parts: parts.length, media: media.length },
    idempotencyKey: `feed_post.posted:${postId}`,
  });
  return 'posted';
}

/** Ben posts a tip or a staged job for Handy. Its media are photos or videos uploaded as work examples. */
export async function postForHandy(
  scope: BusinessScope,
  input: { request: DeskFeedPostRequest; by: Actor; now: Date },
  files: FeedFiles,
): Promise<string> {
  const { request } = input;
  if (new Set(request.media).size !== request.media.length) throw new FeedError('invalid');
  const media = [];
  for (const documentId of request.media) {
    try {
      media.push(await uploadedWorkExample(scope, documentId, input.by, files.store));
    } catch (error) {
      if (error instanceof WorkGalleryError)
        throw new FeedError(error.refusal === 'not_found' ? 'not_found' : 'not_uploaded');
      throw error;
    }
  }
  const postId = randomUUID();
  const staged = request.kind === 'staged';
  await scope.tx.insert(feedPosts).values({
    id: postId,
    businessId: scope.businessId,
    kind: request.kind,
    title: request.title,
    body: request.body,
    parts: staged ? [{ title: request.title }] : [],
    media,
    actualMinutes: staged ? request.actualMinutes : null,
    postedBy: input.by,
    postedAt: input.now,
  });
  await appendEvent(scope, {
    type: 'feed_post.posted',
    actor: input.by,
    subjectId: postId,
    payload: { kind: request.kind, jobId: null, parts: staged ? 1 : 0, media: media.length },
    idempotencyKey: `feed_post.posted:${postId}`,
  });
  return postId;
}

/** Ben takes a post down. Taking down one already down changes nothing. */
export async function takeDownFeedPost(
  scope: BusinessScope,
  input: { postId: string; by: Actor; now: Date },
): Promise<void> {
  const post = await postRow(scope, input.postId, { forUpdate: true });
  if (post.status === 'taken_down') return;
  await scope.tx
    .update(feedPosts)
    .set({ status: 'taken_down', takenDownReason: 'desk', takenDownBy: input.by, takenDownAt: input.now })
    .where(and(eq(feedPosts.businessId, scope.businessId), eq(feedPosts.id, post.id)));
  await appendEvent(scope, {
    type: 'feed_post.taken_down',
    actor: input.by,
    subjectId: post.id,
    payload: { reason: 'desk' },
    idempotencyKey: `feed_post.taken_down:${post.id}`,
  });
}

// ---------------------------------------------------------------- playing

type PostRow = typeof feedPosts.$inferSelect;

async function postRow(
  scope: BusinessScope,
  postId: string,
  options: { forUpdate?: boolean } = {},
): Promise<PostRow> {
  if (!isUuid(postId)) throw new FeedError('not_found');
  const query = scope.tx
    .select()
    .from(feedPosts)
    .where(and(eq(feedPosts.businessId, scope.businessId), eq(feedPosts.id, postId)));
  const [row] = options.forUpdate ? await query.for('update') : await query;
  if (!row) throw new FeedError('not_found');
  return row;
}

/** A live post a handyman may play. */
async function livePost(scope: BusinessScope, postId: string): Promise<PostRow> {
  const post = await postRow(scope, postId);
  if (post.status !== 'live') throw new FeedError('not_found');
  return post;
}

async function yourParts(
  scope: BusinessScope,
  postId: string,
  partyId: string,
): Promise<Map<number, number>> {
  const rows = await scope.tx
    .select({ part: feedGuesses.part, minutes: feedGuesses.minutes })
    .from(feedGuesses)
    .where(
      and(
        eq(feedGuesses.businessId, scope.businessId),
        eq(feedGuesses.postId, postId),
        eq(feedGuesses.partyId, partyId),
      ),
    );
  return new Map(rows.map((row) => [row.part, row.minutes]));
}

/** Whether the post is revealed to him: his own job, a tip, or a time on every part. */
async function revealedTo(scope: BusinessScope, post: PostRow, reader: FeedReader): Promise<boolean> {
  if (!reader.plays || post.parts.length === 0 || post.doneByPartyId === reader.partyId) return true;
  const { parts } = await shownPost(scope, post);
  return timedAll(await yourParts(scope, post.id, reader.partyId), parts);
}

/** Set his time for one part. The same time again is accepted; another is refused, locked. */
export async function setFeedGuess(
  scope: BusinessScope,
  input: { postId: string; partyId: string; part: number; minutes: number },
): Promise<void> {
  const post = await livePost(scope, input.postId);
  if (post.doneByPartyId === input.partyId) throw new FeedError('own_job');
  if (!Number.isInteger(input.part) || input.part < 0 || input.part >= post.parts.length)
    throw new FeedError('invalid');
  const held = (await yourParts(scope, post.id, input.partyId)).get(input.part);
  if (held !== undefined) {
    if (held === input.minutes) return;
    throw new FeedError('locked');
  }
  const guessId = randomUUID();
  const inserted = await scope.tx
    .insert(feedGuesses)
    .values({
      id: guessId,
      businessId: scope.businessId,
      postId: post.id,
      part: input.part,
      partyId: input.partyId,
      minutes: input.minutes,
    })
    .onConflictDoNothing()
    .returning({ id: feedGuesses.id });
  if (!inserted.length) throw new FeedError('locked');
  await appendEvent(scope, {
    type: 'feed_guess.set',
    actor: partyActor(input.partyId),
    subjectId: guessId,
    payload: { postId: post.id, part: input.part, minutes: input.minutes },
    idempotencyKey: `feed_guess.set:${post.id}:${input.part}:${input.partyId}`,
  });
}

/** Set, change or take back (null) his one reaction, once the post is revealed to him. */
export async function setFeedReaction(
  scope: BusinessScope,
  input: { postId: string; reader: FeedReader; kind: FeedReaction | null; now: Date },
): Promise<void> {
  const post = await livePost(scope, input.postId);
  if (!(await revealedTo(scope, post, input.reader))) throw new FeedError('guess_first');
  const partyId = input.reader.partyId;
  const [held] = await scope.tx
    .select({ id: feedReactions.id, kind: feedReactions.kind })
    .from(feedReactions)
    .where(
      and(
        eq(feedReactions.businessId, scope.businessId),
        eq(feedReactions.postId, post.id),
        eq(feedReactions.partyId, partyId),
      ),
    )
    .for('update');
  if ((held?.kind ?? null) === input.kind) return;
  const reactionId = held?.id ?? randomUUID();
  if (held)
    await scope.tx
      .update(feedReactions)
      .set({ kind: input.kind, changedAt: input.now })
      .where(and(eq(feedReactions.businessId, scope.businessId), eq(feedReactions.id, held.id)));
  else
    await scope.tx.insert(feedReactions).values({
      id: reactionId,
      businessId: scope.businessId,
      postId: post.id,
      partyId,
      kind: input.kind,
      changedAt: input.now,
    });
  await appendEvent(scope, {
    type: 'feed_reaction.set',
    actor: partyActor(partyId),
    subjectId: reactionId,
    payload: { postId: post.id, kind: input.kind },
    idempotencyKey: `feed_reaction.set:${reactionId}:${input.now.toISOString()}:${input.kind ?? 'none'}`,
  });
}

/**
 * "Not for me": he passes on a job's post, says why (optional, one tap after), or takes it back. A
 * passed job is off his Feed and out of its count. One row per handyman per post; nothing is deleted.
 */
export async function setFeedPass(
  scope: BusinessScope,
  input: { postId: string; reader: FeedReader; passed: boolean; reason: FeedPassReason | null; now: Date },
): Promise<void> {
  const post = await livePost(scope, input.postId);
  if (post.kind !== 'job' || !input.reader.plays) throw new FeedError('invalid');
  // A reason is only ever for a pass: Undo clears it.
  const reason = input.passed ? input.reason : null;
  const partyId = input.reader.partyId;
  const [held] = await scope.tx
    .select({ id: feedPasses.id, passed: feedPasses.passed, reason: feedPasses.reason })
    .from(feedPasses)
    .where(
      and(
        eq(feedPasses.businessId, scope.businessId),
        eq(feedPasses.postId, post.id),
        eq(feedPasses.partyId, partyId),
      ),
    )
    .for('update');
  if (!held && !input.passed) return;
  // A reason given once stays when the pass is sent again without one.
  const next = held && input.passed && reason == null && held.passed ? held.reason : reason;
  if (held && held.passed === input.passed && (held.reason ?? null) === next) return;
  const passId = held?.id ?? randomUUID();
  if (held)
    await scope.tx
      .update(feedPasses)
      .set({ passed: input.passed, reason: next, changedAt: input.now })
      .where(and(eq(feedPasses.businessId, scope.businessId), eq(feedPasses.id, held.id)));
  else
    await scope.tx.insert(feedPasses).values({
      id: passId,
      businessId: scope.businessId,
      postId: post.id,
      partyId,
      passed: true,
      reason: next,
      changedAt: input.now,
    });
  await appendEvent(scope, {
    type: 'feed_pass.set',
    actor: partyActor(partyId),
    subjectId: passId,
    payload: { postId: post.id, passed: input.passed, reason: next },
    idempotencyKey: `feed_pass.set:${passId}:${input.now.toISOString()}:${input.passed}:${next ?? 'none'}`,
  });
}

/** The posts he has passed on, and why: read for his Feed and its count. */
async function passesOf(scope: BusinessScope, partyId: string): Promise<Map<string, FeedPassReason | null>> {
  const rows = await scope.tx
    .select({ postId: feedPasses.postId, reason: feedPasses.reason })
    .from(feedPasses)
    .where(
      and(
        eq(feedPasses.businessId, scope.businessId),
        eq(feedPasses.partyId, partyId),
        eq(feedPasses.passed, true),
      ),
    );
  return new Map(rows.map((row) => [row.postId, row.reason ?? null]));
}

/** Add a comment, once the post is revealed to him. */
export async function addFeedComment(
  scope: BusinessScope,
  input: { postId: string; reader: FeedReader; body: string; now: Date },
): Promise<void> {
  const post = await livePost(scope, input.postId);
  if (!(await revealedTo(scope, post, input.reader))) throw new FeedError('guess_first');
  const body = input.body.trim();
  if (!body || body.length > 500) throw new FeedError('invalid');
  const commentId = randomUUID();
  await scope.tx.insert(feedComments).values({
    id: commentId,
    businessId: scope.businessId,
    postId: post.id,
    partyId: input.reader.partyId,
    body,
    createdAt: input.now,
  });
  await appendEvent(scope, {
    type: 'feed_comment.posted',
    actor: partyActor(input.reader.partyId),
    subjectId: commentId,
    payload: { postId: post.id },
    idempotencyKey: `feed_comment.posted:${commentId}`,
  });
}

// ---------------------------------------------------------------- reading

interface People {
  person(partyId: string): { firstName: string; photoUrl: string | null; you: boolean };
}

async function peopleOf(
  scope: BusinessScope,
  partyIds: readonly string[],
  reader: FeedReader,
  files: FeedFiles,
): Promise<People> {
  const ids = [...new Set(partyIds)];
  const names = ids.length
    ? await scope.tx
        .select({ id: parties.id, name: parties.displayName })
        .from(parties)
        .where(and(eq(parties.businessId, scope.businessId), inArray(parties.id, ids)))
    : [];
  const byId = new Map(names.map((row) => [row.id, row.name]));
  const photos = await profilePhotoUrls(scope, ids, files.store);
  const link = files.link ?? ((signed: string) => signed);
  return {
    person: (partyId) => {
      const photo = photos.get(partyId);
      return {
        firstName: greetingFirstName(byId.get(partyId)) ?? 'Handyman',
        photoUrl: photo ? link(photo) : null,
        you: partyId === reader.partyId,
      };
    },
  };
}

async function mediaOf(
  scope: BusinessScope,
  post: PostRow,
  files: FeedFiles,
  told: JobPostWords | null,
  /** The parts `told` speaks of, in its order. */
  parts: readonly ShownPart[],
): Promise<FeedPostView['media']> {
  if (!post.media.length) return [];
  const rows = await scope.tx
    .select({
      id: documents.id,
      storageKey: documents.storageKey,
      durability: documents.durability,
      erasedAt: documents.erasedAt,
    })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        inArray(
          documents.id,
          post.media.map((m) => m.documentId),
        ),
      ),
    );
  const byId = new Map(rows.map((row) => [row.id, row]));
  const link = files.link ?? ((signed: string) => signed);
  const out: FeedPostView['media'] = [];
  for (const item of post.media) {
    const row = byId.get(item.documentId);
    if (!row || row.erasedAt) continue;
    const signed = await signDocumentRead(files.store, row);
    const said = told?.media.get(item.documentId);
    out.push({
      documentId: item.documentId,
      media: item.media,
      url: signed ? link(signed) : null,
      // A job's pictures say what they show and which part they are of, when the desk knows.
      ...(told
        ? { caption: said?.caption ?? null, part: said?.part == null ? null : parts[said.part]!.part }
        : {}),
    });
  }
  // A video says more than a photo, so videos come first; within each the order they were sent in.
  return [...out.filter((item) => item.media === 'video'), ...out.filter((item) => item.media !== 'video')];
}

/**
 * Whether this reader is sent the post's pictures. Handy's own are everyone's. A customer's go to the
 * desk, and to a handyman who holds the job or may claim it: a past job is nobody's to claim.
 */
async function seesPictures(scope: BusinessScope, post: PostRow, reader: FeedReader): Promise<boolean> {
  if (!reader.plays || post.kind === 'tip' || post.kind === 'staged') return true;
  return !!post.jobId && (await holdsOrMayTake(scope, post.jobId, reader.partyId, new Date()));
}

/** One post as this reader sees it. */
export async function feedPostView(
  scope: BusinessScope,
  postId: string,
  reader: FeedReader,
  files: FeedFiles,
): Promise<FeedPostView> {
  return viewOf(scope, await postRow(scope, postId), reader, files);
}

/**
 * The service options the customer added to the job's newest quote version, read as it stands now:
 * they raise the pay a handyman sees, so he is told what they are. Not parts: none is timed.
 */
async function extrasOf(
  scope: BusinessScope,
  jobId: string,
): Promise<{ option: ServiceOption; label: string }[]> {
  const [version] = await scope.tx
    .select({ id: quoteVersions.id })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.jobId, jobId)))
    .orderBy(desc(quoteVersions.versionNo))
    .limit(1);
  if (!version) return [];
  const lines = await scope.tx
    .select({
      label: quoteLines.description,
      lineKey: quoteLines.lineKey,
      priceBasis: quoteLines.priceBasis,
      status: quoteLines.status,
    })
    .from(quoteLines)
    .where(and(eq(quoteLines.businessId, scope.businessId), eq(quoteLines.quoteVersionId, version.id)))
    .orderBy(asc(quoteLines.position), asc(quoteLines.id));
  const [told] = await scope.tx
    .select({ arrival: checkouts.arrival })
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.jobId, jobId),
        inArray(checkouts.status, ['open', 'paid']),
      ),
    )
    .orderBy(desc(checkouts.createdAt))
    .limit(1);
  // The customer paid to have him arrive in two hours of their choosing: the hours go with the extra.
  const hours = told?.arrival?.kind === 'window' ? arrivalWindowWords(told.arrival.start) : null;
  return lines.flatMap((line) => {
    const option = line.status === 'declined' ? null : serviceOptionOfLine(line);
    if (!option) return [];
    return [{ option, label: option === 'arrival_window' && hours ? `${line.label}: ${hours}` : line.label }];
  });
}

async function viewOf(
  scope: BusinessScope,
  post: PostRow,
  reader: FeedReader,
  files: FeedFiles,
): Promise<FeedPostView> {
  const guesses = await scope.tx
    .select({ part: feedGuesses.part, partyId: feedGuesses.partyId, minutes: feedGuesses.minutes })
    .from(feedGuesses)
    .where(and(eq(feedGuesses.businessId, scope.businessId), eq(feedGuesses.postId, post.id)))
    .orderBy(asc(feedGuesses.createdAt), asc(feedGuesses.id));
  const reactions = await scope.tx
    .select({ partyId: feedReactions.partyId, kind: feedReactions.kind })
    .from(feedReactions)
    .where(and(eq(feedReactions.businessId, scope.businessId), eq(feedReactions.postId, post.id)));
  const comments = await scope.tx
    .select({
      id: feedComments.id,
      partyId: feedComments.partyId,
      body: feedComments.body,
      createdAt: feedComments.createdAt,
    })
    .from(feedComments)
    .where(and(eq(feedComments.businessId, scope.businessId), eq(feedComments.postId, post.id)))
    .orderBy(desc(feedComments.createdAt), desc(feedComments.id))
    .limit(1);
  const [counted] = await scope.tx
    .select({ n: count() })
    .from(feedComments)
    .where(and(eq(feedComments.businessId, scope.businessId), eq(feedComments.postId, post.id)));
  const commentCount = counted?.n ?? 0;

  const yours = reader.plays && post.doneByPartyId === reader.partyId;
  const mine = new Map(
    guesses.filter((g) => g.partyId === reader.partyId).map((g) => [g.part, g.minutes] as const),
  );
  const shown = await shownPost(scope, post);
  const guessed = !reader.plays || yours || timedAll(mine, shown.parts);
  const revealed = guessed;
  // Who has a time on every part, and their total.
  const byParty = new Map<string, Map<number, number>>();
  for (const g of guesses) {
    const held = byParty.get(g.partyId) ?? new Map<number, number>();
    held.set(g.part, g.minutes);
    byParty.set(g.partyId, held);
  }
  const complete = [...byParty.entries()].filter(
    ([, times]) => shown.parts.length > 0 && timedAll(times, shown.parts),
  );
  const people = await peopleOf(
    scope,
    [...byParty.keys(), ...(revealed ? comments.map((c) => c.partyId) : [])],
    reader,
    files,
  );
  const counts = { laugh: 0, cowboy: 0, bullseye: 0 };
  for (const r of reactions) if (r.kind) counts[r.kind] += 1;
  const latest = comments[0];
  const yourTotal = totalOf(mine, shown.parts);
  // What the job knows about each part, read from the job as it stands now (./feed-job).
  const told = post.status === 'live' ? await jobPostWords(scope, { ...post, parts: shown.parts }) : null;

  return {
    id: post.id,
    kind: post.kind,
    status: post.status,
    title: shown.title,
    body: post.body,
    district: post.district,
    ...(told ? { summary: told.summary } : {}),
    postedAt: post.postedAt.toISOString(),
    media: (await seesPictures(scope, post, reader))
      ? await mediaOf(scope, post, files, told, shown.parts)
      : [],
    parts: shown.parts.map((part, index) => ({
      part: part.part,
      title: part.title,
      ...(part.insteadOf === undefined ? {} : { insteadOf: part.insteadOf }),
      ...told?.parts[index],
      estimateMinutes: revealed ? (part.estimateMinutes ?? null) : null,
      yourMinutes: mine.get(part.part) ?? null,
      guesses: revealed
        ? guesses
            .filter((g) => g.part === part.part)
            .map((g) => ({ ...people.person(g.partyId), minutes: g.minutes }))
        : [],
    })),
    ...(post.kind === 'job' && post.jobId ? { extras: await extrasOf(scope, post.jobId) } : {}),
    timedBy: complete.length,
    yours,
    guessed,
    revealed,
    actualMinutes: revealed ? post.actualMinutes : null,
    yourTotalMinutes: yourTotal,
    totals: revealed
      ? complete.map(([partyId, parts]) => ({
          ...people.person(partyId),
          minutes: totalOf(parts, shown.parts)!,
        }))
      : [],
    reactions: revealed
      ? {
          counts,
          yours: reactions.find((r) => r.partyId === reader.partyId)?.kind ?? null,
        }
      : null,
    commentCount,
    latestComment:
      revealed && latest
        ? {
            id: latest.id,
            by: people.person(latest.partyId),
            saidMinutes: totalOf(byParty.get(latest.partyId), shown.parts),
            body: latest.body,
            at: latest.createdAt.toISOString(),
          }
        : null,
    picks:
      post.kind === 'job' && reader.plays && post.status === 'live'
        ? await feedPicksOf(scope, post, reader, new Date())
        : null,
    passed: post.kind === 'job' && reader.plays ? await passOf(scope, post.id, reader.partyId) : null,
  };
}

/** His "Not for me" on this post, if he has said it. */
async function passOf(
  scope: BusinessScope,
  postId: string,
  partyId: string,
): Promise<{ reason: FeedPassReason | null } | null> {
  const [row] = await scope.tx
    .select({ reason: feedPasses.reason })
    .from(feedPasses)
    .where(
      and(
        eq(feedPasses.businessId, scope.businessId),
        eq(feedPasses.postId, postId),
        eq(feedPasses.partyId, partyId),
        eq(feedPasses.passed, true),
      ),
    );
  return row ? { reason: row.reason ?? null } : null;
}

const timedAll = (times: Map<number, number>, parts: readonly ShownPart[]): boolean =>
  parts.every(({ part }) => times.has(part));

/**
 * A handyman's total, once he has a time on every part. An either-or option is left out of it: one of
 * the pair is done.
 */
const totalOf = (times: Map<number, number> | undefined, parts: readonly ShownPart[]): number | null =>
  times && parts.length > 0 && timedAll(times, parts)
    ? parts.reduce((sum, { part, insteadOf }) => (insteadOf === undefined ? sum + times.get(part)! : sum), 0)
    : null;

const cursorOf = (post: Pick<PostRow, 'postedAt' | 'id'>) => `${post.postedAt.toISOString()}_${post.id}`;

function parseCursor(cursor: string | undefined): { at: Date; id: string } | null {
  if (!cursor) return null;
  const [iso, id] = cursor.split('_');
  const at = iso ? new Date(iso) : null;
  if (!at || Number.isNaN(at.getTime()) || !isUuid(id)) throw new FeedError('invalid');
  return { at, id };
}

/**
 * The Feed, newest first, a page at a time. Taken-down posts are in no one's Feed. A job a payment has
 * just booked to the handyman reading, or one of theirs with an earlier time to offer, leads their
 * first page however old its post is: both are gone soon.
 */
export async function readFeed(
  scope: BusinessScope,
  reader: FeedReader,
  page: { before?: string; limit?: number },
  files: FeedFiles,
): Promise<FeedView> {
  const limit = Math.min(Math.max(page.limit ?? PAGE, 1), PAGE_MAX);
  const before = parseCursor(page.before);
  const now = new Date();
  // A job booked to them with an earlier time to offer leads too: the gap is gone within two days.
  const booked = reader.plays
    ? [
        ...new Set([
          ...(await jobsToHandBack(scope, reader.partyId, now)),
          ...(await jobsWithGap(scope, reader.partyId, now)),
        ]),
      ]
    : [];
  const leading =
    booked.length > 0 && !before
      ? await scope.tx
          .select()
          .from(feedPosts)
          .where(
            and(
              eq(feedPosts.businessId, scope.businessId),
              eq(feedPosts.status, 'live'),
              inArray(feedPosts.jobId, booked),
            ),
          )
          .orderBy(desc(feedPosts.postedAt), desc(feedPosts.id))
      : [];
  const rows = await scope.tx
    .select()
    .from(feedPosts)
    .where(
      and(
        eq(feedPosts.businessId, scope.businessId),
        eq(feedPosts.status, 'live'),
        // Not twice: a post of no job has no job id, which `NOT IN` alone would drop.
        booked.length > 0 ? or(isNull(feedPosts.jobId), notInArray(feedPosts.jobId, booked)) : undefined,
        before
          ? or(
              lt(feedPosts.postedAt, before.at),
              and(eq(feedPosts.postedAt, before.at), lt(feedPosts.id, before.id)),
            )
          : undefined,
      ),
    )
    .orderBy(desc(feedPosts.postedAt), desc(feedPosts.id))
    .limit(limit + 1);
  const shown = rows.slice(0, limit);
  const posts = [];
  for (const post of [...leading, ...shown]) posts.push(await viewOf(scope, post, reader, files));
  const next = rows.length > limit ? cursorOf(shown.at(-1)!) : null;
  return before || !reader.plays ? { posts, next } : { posts, next, toAct: await jobsToAct(scope, reader) };
}

/**
 * How many live job posts are his to act on now: the count the Feed keeps pinned at its top. The same
 * rule the card uses to show itself (`jobToAct` in the web app): a job a payment has just booked to
 * him, while he may still hand it back, a paid job he may claim or pick a day for and has not said
 * "Not for me" to, or a flexible job of his with an earlier time to offer. Only jobs still open are read.
 */
async function jobsToAct(scope: BusinessScope, reader: FeedReader): Promise<number> {
  const open = await scope.tx
    .select({ id: feedPosts.id, jobId: feedPosts.jobId, parts: feedPosts.parts })
    .from(feedPosts)
    .innerJoin(jobs, and(eq(jobs.businessId, feedPosts.businessId), eq(jobs.id, feedPosts.jobId)))
    .where(
      and(
        eq(feedPosts.businessId, scope.businessId),
        eq(feedPosts.status, 'live'),
        eq(feedPosts.kind, 'job'),
        isNull(jobs.closedAt),
      ),
    );
  const now = new Date();
  const passed = await passesOf(scope, reader.partyId);
  let total = 0;
  for (const post of open) {
    if (!post.parts.length) continue;
    const picks = await feedPicksOf(scope, post, reader, now);
    if (!picks) continue;
    const upForGrabs =
      (picks.action === 'claim' && !!picks.day) || (picks.action === 'pick' && !!picks.flexible?.days.length);
    if (picks.action === 'hand_back' || (upForGrabs && !passed.has(post.id)) || picks.gap) total += 1;
  }
  return total;
}
