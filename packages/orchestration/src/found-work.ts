/**
 * EXTRA_WORK: work a handyman found on site and described, from his words to a price he can send.
 *
 * He gives words and any photos, never a time, a part or a price. Handy prices it as new lines beside
 * the quote that stands (the worker's `extra.price`), he reads the work, its time and his pay, and
 * sends it to the customer, who is asked as for any extra work (./job-progress). The operator prices
 * it instead when Handy has no price in time, when a check every quote gets holds it or it does not
 * cover its costs, or when the handyman says twice that the reading is wrong. A job has one such find
 * open at a time. Whichever price is sent first stands.
 */
import { randomUUID } from 'node:crypto';
import {
  exceptionKey,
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
import { raiseException, resolveException } from '@handy-os/desk';
import { can, loadPrincipal, PermissionDeniedError } from '@handy-os/identity';
import {
  decideHeldQuote,
  foundWorkReviewReasons,
  loadQuoteForJob,
  loadQuoteVersion,
  offerFoundWorkWithin,
  payOf,
  priceFoundWorkWithin,
  withdrawOfferWithin,
  type AgentDraftLine,
  type QuoteLineView,
  type QuoteVersionView,
} from '@handy-os/quoting';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import {
  askCustomer,
  assignedJob,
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
export type FoundWorkStanding = 'pricing' | 'checking' | 'held' | 'proposed';

export interface FoundWorkResult {
  extraWorkId: string;
  status: FoundWorkStanding;
}

const standingOf = (status: string): FoundWorkStanding =>
  status === 'pricing' || status === 'checking' || status === 'proposed' ? status : 'held';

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

async function requirePhotos(scope: BusinessScope, jobId: string, ids: readonly string[]) {
  if (!ids.length) return;
  const found = await scope.tx
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        eq(documents.jobId, jobId),
        eq(documents.kind, 'extra_work_photo'),
        isNull(documents.erasedAt),
        inArray(documents.id, [...ids]),
      ),
    );
  if (found.length !== new Set(ids).size) throw new JobCommandError('invalid');
}

