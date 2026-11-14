/** Ben's live call notes and the conversation they prefill. Words stay on the erasable record. */
import { randomUUID } from 'node:crypto';
import { systemActor, type Actor, type BenCallFacts } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import {
  appendTurn,
  openException,
  raiseException,
  resolveException,
  canonical,
  createCaseFile,
  factFor,
  open,
  openCaseFilesOf,
  loadCaseFile,
  caseFileOfJob,
  amendTurn,
  openEnquiryJob,
  recordFact,
  saveCaseFile,
  type StoredCaseFile,
} from '@handy-os/desk';
import { addressesOfParty, can, loadPrincipal } from '@handy-os/identity';
import { and, desc, eq, inArray, isNull, ne, notExists, or, sql } from 'drizzle-orm';
import { attributeTurnToJob, liveJobsOf, openFileOfUnendedJob, unendedJob } from './live-jobs';
import { linkConversationJob } from './conversations';

const ACTOR = systemActor('call_bridge');
type Bridge = typeof schema.bridgeCalls.$inferSelect;
export const benCallFactKey = (bridgeId: string) => `call_record:${bridgeId}`;

export async function reconcileInboundCallCard(
  scope: BusinessScope,
  turnId: string,
  jobId: string | null,
  now: Date,
): Promise<void> {
  const [bridge] = await scope.tx
    .select()
    .from(schema.bridgeCalls)
    .where(and(eq(schema.bridgeCalls.businessId, scope.businessId), eq(schema.bridgeCalls.turnId, turnId)))
    .for('update');
  if (
    !bridge ||
    bridge.direction !== 'inbound' ||
    bridge.status !== 'completed' ||
    bridge.contractorPartyId ||
    !bridge.customerPartyId ||
    !bridge.conversationId
  )
    return;
  const key = `call_on_handyman_job:${bridge.id}`;
  const cards = await scope.tx
    .select({
      jobId: schema.exceptions.jobId,
      resolvedAt: schema.exceptions.resolvedAt,
      resolvedBy: schema.exceptions.resolvedBy,
    })
    .from(schema.exceptions)
    .where(and(eq(schema.exceptions.businessId, scope.businessId), eq(schema.exceptions.publicKey, key)))
    .for('update');
  const resolved = cards.some(
    (card) => card.jobId === jobId && card.resolvedAt !== null && card.resolvedBy?.startsWith('party:'),
  );
  if (
    !jobId ||
    resolved ||
    !(await liveJobsOf(scope, bridge.customerPartyId, true)).some((job) => job.jobId === jobId)
  ) {
    if (await openException(scope, key))
      await resolveException(scope, { key, resolution: 'cleared', by: ACTOR, at: now });
    return;
  }
  await raiseException(scope, {
    kind: 'held',
    reason: 'call_on_handyman_job',
    context: { callTurnId: turnId },
    key,
    jobId,
    conversationId: bridge.conversationId,
    urgency: 70,
    by: ACTOR,
    at: now,
  });
}

export async function storedCallFile(
  scope: BusinessScope,
  bridge: Pick<Bridge, 'id' | 'customerPartyId' | 'jobId' | 'turnId'>,
): Promise<StoredCaseFile | null> {
  if (!bridge.customerPartyId) return null;
  if (bridge.jobId) {
    const held = await caseFileOfJob(scope, bridge.jobId);
    return held?.partyId === bridge.customerPartyId ? held : null;
  }
  const matches = await scope.tx
    .select({ id: schema.caseFiles.id })
    .from(schema.caseFiles)
    .where(
      and(
        eq(schema.caseFiles.businessId, scope.businessId),
        eq(schema.caseFiles.partyId, bridge.customerPartyId),
        or(
          bridge.turnId
            ? sql`exists (select 1 from jsonb_array_elements(${schema.caseFiles.record}->'turns') as t where t->>'id' = ${bridge.turnId})`
            : undefined,
          sql`exists (select 1 from jsonb_array_elements(${schema.caseFiles.record}->'callOffer'->'history') as h where h->>'detail' = ${`bridge ${bridge.id}`})`,
        ),
      ),
    );
  return matches.length === 1 ? loadCaseFile(scope, matches[0]!.id) : null;
}

