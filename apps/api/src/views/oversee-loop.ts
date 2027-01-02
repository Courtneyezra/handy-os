/**
 * Oversee's Loop read: the growth loop's eight stages with who runs each, this week's count from the
 * event record and the open cards of the kinds that stage's skill owns. It reads and decides nothing.
 * Who runs a stage comes from the skill register (`SKILLS.built`) and the one setting that switches
 * it, never from a list kept here. It reads no price: a job is named by its title alone. The route is
 * the desk's alone (`desk.view_all`); the founder's untouched share is added only for `business.manage`.
 */
import {
  cardKindOwner,
  GOOGLE_REVIEW_CARD_REASON,
  EXCEPTION_KINDS,
  LOOP_STAGES,
  OverseeLoop,
  SKILLS,
  type ExceptionKind,
  type LoopRunner,
  type OverseeLoopStage,
} from '@handy-os/contracts';
import { listOpenExceptions, readSkuAutoSendPolicy } from '@handy-os/desk';
import { schema, type BusinessScope } from '@handy-os/db';
import { can, type Principal } from '@handy-os/identity';
import {
  growthDraftingOn,
  readAllocationSettings,
  readOutreachEnabled,
  readReviewUrl,
} from '@handy-os/orchestration';
import { and, desc, eq, gte, inArray, isNotNull, sql, type SQL } from 'drizzle-orm';
import { weekStats } from './founder';
import { lastClosedWeek } from './london';

const { events, jobs, objectives } = schema;

const WEEK_MS = 7 * 86_400_000;
/** Jobs listed behind a count: the newest few, since the count itself is never capped. */
const LISTED_JOBS = 25;

type StageId = (typeof LOOP_STAGES)[number]['id'];

/** The event a stage is counted by, and any narrowing of it. A stage with no job (outreach) has none behind its count. */
const STAGE_EVENT: Record<StageId, { type: string; where?: SQL; jobless?: true }> = {
  outreach: { type: 'outreach.messaged', jobless: true },
  enquiry: { type: 'job.created' },
  quote: { type: 'quote.version_approved' },
  booking: { type: 'booking.confirmed' },
  job: { type: 'job.completed' },
  payment: { type: 'payment.received' },
  review: { type: 'agent.decided', where: sql`${events.payload}->>'tool' = 'ask_for_review'` },
  // A job whose customer already had an earlier one.
  repeat: {
    type: 'job.created',
    where: sql`exists (select 1 from ${jobs} j1 join ${jobs} j2
      on j2.business_id = j1.business_id and j2.customer_party_id = j1.customer_party_id
        and j2.id <> j1.id and j2.created_at < j1.created_at
      where j1.business_id = ${events.businessId} and j1.id = ${events.jobId})`,
  },
};

interface Switches {
  outreach: boolean;
  autoSend: boolean;
  placer: boolean;
  reviewLink: boolean;
  drafting: boolean;
}

function runnerOf(
  stage: (typeof LOOP_STAGES)[number],
  on: Switches,
): { runner: LoopRunner; because: string } {
  const skill = stage.skill;
  const entry = SKILLS[skill];
  const off = (why: string) => ({
    runner: { kind: 'off', skill } as const,
    because: `Switched off: ${why}.`,
  });
  if (stage.id === 'outreach' && !on.outreach) return off('outreach.enabled is off');
  if (stage.id === 'review' && !on.reviewLink) return off('no review link is set (aftercare.review_url)');
  if (stage.id === 'repeat' && !on.drafting) return off('growth.drafting is off');
  if (!entry.built)
    return {
      runner: { kind: 'rules' },
      because:
        stage.id === 'booking'
          ? `The ${skill} skill is not built; the rules run it, and allocation.strategy is ${
              on.placer ? 'on the placer' : 'as built'
            }.`
          : `The ${skill} skill is not built; the rules run it.`,
    };
  if (stage.id === 'quote' && !on.autoSend)
    return {
      runner: { kind: 'seat', seat: entry.seat },
      because: 'A person sends each quote: quoting.auto_send.enabled is off.',
    };
  return { runner: { kind: 'skill', skill }, because: `The ${skill} skill runs it.` };
}

