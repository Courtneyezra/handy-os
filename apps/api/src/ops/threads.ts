/**
 * The ops console (WP9): one-tap takeover and release of a customer's thread (PRD.md requirement 11,
 * non-negotiable 7). Through the desk's `ThreadHolds` seam, implemented by WP3 over
 * `human_holds_thread` and the human takeover and release events. Proved by apps/api/src/ops/threads.test.ts and the journey
 * `ben-takes-thread-agent-muted-releases`. The thread also shows the customer's all-contact stop, and
 * Ben lifts it from here through the desk's `liftStop` (ruling 131; journey `ben-lifts-a-stop-messages-flow-again`).
 *
 * Ben's mark that a job's case is scoped (PRD.md requirement 12), the gate's second pass, is here
 * too: `markCaseScoped` in @handy-os/desk, proved by the journey `ben-marks-case-scoped`. So is his
 * mark on the case's customer context reading, right or wrong (`markCustomerContext`), the shadow
 * version's precision measure: nothing the customer sees changes.
 */
import { requeueQuoteFollowUps } from '@handy-os/quoting';
import {
  isUuid,
  partyActor,
  type Actor,
  type MarkContextBody,
  type SetPictureBody,
  type StopLiftReason,
  type ThreadView,
} from '@handy-os/contracts';
import { jobContactPartyId, schema, type BusinessScope } from '@handy-os/db';
import { setPayerName } from '@handy-os/identity';
import {
  readJobEvents,
  allContactStops,
  liftStop,
  loadCaseFile,
  caseFileOfJob,
  customerContextView,
  readDecisionLog,
  markCaseScoped,
  markCustomerContext,
  pictureOf,
  setStaffPicture,
  saveCaseFile,
  readOffers,
  queueStaffReturnNow,
  staffReturnMinutes,
  threadHolds,
  type ThreadHoldState,
  type ThreadHolds,
} from '@handy-os/desk';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { OpsRefusal, opsRead, opsWrite, type OpsContext } from './serve';
import { withDeskMedia } from '../views/thread-media';
import { askForCallSummary, threadMessages } from './thread-messages';

const { conversations, jobs, parties, caseFiles } = schema;

/** The thread as the console shows it: who changed it last, by name when that was a person. */
async function viewOf(scope: BusinessScope, state: ThreadHoldState): Promise<ThreadView> {
  const [contact] = await scope.tx
    .select({ partyId: conversations.partyId })
    .from(conversations)
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.id, state.conversationId)));
  if (!contact) throw new OpsRefusal(404, 'not_found');
  const stopped = await allContactStops(scope, contact.partyId);
  return {
    partyId: contact.partyId,
    stop: stopped.length ? { addresses: stopped } : null,
    conversationId: state.conversationId,
    jobId: state.jobId,
    control: state.control,
    held: state.held,
    by: state.by ? await nameOf(scope, state.by) : null,
    since: state.since?.toISOString() ?? null,
    returnsAfterMinutes: await staffReturnMinutes(scope, state.conversationId),
  };
}

async function nameOf(scope: BusinessScope, actor: Actor): Promise<string> {
  const partyId = actor.startsWith('party:') ? actor.slice('party:'.length) : null;
  if (!partyId) return actor;
  const [row] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)));
  return row?.name ?? actor;
}

/** The conversation of the job's customer: the latest when there are several. */
async function conversationOfJob(scope: BusinessScope, jobId: string): Promise<string | null> {
  const [row] = await scope.tx
    .select({ id: conversations.id })
    .from(jobs)
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, jobs.businessId), eq(conversations.partyId, jobContactPartyId)),
    )
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    .orderBy(desc(conversations.createdAt), desc(conversations.id))
    .limit(1);
  return row?.id ?? null;
}

