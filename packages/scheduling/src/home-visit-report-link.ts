/** The link a finished visit's report opens by, with no sign-in. Only the token's hash is kept. */
import { randomUUID } from 'node:crypto';
import type { Actor } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { hashLinkToken, newInvitationToken } from '@handy-os/identity';
import { and, eq, isNotNull } from 'drizzle-orm';
import { HomeVisitRefused, lockHomeVisit } from './home-visits';

const { homeVisits } = schema;

/** The report is the home's record, so its link opens until the visit after next. */
export const VISIT_REPORT_LINK_DAYS = 365;

/** A new link to a finished visit's report. The one before it stops opening. */
export async function issueVisitReportLink(
  scope: BusinessScope,
  input: { visitId: string; by: Actor },
  now: Date = new Date(),
): Promise<{ token: string; expiresAt: Date }> {
  const visit = await lockHomeVisit(scope, input.visitId);
  if (visit.status !== 'done') throw new HomeVisitRefused('not_finished');
  const token = newInvitationToken(scope.businessId);
  const expiresAt = new Date(now.getTime() + VISIT_REPORT_LINK_DAYS * 86_400_000);
  const reportTokenHash = hashLinkToken(token);
  await scope.tx
    .update(homeVisits)
    .set({ reportTokenHash, reportExpiresAt: expiresAt })
    .where(and(eq(homeVisits.businessId, scope.businessId), eq(homeVisits.id, visit.id)));
  await appendEvent(scope, {
    type: 'home_visit.report_link_issued',
    actor: input.by,
    subjectId: visit.id,
    payload: {},
    idempotencyKey: `home_visit.report_link_issued:${reportTokenHash}`,
  });
  return { token, expiresAt };
}

export async function revokeVisitReportLink(
  scope: BusinessScope,
  input: { visitId: string; by: Actor },
): Promise<void> {
  const [row] = await scope.tx
    .update(homeVisits)
    .set({ reportTokenHash: null, reportExpiresAt: null })
    .where(
      and(
        eq(homeVisits.businessId, scope.businessId),
        eq(homeVisits.id, input.visitId),
        isNotNull(homeVisits.reportTokenHash),
      ),
    )
    .returning({ id: homeVisits.id });
  if (!row) return;
  await appendEvent(scope, {
    type: 'home_visit.report_link_revoked',
    actor: input.by,
    subjectId: row.id,
    payload: {},
    idempotencyKey: `home_visit.report_link_revoked:${row.id}:${randomUUID()}`,
  });
}

/** The visit a live report link opens, or null for one replaced, run out or never made. */
export async function visitOfReportLink(scope: BusinessScope, token: string, now: Date = new Date()) {
  const [row] = await scope.tx
    .select()
    .from(homeVisits)
    .where(
      and(eq(homeVisits.businessId, scope.businessId), eq(homeVisits.reportTokenHash, hashLinkToken(token))),
    );
  return row?.reportExpiresAt && row.reportExpiresAt > now ? row : null;
}
