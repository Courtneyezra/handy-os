/**
 * What a home's tenants report that is not a repair yet. An issue a tenant put right with a safe fix
 * is kept as `sorted`, so the landlord can see Handy saved a call-out. A request that can wait is a
 * wish: the landlord has it done in the next home visit's hour (`next_visit`) or has it priced as a
 * repair (`priced`). A sorted issue whose fix did not hold is opened as a repair the same way.
 */
import { randomUUID } from 'node:crypto';
import {
  HOME_ISSUE_TITLE_MAX,
  partyActor,
  type Actor,
  type HomeIssueKind,
  type HomeIssueStatus,
} from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { landlordById, liveTenanciesOf } from '@handy-os/identity';
import { wishesFitHour } from '@handy-os/domain';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';

const { homeIssues, homeVisits, jobs, objectives } = schema;

export type HomeIssueRow = typeof homeIssues.$inferSelect;

/** The issue is not the landlord's to act on, or is no longer in the state the action needs. */
export class HomeIssueRefused extends Error {
  constructor(readonly refusal: 'not_found' | 'wrong_state' | 'no_visit' | 'hour_full') {
    super(`the home issue was not changed: ${refusal}`);
    this.name = 'HomeIssueRefused';
  }
}

const trimmed = (title: string) => title.replace(/\s+/g, ' ').trim().slice(0, HOME_ISSUE_TITLE_MAX);

/**
 * Keep what a tenant reported at the home they rent. Null when they rent no such home. The same
 * report is kept once: a sorted issue by its job, a wish by its words while it waits.
 */
export async function recordHomeIssue(
  scope: BusinessScope,
  input: {
    tenantPartyId: string;
    propertyId: string;
    kind: HomeIssueKind;
    title: string;
    jobId: string | null;
    by: Actor;
    now?: Date;
  },
): Promise<{ issueId: string; created: boolean } | null> {
  const title = trimmed(input.title);
  if (!title) return null;
  const tenancy = (await liveTenanciesOf(scope, input.tenantPartyId)).find(
    (held) => held.propertyId === input.propertyId,
  );
  if (!tenancy) return null;
  const [row] = await scope.tx
    .insert(homeIssues)
    .values({
      businessId: scope.businessId,
      landlordId: tenancy.landlordId,
      propertyId: input.propertyId,
      tenantPartyId: input.tenantPartyId,
      kind: input.kind,
      status: input.kind === 'sorted' ? 'sorted' : 'wished',
      title,
      jobId: input.jobId,
      createdBy: input.by,
      ...(input.kind === 'sorted' ? { settledAt: input.now ?? new Date() } : {}),
    })
    .onConflictDoNothing()
    .returning({ id: homeIssues.id });
  if (!row) {
    const [held] = await scope.tx
      .select({ id: homeIssues.id })
      .from(homeIssues)
      .where(
        and(
          eq(homeIssues.businessId, scope.businessId),
          eq(homeIssues.propertyId, input.propertyId),
          input.kind === 'sorted' && input.jobId
            ? eq(homeIssues.jobId, input.jobId)
            : eq(homeIssues.title, title),
          eq(homeIssues.kind, input.kind),
        ),
      )
      .limit(1);
    return held ? { issueId: held.id, created: false } : null;
  }
  await appendEvent(scope, {
    type: 'home_issue.recorded',
    actor: input.by,
    subjectId: row.id,
    payload: { propertyId: input.propertyId, kind: input.kind, jobId: input.jobId },
    idempotencyKey: `home_issue.recorded:${row.id}`,
    ...(input.jobId ? { jobId: input.jobId } : {}),
    partyId: input.tenantPartyId,
  });
  return { issueId: row.id, created: true };
}

