/** Production call-first dependencies: Ben's diary and the existing recorded bridge. */
import type { DeskDeps } from '@handy-os/agents';
import { benBusy, loadCallSettings, placeBenCall, type BridgeDeps } from '@handy-os/comms';
import { schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { loadCaseFile } from '@handy-os/desk';
import { bookCallback, isWithinClock, nextCallbackSlots, OFFICE_HOURS } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';

export function callFirst(
  db: Database,
  context: BusinessContext,
  bridge: BridgeDeps | undefined,
  now: () => Date,
): NonNullable<DeskDeps['callOffer']> {
  let off = false;
  const read = <T>(fn: Parameters<typeof withBusiness<T>>[2]) => withBusiness(db, context, fn);
  return {
    enabled: () =>
      read(async (scope) => {
        const [setting] = await scope.tx
          .select({ value: schema.settings.value })
          .from(schema.settings)
          .where(
            and(
              eq(schema.settings.businessId, scope.businessId),
              eq(schema.settings.key, 'call.first_enabled'),
            ),
          );
        off = setting?.value === false;
        const settings = await loadCallSettings(scope);
        return off
          ? 'call-first is off'
          : !settings.enabled
            ? 'bridge is off'
            : !settings.benPhone
              ? 'Ben has no handset configured'
              : null;
      }),
    switchedOff: () => off,
    times: {
      nowCanRing: async (at) => {
        if (!bridge?.voice || !isWithinClock(at, OFFICE_HOURS)) return false;
        try {
          return await read(async (scope) => {
            const settings = await loadCallSettings(scope);
            return settings.enabled && !!settings.benPhone && !(await benBusy(scope));
          });
        } catch {
          return false;
        }
      },
      nextSlots: async (at) => {
        try {
          return { ok: true, slots: await read((scope) => nextCallbackSlots(scope, at)) };
        } catch {
          return { ok: false, reason: 'Ben’s diary could not be read' };
        }
      },
    },
    acts: {
      ringNow: async (file, key) => {
        if (!bridge?.voice) return { ok: false, detail: 'No voice provider' };
        const stored = await read((scope) => loadCaseFile(scope, file.id));
        if (!stored) return { ok: false, detail: 'Conversation not found' };
        const result = await placeBenCall(
          db,
          context,
          { conversationId: stored.conversationId, runId: key },
          { ...bridge, now },
        );
        return result.ok ? { ok: true, bridgeId: result.bridgeId } : { ok: false, detail: result.reason };
      },
      bookSlot: async (file, slot) =>
        read(async (scope) => {
          const stored = await loadCaseFile(scope, file.id);
          if (!stored) return { ok: false, reason: 'conflict', message: 'Conversation not found' };
          return bookCallback(scope, stored.conversationId, slot, now());
        }),
    },
  };
}
