import { assessSkuAutoSend } from './sku-auto-send';
import { assertQuoteScopeCurrent, StaleQuoteScopeError } from './price-writer';
import { loadQuoteVersion } from './quotes';
/**
 * Send the customer the link to a quote that has been approved.
 *
 * The words go through the one outbound gate. WhatsApp uses session text while the window is open,
 * then the approved quote-ready template outside it; email-only customers receive an email. The body
 * carries the link and no price. The link is the quote's own token, the address the customer's
 * page is opened at. A quote at or over the business's call threshold carries one more line, offering a
 * call with whoever is doing the job (the captain's answer D4, the house rules). The origin is supplied by production configuration or the business setting. A failure
 * here does not undo the approval.
 *
 * Nothing is sent for a version nobody approved: the version must be `approved` with its `approved_by`
 * recorded (PRD section 7, non-negotiable 3; WP5), whoever the caller is. Under customer picks that
 * approver is the system (`agent:picks`, `approveForPicks`), with the authorization the database checks. Proved by
 * `price-writer.test.ts` and `agent-quote.test.ts`.
 */
import {
  exceptionKey,
  HOUSE_RULE_SETTINGS,
  houseRulesFrom,
  QUOTE_CALL_LINE,
  QUOTE_CLOSING_LINE,
  quoteLinkPath,
  quoteLinkSendKeys,
  QUOTE_LINK_SLOTS,
  systemActor,
} from '@handy-os/contracts';
import {
  sendInSlots,
  sendMessage,
  sendStatusesByKey,
  slotKey,
  customerInputSequence,
  type Providers,
  type SendResult,
} from '@handy-os/comms';
import { resolveException } from '@handy-os/desk';
import {
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import { createQuoteLink } from './quote-links';

const { jobs } = schema;

/** The customer page is always under a configured public HTTP(S) origin. */
export const quoteLink = (token: string, origin: string): string => {
  const url = new URL(origin);
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new TypeError('A quote link needs a public site origin');
  return `${url.origin}${quoteLinkPath(token)}`;
};

export interface DeliverQuoteInput {
  providers: Providers;
  publicSiteOrigin?: string;
  /** When the send is judged. The approval's clock, when the caller has one. */
  now?: Date;
  quoteId: string;
  versionId: string;
  jobId: string;
}

/** How long after the first try its retry falls due. The retry does nothing if the first went. */
export const QUOTE_LINK_RETRY_DELAY_MS = 2 * 60_000;

/** The keys one try of a version's link can take: session text, then the template, then email. */
const linkKeys = (versionId: string, slot: number) => {
  const key = slotKey(`quote.link:${versionId}`, slot);
  return { text: key, template: `${key}:template`, email: `${key}:email` };
};

/**
 * Send the customer the link to an approved version now, and queue its retry (`quote.send_link`),
 * so a link that does not go now is tried again until it has. True when the link was sent, or had
 * already been sent for this version.
 */
export async function deliverApprovedQuote(
  db: Database,
  context: BusinessContext,
  input: DeliverQuoteInput,
): Promise<boolean> {
  const now = input.now ?? new Date();
  try {
    await withBusiness(db, context, (scope) =>
      enqueueJob(
        scope,
        {
          type: 'quote.send_link',
          payload: { jobId: input.jobId, quoteId: input.quoteId, versionId: input.versionId },
          dedupeKey: `quote.send_link:${input.versionId}`,
          runAt: new Date(now.getTime() + QUOTE_LINK_RETRY_DELAY_MS),
        },
        now,
      ),
    );
  } catch {
    // The database is away: the send below cannot be recorded either, and says so.
  }
  const outcome = await deliverQuoteLink(db, context, input, 1).catch(() => 'retry' as const);
  return outcome === 'sent';
}

/**
 * The queued retry of a version's link (`quote.send_link`). `retry` means it has not gone and
 * should be tried again later; `exhausted` that every keyed try failed. Throws for a database
 * that could not be reached, so the queue tries again.
 */
export async function retryApprovedQuoteLink(
  db: Database,
  context: BusinessContext,
  input: DeliverQuoteInput,
): Promise<QuoteLinkOutcome> {
  return deliverQuoteLink(db, context, input, QUOTE_LINK_SLOTS);
}

export type QuoteLinkOutcome = 'sent' | 'not_sendable' | 'refused' | 'retry' | 'exhausted';

async function deliverQuoteLink(
  db: Database,
  context: BusinessContext,
  input: DeliverQuoteInput,
  slots: number,
): Promise<QuoteLinkOutcome> {
  const outcome = await tryQuoteLink(db, context, input, slots);
  // The price has gone: Ben's card for a customer still waiting for it (`quote_wait`) has nothing
  // left to say. Never raised, there is nothing to close; like the delivery, a failure undoes nothing.
  if (outcome === 'sent')
    await withBusiness(db, context, (scope) =>
      resolveException(scope, {
        key: exceptionKey.quoteWait(input.jobId),
        resolution: 'cleared',
        by: systemActor('quote'),
        ...(input.now ? { at: input.now } : {}),
      }),
    ).catch(() => null);
  return outcome;
}

async function tryQuoteLink(
  db: Database,
  context: BusinessContext,
  input: DeliverQuoteInput,
  slots: number,
): Promise<QuoteLinkOutcome> {
  if (await withBusiness(db, context, (scope) => quoteLinkWasSent(scope, input.versionId))) return 'sent';
  const prepared = await withBusiness(db, context, async (scope) => {
    const [job] = await scope.tx
      .select({ customerPartyId: jobs.customerPartyId })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
    if (!job) return null;
    const version = await loadQuoteVersion(scope, input.versionId);
    if (
      !version ||
      version.jobId !== input.jobId ||
      version.quoteId !== input.quoteId ||
      version.status !== 'approved' ||
      !version.approvedBy
    )
      return null;
    try {
      await assertQuoteScopeCurrent(scope, version);
    } catch (error) {
      if (error instanceof StaleQuoteScopeError) return null;
      throw error;
    }
    if (
      version.approvedBy === 'agent:sku-auto-send' &&
      !(await assessSkuAutoSend(scope, version, false)).eligible
    )
      return null;
    const [setting] = await scope.tx
      .select({ value: schema.settings.value })
      .from(schema.settings)
      .where(
        and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, 'app.public_origin')),
      );
    const origin = input.publicSiteOrigin ?? (typeof setting?.value === 'string' ? setting.value : undefined);
    if (!origin) return null;
    // Validate before creating a durable quote token.
    try {
      quoteLink('validation', origin);
    } catch {
      return null;
    }
    const [customer] = await scope.tx
      .select({ name: schema.parties.displayName })
      .from(schema.parties)
      .where(
        and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, job.customerPartyId)),
      );
    const link = await createQuoteLink(scope, { quoteId: input.quoteId, by: systemActor('quote') });
    const rules = houseRulesFrom(
      Object.fromEntries(
        (
          await scope.tx
            .select({ key: schema.settings.key, value: schema.settings.value })
            .from(schema.settings)
            .where(
              and(
                eq(schema.settings.businessId, scope.businessId),
                inArray(schema.settings.key, Object.keys(HOUSE_RULE_SETTINGS)),
              ),
            )
        ).map((row) => [row.key, row.value]),
      ),
    );
    return {
      callLine: rules.quoteCallLine && version.totalPence >= rules.callThresholdPence,
      customerPartyId: job.customerPartyId,
      token: link.token,
      origin,
      name: customer?.name ?? '',
      preparedThrough: await customerInputSequence(scope, job.customerPartyId),
    };
  });
  if (!prepared) return 'not_sendable';

  // Ben's offer to help rides after the link (ruling 264).
  const body = `Your quote is ready: ${quoteLink(prepared.token, prepared.origin)}\n\n${
    prepared.callLine ? QUOTE_CALL_LINE : QUOTE_CLOSING_LINE
  }`;
  const deps = {
    providers: input.providers,
    ...(input.now ? { now: () => input.now as Date } : {}),
    assertCurrent: async (scope: BusinessScope) => {
      const version = await loadQuoteVersion(scope, input.versionId);
      if (!version || version.status !== 'approved') throw new StaleQuoteScopeError(input.versionId);
      await assertQuoteScopeCurrent(scope, version);
      if (
        version.approvedBy === 'agent:sku-auto-send' &&
        !(await assessSkuAutoSend(scope, version, false)).eligible
      )
        throw new StaleQuoteScopeError(input.versionId);
    },
  };
  const approver = systemActor('quote');
  const base = {
    sender: 'system.quote' as const,
    preparedThrough: prepared.preparedThrough,
    approver,
    toPartyId: prepared.customerPartyId,
    body,
    jobId: input.jobId,
    quoteVersionId: input.versionId,
  };
  // One try: session text, then the approved template where the window is shut, then email.
  const attempt = async (slot: number): Promise<SendResult> => {
    const keys = linkKeys(input.versionId, slot);
    const first = await sendMessage(db, context, { ...base, idempotencyKey: keys.text }, deps);
    if (first.outcome !== 'refused' || first.reason !== 'window_shut') return first;
    const approved = await sendMessage(
      db,
      context,
      {
        ...base,
        template: {
          id: 'quote_ready_link',
          variables: { '1': prepared.name, '2': quoteLink(prepared.token, prepared.origin) },
        },
        idempotencyKey: keys.template,
      },
      deps,
    );
    if (approved.outcome !== 'refused' || approved.reason !== 'window_shut') return approved;
    return sendMessage(
      db,
      context,
      { ...base, channel: 'email', subject: 'Your quote', idempotencyKey: keys.email },
      deps,
    );
  };
  try {
    return await sendInSlots(slots, attempt);
  } catch (error) {
    // The version stopped standing while it was being sent: there is nothing left to send.
    if (error instanceof StaleQuoteScopeError) return 'not_sendable';
    throw error;
  }
}

