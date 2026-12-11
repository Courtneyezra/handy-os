/**
 * A lead's first inbound to its first verified human message or connected bridge, one row per lead.
 * A lead is a new enquiry: an inbound after a week with none from that conversation. It is listed
 * for a week from its start.
 */
import { schema, type BusinessScope } from '@handy-os/db';
import { ignoredSenderOf } from '@handy-os/desk';
import { OFFICE_HOURS, workingMillisBetween } from '@handy-os/scheduling';
import { and, eq, gte, inArray, like } from 'drizzle-orm';

const { conversations, parties, turns, calls, events, bridgeCalls, settings } = schema;
const LEAD_WINDOW_MS = 7 * 24 * 60 * 60_000;
export async function speedToLead(scope: BusinessScope, now: Date) {
  const [setting] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, 'call.speed_to_lead_minutes')));
  const threshold =
    typeof setting?.value === 'number' && Number.isFinite(setting.value) && setting.value > 0
      ? setting.value
      : 5;
  // Two windows back: an inbound in the last week starts a lead only if the week before it had none.
  const since = new Date(now.getTime() - 2 * LEAD_WINDOW_MS);
  const inbound = await scope.tx
    .select({ id: turns.conversationId, at: turns.occurredAt })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.direction, 'inbound'),
        gte(turns.occurredAt, since),
      ),
    );
  const incomingCalls = await scope.tx
    .select({ id: calls.conversationId, at: calls.occurredAt })
    .from(calls)
    .where(
      and(
        eq(calls.businessId, scope.businessId),
        eq(calls.direction, 'inbound'),
        gte(calls.occurredAt, since),
      ),
    );
  const first = new Map<string, Date>();
  const latest = new Map<string, Date>();
  for (const row of [...inbound, ...incomingCalls].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    if (!row.id) continue;
    const last = latest.get(row.id);
    if (!last || row.at.getTime() - last.getTime() >= LEAD_WINDOW_MS) first.set(row.id, row.at);
    latest.set(row.id, row.at);
  }
  for (const [id, start] of first) if (now.getTime() - start.getTime() >= LEAD_WINDOW_MS) first.delete(id);
  const ids = [...first.keys()];
  if (!ids.length) return [];
  const leads = await scope.tx
    .select({ id: conversations.id, partyId: conversations.partyId, name: parties.displayName })
    .from(conversations)
    .innerJoin(
      parties,
      and(eq(parties.businessId, conversations.businessId), eq(parties.id, conversations.partyId)),
    )
    .where(and(eq(conversations.businessId, scope.businessId), inArray(conversations.id, ids)));
  // Nobody owes a reply to a sender Ben called spam.
  const ignored = new Set<string>();
  for (const lead of leads) if (await ignoredSenderOf(scope, lead.partyId)) ignored.add(lead.id);
  const humanMessages = await scope.tx
    .select({ id: turns.conversationId, at: turns.occurredAt })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.direction, 'outbound'),
        inArray(turns.status, ['sent', 'delivered']),
        like(turns.approver, 'party:%'),
        inArray(turns.conversationId, ids),
        gte(turns.occurredAt, since),
      ),
    );
  const connected = await scope.tx
    .select({ id: bridgeCalls.conversationId, at: events.occurredAt, payload: events.payload })
    .from(events)
    .innerJoin(
      bridgeCalls,
      and(eq(bridgeCalls.businessId, events.businessId), eq(bridgeCalls.id, events.subjectId)),
    )
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'bridge.advanced'),
        inArray(bridgeCalls.conversationId, ids),
        gte(events.occurredAt, since),
      ),
    );
  const human = new Map<string, Date>();
  for (const row of [
    ...humanMessages,
    ...connected.filter((row) => (row.payload as { to?: string }).to === 'connected'),
  ])
    if (
      row.id &&
      first.has(row.id) &&
      row.at >= first.get(row.id)! &&
      (!human.has(row.id) || human.get(row.id)! > row.at)
    )
      human.set(row.id, row.at);
  return leads
    .flatMap((lead) => {
      const started = first.get(lead.id);
      if (!started || ignored.has(lead.id)) return [];
      const contacted = human.get(lead.id);
      const workingMinutes = Math.floor(
        workingMillisBetween(started, contacted ?? now, OFFICE_HOURS) / 60_000,
      );
      return [
        {
          conversationId: lead.id,
          customerName: lead.name,
          firstInboundAt: started.toISOString(),
          firstHumanContactAt: contacted?.toISOString() ?? null,
          elapsedMinutes: Math.max(
            0,
            Math.floor(((contacted ?? now).getTime() - started.getTime()) / 60_000),
          ),
          workingMinutes,
          overdue: !contacted && workingMillisBetween(started, now, OFFICE_HOURS) > threshold * 60_000,
        },
      ];
    })
    .sort((a, b) => Number(b.overdue) - Number(a.overdue) || b.workingMinutes - a.workingMinutes);
}
