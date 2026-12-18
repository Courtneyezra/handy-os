/**
 * Ben writes to a customer: whether his typed words can go, the send (`sendDeskMessage` in
 * @handy-os/comms), and the words a card's button puts ready. Ready words are only ever put in his
 * box: nothing sends them but his Send. Where nothing typed can reach a paid customer with no day,
 * the approved pick-a-day message is offered and sent on his press. His words to a customer whose
 * quote link is out time its follow-ups again, as the desk's own answer does.
 */
import {
  readDeskWriting,
  readPickDayMessage,
  sendDeskMessage,
  sendPickDayMessage,
  type Providers,
} from '@handy-os/comms';
import {
  API_ROUTES,
  exceptionKey,
  greetingFirstName,
  isUuid,
  partyActor,
  type Actor,
  type DeskReadyPurpose,
  type DeskReadyWords,
} from '@handy-os/contracts';
import { jobContactPartyId, schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import { openException } from '@handy-os/desk';
import { can, type Principal } from '@handy-os/identity';
import { paidDayPicker } from '@handy-os/orchestration';
import {
  createQuoteLink,
  findQuoteLinkForJob,
  loadQuoteForJob,
  lockJobQuoteLinks,
  requeueQuoteFollowUps,
} from '@handy-os/quoting';
import { and, desc, eq } from 'drizzle-orm';
import type { Context, Hono } from 'hono';

const { caseFiles, jobs, parties } = schema;

export interface DeskWritingDeps {
  db: Database;
  /** Without them nothing can be sent, and a send answers 503. */
  providers: Providers | undefined;
  /** The customer's page for a quote's link token; null while no quote page is served. */
  quoteLinkUrl: ((token: string) => string) | null;
  now: () => Date;
}

const poundsOf = (pence: number) => (pence % 100 === 0 ? `£${pence / 100}` : `£${(pence / 100).toFixed(2)}`);

const NO_LINK = 'There is no customer page to link to for this job.';
const TENANTS_CHAT =
  'This chat is with the tenant, who is never sent the price or the link. Write to the landlord from their own chat.';

/** Their page offers a day to pick: the one thing a pick-a-day link is sent for. */
const hasDayToPick = async (scope: BusinessScope, jobId: string, now: Date) =>
  !!(await paidDayPicker(scope, jobId, now))?.dates.length;

/** A new link to the quote's page; null while no quote page is served or the job has no quote. */
async function quoteLinkToken(
  scope: BusinessScope,
  jobId: string,
  by: Actor,
  quoteLinkUrl: DeskWritingDeps['quoteLinkUrl'],
) {
  await lockJobQuoteLinks(scope, jobId);
  const quote = quoteLinkUrl && (await loadQuoteForJob(scope, jobId));
  if (!quote) return null;
  await createQuoteLink(scope, { quoteId: quote.quoteId, by });
  // The reply goes to the job's payer: a link that is a successor's after a hand-off is not theirs to be sent.
  return (await findQuoteLinkForJob(scope, jobId))?.token ?? null;
}

/** The job of the conversation's case his words land on when no job is named: its latest, open first. */
async function caseJobOf(scope: BusinessScope, conversationId: string): Promise<string | null> {
  const [row] = await scope.tx
    .select({ jobId: caseFiles.jobId })
    .from(caseFiles)
    .where(and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.conversationId, conversationId)))
    .orderBy(desc(caseFiles.isOpen), desc(caseFiles.openedAt), desc(caseFiles.createdAt))
    .limit(1);
  return row?.jobId ?? null;
}