/** A landlord's sorted issues, newest first, and their wishes that are not yet done with. */
export async function homeIssuesOf(scope: BusinessScope, landlordId: string): Promise<HomeIssueRow[]> {
  return scope.tx
    .select()
    .from(homeIssues)
    .where(
      and(
        eq(homeIssues.businessId, scope.businessId),
        eq(homeIssues.landlordId, landlordId),
        isNull(homeIssues.redactedAt),
        inArray(homeIssues.status, ['sorted', 'reopened', 'wished', 'next_visit', 'priced']),
      ),
    )
    .orderBy(desc(homeIssues.createdAt), asc(homeIssues.id));
}

async function lockIssue(
  scope: BusinessScope,
  landlordId: string,
  issueId: string,
  statuses: readonly HomeIssueStatus[],
): Promise<HomeIssueRow> {
  const [issue] = await scope.tx
    .select()
    .from(homeIssues)
    .where(
      and(
        eq(homeIssues.businessId, scope.businessId),
        eq(homeIssues.id, issueId),
        eq(homeIssues.landlordId, landlordId),
      ),
    )
    .for('update');
  if (!issue) throw new HomeIssueRefused('not_found');
  if (!statuses.includes(issue.status)) throw new HomeIssueRefused('wrong_state');
  return issue;
}

const issueIs = (scope: BusinessScope, issueId: string) =>
  and(eq(homeIssues.businessId, scope.businessId), eq(homeIssues.id, issueId));

/** The tenant who asked for a wish hears when it is put on a visit and when it is done. */
const tellTenant = (scope: BusinessScope, issue: HomeIssueRow, what: 'planned' | 'done', now?: Date) =>
  issue.tenantPartyId
    ? enqueueJob(
        scope,
        {
          type: 'home_issue.tenant_notice',
          payload: { issueId: issue.id, what },
          dedupeKey: `home_issue.tenant_notice:${what}:${issue.id}`,
        },
        now ?? new Date(),
      )
    : Promise.resolve();

/** Have a wish done in the hour of the home's next visit, which must be planned or booked and not yet done. */
export async function wishToNextVisit(
  scope: BusinessScope,
  input: { landlordId: string; issueId: string; by: Actor },
): Promise<{ visitId: string }> {
  const issue = await lockIssue(scope, input.landlordId, input.issueId, ['wished']);
  const [visit] = await scope.tx
    .select({ id: homeVisits.id })
    .from(homeVisits)
    .where(
      and(
        eq(homeVisits.businessId, scope.businessId),
        eq(homeVisits.landlordId, input.landlordId),
        eq(homeVisits.propertyId, issue.propertyId),
        inArray(homeVisits.status, ['planned', 'booked']),
      ),
    )
    .orderBy(asc(homeVisits.dueOn))
    .limit(1);
  if (!visit) throw new HomeIssueRefused('no_visit');
  const held = await scope.tx
    .select({ id: homeIssues.id })
    .from(homeIssues)
    .where(
      and(
        eq(homeIssues.businessId, scope.businessId),
        eq(homeIssues.visitId, visit.id),
        inArray(homeIssues.status, ['next_visit', 'done']),
      ),
    );
  if (!wishesFitHour(held.length + 1)) throw new HomeIssueRefused('hour_full');
  await scope.tx
    .update(homeIssues)
    .set({ status: 'next_visit', visitId: visit.id })
    .where(issueIs(scope, issue.id));
  await appendEvent(scope, {
    type: 'home_issue.visit_set',
    actor: input.by,
    subjectId: issue.id,
    payload: { visitId: visit.id },
    idempotencyKey: `home_issue.visit_set:${issue.id}:${visit.id}`,
  });
  await tellTenant(scope, issue, 'planned');
  return { visitId: visit.id };
}

