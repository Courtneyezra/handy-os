/** First inbound to first verified human message or connected bridge, one row per lead. */
import { schema, type BusinessScope } from '@handy-os/db';
import { OFFICE_HOURS, workingMillisBetween } from '@handy-os/scheduling';
import { and, eq, inArray, like } from 'drizzle-orm';

const { conversations, parties, turns, calls, events, bridgeCalls, settings } = schema;
export async function speedToLead(scope: BusinessScope, now: Date) {
  const [setting] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, 'call.speed_to_lead_minutes')));
  const threshold =
    typeof setting?.value === 'number' && Number.isFinite(setting.value) && setting.value > 0
      ? setting.value
      : 5;
  const leads = await scope.tx
    .select({ id: conversations.id, name: parties.displayName })
    .from(conversations)
    .innerJoin(
      parties,
      and(eq(parties.businessId, conversations.businessId), eq(parties.id, conversations.partyId)),
    )
    .where(eq(conversations.businessId, scope.businessId));
  const inbound = await scope.tx
    .select({ id: turns.conversationId, at: turns.occurredAt })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.direction, 'inbound')));
  const incomingCalls = await scope.tx
    .select({ id: calls.conversationId, at: calls.occurredAt })
    .from(calls)
    .where(and(eq(calls.businessId, scope.businessId), eq(calls.direction, 'inbound')));
  const humanMessages = await scope.tx
    .select({ id: turns.conversationId, at: turns.occurredAt })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.direction, 'outbound'),
        inArray(turns.status, ['sent', 'delivered']),
        like(turns.approver, 'party:%'),
      ),
    );
  const connected = await scope.tx
    .select({ id: bridgeCalls.conversationId, at: events.occurredAt, payload: events.payload })
    .from(events)
    .innerJoin(
      bridgeCalls,
      and(eq(bridgeCalls.businessId, events.businessId), eq(bridgeCalls.id, events.subjectId)),
    )
    .where(and(eq(events.businessId, scope.businessId), eq(events.type, 'bridge.advanced')));
  const first = new Map<string, Date>();
  for (const row of [...inbound, ...incomingCalls])
    if (row.id && (!first.has(row.id) || first.get(row.id)! > row.at)) first.set(row.id, row.at);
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
      if (!started) return [];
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
