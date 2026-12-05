/**
 * Fixed words that take the quote link to the landlord who pays for a tenant's repair: WhatsApp
 * inside their window and otherwise a text or an email. Among them the word that the work is
 * finished: only the landlord can confirm it, and the invoice, the balance and the handyman's pay
 * wait for that.
 */
import {
  customerInputSequence,
  customerWhatsappWindowEnds,
  sendInSlots,
  sendMessage,
  slotKey,
  type GateDeps,
} from '@handy-os/comms';
import { greetingFirstName, LANDLORD_FINISHED_WORDS, systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { addressesOfParty } from '@handy-os/identity';
import {
  findQuoteLinkForJob,
  FOLLOW_UP_WINDOW_MARGIN_MS,
  publicSiteOriginOf,
  quoteLink,
} from '@handy-os/quoting';
import { and, eq } from 'drizzle-orm';

const { jobs, jobCompletions, parties } = schema;

/**
 * The message, ready for the gate, with `{{1}}` the landlord's first name and `{{2}}` their link; null
 * when the job has no link or the site no address.
 */
export async function landlordLinkMessage(
  scope: BusinessScope,
  input: { jobId: string; landlordPartyId: string; words: string; subject: string },
  now: Date,
  configuredOrigin: string | undefined,
) {
  const link = await findQuoteLinkForJob(scope, input.jobId);
  const origin = await publicSiteOriginOf(scope, configuredOrigin);
  if (!link || !origin) return null;
  const [landlord] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, input.landlordPartyId)));
  const slots = [greetingFirstName(landlord?.name ?? '') ?? 'there', quoteLink(link.token, origin)];
  const windowEnds = await customerWhatsappWindowEnds(scope, input.landlordPartyId);
  const open = !!windowEnds && windowEnds.getTime() - now.getTime() >= FOLLOW_UP_WINDOW_MARGIN_MS;
  const hasPhone = (await addressesOfParty(scope, input.landlordPartyId)).some(
    (a) => a.kind === 'phone_e164',
  );
  const channel = open ? ('whatsapp' as const) : hasPhone ? ('sms' as const) : ('email' as const);
  return {
    toPartyId: input.landlordPartyId,
    channel,
    body: input.words.replace(/\{\{(\d+)\}\}/g, (_, slot: string) => slots[Number(slot) - 1]!),
    ...(channel === 'email' ? { subject: input.subject } : {}),
    preparedThrough: await customerInputSequence(scope, input.landlordPartyId),
  };
}

const FINISHED_SLOTS = 5;

export async function sendLandlordFinishedNotice(
  db: Database,
  context: BusinessContext,
  jobId: string,
  deps: GateDeps & { publicSiteOrigin?: string },
): Promise<'sent' | 'not_due'> {
  const now = deps.now?.() ?? new Date();
  const due = await withBusiness(db, context, async (scope) => {
    const [job] = await scope.tx
      .select({
        closedAt: jobs.closedAt,
        landlordPartyId: jobs.customerPartyId,
        tenantPartyId: jobs.tenantPartyId,
        confirmedAt: jobCompletions.customerSignedAt,
      })
      .from(jobs)
      .innerJoin(
        jobCompletions,
        and(eq(jobCompletions.businessId, jobs.businessId), eq(jobCompletions.jobId, jobs.id)),
      )
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
    if (!job?.tenantPartyId || job.closedAt || job.confirmedAt) return null;
    const message = await landlordLinkMessage(
      scope,
      {
        jobId,
        landlordPartyId: job.landlordPartyId,
        words: LANDLORD_FINISHED_WORDS,
        subject: 'Your repair is finished',
      },
      now,
      deps.publicSiteOrigin,
    );
    // Thrown, not skipped: without this message nobody asks the landlord to confirm.
    if (!message) throw new Error('the landlord has no link to confirm the finished work on');
    return message;
  });
  if (!due) return 'not_due';
  const outcome = await sendInSlots(FINISHED_SLOTS, (slot) =>
    sendMessage(
      db,
      context,
      {
        ...due,
        jobId,
        sender: 'system.notification',
        approver: systemActor('notification'),
        idempotencyKey: slotKey(`landlord.finished:${jobId}`, slot),
      },
      deps,
    ),
  );
  if (outcome === 'retry' || outcome === 'exhausted')
    throw new Error(`the landlord has not been told the work is finished (${outcome})`);
  return outcome === 'sent' ? 'sent' : 'not_due';
}