export async function overseeLoop(
  scope: BusinessScope,
  principal: Principal,
  now: Date,
): Promise<OverseeLoop> {
  const since = new Date(now.getTime() - WEEK_MS);
  const on: Switches = {
    outreach: await readOutreachEnabled(scope),
    autoSend: (await readSkuAutoSendPolicy(scope)).enabled,
    placer: (await readAllocationSettings(scope)).strategy !== 'as_built',
    reviewLink: (await readReviewUrl(scope)) !== null,
    drafting: await growthDraftingOn(scope),
  };
  const open = await listOpenExceptions(scope);

  const raw = [];
  for (const stage of LOOP_STAGES) {
    const spec = STAGE_EVENT[stage.id];
    const match = and(
      eq(events.businessId, scope.businessId),
      eq(events.type, spec.type),
      ...(spec.where ? [spec.where] : []),
    );
    const [counted] = await scope.tx
      .select({ n: sql<number>`count(*)::int` })
      .from(events)
      .where(and(match, gte(events.occurredAt, since)));
    const weekRows = spec.jobless
      ? []
      : await scope.tx
          .select({ jobId: events.jobId })
          .from(events)
          .where(and(match, gte(events.occurredAt, since), isNotNull(events.jobId)))
          .orderBy(desc(events.occurredAt), desc(events.seq));
    const [last] = spec.jobless
      ? []
      : await scope.tx
          .select({ jobId: events.jobId, at: events.occurredAt })
          .from(events)
          .where(and(match, isNotNull(events.jobId)))
          .orderBy(desc(events.occurredAt), desc(events.seq))
          .limit(1);
    const cards = open.filter((c) => {
      // A low-star review's card belongs to the complaints seat, whatever skill owns held cards.
      if (c.reason === GOOGLE_REVIEW_CARD_REASON) return false;
      const owner = cardKindOwner(c.kind);
      return owner.skill === stage.skill;
    });
    raw.push({
      stage,
      count: counted?.n ?? 0,
      weekJobs: [...new Set(weekRows.map((r) => r.jobId!))].slice(0, LISTED_JOBS),
      cards: cards.length,
      cardJobs: [...new Set(cards.flatMap((c) => (c.jobId ? [c.jobId] : [])))].slice(0, LISTED_JOBS),
      last: last ? { jobId: last.jobId!, at: last.at } : null,
    });
  }

  const ids = [
    ...new Set(raw.flatMap((r) => [...r.weekJobs, ...r.cardJobs, ...(r.last ? [r.last.jobId] : [])])),
  ];
  const titles = new Map<string, string>();
  if (ids.length) {
    const rows = await scope.tx
      .select({ id: jobs.id, title: objectives.title })
      .from(jobs)
      .innerJoin(
        objectives,
        and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
      )
      .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.id, ids)));
    for (const r of rows) titles.set(r.id, r.title);
  }
  const line = (jobId: string) => ({ jobId, title: titles.get(jobId) ?? 'Job' });

  const stages: OverseeLoopStage[] = raw.map((r) => ({
    id: r.stage.id,
    label: r.stage.label,
    ...runnerOf(r.stage, on),
    weekCount: r.count,
    weekJobs: r.weekJobs.map(line),
    openCards: r.cards,
    cardJobs: r.cardJobs.map(line),
    lastJob: r.last ? { ...line(r.last.jobId), at: r.last.at.toISOString() } : null,
  }));

  const reaching: ExceptionKind[] = EXCEPTION_KINDS.filter((kind) => {
    const owner = cardKindOwner(kind);
    return owner.seat !== undefined || !SKILLS[owner.skill].built;
  });

  let untouched: OverseeLoop['untouched'] = null;
  if (can(principal, 'business.manage')) {
    const window = lastClosedWeek(now);
    const week = await weekStats(scope, window);
    untouched = {
      from: window.from,
      to: window.to,
      numerator: week.untouched.numerator,
      denominator: week.untouched.denominator,
      rate: week.untouched.rate,
    };
  }
  return OverseeLoop.parse({
    business: scope.businessId,
    stages,
    reachPerson: { count: reaching.length, of: EXCEPTION_KINDS.length, kinds: reaching },
    untouched,
  });
}