export function mountThreads(ctx: OpsContext, holds: ThreadHolds = threadHolds): void {
  opsRead(ctx, 'deskThread', async ({ scope, params, requestUrl }) => {
    if (!isUuid(params.conversationId)) return null;
    const state = await holds.state(scope, params.conversationId!);
    if (!state) return null;
    const files = await scope.tx
      .select({ id: caseFiles.id })
      .from(caseFiles)
      .where(
        and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.conversationId, state.conversationId)),
      )
      .orderBy(caseFiles.openedAt, caseFiles.id);
    const stored = [];
    for (const file of files) stored.push(await loadCaseFile(scope, file.id));
    const messages = await withDeskMedia(
      scope,
      await threadMessages(scope, state.conversationId, stored),
      ctx.options.photos,
      requestUrl,
    );
    const whyCases = [];
    for (const file of stored) {
      if (!file) continue;
      whyCases.push({
        caseFileId: file.file.id,
        context: customerContextView(file.file),
        decisions: (await readDecisionLog(scope, file.file.id)).map((d) => ({
          id: d.decisionId,
          at: d.decidedAt,
          agent: d.agent,
          action: d.action,
          reason: d.rationale,
        })),
      });
    }
    const jobIds = stored.flatMap((file) => (file?.jobId ? [file.jobId] : []));
    const versions = jobIds.length
      ? await scope.tx
          .select({ version: schema.quoteVersions })
          .from(schema.quoteVersions)
          .innerJoin(
            schema.quotes,
            and(
              eq(schema.quotes.businessId, schema.quoteVersions.businessId),
              eq(schema.quotes.id, schema.quoteVersions.quoteId),
            ),
          )
          .where(
            and(eq(schema.quoteVersions.businessId, scope.businessId), inArray(schema.quotes.jobId, jobIds)),
          )
          .orderBy(schema.quoteVersions.createdAt, schema.quoteVersions.versionNo)
      : [];
    const [tagged] = jobIds.length
      ? await scope.tx
          .select({ offerKey: jobs.offerKey })
          .from(jobs)
          .where(
            and(
              eq(jobs.businessId, scope.businessId),
              inArray(jobs.id, jobIds),
              sql`${jobs.offerKey} is not null`,
            ),
          )
          .limit(1)
      : [];
    const offerKey = tagged?.offerKey ?? null;
    // Named from the setting, which keeps an ended offer; a key the setting no longer holds shows as itself.
    const offerName = offerKey
      ? ((await readOffers(scope)).offers.find((o) => o.key === offerKey)?.name ?? offerKey)
      : null;
    return {
      ...(await viewOf(scope, state)),
      ...(offerKey && offerName ? { offer: { key: offerKey, name: offerName } } : {}),
      messages,
      why: {
        cases: whyCases,
        quotes: versions.map(({ version }) => {
          const pricing = version.pricing as Record<string, unknown>;
          // Only these business records are projected; raw model content is never exposed here.
          const keys = [
            'factors',
            'signals',
            'allowance',
            'adjustments',
            'priceBuckets',
            'batchDiscountReasoning',
            'visitCount',
            'travelDistanceMiles',
          ];
          return {
            versionId: version.id,
            version: version.versionNo,
            status: version.status,
            totalPence: version.totalPence,
            depositPence: version.depositPence,
            factors: keys
              .filter((key) => pricing[key] !== undefined)
              .map((key) => ({ name: key, value: JSON.stringify(pricing[key]) })),
          };
        }),
      },
    };
  });
  opsRead(ctx, 'deskJobEvents', async ({ scope, params }) =>
    isUuid(params.jobId) ? readJobEvents(scope, params.jobId!) : null,
  );
  opsRead(ctx, 'deskJobThread', async ({ scope, params }) => {
    if (!isUuid(params.jobId)) return null;
    const conversationId = await conversationOfJob(scope, params.jobId!);
    const state = conversationId ? await holds.state(scope, conversationId) : null;
    if (!state) return null;
    const stored = await caseFileOfJob(scope, params.jobId!);
    return { ...(await viewOf(scope, state)), scopedAt: stored?.file.benMarkedScoped?.at ?? null };
  });
  for (const [key, change] of [
    ['deskTakeThread', holds.take.bind(holds)],
    ['deskReleaseThread', holds.release.bind(holds)],
  ] as const)
    opsWrite(ctx, key, async ({ scope, params, principal, now }) => {
      if (!isUuid(params.conversationId)) throw new OpsRefusal(404, 'not_found');
      const result = await change(scope, {
        conversationId: params.conversationId!,
        by: partyActor(principal.partyId),
        at: now,
      }).catch((error: unknown) => {
        if (error instanceof TypeError) throw new OpsRefusal(400, 'bad_request');
        throw error;
      });
      if (!result) throw new OpsRefusal(404, 'not_found');
      // The customer left waiting is answered at once, as when their wait runs out.
      if (key === 'deskReleaseThread' && result.changed) {
        const back = await queueStaffReturnNow(scope, { conversationId: params.conversationId!, at: now });
        // A case nobody waits on has no return to run, so its quote follow-ups restart from here.
        for (const anchor of back.followUps) await requeueQuoteFollowUps(scope, anchor, now, now);
      }
      return { ...(await viewOf(scope, result.state)), changed: result.changed };
    });
  opsWrite(ctx, 'deskSummariseCall', async ({ scope, params, now }) => {
    if (!isUuid(params.conversationId) || !isUuid(params.turnId)) throw new OpsRefusal(404, 'not_found');
    const asked = await askForCallSummary(scope, params.conversationId!, params.turnId!, now);
    if (!asked) throw new OpsRefusal(404, 'not_found');
    return asked;
  });
  opsWrite(ctx, 'deskLiftStop', async ({ scope, params, principal, now, body }) => {
    if (!isUuid(params.partyId)) throw new OpsRefusal(404, 'not_found');
    const { identifierIds, reason } = body as { identifierIds: string[]; reason: StopLiftReason };
    return liftStop(scope, { principal, partyId: params.partyId!, identifierIds, reason, at: now }).catch(
      (error: unknown) => {
        if (error instanceof TypeError) throw new OpsRefusal(400, 'bad_request');
        throw error;
      },
    );
  });
  opsWrite(ctx, 'deskMarkScoped', async ({ scope, params, principal, now }) => {
    if (!isUuid(params.jobId)) throw new OpsRefusal(404, 'not_found');
    const marked = await markCaseScoped(scope, {
      jobId: params.jobId!,
      by: partyActor(principal.partyId),
      at: now,
    });
    if (!marked) throw new OpsRefusal(404, 'not_found');
    if (!marked.ok) throw new OpsRefusal(409, marked.reason);
    return {
      caseFileId: marked.caseFileId,
      jobId: marked.jobId,
      changed: marked.changed,
      at: marked.at.toISOString(),
    };
  });
  opsWrite(ctx, 'deskSetQuoteName', async ({ scope, params, principal, body }) => {
    if (!isUuid(params.jobId)) throw new OpsRefusal(404, 'not_found');
    const { name, organisation } = body as { name: string | null; organisation?: boolean };
    const result = await setPayerName(scope, {
      jobId: params.jobId!,
      name,
      kind: organisation ? 'org' : 'person',
      createdFrom: 'staff',
      by: partyActor(principal.partyId),
    });
    if (!result.ok) throw new OpsRefusal(result.reason === 'not_found' ? 404 : 409, result.reason);
    return { changed: result.changed };
  });
  opsRead(ctx, 'deskJobContext', async ({ scope, params }) => {
    if (!isUuid(params.jobId)) return null;
    const stored = await caseFileOfJob(scope, params.jobId!);
    return stored ? customerContextView(stored.file) : null;
  });
  opsWrite(ctx, 'deskSetPicture', async ({ scope, params, principal, now, body }) => {
    if (!isUuid(params.jobId)) throw new OpsRefusal(404, 'not_found');
    const held = await caseFileOfJob(scope, params.jobId!);
    if (!held) throw new OpsRefusal(404, 'not_found');
    const input = body as SetPictureBody;
    const version = held.file.context?.picture?.version ?? 0;
    const picture = pictureOf(held.file, { now: () => now });
    // GET projects a lazy upgrade without persisting it. Initial callers may also send zero.
    if (input.pictureVersion !== picture.version && !(version === 0 && input.pictureVersion === 0))
      throw new OpsRefusal(409, 'picture_moved_on');
    try {
      setStaffPicture(held.file, input, { now: () => now });
    } catch (error) {
      if (error instanceof TypeError || (error instanceof Error && error.name === 'ZodError'))
        throw new OpsRefusal(400, 'bad_request');
      throw error;
    }
    await saveCaseFile(scope, held, { by: partyActor(principal.partyId), now });
    return customerContextView(held.file);
  });
  opsWrite(ctx, 'deskMarkContext', async ({ scope, params, principal, now, body }) => {
    if (!isUuid(params.jobId)) throw new OpsRefusal(404, 'not_found');
    const mark = body as MarkContextBody;
    const marked = await markCustomerContext(scope, {
      jobId: params.jobId!,
      ...mark,
      by: partyActor(principal.partyId),
      at: now,
    });
    if (!marked) throw new OpsRefusal(404, 'not_found');
    if (!marked.ok) throw new OpsRefusal(409, marked.reason);
    return marked.view;
  });
}