/** Ask Handy for a price, and put the operator's clock on it. */
async function askForPrice(scope: BusinessScope, extraWorkId: string, round: number, now: Date, key: string) {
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
 * The handyman describes extra work. It is saved and Handy is asked for its price in one
 * transaction. While extra work on the job is still unanswered, that one is returned: a second tap
 * adds nothing.
 */
export async function reportFoundWork(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; byPartyId: string; description: string; photoIds?: readonly string[] },
  now: Date = new Date(),
): Promise<FoundWorkResult> {
  return withBusiness(db, context, async (scope) => {
    const job = await onSite(scope, input.byPartyId, input.jobId);
    const open = await openExtra(scope, input.jobId);
    if (open) return { extraWorkId: open.id, status: standingOf(open.status) };
    const quote = await loadQuoteForJob(scope, input.jobId);
    if (!quote?.current || quote.current.status !== 'approved')
      throw new JobCommandError('quote_not_approved');
    const description = input.description.trim();
    if (!description) throw new JobCommandError('invalid');
    const photoIds = [...new Set(input.photoIds ?? [])];
    await requirePhotos(scope, input.jobId, photoIds);
    const extraWorkId = randomUUID();
    await scope.tx.insert(extraWork).values({
      id: extraWorkId,
      businessId: scope.businessId,
      jobId: input.jobId,
      status: 'pricing',
      description,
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
    await askForPrice(scope, extraWorkId, 0, now, `${extraWorkId}:0`);
    return { extraWorkId, status: 'pricing' };
  });
}

export interface FoundWorkToPrice {
  jobId: string;
  description: string;
  photos: Array<{ documentId: string; storageKey: string }>;
  /** The quote that stands: its work is already priced. */
  standing: QuoteVersionView;
  /** The job's handyman, whose pay the new lines are priced for. */
  leadPartyId: string | null;
}

/** What Handy is to price, or null when this round no longer waits for a price. */
export async function foundWorkToPrice(
  scope: BusinessScope,
  input: { extraWorkId: string; round: number },
): Promise<FoundWorkToPrice | null> {
  const row = await rowOf(scope, input.extraWorkId);
  if (row?.status !== 'pricing' || row.corrections !== input.round || row.description == null) return null;
  const standing = (await loadQuoteForJob(scope, row.jobId))?.current;
  if (standing?.status !== 'approved') return null;
  const photos = row.photoIds.length
    ? await scope.tx
        .select({ documentId: documents.id, storageKey: documents.storageKey })
        .from(documents)
        .where(
          and(
            eq(documents.businessId, scope.businessId),
            inArray(documents.id, row.photoIds),
            isNull(documents.erasedAt),
          ),
        )
    : [];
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
    photos,
    standing,
    leadPartyId: lead?.partyId ?? null,
  };
}

/**
 * Handy's price for a described find. It waits for the handyman to send it, or goes to the operator
 * when it does not cover its costs or a check every quote gets holds it. A price for an earlier
 * round, or for work already answered, is dropped.
 */
export async function recordFoundPrice(
  db: Database,
  context: BusinessContext,
  input: { extraWorkId: string; round: number; lines: AgentDraftLine[]; surveyNeeded?: boolean },
  now: Date = new Date(),
): Promise<FoundWorkStanding | null> {
  return withBusiness(db, context, async (scope) => {
    const row = await lockedFind(scope, input.extraWorkId);
    if (row?.status !== 'pricing' || row.corrections !== input.round) return null;
    const standing = (await loadQuoteForJob(scope, row.jobId))?.current;
    if (standing?.status !== 'approved') return null;
    const lines = input.lines.map((line, index) => ({
      ...line,
      lineKey: `extra-${row.id}-${input.round}-${index}`,
      // An either-or option has no place on work the customer answers whole.
      insteadOf: undefined,
    }));
    const priced = await priceFoundWorkWithin(
      scope,
      { versionId: standing.id, lines, ...(input.surveyNeeded ? { surveyNeeded: true } : {}) },
      now,
    );
    const version = (await loadQuoteVersion(scope, priced.versionId))!;
    const keys = lines.map((line) => line.lineKey);
    const reason: FoundWorkBenReason | null = !priced.coversCosts
      ? 'margin'
      : (await foundWorkReviewReasons(scope, version, keys, row.description)).length
        ? 'checks'
        : null;
    const status = reason ? 'held' : 'checking';
    await setRow(scope, row.id, {
      quoteVersionId: priced.versionId,
      lineKey: keys[0]!,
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
    if (row?.status !== 'pricing' || row.corrections !== input.round || row.benReason) return null;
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
      await askForPrice(scope, row.id, row.corrections, now, `${row.id}:after:${row.quoteVersionId}`);
      return { status: 'pricing' as const, extra: null };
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
 * The handyman says Handy's reading is not right. The first time he gives the words, the photos or
 * both again and Handy prices it afresh; the second time it is the operator's.
 */
export async function correctFoundWork(
  db: Database,
  context: BusinessContext,
  input: {
    jobId: string;
    byPartyId: string;
    extraWorkId: string;
    description?: string;
    photoIds?: readonly string[];
  },
  now: Date = new Date(),
): Promise<{ extraWorkId: string; status: 'pricing' | 'held' }> {
  return withBusiness(db, context, async (scope) => {
    await onSite(scope, input.byPartyId, input.jobId);
    const row = await openExtra(scope, input.jobId);
    if (row?.id !== input.extraWorkId || row.status !== 'checking' || !row.quoteVersionId)
      throw new JobCommandError('out_of_order');
    const description = input.description?.trim() || row.description!;
    const photoIds = input.photoIds ? [...new Set(input.photoIds)] : row.photoIds;
    await requirePhotos(scope, input.jobId, photoIds);
    const actor = partyActor(input.byPartyId);
    if (row.corrections > 0) {
      await setRow(scope, row.id, { status: 'held', benReason: 'corrected', description, photoIds });
      await askOperator(scope, row, 'corrected', actor, now);
      return { extraWorkId: row.id, status: 'held' };
    }
    const round = row.corrections + 1;
    // Taken off the price first, so withdrawing that price leaves the find open.
    await setRow(scope, row.id, {
      ...UNPRICED,
      status: 'pricing',
      corrections: round,
      description,
      photoIds,
    });
    await withdrawOfferWithin(scope, { versionId: row.quoteVersionId, byPartyId: input.byPartyId });
    await appendEvent(scope, {
      type: 'extra.work_corrected',
      actor,
      subjectId: row.id,
      payload: { jobId: input.jobId, round },
      idempotencyKey: `extra.work_corrected:${row.id}:${round}`,
      jobId: input.jobId,
    });
    await askForPrice(scope, row.id, round, now, `${row.id}:${round}`);
    return { extraWorkId: row.id, status: 'pricing' };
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
  input: { extraWorkId: string; byPartyId: string; lines: FoundWorkPriceRequest['lines'] },
  notices?: ExtraWorkNotices | null,
): Promise<{ jobId: string; versionId: string; pricePence: number }> {
  const now = notices?.now?.() ?? new Date();
  const priced = await withBusiness(db, context, async (scope) => {
    await requireOperator(scope, input.byPartyId);
    const row = await lockedFind(scope, input.extraWorkId);
    if (!row || !['pricing', 'checking', 'held'].includes(row.status))
      throw new JobCommandError('out_of_order');
    if (!notices) throw new JobCommandError('notices_not_configured');
    const standing = (await loadQuoteForJob(scope, row.jobId))?.current;
    if (standing?.status !== 'approved') throw new JobCommandError('quote_not_approved');
    const handys = row.quoteVersionId ? await loadQuoteVersion(scope, row.quoteVersionId) : null;
    const lines = operatorLines(row.id, input.lines, handys ? addedLines(handys, standing) : []);
    // Taken off Handy's price first, so replacing that price leaves the find open.
    await setRow(scope, row.id, { ...UNPRICED, status: 'held' });
    const written = await priceFoundWorkWithin(
      scope,
      { versionId: standing.id, lines, byPartyId: input.byPartyId },
      now,
    );
    await setRow(scope, row.id, {
      quoteVersionId: written.versionId,
      lineKey: lines[0]!.lineKey,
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
      pricePence: addedLines(version, standing).reduce((sum, line) => sum + line.linePence, 0),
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
    if (!row || !['pricing', 'checking', 'held'].includes(row.status))
      throw new JobCommandError('out_of_order');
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
    })),
  );

const titleOf = (lines: readonly QuoteLineView[]) => lines.map((line) => line.description).join(', ');

/**
 * The job's unanswered extra work as its handyman reads it: the work as understood, its time, its
 * parts and what it adds to his pay. Never the customer's price.
 */
export async function extraWorkForHandyman(
  scope: BusinessScope,
  jobId: string,
): Promise<JobSheetExtraWork | undefined> {
  const row = await openExtra(scope, jobId);
  if (!row) return undefined;
  const standing = (await loadQuoteForJob(scope, jobId))?.current;
  const version = row.quoteVersionId ? await loadQuoteVersion(scope, row.quoteVersionId) : null;
  const added = version && standing ? addedLines(version, standing) : [];
  const status = standingOf(row.status);
  let priced: JobSheetExtraWork['priced'];
  // A price the operator has to look at is not his to read: they may change it.
  if (version && standing && added.length && (status === 'checking' || status === 'proposed')) {
    const share = (version.pricing as { handymanLabourSharePercent: number }).handymanLabourSharePercent;
    const kept = new Set(standing.lines.map((line) => line.lineKey));
    const without = { ...version, lines: version.lines.filter((line) => kept.has(line.lineKey)) };
    priced = {
      title: titleOf(added),
      minutes: added.reduce((sum, line) => sum + line.minutes, 0),
      parts: partsOf(added).map(({ name, quantity }) => ({ name, quantity })),
      payPence: Math.max(0, payOf(version, share) - payOf(without, share)),
    };
  }
  return {
    extraWorkId: row.id,
    status,
    ...(row.description != null ? { description: row.description } : {}),
    photoCount: row.photoIds.length,
    withBen: row.benReason !== null,
    canCorrect: status === 'checking' && row.corrections === 0,
    ...(priced ? { priced } : {}),
  };
}

export interface FoundWorkForOperator {
  extraWorkId: string;
  jobId: string;
  status: string;
  description: string;
  /** The handyman who described it. */
  foundBy: string;
  photoIds: string[];
  reason: FoundWorkBenReason | null;
  corrections: number;
  /** Handy's reading and price of it, when it made one. */
  estimate: Array<{
    lineKey: string;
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
    : null;
  const added = version && standing ? addedLines(version, standing) : [];
  return {
    extraWorkId: row.id,
    jobId: row.jobId,
    status: row.status,
    description: row.description,
    foundBy: row.foundBy!,
    photoIds: row.photoIds,
    reason: row.benReason,
    corrections: row.corrections,
    estimate: added.map((line) => ({
      lineKey: line.lineKey,
      title: line.description,
      category: line.category,
      minutes: line.minutes,
      pricePence: line.linePence,
      parts: partsOf([line]).map(({ lineKey: _line, ...part }) => part),
    })),
  };
}
