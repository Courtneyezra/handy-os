/** A conversation's messages as the desk reads them: who wrote each, and each call as one element. */
import { undeliveredOf } from '@handy-os/comms';
import {
  greetingFirstName,
  PROPOSED_TEMPLATES,
  type BridgeStatus,
  type CallStatus,
  type ThreadCall,
  type ConversationMessage,
  type ThreadWriter,
} from '@handy-os/contracts';
import { enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { turnAsRead, type StoredCaseFile } from '@handy-os/desk';
import { callLines } from '@handy-os/domain';
import { and, eq, inArray } from 'drizzle-orm';

const { bridgeCalls, calls, conversations, parties, partyIdentifiers, turns } = schema;

/** The name the automatic side of a conversation is shown under. */
const AGENT_NAME = 'Handy';

const BRIDGE_STATE: Record<BridgeStatus, ThreadCall['state']> = {
  ringing_assignee: 'in_progress',
  ringing_business: 'in_progress',
  connecting: 'in_progress',
  connected: 'in_progress',
  completed: 'ended',
  assignee_missed: 'missed',
  customer_missed: 'missed',
  missed: 'missed',
  refused: 'missed',
  failed: 'missed',
};
const CALL_STATE: Record<CallStatus, ThreadCall['state']> = {
  queued: 'in_progress',
  ringing: 'in_progress',
  in_progress: 'in_progress',
  completed: 'ended',
  busy: 'missed',
  no_answer: 'missed',
  failed: 'missed',
  canceled: 'missed',
};

/**
 * The channel's turns and the case files' copies, oldest first. A case file's words win over the
 * channel row's, except on a call: its transcript is kept on the row, and the file's copy can be the
 * empty one taken while the call rang.
 */
export async function threadMessages(
  scope: BusinessScope,
  conversationId: string,
  files: readonly (StoredCaseFile | null)[],
): Promise<ConversationMessage[]> {
  const [conversation] = await scope.tx
    .select({ partyId: conversations.partyId })
    .from(conversations)
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.id, conversationId)));
  const rows = await scope.tx
    .select({
      id: turns.id,
      at: turns.occurredAt,
      direction: turns.direction,
      channel: turns.channel,
      body: turns.body,
      summary: turns.callSummary,
      redactedAt: turns.redactedAt,
      approver: turns.approver,
      sender: partyIdentifiers.partyId,
      templateId: turns.templateId,
      status: turns.status,
      receipts: turns.deliveryReceipts,
    })
    .from(turns)
    .leftJoin(
      partyIdentifiers,
      and(
        eq(partyIdentifiers.businessId, turns.businessId),
        eq(partyIdentifiers.id, turns.partyIdentifierId),
      ),
    )
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.conversationId, conversationId)));
  const onRow = new Map(rows.map((row) => [row.id, row]));
  const onFile = new Map(
    files.flatMap(
      (file) => file?.file.turns.map((turn) => [turn.id, { file: file.file, turn }] as const) ?? [],
    ),
  );
  const merged = [...new Set([...onRow.keys(), ...onFile.keys()])].map((id) => {
    const row = onRow.get(id);
    const filed = onFile.get(id);
    const channel = row?.channel ?? filed!.turn.channel;
    const direction = filed?.turn.direction ?? row!.direction;
    const fileBody =
      filed && (channel === 'call' ? turnAsRead(filed.file, filed.turn).body : filed.turn.body);
    return {
      id,
      row,
      channel,
      direction,
      at: filed?.turn.at ?? row!.at.toISOString(),
      body: channel === 'call' && row && (row.redactedAt || row.body) ? row.body : (fileBody ?? row!.body),
      approver: row?.approver ?? filed?.turn.approver ?? null,
      sender: row?.sender ?? filed?.turn.partyId ?? null,
    };
  });

  const callIds = merged.filter((turn) => turn.channel === 'call' && turn.row).map((turn) => turn.id);
  const bridges = callIds.length
    ? await scope.tx
        .select({
          turnId: bridgeCalls.turnId,
          status: bridgeCalls.status,
          durationSeconds: bridgeCalls.durationSeconds,
          handyman: bridgeCalls.contractorPartyId,
        })
        .from(bridgeCalls)
        .where(and(eq(bridgeCalls.businessId, scope.businessId), inArray(bridgeCalls.turnId, callIds)))
    : [];
  const logged = callIds.length
    ? await scope.tx
        .select({ turnId: calls.turnId, status: calls.status, durationSeconds: calls.durationSeconds })
        .from(calls)
        .where(and(eq(calls.businessId, scope.businessId), inArray(calls.turnId, callIds)))
    : [];

  const customerId = conversation?.partyId ?? null;
  const personOf = (actor: string | null) => (actor?.startsWith('party:') ? actor.slice(6) : null);
  const ids = [
    ...new Set(
      [
        customerId,
        ...merged.flatMap((turn) => [personOf(turn.approver), turn.sender]),
        ...bridges.map((bridge) => bridge.handyman),
      ].filter((id): id is string => !!id),
    ),
  ];
  const names = new Map(
    ids.length
      ? (
          await scope.tx
            .select({ id: parties.id, name: parties.displayName, erasedAt: parties.erasedAt })
            .from(parties)
            .where(and(eq(parties.businessId, scope.businessId), inArray(parties.id, ids)))
        ).map((party) => [party.id, party.erasedAt ? null : greetingFirstName(party.name)] as const)
      : [],
  );
  const nameOf = (id: string | null) => (id ? (names.get(id) ?? null) : null);
  const customer = nameOf(customerId);

  // Who stood behind an outbound message wrote it. Anyone else writing in from their own address
  // (a handyman on this thread) is a person on Handy's side.
  const writerOf = (turn: (typeof merged)[number]): ThreadWriter => {
    const author = turn.direction === 'inbound' ? turn.sender : personOf(turn.approver);
    if (author && author !== customerId) return { kind: 'human', name: nameOf(author) };
    return turn.direction === 'inbound'
      ? { kind: 'customer', name: customer }
      : { kind: 'agent', name: AGENT_NAME };
  };

  const callOf = (turn: (typeof merged)[number]): ThreadCall => {
    const bridge = bridges.find((candidate) => candidate.turnId === turn.id);
    const call = logged.find((candidate) => candidate.turnId === turn.id);
    const speakers: Record<string, string | null> = {
      Customer: customer,
      Handyman: nameOf(bridge?.handyman ?? null),
    };
    return {
      state: bridge ? BRIDGE_STATE[bridge.status] : call ? CALL_STATE[call.status] : 'ended',
      customer,
      durationSeconds: bridge?.durationSeconds ?? call?.durationSeconds ?? null,
      summary: turn.body ? (turn.row?.summary ?? null) : null,
      lines:
        callLines(turn.body)?.map(({ speaker, said }) => ({ speaker: speakers[speaker] ?? speaker, said })) ??
        null,
    };
  };

  return merged
    .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
    .map((turn) => {
      const template = turn.row?.templateId;
      const button = template ? PROPOSED_TEMPLATES[template]?.buttons?.[0]?.text : undefined;
      const undelivered =
        turn.row?.direction === 'outbound' && turn.channel !== 'call'
          ? undeliveredOf(turn.row.status, turn.row.receipts)
          : undefined;
      return {
        id: turn.id,
        at: turn.at,
        direction: turn.direction,
        body: turn.body,
        writer: writerOf(turn),
        ...(turn.channel === 'call' ? { call: callOf(turn) } : {}),
        ...(button ? { button } : {}),
        ...(undelivered ? { undelivered } : {}),
      };
    });
}

/**
 * Queue a summary for a call stored without one. Once for each call, under its own key, so a call
 * whose first request was given up on gets one more when somebody opens it. Null when the turn is no
 * call of this conversation.
 */
export async function askForCallSummary(
  scope: BusinessScope,
  conversationId: string,
  turnId: string,
  now: Date,
): Promise<{ queued: boolean } | null> {
  const [turn] = await scope.tx
    .select({ body: turns.body, summary: turns.callSummary })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.id, turnId),
        eq(turns.conversationId, conversationId),
        eq(turns.channel, 'call'),
      ),
    );
  if (!turn) return null;
  if (turn.summary || !turn.body.trim()) return { queued: false };
  const { enqueued } = await enqueueJob(
    scope,
    { type: 'call.summarise', payload: { turnId }, dedupeKey: `call.summarise.opened:${turnId}` },
    now,
  );
  return { queued: enqueued };
}