/** A wish the landlord no longer wants. */
export async function dismissWish(
  scope: BusinessScope,
  input: { landlordId: string; issueId: string; by: Actor; now?: Date },
): Promise<void> {
  const issue = await lockIssue(scope, input.landlordId, input.issueId, ['wished', 'next_visit']);
  await scope.tx
    .update(homeIssues)
    .set({ status: 'dismissed', visitId: null, settledAt: input.now ?? new Date() })
    .where(issueIs(scope, issue.id));
  await appendEvent(scope, {
    type: 'home_issue.dismissed',
    actor: input.by,
    subjectId: issue.id,
    payload: {},
    idempotencyKey: `home_issue.dismissed:${issue.id}`,
  });
}

/**
 * The repair an issue becomes, opened once: a job the landlord asks for at the home in the tenant's
 * words, queued to be priced by the price card. A wish reads `priced`; a sorted issue whose fix did
 * not hold reads `reopened`. The landlord is the customer, as for a finding on a visit.
 */
export async function openIssueRepair(
  scope: BusinessScope,
  input: { landlordId: string; issueId: string; by: Actor; now?: Date },
): Promise<{ jobId: string }> {
  const issue = await lockIssue(scope, input.landlordId, input.issueId, ['wished', 'sorted']);
  const landlord = await landlordById(scope, input.landlordId);
  if (!landlord) throw new HomeIssueRefused('not_found');
  const objectiveId = randomUUID();
  await scope.tx.insert(objectives).values({
    id: objectiveId,
    businessId: scope.businessId,
    title: issue.title,
    propertyId: issue.propertyId,
    requestedByPartyId: landlord.partyId,
  });
  await appendEvent(scope, {
    type: 'objective.created',
    actor: input.by,
    subjectId: objectiveId,
    payload: {},
    idempotencyKey: `objective.created:${objectiveId}`,
    partyId: landlord.partyId,
  });
  const jobId = randomUUID();
  const said = issue.kind === 'sorted' ? 'A fix did not hold' : 'Asked for from the home list';
  await scope.tx.insert(jobs).values({
    id: jobId,
    businessId: scope.businessId,
    objectiveId,
    customerPartyId: landlord.partyId,
    propertyId: issue.propertyId,
    scope: { summary: `${said}: ${issue.title}` },
  });
  await appendEvent(scope, {
    type: 'job.created',
    actor: input.by,
    subjectId: jobId,
    payload: { objectiveId, stage: 'enquiry' },
    idempotencyKey: `job.created:${jobId}`,
    jobId,
    partyId: landlord.partyId,
  });
  await scope.tx
    .update(homeIssues)
    .set(
      issue.kind === 'sorted'
        ? { status: 'reopened', jobId }
        : { status: 'priced', visitId: null, jobId, settledAt: input.now ?? new Date() },
    )
    .where(issueIs(scope, issue.id));
  await appendEvent(scope, {
    type: 'home_issue.repair_opened',
    actor: input.by,
    subjectId: issue.id,
    payload: { jobId },
    idempotencyKey: `home_issue.repair_opened:${issue.id}`,
    jobId,
  });
  await enqueueJob(
    scope,
    { type: 'home_issue.price', payload: { issueId: issue.id }, dedupeKey: `home_issue.price:${issue.id}` },
    input.now ?? new Date(),
  );
  return { jobId };
}

/** What the worker prices: the repair an issue became, its words, and nothing for an issue that has none. */
export async function issueRepairToPrice(
  scope: BusinessScope,
  issueId: string,
): Promise<{ jobId: string; title: string; kind: HomeIssueKind } | null> {
  const [issue] = await scope.tx
    .select()
    .from(homeIssues)
    .where(and(issueIs(scope, issueId), isNull(homeIssues.redactedAt)));
  if (!issue?.jobId || !['priced', 'reopened'].includes(issue.status)) return null;
  return { jobId: issue.jobId, title: issue.title, kind: issue.kind };
}