/** Delivery truth for the current quote version, read through the outbound gate's own record. */
export async function quoteLinkWasSent(scope: BusinessScope, versionId: string): Promise<boolean> {
  return (await quoteLinksWereSent(scope, [versionId])).has(versionId);
}

export async function quoteLinksWereSent(
  scope: BusinessScope,
  versionIds: readonly string[],
): Promise<Set<string>> {
  const statuses = await sendStatusesByKey(scope, versionIds.flatMap(quoteLinkSendKeys));
  return new Set(
    versionIds.filter((id) =>
      quoteLinkSendKeys(id).some((key) => {
        const status = statuses.get(key);
        return status === 'sent' || status === 'delivered';
      }),
    ),
  );
}

export async function lastSentQuote(scope: BusinessScope, quoteId: string) {
  const versions = await scope.tx
    .select({ id: schema.quoteVersions.id })
    .from(schema.quoteVersions)
    .where(
      and(
        eq(schema.quoteVersions.businessId, scope.businessId),
        eq(schema.quoteVersions.quoteId, quoteId),
        isNotNull(schema.quoteVersions.approvedAt),
        isNotNull(schema.quoteVersions.approvedBy),
        inArray(schema.quoteVersions.status, ['approved', 'superseded']),
      ),
    )
    .orderBy(desc(schema.quoteVersions.versionNo));
  for (const version of versions)
    if (await quoteLinkWasSent(scope, version.id)) return loadQuoteVersion(scope, version.id);
  return null;
}
