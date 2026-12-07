/**
 * A call that asks for other work than the quote lists, before the quote is accepted. It is settled
 * as a written message is: where the desk re-prices the job itself it asks once whether to update
 * the quote, and her yes re-prices it from the call's words (./quote-reprice.ts). Anything else is
 * held, which keeps the quote closed until Ben rules on it. A price asked about that has not gone to
 * her yet waits while the question is open (`quoteUpdateAsked` in @handy-os/desk).
 *
 * The question is our own words, so it goes only inside the customer's WhatsApp window. A change
 * that cannot be asked about, a call the reader could not read and one that withdraws the whole job
 * are held.
 */
import { readCallChange, type ModelClient } from '@handy-os/agents';
import { sendMessage, type Providers } from '@handy-os/comms';
import { greetingFirstName, systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import {
  landPersonMessage,
  loadCaseFile,
  recordRun,
  recordScopeAmendment,
  requiresScopeReview,
  saveCaseFile,
  type ModelCallRecord,
  type StoredCaseFile,
} from '@handy-os/desk';
import { loadQuoteForJob, quoteLinkStandingOf, scopeReviewLineTitles } from '@handy-os/quoting';
import { and, eq } from 'drizzle-orm';
import type { ClaimGuard } from './claim';
import { reviewHandoff, type TurnRow } from './desk-intake';

const ACTOR = systemActor('call_bridge');

export async function settleCallChange(
  db: Database,
  context: BusinessContext,
  call: {
    turn: TurnRow;
    caseFileId: string;
    partyId: string;
    jobId: string;
    /** The post-call run, which marks the call answered. */
    runId: string;
    /** The wait this pass holds on the conversation. */
    holder: string;
  },
  deps: { client: ModelClient; providers: Providers; now: () => Date; claim?: ClaimGuard },
): Promise<{ settled: boolean; calls: ModelCallRecord[] }> {
  const { turn, partyId, jobId, runId } = call;
  const inFile = <T>(work: (scope: BusinessScope, held: StoredCaseFile) => Promise<T>) =>
    withBusiness(db, context, async (scope) => {
      await deps.claim?.assertCurrent(scope);
      return work(scope, (await loadCaseFile(scope, call.caseFileId))!);
    });
  const quoted = await withBusiness(db, context, async (scope) => {
    await deps.claim?.assertCurrent(scope);
    const { standing } = await quoteLinkStandingOf(scope, jobId, deps.now(), [turn.id]);
    const quote = await loadQuoteForJob(scope, jobId);
    if (!quote || standing === 'none' || standing === 'accepted') return null;
    const [job] = await scope.tx
      .select({ tenantPartyId: schema.jobs.tenantPartyId })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    return {
      standing,
      // On a tenant's repair the quote is the landlord's: the tenant is never told it is theirs.
      whose: job?.tenantPartyId === partyId ? 'the quote for your landlord' : 'your quote',
      work: await scopeReviewLineTitles(scope, jobId, quote.quoteId),
      // A retry keeps the reading the first attempt recorded.
      known: await requiresScopeReview(scope, [turn.id]),
    };
  });
  if (!quoted) return { settled: false, calls: [] };
  const { work, calls } = quoted.known
    ? { work: 'changed' as const, calls: [] }
    : await readCallChange(deps.client, turn.body, quoted.work);
  if (work === 'same') return { settled: false, calls };

  const sendId = `${runId}:change`;
  const settle = async (scope: BusinessScope, held: StoredCaseFile) => {
    held.file.turns.find((t) => t.id === turn.id)!.handledBy = runId;
    held.file.waits = held.file.waits?.filter((w) => w.holder !== call.holder);
    await saveCaseFile(scope, held, { by: ACTOR, runId, now: deps.now() });
  };
  const left = await inFile(async (scope, held) => {
    await recordScopeAmendment(scope, [turn.id]);
    const askable = work === 'changed' && (quoted.standing === 'open' || quoted.standing === 'expired');
    const left = await reviewHandoff(scope, turn, jobId, held.file, deps.now(), askable);
    if (calls.length)
      recordRun(held.file, {
        runId,
        turnId: turn.id,
        kind: 'turn',
        decision: left ? 'send' : 'hold',
        calls,
        tools: [],
        summary: 'Call asking to change quoted work',
        failures: [],
      });
    if (left) await saveCaseFile(scope, held, { by: ACTOR, runId, now: deps.now() });
    else await settle(scope, held);
    return left ? { name: greetingFirstName(held.file.parties[0]!.name) } : null;
  });
  if (!left) return { settled: true, calls: [] };

  const body = `Hi${left.name ? ` ${left.name}` : ''}, thanks for calling. The change you asked about isn't in ${quoted.whose} yet. Shall we update ${quoted.whose}?`;
  const sent = await sendMessage(
    db,
    context,
    {
      sender: 'system.call_bridge',
      preparedThrough: turn.id,
      approver: ACTOR,
      toPartyId: partyId,
      body,
      channel: 'whatsapp',
      postCallFollowup: true,
      idempotencyKey: sendId,
      jobId,
    },
    { providers: deps.providers, now: deps.now },
  );
  if (sent.outcome === 'pending' || sent.outcome === 'unknown')
    throw new Error('the question about a change asked for on a call is not confirmed');
  await inFile(async (scope, held) => {
    if (sent.outcome !== 'sent') await reviewHandoff(scope, turn, jobId, held.file, deps.now());
    else {
      const phone = held.file.parties[0]!.channels.find((c) => c.kind === 'sms' || c.kind === 'call');
      if (phone && !held.file.parties[0]!.channels.some((c) => c.kind === sent.channel))
        held.file.parties[0]!.channels.push({
          kind: sent.channel,
          address: phone.address,
          lastInboundAt: null,
        });
      const landed = landPersonMessage(
        {
          file: held.file,
          partyId,
          approver: ACTOR,
          channel: sent.channel,
          window: { state: 'open', reason: 'inside the customer’s window', opensUntil: null },
          bubbles: [{ text: body, gapMs: 0 }],
          turnId: sent.turnId,
          sendId,
        },
        { now: deps.now },
      );
      if (!landed.ok) throw new Error(landed.reason);
      held.file.requoteAskedTurnId = turn.id;
    }
    await settle(scope, held);
  });
  return { settled: true, calls: [] };
}
