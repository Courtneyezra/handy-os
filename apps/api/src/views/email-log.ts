/**
 * The desk's email page: what the email log kept from the staff addresses. Read only, except that
 * opening a message marks it read (`email_log.read`, once).
 */
import { partyActor, type EmailLogItem, type EmailLogOpened, type EmailLogView } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { signDocumentRead, type ObjectStore } from '@handy-os/orchestration';
import { and, count, desc, eq, inArray, isNull } from 'drizzle-orm';
import { absoluteObjectUrl } from '../object-url';

const { documents, emailLog, jobs, parties, roleAssignments } = schema;

/** Roles that make a sender someone else than a customer: staff and handymen. */
export const NOT_CUSTOMER_ROLES = ['owner', 'admin', 'operator', 'contractor'] as const;

/** The list is the newest this many; the unread count still covers every unread email. */
const LIST_LIMIT = 200;

const item = (
  row: Pick<
    typeof emailLog.$inferSelect,
    | 'id'
    | 'fromAddress'
    | 'fromName'
    | 'toAddresses'
    | 'subject'
    | 'receivedAt'
    | 'readAt'
    | 'unverified'
    | 'attachments'
  >,
): EmailLogItem => ({
  id: row.id,
  from: row.fromAddress,
  fromName: row.fromName,
  to: row.toAddresses,
  subject: row.subject,
  receivedAt: row.receivedAt.toISOString(),
  unread: row.readAt === null,
  unverified: row.unverified,
  attachmentCount: row.attachments.length,
});

export async function emailLogList(scope: BusinessScope): Promise<EmailLogView> {
  // Only the list's columns: the bodies are read when one is opened.
  const rows = await scope.tx
    .select({
      id: emailLog.id,
      fromAddress: emailLog.fromAddress,
      fromName: emailLog.fromName,
      toAddresses: emailLog.toAddresses,
      subject: emailLog.subject,
      receivedAt: emailLog.receivedAt,
      readAt: emailLog.readAt,
      unverified: emailLog.unverified,
      attachments: emailLog.attachments,
    })
    .from(emailLog)
    .where(eq(emailLog.businessId, scope.businessId))
    .orderBy(desc(emailLog.receivedAt))
    .limit(LIST_LIMIT);
  const [unread] = await scope.tx
    .select({ n: count() })
    .from(emailLog)
    .where(and(eq(emailLog.businessId, scope.businessId), isNull(emailLog.readAt)));
  return { emails: rows.map(item), unread: unread?.n ?? 0 };
}

export async function emailLogOne(
  scope: BusinessScope,
  emailId: string,
  store: ObjectStore,
  requestUrl: string,
): Promise<EmailLogOpened | null> {
  const [row] = await scope.tx
    .select()
    .from(emailLog)
    .where(and(eq(emailLog.businessId, scope.businessId), eq(emailLog.id, emailId)));
  if (!row) return null;
  const ids = row.attachments.flatMap((a) => (a.documentId ? [a.documentId] : []));
  const files = ids.length
    ? await scope.tx
        .select()
        .from(documents)
        .where(and(eq(documents.businessId, scope.businessId), inArray(documents.id, ids)))
    : [];
  const attachments = [];
  for (const a of row.attachments) {
    const file = files.find((f) => f.id === a.documentId);
    const signed = file && !file.erasedAt ? await signDocumentRead(store, file) : null;
    attachments.push({
      filename: a.filename,
      contentType: a.contentType,
      size: a.size,
      url: signed ? absoluteObjectUrl(requestUrl, signed) : null,
    });
  }
  let customer: EmailLogOpened['customer'] = null;
  const [staffRole] = row.partyId
    ? await scope.tx
        .select({ id: roleAssignments.id })
        .from(roleAssignments)
        .where(
          and(
            eq(roleAssignments.businessId, scope.businessId),
            eq(roleAssignments.partyId, row.partyId),
            isNull(roleAssignments.revokedAt),
            inArray(roleAssignments.role, [...NOT_CUSTOMER_ROLES]),
          ),
        )
        .limit(1)
    : [];
  if (row.partyId && !staffRole) {
    const [party] = await scope.tx
      .select({ name: parties.displayName, erasedAt: parties.erasedAt })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, row.partyId)));
    const [job] = await scope.tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.customerPartyId, row.partyId)))
      .orderBy(desc(jobs.createdAt))
      .limit(1);
    if (party)
      customer = { partyId: row.partyId, name: party.erasedAt ? null : party.name, jobId: job?.id ?? null };
  }
  return { ...item(row), cc: row.ccAddresses, text: row.bodyText, attachments, customer };
}

/** Mark one email read, once. Returns false when there is no such email. */
export async function markEmailRead(
  scope: BusinessScope,
  emailId: string,
  partyId: string,
  now: Date,
): Promise<boolean> {
  const [row] = await scope.tx
    .select({ id: emailLog.id, readAt: emailLog.readAt })
    .from(emailLog)
    .where(and(eq(emailLog.businessId, scope.businessId), eq(emailLog.id, emailId)));
  if (!row) return false;
  if (row.readAt) return true;
  await scope.tx
    .update(emailLog)
    .set({ readAt: now })
    .where(and(eq(emailLog.businessId, scope.businessId), eq(emailLog.id, emailId)));
  await appendEvent(scope, {
    type: 'email_log.read',
    actor: partyActor(partyId),
    subjectId: emailId,
    payload: {},
    idempotencyKey: `email_log.read:${emailId}`,
  });
  return true;
}