/**
 * Where the case router put a call (the worker's call-case-routing.ts): the bridge's job, or a new
 * case. Absent, the call was not routed, and only a call that cannot be a handyman's job is taken.
 */
export interface CallCaseRouting {
  fresh: boolean;
}

export async function ensureBridgeTurn(scope: BusinessScope, bridge: Bridge): Promise<Bridge | null> {
  const customerPartyId = bridge.customerPartyId;
  const conversationId = bridge.conversationId;
  if (!customerPartyId || !conversationId) return null;
  const bridgeJobId = await unendedJob(scope, bridge.jobId);
  if (!bridge.turnId) {
    const addresses = await addressesOfParty(scope, customerPartyId);
    const phone = addresses.find((a) => a.kind === 'phone_e164');
    if (!phone) return null;
    const turnId = randomUUID();
    await scope.tx.insert(schema.turns).values({
      id: turnId,
      businessId: scope.businessId,
      conversationId: conversationId,
      direction: 'inbound',
      channel: 'call',
      partyIdentifierId: phone.identifierId,
      body: '',
      status: 'received',
      deliveryId: `bridge:${bridge.id}`,
      jobId: bridgeJobId,
      retentionClass: 'conversation',
      occurredAt: bridge.occurredAt,
    });
    await appendEvent(scope, {
      type: 'turn.recorded',
      subjectId: turnId,
      actor: ACTOR,
      payload: { conversationId: conversationId, direction: 'inbound', channel: 'call' },
      idempotencyKey: `turn.recorded:bridge:${bridge.id}`,
      occurredAt: bridge.occurredAt,
    });
    await scope.tx
      .update(schema.bridgeCalls)
      .set({ turnId })
      .where(and(eq(schema.bridgeCalls.businessId, scope.businessId), eq(schema.bridgeCalls.id, bridge.id)));
    await appendEvent(scope, {
      type: 'bridge.noted',
      subjectId: bridge.id,
      actor: ACTOR,
      payload: {},
      idempotencyKey: `bridge.noted:${bridge.id}:live-turn`,
    });
    return { ...bridge, turnId };
  }
  return bridge;
}

