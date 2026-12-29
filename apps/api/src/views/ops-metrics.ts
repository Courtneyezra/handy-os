/**
 * The ops console's metrics (PRD.md section 10, WP9), counted from the event record alone,
 * but for the list of jobs nobody could take, read from the open jobs' unsent prices as they stand.
 *
 * Every figure is a reading of `events`, reconciled against the raw log in ops-metrics.test.ts.
 * Later outcomes can update a closed week's conversion and gate-precision figures.
 * A week is the last Monday-to-Sunday that has closed in London; working time
 * is office hours (@handy-os/scheduling). A figure the record cannot count yet is unavailable with
 * the reason, never guessed.
 *
 * The words below are the PRD's, made exact:
 *
 *   lead                 a customer's inbound message or call after a week with none from them: the
 *                        same rule as the desk's speed to lead (speed-to-lead.ts), keyed on the person
 *   quote sent           the first `turn.sent` of the quote link's turn about the job
 *                        (@handy-os/quoting deliverApprovedQuote): `system.quote`, or the operator's own
 *                        where they hold the conversation
 *   time to quote sent   the lead that started before the quote was sent, to the quote sent, in working
 *                        minutes; the median over the quotes first sent in the week
 *   callback time        a lead to Ben's first call attempt (`bridge.opened` outbound with no job: the
 *                        desk's call, not a handyman's), in working minutes; the median over the leads
 *                        that started in the week, with the share called within 15
 *   gate precision       readGatePrecision; definition owned by packages/domain/README.md
 *   unedited-send rate   of the quotes whose first approval by a person fell in the week and that had a
 *                        draft written by the system or an agent, the share approved as drafted: the
 *                        drafted version itself, inside the envelope, with no time changed on it
 *   offer acceptance     of the jobs whose first offer was made in the week and has been answered, the
 *                        share that first offer accepted (not declined, not timed out)
 *   quote-to-booking     of the jobs whose quote was first sent in the week, the share with a paid
 *                        checkout (`checkout.paid`, the deposit) after it
 *   messages per case    the desk agent's messages (`agent.desk` turns) to the customer from the lead
 *                        to the quote sent, a mean over the quotes first sent in the week
 *   exceptions per week  exceptions raised in the week that are not complaints
 */
