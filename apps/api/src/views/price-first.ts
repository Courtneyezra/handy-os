/**
 * The founder's weekly price-first comparison (the captain, HAO-846): read from the recorded
 * `quote.price_first_recorded` events and the quote versions drafted after each, set against gate
 * precision for the same window. Nothing here writes, and no customer's words are read.
 */
import { GATE_TAXONOMY, type PriceFirstReport } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { readGatePrecision } from '@handy-os/desk';
import { priceFirstReport, type PriceFirstDraft } from '@handy-os/domain';
import { and, asc, eq, gte, inArray, lt, sql } from 'drizzle-orm';

const { events } = schema;
const DAY_MS = 86_400_000;

type Recorded = { quoteId: string; versionId: string; at: Date; questions: PriceFirstDraft['questions'] };

async function window(scope: BusinessScope, from: Date, to: Date) {
  const rows = await scope.tx
    .select({ payload: events.payload, subjectId: events.subjectId, at: events.occurredAt })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'quote.price_first_recorded'),
        gte(events.occurredAt, from),
        lt(events.occurredAt, to),
      ),
    )
    .orderBy(asc(events.seq));
  const recorded: Recorded[] = rows.map((r) => {
    const p = r.payload as {
      quoteId: string;
      questions: Array<{ swingBp: number | null; twoAnswers: boolean; asked: boolean }>;
    };
    return { quoteId: p.quoteId, versionId: r.subjectId, at: r.at, questions: p.questions };
  });
  const quoteIds = [...new Set(recorded.map((r) => r.quoteId))];
  // Every version drafted for these quotes: the recorded one's total, and what came after it.
  const later = quoteIds.length
    ? await scope.tx
        .select({ payload: events.payload, subjectId: events.subjectId })
        .from(events)
        .where(
          and(
            eq(events.businessId, scope.businessId),
            eq(events.type, 'quote.version_drafted'),
            inArray(sql`${events.payload}->>'quoteId'`, quoteIds),
          ),
        )
    : [];
  const byQuote = new Map<string, Array<{ versionId: string; versionNo: number; totalPence: number }>>();
  for (const row of later) {
    const p = row.payload as { quoteId: string; versionNo: number; totalPence: number };
    const list = byQuote.get(p.quoteId) ?? [];
    list.push({ versionId: row.subjectId, versionNo: p.versionNo, totalPence: p.totalPence });
    byQuote.set(p.quoteId, list);
  }
  const drafts: PriceFirstDraft[] = recorded.map((r) => {
    const own = byQuote.get(r.quoteId)?.find((v) => v.versionId === r.versionId);
    const total = own?.totalPence;
    const after = own ? (byQuote.get(r.quoteId) ?? []).filter((v) => v.versionNo > own.versionNo) : [];
    const movedBp =
      !total || !after.length
        ? null
        : Math.round(Math.max(...after.map((v) => Math.abs(v.totalPence - total) / total)) * 10_000);
    return { questions: r.questions, movedBp };
  });
  const gate = await readGatePrecision(scope, {
    from,
    to,
    minorEditMaxTotalChange: GATE_TAXONOMY.minorEditMaxTotalChange,
  });
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    drafts: drafts.length,
    lines: priceFirstReport(drafts),
    minorEditShare: gate.overall.precision,
    quotesSent: gate.overall.sent,
  };
}

export async function priceFirstView(scope: BusinessScope, now: Date): Promise<PriceFirstReport> {
  return {
    week: await window(scope, new Date(now.getTime() - 7 * DAY_MS), now),
    test: await window(scope, new Date(now.getTime() - 28 * DAY_MS), now),
  };
}