export async function callFile(
  scope: BusinessScope,
  bridge: Bridge,
  routing?: CallCaseRouting,
): Promise<(StoredCaseFile & { callTurnId: string }) | null> {
  if (!bridge.customerPartyId || !bridge.conversationId || bridge.contractorPartyId) return null;
  const principal = await loadPrincipal(scope, bridge.customerPartyId);
  if (principal && (can(principal, 'desk.view_all') || can(principal, 'offers.respond'))) return null;
  const customerPartyId = bridge.customerPartyId;
  const conversationId = bridge.conversationId;
  const live = await liveJobsOf(scope, customerPartyId);
  // A handyman's job is his: a call on it is not scoped. Routed, only the job the call was put on
  // counts, so a new enquiry is taken beside another job's handyman; unrouted, any live job does.
  if (
    routing
      ? !routing.fresh && live.some((job) => job.jobId === bridge.jobId)
      : live.some((job) => !bridge.jobId || job.jobId === bridge.jobId)
  )
    return null;
  // A new case's file is found by its job once the first pass has opened it.
  let held = await storedCallFile(scope, bridge);
  const bridgeJobId = await unendedJob(scope, bridge.jobId);
  if (bridge.jobId && !bridgeJobId) return null;
  if (!held && !bridge.jobId && !routing?.fresh) {
    await openFileOfUnendedJob(scope, customerPartyId, { by: ACTOR, now: bridge.occurredAt });
    const candidates = await openCaseFilesOf(scope, customerPartyId, true);
    held = candidates.length === 1 ? candidates[0]! : null;
  }
  if (held && held.conversationId !== conversationId) return null;
  const withTurn = await ensureBridgeTurn(scope, bridge);
  if (!withTurn) return null;
  bridge = withTurn;
  // Nobody answered: what is on the call is their voicemail (or Ben's note), not a conversation.
  const voicemail = bridge.status !== 'connected' && bridge.status !== 'completed';
  const [turn] = await scope.tx
    .select()
    .from(schema.turns)
    .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, bridge.turnId!)));
  if (!turn) return null;
  if (!held) {
    const [person] = await scope.tx
      .select()
      .from(schema.parties)
      .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, customerPartyId)));
    const addresses = await addressesOfParty(scope, customerPartyId);
    const phone = addresses.find((a) => a.kind === 'phone_e164');
    const identity = phone && canonical(phone.value);
    if (!identity) return null;
    const opened = open(
      {
        identity: {
          ok: true,
          personId: customerPartyId,
          customerId: null,
          role: 'new_person',
          isNew: true,
          canonical: identity,
          propertyId: null,
          landlordId: null,
          name: person?.displayName === 'Unknown' ? null : (person?.displayName ?? null),
        },
        channel: 'call',
        address: phone!.value,
        firstTurn: {
          at: turn.occurredAt.toISOString(),
          channel: 'call',
          kind: turn.body.trim() ? 'call_transcript' : 'system',
          body: turn.body,
          media: [],
          ...(voicemail ? { voicemail: true } : {}),
        },
      },
      { now: () => bridge.occurredAt, newId: (prefix) => (prefix === 'turn' ? turn.id : randomUUID()) },
    );
    if (!opened.ok) throw new Error(opened.reason);
    const jobId =
      bridgeJobId ?? (await openEnquiryJob(scope, { customerPartyId: customerPartyId, by: ACTOR })).jobId;
    await linkConversationJob(scope, { conversationId: conversationId, jobId, by: ACTOR });
    await attributeTurnToJob(scope, { turnId: turn.id, jobId, by: ACTOR });
    held = await createCaseFile(scope, {
      file: opened.value,
      conversationId: conversationId,
      partyId: customerPartyId,
      jobId,
      by: ACTOR,
    });
  }
  if (held.jobId)
    await attributeTurnToJob(scope, { turnId: turn.id, jobId: held.jobId, by: ACTOR, selected: true });
  const landed = held.file.turns.find((t) => t.id === turn.id);
  if (landed) {
    landed.body = turn.body;
    landed.kind = turn.body.trim() ? 'call_transcript' : 'system';
    landed.voicemail = voicemail;
  } else {
    const result = appendTurn(held.file, {
      id: turn.id,
      at: new Date(
        Math.max(
          turn.occurredAt.getTime(),
          Date.parse(held.file.turns.at(-1)?.at ?? turn.occurredAt.toISOString()),
        ),
      ).toISOString(),
      channel: 'call',
      direction: 'inbound',
      partyId: customerPartyId,
      kind: turn.body.trim() ? 'call_transcript' : 'system',
      body: turn.body,
      media: [],
      runId: null,
      approver: null,
      ...(voicemail ? { voicemail: true } : {}),
    });
    if (!result.ok) throw new Error(result.reason);
  }
  if (bridge.status === 'connected' || bridge.status === 'completed')
    held.file.parties[0]!.alreadyRung = true;
  for (const address of await addressesOfParty(scope, customerPartyId)) {
    const kind = address.kind === 'email' ? 'email' : address.kind === 'phone_e164' ? 'sms' : null;
    if (kind && !held.file.parties[0]!.channels.some((c) => c.kind === kind))
      held.file.parties[0]!.channels.push({ kind, address: address.value, lastInboundAt: null });
  }
  if (held.jobId && held.jobId !== bridge.jobId) {
    await scope.tx
      .update(schema.bridgeCalls)
      .set({ jobId: held.jobId })
      .where(and(eq(schema.bridgeCalls.businessId, scope.businessId), eq(schema.bridgeCalls.id, bridge.id)));
    await appendEvent(scope, {
      type: 'bridge.noted',
      subjectId: bridge.id,
      actor: ACTOR,
      payload: {},
      idempotencyKey: `bridge.noted:${bridge.id}:enquiry`,
    });
  }
  return { ...held, callTurnId: turn.id };
}