import {
  GATE_TAXONOMY,
  isRole,
  type Role,
  OPS_METRIC_KEYS,
  type OpsMetric,
  type OpsMetricKey,
  type OpsMetricsView,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { readGatePrecision } from '@handy-os/desk';
import type { GatePrecisionTally } from '@handy-os/domain';
import { can } from '@handy-os/identity';
import { allocationWeek, jobsNobodyCouldTake } from '@handy-os/orchestration';
import { OFFICE_HOURS, workingMillisBetween } from '@handy-os/scheduling';
import { and, asc, eq, gte, inArray, lt, or } from 'drizzle-orm';
import { lastClosedWeek, previousWeek, type DateWindow } from './london';

const { events } = schema;

const DAY_MS = 24 * 60 * 60_000;
/** A lead is an inbound after this long with none from the same person. */
export const LEAD_GAP_MS = 7 * DAY_MS;
/** The callback target, in working minutes (PRD.md section 2, confirmed tension 3). */
export const CALLBACK_TARGET_MINUTES = 15;
/** How many closed weeks the trend shows, ending with the last one. */
export const TREND_WEEKS = 6;
/** How far before the trend's first week the record is read, for the leads its quotes began from. */
const LOOKBACK_MS = 60 * DAY_MS;

/** The event types the metrics read. Nothing else is loaded. */
export const METRIC_EVENT_TYPES = [
  'role.assigned',
  'role.revoked',
  'turn.recorded',
  'turn.sent',
  'call.recorded',
  'bridge.opened',
  'quote.version_drafted',
  'quote.version_approved',
  'quote.estimate_adjusted',
  'offer.made',
  'offer.responded',
  'checkout.paid',
  'exception.raised',
] as const;

/** One event as the metrics read it. */
export interface MetricEvent {
  seq: number;
  type: string;
  actor: string;
  subjectId: string;
  jobId: string | null;
  partyId: string | null;
  payload: Record<string, unknown>;
  occurredAt: Date;
}

const LABELS: Record<OpsMetricKey, { label: string; unit: OpsMetric['unit']; target: string }> = {
  time_to_quote_sent: {
    label: 'Time to quote sent',
    unit: 'working_minutes',
    target: 'Under 2 working hours, median',
  },
  callback_time: {
    label: 'Callback time',
    unit: 'working_minutes',
    target: 'Under 15 minutes for 90% of leads',
  },
  gate_precision: {
    label: 'Gate precision',
    unit: 'share',
    target: 'Rising week on week; baseline set in week two',
  },
  unedited_send_rate: {
    label: 'Unedited-send rate',
    unit: 'share',
    target: 'Baseline in week two; promotion at 90% over 100 reviewed cases',
  },
  offer_acceptance: { label: 'Offer acceptance', unit: 'share', target: 'Above 60%' },
  quote_to_booking: {
    label: 'Quote-to-booking conversion',
    unit: 'share',
    target: 'At or above the current manual rate',
  },
  messages_per_case: {
    label: 'Messages per case',
    unit: 'per_case',
    target: 'Falling as the taxonomy tightens',
  },
  exceptions_per_week: {
    label: 'Exceptions per week',
    unit: 'count',
    target: 'Falling; a rising count is a demotion signal',
  },
};

const median = (xs: readonly number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

const within = (at: Date, w: DateWindow) => at >= w.start && at < w.end;
const workingMinutes = (from: Date, to: Date) =>
  Math.floor(workingMillisBetween(from, to, OFFICE_HOURS) / 60_000);
const isPerson = (actor: string) => actor.startsWith('party:');

function metric(
  key: OpsMetricKey,
  figure: { value: number | null; numerator?: number | null; denominator?: number | null; detail?: string },
): OpsMetric {
  return {
    key,
    ...LABELS[key],
    available: true,
    value: figure.value,
    numerator: figure.numerator ?? null,
    denominator: figure.denominator ?? null,
    detail: figure.detail ?? null,
    reason: null,
  };
}

const share = (numerator: number, denominator: number) => ({
  value: denominator ? numerator / denominator : null,
  numerator,
  denominator,
});

/** What the record says, read once and shared by every week. */
interface Facts {
  /** Lead starts per person, oldest first. */
  leads: Map<string, Date[]>;
  /** Each job's quote sent: when, and to whom. */
  sent: Map<string, { at: Date; partyId: string | null }>;
  /** The desk agent's messages per person, oldest first. */
  agentMessages: Map<string, Date[]>;
  /** Ben's call attempts per person, oldest first. */
  benCalls: Map<string, Date[]>;
  /** Per quote, the first approval by a person, and whether it was the AI draft approved as drafted. */
  approvals: Array<{ at: Date; unedited: boolean }>;
  /** Per job, its first offer: when it was made, and its first answer. */
  firstOffers: Array<{ at: Date; response: string | null }>;
  /** When each job's deposit was first paid. */
  paid: Map<string, Date>;
  /** Exceptions raised, with their kind. */
  exceptions: Array<{ at: Date; complaintCaused: boolean }>;
}

const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

/** The facts the metrics read, from the events in the order they were recorded. */
export function factsOf(rows: readonly MetricEvent[]): Facts {
  const ordered = [...rows].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.seq - b.seq);
  const inbound = new Map<string, Date[]>();
  const roles = new Map<string, Map<string, Role>>();
  const eligible = (partyId: string) => {
    const principal = { businessId: '', partyId, roles: [...(roles.get(partyId)?.values() ?? [])] };
    return !can(principal, 'desk.view_all') && !can(principal, 'offers.respond');
  };
  const quoteTurns = new Map<string, { jobId: string; partyId: string | null }>();
  const agentMessages = new Map<string, Date[]>();
  const agentTurns = new Map<string, string>();
  const benCalls = new Map<string, Date[]>();
  const sent = new Map<string, { at: Date; partyId: string | null }>();
  const drafts = new Map<string, { quoteId: string; byPerson: boolean }>();
  const aiDraftedQuotes = new Set<string>();
  const adjusted = new Set<string>();
  const approvedQuotes = new Set<string>();
  const approvals: Facts['approvals'] = [];
  const firstOfferOfJob = new Map<string, { offerId: string; at: Date }>();
  const responses = new Map<string, string>();
  const paid = new Map<string, Date>();
  const exceptions: Facts['exceptions'] = [];

  for (const e of ordered) {
    const p = e.payload;
    switch (e.type) {
      case 'role.assigned': {
        if (typeof p.partyId !== 'string' || !isRole(p.role)) break;
        const assigned = roles.get(p.partyId) ?? new Map<string, Role>();
        assigned.set(e.subjectId, p.role);
        roles.set(p.partyId, assigned);
        break;
      }
      case 'role.revoked':
        if (typeof p.partyId === 'string') roles.get(p.partyId)?.delete(e.subjectId);
        break;
      case 'turn.recorded': {
        if (p.direction === 'inbound' && e.partyId && eligible(e.partyId))
          push(inbound, e.partyId, e.occurredAt);
        if (p.direction === 'outbound' && p.sender === 'agent.desk' && e.partyId)
          agentTurns.set(e.subjectId, e.partyId);
        const jobId = (p.jobId as string | undefined) ?? e.jobId;
        // Ben sends a quote as himself where he has taken the conversation over.
        const link =
          p.sender === 'system.quote' || (p.sender === 'desk.human_reply' && p.quoteVersionId !== undefined);
        if (p.direction === 'outbound' && link && jobId)
          quoteTurns.set(e.subjectId, { jobId, partyId: e.partyId });
        break;
      }
      case 'turn.sent': {
        const partyId = agentTurns.get(e.subjectId);
        if (partyId) {
          push(agentMessages, partyId, e.occurredAt);
          agentTurns.delete(e.subjectId);
        }
        const quote = quoteTurns.get(e.subjectId);
        if (quote && !sent.has(quote.jobId))
          sent.set(quote.jobId, { at: e.occurredAt, partyId: quote.partyId });
        break;
      }
      case 'call.recorded':
        if (p.direction === 'inbound' && e.partyId && eligible(e.partyId))
          push(inbound, e.partyId, e.occurredAt);
        break;
      case 'bridge.opened':
        if (p.direction === 'outbound' && !e.jobId && e.partyId) push(benCalls, e.partyId, e.occurredAt);
        break;
      case 'quote.version_drafted': {
        const byPerson = isPerson(e.actor);
        drafts.set(e.subjectId, { quoteId: p.quoteId as string, byPerson });
        if (!byPerson) aiDraftedQuotes.add(p.quoteId as string);
        break;
      }
      case 'quote.estimate_adjusted':
        adjusted.add(p.quoteVersionId as string);
        break;
      case 'quote.version_approved': {
        const quoteId = p.quoteId as string;
        if (!isPerson(e.actor) || approvedQuotes.has(quoteId) || !aiDraftedQuotes.has(quoteId)) break;
        approvedQuotes.add(quoteId);
        const draft = drafts.get(e.subjectId);
        approvals.push({
          at: e.occurredAt,
          unedited:
            draft !== undefined && !draft.byPerson && p.envelope === 'inside' && !adjusted.has(e.subjectId),
        });
        break;
      }
      case 'offer.made': {
        const jobId = p.jobId as string;
        if (!firstOfferOfJob.has(jobId))
          firstOfferOfJob.set(jobId, { offerId: e.subjectId, at: e.occurredAt });
        break;
      }
      case 'offer.responded':
        if (!responses.has(e.subjectId)) responses.set(e.subjectId, p.response as string);
        break;
      case 'checkout.paid':
        if (e.jobId && !paid.has(e.jobId)) paid.set(e.jobId, e.occurredAt);
        break;
      case 'exception.raised':
        exceptions.push({
          at: e.occurredAt,
          complaintCaused:
            p.kind === 'complaint' ||
            (p.kind === 'escalation' &&
              (p.reason === 'complaint' ||
                (Array.isArray(p.escalations) && p.escalations.includes('complaint')))),
        });
        break;
    }
  }

  const leads = new Map<string, Date[]>();
  for (const [partyId, ats] of inbound) {
    let last: Date | null = null;
    for (const at of ats) {
      if (!last || at.getTime() - last.getTime() >= LEAD_GAP_MS) push(leads, partyId, at);
      last = at;
    }
  }
  return {
    leads,
    sent,
    agentMessages,
    benCalls,
    approvals,
    firstOffers: [...firstOfferOfJob.values()].map((o) => ({
      at: o.at,
      response: responses.get(o.offerId) ?? null,
    })),
    paid,
    exceptions,
  };
}

/** The lead a quote was sent on: the last that started at or before it. */
const leadBefore = (facts: Facts, partyId: string | null, at: Date): Date | null => {
  if (!partyId) return null;
  let found: Date | null = null;
  for (const start of facts.leads.get(partyId) ?? []) if (start <= at) found = start;
  return found;
};

/** The metrics over one closed week. */
export function metricsFor(facts: Facts, w: DateWindow, gate: GatePrecisionTally): OpsMetric[] {
  const quotes = [...facts.sent.entries()].filter(([, s]) => within(s.at, w));
  const toQuote: number[] = [];
  const perCase: number[] = [];
  for (const [, s] of quotes) {
    const lead = leadBefore(facts, s.partyId, s.at);
    if (!lead) continue;
    toQuote.push(workingMinutes(lead, s.at));
    perCase.push((facts.agentMessages.get(s.partyId!) ?? []).filter((at) => at >= lead && at <= s.at).length);
  }

  const callbacks: number[] = [];
  let callbackLeads = 0;
  for (const [partyId, starts] of facts.leads)
    for (const [i, start] of starts.entries()) {
      if (!within(start, w)) continue;
      const next = starts[i + 1];
      const call = (facts.benCalls.get(partyId) ?? []).find((at) => at >= start && (!next || at < next));
      callbackLeads++;
      if (call) callbacks.push(workingMinutes(start, call));
    }
  const onTime = callbacks.filter((m) => m <= CALLBACK_TARGET_MINUTES).length;

  const approvals = facts.approvals.filter((a) => within(a.at, w));
  const offers = facts.firstOffers.filter((o) => within(o.at, w) && o.response !== null);
  const booked = quotes.filter(([jobId, s]) => {
    const at = facts.paid.get(jobId);
    return at !== undefined && at >= s.at;
  });

  return [
    metric('time_to_quote_sent', { value: median(toQuote), denominator: toQuote.length }),
    metric('callback_time', {
      value: median(callbacks),
      numerator: onTime,
      denominator: callbackLeads,
      detail: callbackLeads
        ? `${Math.round((onTime / callbackLeads) * 100)}% within ${CALLBACK_TARGET_MINUTES} working minutes; median from ${callbacks.length} callbacks`
        : undefined,
    }),
    metric('gate_precision', {
      value: gate.precision,
      numerator: gate.precise,
      denominator: gate.passes,
      ...(gate.passes ? {} : { detail: 'No data yet' }),
    }),
    metric('unedited_send_rate', share(approvals.filter((a) => a.unedited).length, approvals.length)),
    metric('offer_acceptance', share(offers.filter((o) => o.response === 'accepted').length, offers.length)),
    metric('quote_to_booking', share(booked.length, quotes.length)),
    metric('messages_per_case', {
      value: perCase.length ? perCase.reduce((a, b) => a + b, 0) / perCase.length : null,
      numerator: perCase.reduce((a, b) => a + b, 0),
      denominator: perCase.length,
    }),
    metric('exceptions_per_week', {
      value: facts.exceptions.filter((x) => within(x.at, w) && !x.complaintCaused).length,
    }),
  ];
}

/** The closed weeks the view shows, oldest first, ending with the last one. */
export function trendWeeks(now: Date, weeks = TREND_WEEKS): DateWindow[] {
  const out = [lastClosedWeek(now)];
  while (out.length < weeks) out.unshift(previousWeek(out[0]!));
  return out;
}

/** The business's metric events from `since` up to `until`, in the order they were recorded. */
export async function readMetricEvents(
  scope: BusinessScope,
  since: Date,
  until: Date,
): Promise<MetricEvent[]> {
  const rows = await scope.tx
    .select({
      seq: events.seq,
      type: events.type,
      actor: events.actor,
      subjectId: events.subjectId,
      jobId: events.jobId,
      partyId: events.partyId,
      payload: events.payload,
      occurredAt: events.occurredAt,
    })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        inArray(events.type, [...METRIC_EVENT_TYPES]),
        or(inArray(events.type, ['role.assigned', 'role.revoked']), gte(events.occurredAt, since)),
        lt(events.occurredAt, until),
      ),
    )
    .orderBy(asc(events.seq));
  return rows.map((row) => ({ ...row, payload: row.payload as Record<string, unknown> }));
}

