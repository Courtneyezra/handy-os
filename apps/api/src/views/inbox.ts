/** Existing job threads for the current lead, through the same reader as the job conversation. */
import { readHandymanThread } from '@handy-os/comms';
import type { HandymanInboxView } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { signDocumentRead, type ObjectStore } from '@handy-os/orchestration';
import { listHeldQuoteVersions } from '@handy-os/quoting';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { absoluteObjectUrl } from '../object-url';
import { loadJobs, PHOTO_KINDS } from './jobs';
import { jobsWithDraftQuotes } from './quotes';

const { assignments, documents } = schema;

export async function handymanInbox(
  scope: BusinessScope,
  partyId: string,
  now: Date,
  store: ObjectStore | null,
  requestUrl: string,
): Promise<HandymanInboxView> {
  const held = await scope.tx
    .select({ jobId: assignments.jobId, assignedAt: assignments.assignedAt })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.contractorPartyId, partyId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  const records = await loadJobs(
    scope,
    held.map((row) => row.jobId),
  );
  // The same test his work list makes: a draft stands on a job not yet quoted, and Ben holds none of it.
  const unquoted = held
    .map((row) => row.jobId)
    .filter((jobId) => ['enquiry', 'scoping', 'chat_scoping'].includes(records.get(jobId)?.card.stage ?? ''));
  const drafted = unquoted.length ? await jobsWithDraftQuotes(scope, partyId, unquoted) : new Set<string>();
  const withBen = drafted.size
    ? new Set((await listHeldQuoteVersions(scope)).map((version) => version.jobId))
    : new Set<string>();
  const conversations: HandymanInboxView['conversations'] = [];
  for (const assignment of held) {
    if (conversations.some((row) => row.jobId === assignment.jobId)) continue;
    const record = records.get(assignment.jobId);
    if (!record) continue;
    const thread = await readHandymanThread(scope, {
      jobId: assignment.jobId,
      partyId,
      desk: false,
      now,
    });
    const lastMessage = thread?.messages.at(-1);
    if (!thread || !lastMessage) continue;
    // Pending/failed/held sends are not replies. Reading the inbox does not acknowledge a turn.
    const lastDelivered = thread.messages
      .filter((message) => message.status !== 'pending' && (!message.call || message.office))
      .at(-1);
    // Her message waits on him, and so does a call the office took for him: until he answers on the job.
    const needsReply =
      record.open &&
      (lastDelivered?.from === 'customer' || !!lastDelivered?.office) &&
      new Date(lastDelivered!.at).getTime() >= assignment.assignedAt.getTime();
    const pictures = await scope.tx
      .select({ storageKey: documents.storageKey, durability: documents.durability })
      .from(documents)
      .where(
        and(
          eq(documents.businessId, scope.businessId),
          eq(documents.jobId, assignment.jobId),
          inArray(documents.kind, PHOTO_KINDS),
        ),
      )
      .orderBy(asc(documents.createdAt), asc(documents.id));
    let signed: string | null = null;
    if (store) {
      for (const picture of pictures) {
        signed = await signDocumentRead(store, picture);
        if (signed) break;
      }
    }
    conversations.push({
      jobId: assignment.jobId,
      customerName: thread.customerName,
      title: record.card.title,
      area: record.card.area,
      photoUrl: signed ? absoluteObjectUrl(requestUrl, signed) : null,
      lastMessage,
      needsReply,
      ...(drafted.has(assignment.jobId) && !withBen.has(assignment.jobId) ? { quoteToCheck: true } : {}),
    });
  }
  conversations.sort(
    (a, b) =>
      Number(b.needsReply) - Number(a.needsReply) ||
      Date.parse(b.lastMessage.at) - Date.parse(a.lastMessage.at) ||
      a.jobId.localeCompare(b.jobId),
  );
  return { conversations };
}