export function confirmedBenFacts(held: StoredCaseFile, bridgeId: string): BenCallFacts | null {
  const fact = factFor(held.file, benCallFactKey(bridgeId));
  return fact ? (JSON.parse(fact.value) as BenCallFacts) : null;
}

export async function readBenCalls(scope: BusinessScope) {
  const bridges = await scope.tx
    .select()
    .from(schema.bridgeCalls)
    .where(
      and(
        eq(schema.bridgeCalls.businessId, scope.businessId),
        inArray(schema.bridgeCalls.status, ['connecting', 'ringing_business', 'connected', 'completed']),
        or(
          ne(schema.bridgeCalls.status, 'completed'),
          notExists(
            scope.tx
              .select({ id: schema.caseFiles.id })
              .from(schema.caseFiles)
              .where(
                and(
                  eq(schema.caseFiles.businessId, scope.businessId),
                  eq(schema.caseFiles.partyId, schema.bridgeCalls.customerPartyId),
                  eq(schema.caseFiles.conversationId, schema.bridgeCalls.conversationId),
                  sql`exists (
                    select 1 from jsonb_array_elements(${schema.caseFiles.record}->'turns') as call_turn
                    where call_turn->>'id' = ${schema.bridgeCalls.turnId}::text
                      and call_turn->>'handledBy' like 'post-call:%'
                  )`,
                ),
              ),
          ),
        ),
      ),
    )
    .orderBy(desc(schema.bridgeCalls.occurredAt));
  const items = [];
  for (const bridge of bridges) {
    if (bridge.contractorPartyId || !bridge.customerPartyId || !bridge.conversationId) continue;
    const principal = await loadPrincipal(scope, bridge.customerPartyId);
    if (principal && (can(principal, 'desk.view_all') || can(principal, 'offers.respond'))) continue;
    if (
      (await liveJobsOf(scope, bridge.customerPartyId)).some(
        (job) => !bridge.jobId || job.jobId === bridge.jobId,
      )
    )
      continue;
    const held = await storedCallFile(scope, bridge);
    if (held && held.conversationId !== bridge.conversationId) continue;
    const [party] = await scope.tx
      .select({ name: schema.parties.displayName })
      .from(schema.parties)
      .where(
        and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, bridge.customerPartyId)),
      );
    items.push({
      bridgeId: bridge.id,
      status: bridge.status,
      facts: (held &&
        (confirmedBenFacts(held, bridge.id) ??
          (factFor(held.file, `call_record:${bridge.id}:post_call_decided`)
            ? (JSON.parse(
                factFor(held.file, `call_record:${bridge.id}:post_call_decided`)!.value,
              ) as BenCallFacts)
            : null))) ?? {
        name: held?.file.parties[0]?.name ?? (party?.name === 'Unknown' ? '' : (party?.name ?? '')),
        postcode: held?.file.job.location ?? '',
        job: held?.file.job.type ?? '',
        fit: 'uncertain' as const,
      },
    });
  }
  return { items };
}