/** The wishes waiting on a visit, for the handyman who walks it. */
export async function visitWishes(
  scope: BusinessScope,
  visitId: string,
): Promise<{ issueId: string; title: string; done: boolean }[]> {
  const rows = await scope.tx
    .select()
    .from(homeIssues)
    .where(
      and(
        eq(homeIssues.businessId, scope.businessId),
        eq(homeIssues.visitId, visitId),
        isNull(homeIssues.redactedAt),
        inArray(homeIssues.status, ['next_visit', 'done']),
      ),
    )
    .orderBy(asc(homeIssues.createdAt), asc(homeIssues.id));
  return rows.map((row) => ({ issueId: row.id, title: row.title, done: row.status === 'done' }));
}

/** The handyman did the wish inside the visit's hour. */
export async function markWishDone(
  scope: BusinessScope,
  input: { visitId: string; issueId: string; partyId: string; now?: Date },
): Promise<void> {
  const [issue] = await scope.tx
    .select()
    .from(homeIssues)
    .where(and(issueIs(scope, input.issueId), eq(homeIssues.visitId, input.visitId)))
    .for('update');
  if (!issue || issue.status === 'done') {
    if (issue) return;
    throw new HomeIssueRefused('not_found');
  }
  if (issue.status !== 'next_visit') throw new HomeIssueRefused('wrong_state');
  await scope.tx
    .update(homeIssues)
    .set({ status: 'done', settledAt: input.now ?? new Date() })
    .where(issueIs(scope, issue.id));
  await appendEvent(scope, {
    type: 'home_issue.done',
    actor: partyActor(input.partyId),
    subjectId: issue.id,
    payload: { visitId: input.visitId },
    idempotencyKey: `home_issue.done:${issue.id}`,
  });
  await tellTenant(scope, issue, 'done', input.now);
}

/**
 * A visit ended with some wishes not done: they go back on the home's list, to wait for another
 * visit or to be priced. Returns how many.
 */
export async function returnUndoneWishes(
  scope: BusinessScope,
  input: { visitId: string; by: Actor },
): Promise<number> {
  const undone = await scope.tx
    .select({ id: homeIssues.id })
    .from(homeIssues)
    .where(
      and(
        eq(homeIssues.businessId, scope.businessId),
        eq(homeIssues.visitId, input.visitId),
        eq(homeIssues.status, 'next_visit'),
      ),
    )
    .for('update');
  for (const row of undone) {
    await scope.tx.update(homeIssues).set({ status: 'wished', visitId: null }).where(issueIs(scope, row.id));
    await appendEvent(scope, {
      type: 'home_issue.visit_set',
      actor: input.by,
      subjectId: row.id,
      payload: { visitId: null },
      idempotencyKey: `home_issue.visit_set:${row.id}:returned:${input.visitId}`,
    });
  }
  return undone.length;
}

/**
 * A tenant tells the desk the fix they said had worked did not hold: the home's newest sorted issue
 * reopens as a repair for its landlord, so Home stops counting it. Null when the tenant has no sorted
 * issue left at the home to reopen.
 */
export async function reopenSortedIssue(
  scope: BusinessScope,
  input: { tenantPartyId: string; propertyId: string; by: Actor; now?: Date },
): Promise<{ issueId: string; jobId: string } | null> {
  const [issue] = await scope.tx
    .select({ id: homeIssues.id, landlordId: homeIssues.landlordId })
    .from(homeIssues)
    .where(
      and(
        eq(homeIssues.businessId, scope.businessId),
        eq(homeIssues.propertyId, input.propertyId),
        eq(homeIssues.tenantPartyId, input.tenantPartyId),
        eq(homeIssues.kind, 'sorted'),
        eq(homeIssues.status, 'sorted'),
        isNull(homeIssues.redactedAt),
      ),
    )
    .orderBy(desc(homeIssues.createdAt), asc(homeIssues.id))
    .limit(1);
  if (!issue) return null;
  const { jobId } = await openIssueRepair(scope, {
    landlordId: issue.landlordId,
    issueId: issue.id,
    by: input.by,
    ...(input.now ? { now: input.now } : {}),
  });
  return { issueId: issue.id, jobId };
}
