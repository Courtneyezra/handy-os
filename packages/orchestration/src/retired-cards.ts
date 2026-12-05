/**
 * Open cards today's rules would not raise are closed by the system, and Activity lists each one, so
 * Ben can still find it. It runs on a clock, not once: during a deploy the older worker still raises.
 */
import { gatherHandymanNoticeCards } from '@handy-os/comms';
import { RETIRED_CARDS_ACTOR, RETIRED_OFFER_CARD_REASONS } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { resolveException } from '@handy-os/desk';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';

const { exceptions } = schema;

/** How many cards this pass closed. */
export function closeRetiredCards(
  db: Database,
  context: BusinessContext,
  { now = new Date() }: { now?: Date } = {},
): Promise<number> {
  return withBusiness(db, context, async (scope) => {
    const offers = await scope.tx
      .select({ key: exceptions.publicKey })
      .from(exceptions)
      .where(
        and(
          eq(exceptions.businessId, scope.businessId),
          isNull(exceptions.resolvedAt),
          or(
            ...(['unassigned', 'held'] as const).map((kind) =>
              and(
                eq(exceptions.kind, kind),
                inArray(exceptions.reason, [...RETIRED_OFFER_CARD_REASONS[kind]]),
              ),
            ),
          ),
        ),
      );
    let closed = 0;
    for (const { key } of offers)
      if (await resolveException(scope, { key, resolution: 'cleared', by: RETIRED_CARDS_ACTOR, at: now }))
        closed += 1;
    return closed + (await gatherHandymanNoticeCards(scope, { by: RETIRED_CARDS_ACTOR, now }));
  });
}