export async function confirmBenCallFacts(
  scope: BusinessScope,
  bridgeId: string,
  facts: BenCallFacts,
  by: Actor,
  now: Date,
) {
  const [bridge] = await scope.tx
    .select()
    .from(schema.bridgeCalls)
    .where(and(eq(schema.bridgeCalls.businessId, scope.businessId), eq(schema.bridgeCalls.id, bridgeId)))
    .for('update');
  if (!bridge || !['connecting', 'ringing_business', 'connected', 'completed'].includes(bridge.status))
    return null;
  const held = await callFile(scope, bridge);
  if (!held) return null;
  const turn = held.file.turns.find((t) => t.id === held.callTurnId)!;
  if (turn.handledBy?.startsWith('post-call:')) return null;
  if (
    held.file.waits?.some((wait) => wait.handedAt && Date.parse(wait.handedAt) + 5 * 60_000 > now.getTime())
  )
    return null;
  const old = confirmedBenFacts(held, bridgeId);
  if (JSON.stringify(old) === JSON.stringify(facts)) return { saved: true as const };
  const recorded = recordFact(held.file, {
    key: benCallFactKey(bridgeId),
    value: JSON.stringify(facts),
    source: { kind: 'customer_record', customerId: held.partyId, field: `call:${bridgeId}` },
    by,
  });
  if (!recorded.ok) throw new Error(recorded.reason);
  await saveCaseFile(scope, held, { by, now });
  await appendEvent(scope, {
    type: 'turn.call_facts_confirmed',
    subjectId: turn.id,
    actor: by,
    payload: {},
    idempotencyKey: `turn.call_facts_confirmed:${bridgeId}:${held.revision + 1}`,
    occurredAt: now,
  });
  return { saved: true as const };
}

/**
 * A call on a job a handyman holds, once its words are in, whether he or Ben took it: the transcript
 * joins the job's conversation file, so the desk reads what was agreed on the phone the next time she
 * writes. Ben's calls on anything else take `callFile`. A turn already on the file gets the words
 * as a transcript amendment; none on the file, it is added as a call turn. No file, nothing to do.
 */
export async function noteHandymanCallOnFile(
  scope: BusinessScope,
  bridge: Pick<Bridge, 'contractorPartyId' | 'customerPartyId' | 'jobId' | 'status'>,
  turnId: string,
  said: string,
  now: Date,
): Promise<void> {
  if (!bridge.customerPartyId || !bridge.jobId || !said.trim()) return;
  // A conversation, not a voicemail: what is left on a machine is read by the case router, which may
  // well find it is new work and not this job at all.
  if (bridge.status !== 'connected' && bridge.status !== 'completed') return;
  // His call, or Ben's on a job a handyman holds (which `callFile` leaves alone): either way it is
  // the handyman's job, and the desk must know what was said on it.
  const jobId = bridge.jobId;
  if (!bridge.contractorPartyId) {
    const [lead] = await scope.tx
      .select({ id: schema.assignments.id })
      .from(schema.assignments)
      .where(
        and(
          eq(schema.assignments.businessId, scope.businessId),
          eq(schema.assignments.jobId, jobId),
          eq(schema.assignments.role, 'lead'),
          isNull(schema.assignments.releasedAt),
        ),
      )
      .limit(1);
    if (!lead) return;
  }
  const held = await caseFileOfJob(scope, bridge.jobId);
  if (!held || held.partyId !== bridge.customerPartyId) return;
  const [turn] = await scope.tx
    .select({ at: schema.turns.occurredAt })
    .from(schema.turns)
    .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, turnId)));
  if (!turn) return;
  const landed = held.file.turns.find((t) => t.id === turnId);
  if (landed) {
    const already = (held.file.amendments ?? []).some(
      (a) => a.turnId === turnId && a.kind === 'transcript' && a.body === said,
    );
    if (already || landed.body === said) return;
    const amended = amendTurn(
      held.file,
      { kind: 'transcript', turnId, body: said, by: ACTOR },
      { now: () => now },
    );
    if (!amended.ok) throw new Error(amended.reason);
  } else {
    const result = appendTurn(held.file, {
      id: turnId,
      at: new Date(
        Math.max(turn.at.getTime(), Date.parse(held.file.turns.at(-1)?.at ?? turn.at.toISOString())),
      ).toISOString(),
      channel: 'call',
      direction: 'inbound',
      partyId: bridge.customerPartyId,
      kind: 'call_transcript',
      body: said,
      media: [],
      runId: null,
      approver: null,
    });
    if (!result.ok) throw new Error(result.reason);
  }
  await saveCaseFile(scope, held, { by: ACTOR, now });
}
