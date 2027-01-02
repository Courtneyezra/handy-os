/**
 * What one played job's money came to, read after play and the worker's queue have drained: what the
 * customer settled (the paid checkout's lines and the route band its own `quote.date_route_chosen`
 * event recorded) and the job's live agreed pay, through money's `liveAgreedPayOf` alone. The bench
 * never queries an agreed pay row itself: a released lead's rows are history, and the reader already
 * leaves them out.
 */
import { schema, type BusinessScope } from '@handy-os/db';
import { liveAgreedPayOf, loadPaidCheckout } from '@handy-os/money';
import { and, eq, isNull } from 'drizzle-orm';

export interface SettledReadout {
  checkoutId: string;
  labourPence: number;
  materialsPence: number;
  feePence: number;
  /** The route band the checkout charged, as its own price record kept it (VAT inside). */
  routeBandPence: number;
  /** The customer's recorded choice of day, or null when the checkout kept none. */
  choice: { day: string | null; band: string | null; bandPence: number } | null;
}

export interface AgreedReadout {
  labourPence: number;
  routeBandPence: number;
  giftPence: number;
  /** Handy's top-up of a lone Let us pick visit, as live agreed pay reads it (zero with the charge off). */
  topUpPence: number;
  /** Ben has an open lone_top_up_refused card for the job: the price could not carry the floor. */
  topUpRefused: boolean;
  totalPence: number;
  handymanPartyId: string;
}

export interface MoneyReadout {
  settled: SettledReadout | null;
  agreed: AgreedReadout | null;
}

const { events } = schema;

/** The settled and the live figures for one job. Both null for a job nobody paid for and nobody holds. */
export async function moneyReadout(scope: BusinessScope, jobId: string): Promise<MoneyReadout> {
  const paid = await loadPaidCheckout(scope, jobId);
  const settled = paid ? await settledOf(scope, paid) : null;
  const live = await liveAgreedPayOf(scope, jobId);
  const [refusal] = live
    ? await scope.tx
        .select({ id: schema.exceptions.id })
        .from(schema.exceptions)
        .where(
          and(
            eq(schema.exceptions.businessId, scope.businessId),
            eq(schema.exceptions.jobId, jobId),
            eq(schema.exceptions.kind, 'anomaly'),
            eq(schema.exceptions.reason, 'lone_top_up_refused'),
            isNull(schema.exceptions.resolvedAt),
          ),
        )
    : [];
  const agreed = live
    ? {
        labourPence: live.labourPence,
        routeBandPence: live.routeBandPence,
        giftPence: live.giftPence,
        topUpPence: live.topUpPence,
        topUpRefused: refusal !== undefined,
        totalPence: live.totalPence,
        handymanPartyId: live.contractorPartyId,
      }
    : null;
  return { settled, agreed };
}

async function settledOf(
  scope: BusinessScope,
  checkout: typeof schema.checkouts.$inferSelect,
): Promise<SettledReadout> {
  const sum = (kind: 'labour' | 'materials' | 'fee') =>
    checkout.lines.filter((line) => line.kind === kind).reduce((total, line) => total + line.grossPence, 0);
  const [recorded] = await scope.tx
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'quote.date_route_chosen'),
        eq(events.idempotencyKey, `quote.date_route_chosen:${checkout.quoteVersionId}:${checkout.id}`),
      ),
    );
  const choice = recorded
    ? (() => {
        const payload = recorded.payload as { day: string | null; band: string | null; bandPence: number };
        return { day: payload.day, band: payload.band, bandPence: payload.bandPence };
      })()
    : null;
  return {
    checkoutId: checkout.id,
    labourPence: sum('labour'),
    materialsPence: sum('materials'),
    feePence: sum('fee'),
    routeBandPence: checkout.terms.price?.routeBandPence ?? 0,
    choice,
  };
}
