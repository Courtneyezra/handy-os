/**
 * A handyman's rate card (WP5, PRD requirement 17): his hourly labour, the least a job is charged,
 * and his markup on price-list materials. The price writer prices his quotes at it; the quote editor
 * reads it and never edits it. A handyman with no card is priced at the business default
 * (`quoting.rate_card`). Proved by `agent-quote.test.ts`.
 */
import { randomUUID } from 'node:crypto';
import { partyActor, type Actor } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import type { RateCard } from '@handy-os/domain';
import { and, eq } from 'drizzle-orm';
import { loadDefaultRateCard, RateCardSchema } from './quote-agent-settings';

const { contractorRateCards } = schema;

export interface RateCardRead extends RateCard {
  /** `ratecard:<party>` for his own card, `ratecard:default` for the business's. */
  ref: string;
  /** Whose card it is: the handyman's actor, or null for the business default. */
  pricedFor: Actor | null;
}

/** Set a handyman's rates. Setting what already stands records nothing. */
export async function setHandymanRateCard(
  scope: BusinessScope,
  input: { partyId: string } & RateCard & { by: Actor },
): Promise<{ changed: boolean }> {
  const rate = RateCardSchema.parse({
    hourlyPence: input.hourlyPence,
    minimumChargePence: input.minimumChargePence,
    materialsMarkupBps: input.materialsMarkupBps,
  });
  const [found] = await scope.tx
    .select()
    .from(contractorRateCards)
    .where(
      and(
        eq(contractorRateCards.businessId, scope.businessId),
        eq(contractorRateCards.partyId, input.partyId),
      ),
    );
  if (
    found &&
    found.hourlyPence === rate.hourlyPence &&
    found.minimumChargePence === rate.minimumChargePence &&
    found.materialsMarkupBps === rate.materialsMarkupBps
  )
    return { changed: false };
  const id = found?.id ?? randomUUID();
  if (found)
    await scope.tx
      .update(contractorRateCards)
      .set({ ...rate, updatedBy: input.by, updatedAt: new Date() })
      .where(and(eq(contractorRateCards.businessId, scope.businessId), eq(contractorRateCards.id, id)));
  else
    await scope.tx
      .insert(contractorRateCards)
      .values({ id, businessId: scope.businessId, partyId: input.partyId, ...rate, updatedBy: input.by });
  await appendEvent(scope, {
    type: 'contractor.rate_card_set',
    actor: input.by,
    subjectId: id,
    payload: { partyId: input.partyId, ...rate },
    idempotencyKey: `contractor.rate_card_set:${id}:${randomUUID()}`,
    partyId: input.partyId,
  });
  return { changed: true };
}

/** The rates a quote for this handyman is priced at: his own card, else the business default. */
export async function rateCardFor(scope: BusinessScope, partyId: string | null): Promise<RateCardRead> {
  if (partyId) {
    const [own] = await scope.tx
      .select()
      .from(contractorRateCards)
      .where(
        and(eq(contractorRateCards.businessId, scope.businessId), eq(contractorRateCards.partyId, partyId)),
      );
    if (own)
      return {
        ref: `ratecard:${partyId}`,
        pricedFor: partyActor(partyId),
        hourlyPence: own.hourlyPence,
        minimumChargePence: own.minimumChargePence,
        materialsMarkupBps: own.materialsMarkupBps,
      };
  }
  return { ref: 'ratecard:default', pricedFor: null, ...(await loadDefaultRateCard(scope)) };
}