/** The words ready for a card's button, with the customer's own link. Null when the job is unknown. */
export async function readyWords(
  scope: BusinessScope,
  input: { jobId: string; purpose: DeskReadyPurpose; by: Actor },
  quoteLinkUrl: DeskWritingDeps['quoteLinkUrl'],
  now: Date,
): Promise<DeskReadyWords | null> {
  const { jobId, purpose, by } = input;
  const [job] = await scope.tx
    .select({ name: parties.displayName, tenantPartyId: jobs.tenantPartyId })
    .from(jobs)
    .innerJoin(parties, and(eq(parties.businessId, jobs.businessId), eq(parties.id, jobContactPartyId)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job) return null;
  const hi = `Hi ${greetingFirstName(job.name) ?? 'there'}`;
  const ready = (words: string): DeskReadyWords => ({ words, why: null });
  const none = (why: string): DeskReadyWords => ({ words: null, why });

  // A tenant's repair opens the tenant's chat: every other purpose speaks of money or its link.
  if (job.tenantPartyId && purpose !== 'cannot_do') return none(TENANTS_CHAT);
  if (purpose === 'cannot_do') return ready(`${hi}, sorry, none of our handymen can take this job on.`);
  if (purpose === 'price_late')
    return ready(
      `${hi}, sorry for the wait. Your price is still being worked out and we'll send it as soon as it's ready.`,
    );

  const link = async (anchor = '') => {
    const token = await quoteLinkToken(scope, jobId, by, quoteLinkUrl);
    return token ? `${quoteLinkUrl!(token)}${anchor}` : null;
  };

  if (purpose === 'pick_day') {
    if (!(await hasDayToPick(scope, jobId, now)))
      return none('Their page offers no day to pick for this job now.');
    const url = await link('#pick-day');
    return url
      ? ready(`${hi}, your payment is in but your job has no day yet, sorry. Pick one here: ${url}`)
      : none(NO_LINK);
  }
  if (purpose === 'pay_again') {
    for (const stage of ['deposit', 'balance'] as const) {
      const failed = await openException(scope, exceptionKey.paymentFailed(jobId, stage));
      if (!failed || !('amountPence' in failed.context)) continue;
      const amount = poundsOf(Number(failed.context.amountPence));
      const url = await link();
      return url
        ? ready(
            `${hi}, your ${amount} ${stage === 'deposit' ? 'deposit' : 'balance payment'} did not go through. You can pay it here: ${url}`,
          )
        : none(NO_LINK);
    }
    return none('No payment of theirs is waiting to be paid again.');
  }
  const url = await link();
  return url
    ? ready(`${hi}, are you happy with the work now? You can confirm on your job page: ${url}`)
    : none(NO_LINK);
}

export function mountDeskWriting<E extends { Variables: { principal: Principal } }>(
  app: Hono<E>,
  deps: DeskWritingDeps,
): void {
  const refuse = (c: Context<E>, status: 400 | 403 | 404 | 503, error: string) => c.json({ error }, status);
  const allowed = (c: Context<E>, anyOf: readonly Parameters<typeof can>[1][]) =>
    anyOf.some((capability) => can(c.get('principal'), capability));

  const writing = API_ROUTES.deskWriting;
  app.get(writing.path, async (c) => {
    if (!allowed(c, writing.anyOf)) return refuse(c, 403, 'forbidden');
    const conversationId = c.req.param('conversationId') ?? '';
    const jobId = c.req.query('jobId');
    if (!isUuid(conversationId) || (jobId !== undefined && !isUuid(jobId)))
      return refuse(c, 404, 'not_found');
    const principal = c.get('principal');
    const view = await withBusiness(deps.db, principal, async (scope) => {
      const now = deps.now();
      const typed = await readDeskWriting(
        scope,
        { conversationId, ...(jobId ? { jobId } : {}) },
        principal.partyId,
        now,
      );
      if (!typed?.blocked || !jobId || !deps.providers || !deps.quoteLinkUrl) return typed;
      if (!(await hasDayToPick(scope, jobId, now)) || !(await loadQuoteForJob(scope, jobId))) return typed;
      const pickDay = await readPickDayMessage(scope, { conversationId, jobId }, principal.partyId, now);
      return pickDay ? { ...typed, pickDay } : typed;
    });
    return view ? c.json(writing.response.parse(view)) : refuse(c, 404, 'not_found');
  });

  const send = API_ROUTES.deskSendMessage;
  app.post(send.path, async (c) => {
    if (!allowed(c, send.anyOf)) return refuse(c, 403, 'forbidden');
    if (!deps.providers) return refuse(c, 503, 'unavailable');
    const conversationId = c.req.param('conversationId') ?? '';
    if (!isUuid(conversationId)) return refuse(c, 404, 'not_found');
    const body = send.body.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return refuse(c, 400, 'invalid');
    const principal = c.get('principal');
    const { words, requestId, jobId } = body.data;
    const result = await sendDeskMessage(
      deps.db,
      principal,
      { conversationId, operatorPartyId: principal.partyId, words, requestId, ...(jobId ? { jobId } : {}) },
      { providers: deps.providers, now: deps.now },
    );
    if (result.outcome === 'absent') return refuse(c, 404, 'not_found');
    // Their follow-ups stopped when they wrote; a question Ben answers himself would otherwise leave
    // the quote unfollowed for good. Nothing is queued where no quote link of the job has gone.
    if (result.outcome === 'sent')
      await withBusiness(deps.db, principal, async (scope) => {
        const about = jobId ?? (await caseJobOf(scope, conversationId));
        if (about)
          await requeueQuoteFollowUps(scope, { jobId: about, anchorTurnId: result.turnId }, deps.now());
      });
    return c.json(send.response.parse(result));
  });

  const pickDay = API_ROUTES.deskSendPickDay;
  app.post(pickDay.path, async (c) => {
    if (!allowed(c, pickDay.anyOf)) return refuse(c, 403, 'forbidden');
    if (!deps.providers) return refuse(c, 503, 'unavailable');
    const conversationId = c.req.param('conversationId') ?? '';
    if (!isUuid(conversationId)) return refuse(c, 404, 'not_found');
    const body = pickDay.body.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return refuse(c, 400, 'invalid');
    const principal = c.get('principal');
    const { jobId, requestId } = body.data;
    const by = partyActor(principal.partyId);
    const result = await sendPickDayMessage(
      deps.db,
      principal,
      {
        conversationId,
        jobId,
        operatorPartyId: principal.partyId,
        requestId,
        linkToken: async (scope) =>
          (await hasDayToPick(scope, jobId, deps.now()))
            ? quoteLinkToken(scope, jobId, by, deps.quoteLinkUrl)
            : null,
      },
      { providers: deps.providers, now: deps.now },
    );
    return c.json(pickDay.response.parse(result));
  });

  const words = API_ROUTES.deskReadyWords;
  app.post(words.path, async (c) => {
    if (!allowed(c, words.anyOf)) return refuse(c, 403, 'forbidden');
    const jobId = c.req.param('jobId') ?? '';
    if (!isUuid(jobId)) return refuse(c, 404, 'not_found');
    const body = words.body.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return refuse(c, 400, 'invalid');
    const principal = c.get('principal');
    const view = await withBusiness(deps.db, principal, (scope) =>
      readyWords(
        scope,
        { jobId, purpose: body.data.purpose, by: partyActor(principal.partyId) },
        deps.quoteLinkUrl,
        deps.now(),
      ),
    );
    return view ? c.json(words.response.parse(view)) : refuse(c, 404, 'not_found');
  });
}