export async function opsMetrics(scope: BusinessScope, now: Date): Promise<OpsMetricsView> {
  const weeks = trendWeeks(now);
  const facts = factsOf(
    await readMetricEvents(scope, new Date(weeks[0]!.start.getTime() - LOOKBACK_MS), now),
  );
  const trend = [];
  for (const w of weeks) {
    const gate = await readGatePrecision(scope, {
      from: w.start,
      to: w.end,
      minorEditMaxTotalChange: GATE_TAXONOMY.minorEditMaxTotalChange,
    });
    trend.push({ w, metrics: metricsFor(facts, w, gate.overall) });
  }
  const last = trend.at(-1)!;
  const allocationWeeks = [];
  for (const { w } of trend) {
    const week = await allocationWeek(scope, { start: w.start, end: w.end }, now);
    allocationWeeks.push({
      from: w.from,
      to: w.to,
      strategy: week.strategy,
      values: Object.fromEntries(week.measures.map((m) => [m.key, m.value])),
    });
  }
  return {
    week: { from: last.w.from, to: last.w.to },
    metrics: last.metrics,
    nobodyCouldTake: await jobsNobodyCouldTake(scope, now),
    allocation: await allocationWeek(scope, { start: last.w.start, end: last.w.end }, now),
    allocationTrend: allocationWeeks,
    trend: trend.map(({ w, metrics }) => ({
      from: w.from,
      to: w.to,
      values: Object.fromEntries(
        OPS_METRIC_KEYS.map((key) => [key, metrics.find((m) => m.key === key)?.value ?? null]),
      ) as Record<OpsMetricKey, number | null>,
    })),
  };
}
