/**
 * Oversee's work read: the commitment record, the jobs and the conversations of one business grouped by
 * the work itself. It reads and decides nothing: a state is worked out from the commitments and the
 * stage the record already holds, and a message counts as delivered only when its provider said so,
 * never because Handy sent it or a booking exists. The route is the desk's alone (`desk.view_all`).
 */
import {
  COMMITMENT_NEXT_ACTIONS,
  OverseeWork,
  SKILL_IDS,
  STAGE_SKILL,
  type JobStage,
  type OverseeWorkItem,
  type OverseeWorkState,
  type SkillId,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { readCommitments, type Commitment } from '@handy-os/orchestration';
import { and, desc, eq, inArray } from 'drizzle-orm';

const { jobs, objectives, parties, properties, conversations, turns } = schema;

/** The newest jobs read: older finished work is history, not oversight. */
export const OVERSEE_WORK_JOB_LIMIT = 300;
const CLOSED_COMMITMENT_LIMIT = 50;
const PEOPLE = ['owner', 'admin', 'operator'];
const ENDED: readonly JobStage[] = ['done', 'closed'];
const STOPPED: readonly JobStage[] = ['cancelled', 'not_serviceable'];
const STAGE_OF_LEAD = {
  enquiry: 'enquiry',
  scoping: 'enquiry',
  chat_scoping: 'enquiry',
  not_serviceable: 'enquiry',
  cancelled: 'enquiry',
  quoted: 'quoted',
  accepted: 'booked',
  scheduled: 'booked',
  in_progress: 'booked',
  verifying: 'booked',
  done: 'done',
  closed: 'done',
} as const satisfies Record<JobStage, 'enquiry' | 'quoted' | 'booked' | 'done'>;

const WHEN = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const SEAT_WORD: Record<string, string> = {
  'seat:calls': 'The calls seat',
  'seat:complaints': 'The complaints seat',
  'seat:night_duty': 'The night duty seat',
  'seat:outreach': 'The outreach seat',
  'seat:sign_offs': 'The sign-offs seat',
  rules: 'The rules',
};

const quote = (words: string) => `“${words.length > 110 ? `${words.slice(0, 107).trimEnd()}…` : words}”`;

function holderWord(row: Commitment): string {
  if (row.holderPartyId) return 'A person at the desk';
  return SEAT_WORD[row.holder] ?? `Handy · ${row.holder.replace(/_/g, ' ')}`;
}

/** The record that closed a commitment, in words. */
function evidenceWord(evidence: string | null): string {
  if (/^night_visit:[0-9a-f-]+:made_safe$/.test(evidence ?? '')) return 'The visit made the home safe';
  if (/^job:[0-9a-f-]+:closed_no_visit:\w+$/.test(evidence ?? '')) return 'Ben closed it with no visit';
  const resolved = /^card:[0-9a-f-]+:resolved:(\w+)$/.exec(evidence ?? '');
  return resolved ? `The card was resolved: ${resolved[1]!.replace(/_/g, ' ')}` : 'The record that closed it';
}

const waitsOnPerson = (row: Commitment) =>
  PEOPLE.includes(row.accountableRole) &&
  (Boolean(row.holderPartyId) || row.holder.startsWith('seat:')) &&
  !['waiting', 'paused', 'offline'].includes(row.state);

type Turn = typeof turns.$inferSelect;

function receiptOf(turn: Turn | undefined): OverseeWorkItem['receipt'] {
  if (!turn) return null;
  const last = turn.deliveryReceipts.at(-1);
  if (turn.deliveryReceipts.some((r) => r.status === 'delivered'))
    return {
      label: `Delivered on ${turn.deliveryReceipts.find((r) => r.status === 'delivered')!.channel}`,
      delivered: true,
    };
  if (last?.status === 'failed') return { label: `Failed on ${last.channel}`, delivered: false };
  if (last)
    return { label: `Accepted by the ${last.channel} provider; delivery not confirmed`, delivered: false };
  return {
    label: turn.status === 'pending' ? 'Waiting to be sent' : 'Sent; the provider has sent no receipt',
    delivered: false,
  };
}

function overviewOf(thread: readonly Turn[]): string[] {
  const said = thread.filter((t) => !t.redactedAt && t.body);
  const inbound = said.filter((t) => t.direction === 'inbound');
  const outbound = said.filter((t) => t.direction === 'outbound');
  const lines = [
    `${thread.length} messages: ${inbound.length} from the customer, ${outbound.length} from Handy.`,
  ];
  if (inbound[0]) lines.push(`Asked: ${quote(inbound[0].body)}`);
  if (inbound.length > 1) lines.push(`Latest from the customer: ${quote(inbound.at(-1)!.body)}`);
  lines.push(
    outbound.length ? `Handy last said: ${quote(outbound.at(-1)!.body)}` : 'Handy has not replied yet.',
  );
  return lines;
}

export async function overseeWork(scope: BusinessScope): Promise<OverseeWork> {
  const all = await readCommitments(scope);
  const closed = all
    .filter((row) => row.state === 'closed')
    .sort((a, b) => b.closedAt!.getTime() - a.closedAt!.getTime())
    .slice(0, CLOSED_COMMITMENT_LIMIT);
  const rows = [...all.filter((row) => row.state !== 'closed'), ...closed];
  const base = { business: scope.businessId };
  const jobRows = await scope.tx
    .select({
      id: jobs.id,
      stage: jobs.stage,
      customerPartyId: jobs.customerPartyId,
      createdAt: jobs.createdAt,
      closedAt: jobs.closedAt,
      title: objectives.title,
      name: parties.displayName,
      erasedAt: parties.erasedAt,
      postcode: properties.postcode,
    })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .innerJoin(parties, and(eq(parties.businessId, jobs.businessId), eq(parties.id, jobs.customerPartyId)))
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(eq(jobs.businessId, scope.businessId))
    .orderBy(desc(jobs.createdAt))
    .limit(OVERSEE_WORK_JOB_LIMIT);
  const jobById = new Map(jobRows.map((j) => [j.id, j]));
  const convos = await scope.tx
    .select({
      id: conversations.id,
      jobId: conversations.jobId,
      partyId: conversations.partyId,
      name: parties.displayName,
    })
    .from(conversations)
    .innerJoin(
      parties,
      and(eq(parties.businessId, conversations.businessId), eq(parties.id, conversations.partyId)),
    )
    .where(eq(conversations.businessId, scope.businessId));
  const convoOfJob = new Map<string, (typeof convos)[number]>();
  for (const c of convos) {
    if (c.jobId) convoOfJob.set(c.jobId, c);
  }
  const convoById = new Map(convos.map((c) => [c.id, c]));

  const missingJobs = [
    ...new Set(
      rows.flatMap((r) => {
        const id = r.jobId ?? (r.conversationId ? convoById.get(r.conversationId)?.jobId : null);
        return id && !jobById.has(id) ? [id] : [];
      }),
    ),
  ];
  if (missingJobs.length) {
    const more = await scope.tx
      .select({
        id: jobs.id,
        stage: jobs.stage,
        customerPartyId: jobs.customerPartyId,
        createdAt: jobs.createdAt,
        closedAt: jobs.closedAt,
        title: objectives.title,
        name: parties.displayName,
        erasedAt: parties.erasedAt,
        postcode: properties.postcode,
      })
      .from(jobs)
      .innerJoin(
        objectives,
        and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
      )
      .innerJoin(parties, and(eq(parties.businessId, jobs.businessId), eq(parties.id, jobs.customerPartyId)))
      .leftJoin(
        properties,
        and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)),
      )
      .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.id, missingJobs)));
    for (const j of more) jobById.set(j.id, j);
  }

  // A conversation about a job is part of that job's work, not a second piece of work.
  const subjectOf = (row: Commitment) =>
    row.jobId ??
    (row.conversationId && convoById.get(row.conversationId)?.jobId) ??
    row.conversationId ??
    row.homeVisitId!;
  const wanted = new Set<string>(rows.flatMap((r) => (r.conversationId ? [r.conversationId] : [])));
  for (const j of jobById.values()) {
    const c = convoOfJob.get(j.id);
    if (c) wanted.add(c.id);
  }
  const threadRows = wanted.size
    ? await scope.tx
        .select()
        .from(turns)
        .where(and(eq(turns.businessId, scope.businessId), inArray(turns.conversationId, [...wanted])))
        .orderBy(turns.occurredAt)
    : [];
  const threads = new Map<string, Turn[]>();
  for (const t of threadRows) threads.set(t.conversationId, [...(threads.get(t.conversationId) ?? []), t]);

  const subjectIds = new Set<string>([...jobById.keys(), ...rows.map(subjectOf)]);
  const items: OverseeWorkItem[] = [];
  for (const id of subjectIds) {
    const mine = rows.filter((r) => subjectOf(r) === id);
    const job = jobById.get(id);
    if (!job && !mine.length) continue;
    const kind: OverseeWorkItem['kind'] = job ? 'job' : mine[0]!.conversationId ? 'chat' : 'visit';
    const convo = job ? convoOfJob.get(id) : convoById.get(id);
    const thread = convo ? (threads.get(convo.id) ?? []) : [];
    const lastTurn = thread.at(-1);
    const lastOut = [...thread].reverse().find((t) => t.direction === 'outbound');
    const open = mine
      .filter((r) => r.state !== 'closed')
      .sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime());
    const shut = mine
      .filter((r) => r.state === 'closed')
      .sort((a, b) => b.closedAt!.getTime() - a.closedAt!.getTime());

    let state: OverseeWorkState;
    if (open.length) {
      state = open.some(waitsOnPerson)
        ? 'needs_person'
        : open.some((r) => r.state === 'paused' || r.state === 'offline')
          ? 'stopped'
          : open.some((r) => r.state === 'waiting')
            ? 'waiting'
            : open.some(
                  (r) =>
                    (SKILL_IDS as readonly string[]).includes(r.holder) &&
                    ['taken', 'held'].includes(r.state),
                )
              ? 'running'
              : 'queued';
    } else if (job && STOPPED.includes(job.stage)) state = 'stopped';
    else if (job ? ENDED.includes(job.stage) : shut.length > 0) state = 'done';
    else state = lastTurn?.direction === 'inbound' ? 'queued' : 'waiting';

    const stageSkill: SkillId | null = job ? STAGE_SKILL[job.stage] : kind === 'chat' ? 'scoping' : null;
    const heldBySkill = open.find((r) => (SKILL_IDS as readonly string[]).includes(r.holder));
    const skill =
      state === 'done' || state === 'stopped'
        ? null
        : ((heldBySkill?.holder as SkillId | undefined) ?? stageSkill);

    const nextRow = open[0];
    const lastClosed = shut[0];
    const doneAt = lastClosed?.closedAt;
    const outAt = lastOut?.occurredAt;
    const doneBy =
      outAt && (!doneAt || outAt > doneAt)
        ? `${lastOut!.approver?.startsWith('party:') ? 'A person at the desk' : 'Handy'} sent a message, ${WHEN.format(outAt)}`
        : lastClosed
          ? `${evidenceWord(lastClosed.closingEvidence)}, ${WHEN.format(doneAt!)}`
          : null;

    const lastUpdate = new Date(
      Math.max(
        ...[
          ...mine.map((r) => r.updatedAt.getTime()),
          lastTurn?.occurredAt.getTime() ?? 0,
          job?.closedAt?.getTime() ?? 0,
          job?.createdAt.getTime() ?? 0,
        ],
      ),
    );
    const nextStep = nextRow
      ? COMMITMENT_NEXT_ACTIONS[nextRow.nextActionId as keyof typeof COMMITMENT_NEXT_ACTIONS]
      : state === 'done'
        ? 'Nothing: the work is over'
        : state === 'stopped'
          ? 'Nothing until it is restarted'
          : state === 'queued'
            ? 'Handy reads the customer’s message'
            : 'Waiting for the next event on the record';
    const closes = nextRow
      ? nextRow.nextActionId === 'call_back'
        ? 'The call is recorded on the card'
        : 'The card is resolved'
      : state === 'done' && lastClosed
        ? evidenceWord(lastClosed.closingEvidence)
        : state === 'done'
          ? 'The job reached its final stage'
          : 'Its stage reaches done, or a new step opens';

    const isLead = Boolean(convo) || kind === 'chat';
    const name = job ? (job.erasedAt ? null : job.name) : (convo?.name ?? null);
    items.push({
      id,
      kind,
      title: job?.title ?? (kind === 'chat' ? 'Conversation' : 'Home visit'),
      person: name,
      place: job?.postcode?.split(' ')[0] ?? null,
      skill,
      state,
      lastUpdate: lastUpdate.toISOString(),
      nextStep,
      dueLabel: nextRow
        ? `${nextRow.dueBasis === 'agreed' ? 'Promised for' : 'Review by'} ${WHEN.format(nextRow.dueAt)}`
        : null,
      closes,
      doneBy,
      nextHolder: nextRow ? holderWord(nextRow) : null,
      steps: mine.map((r) => ({
        label: COMMITMENT_NEXT_ACTIONS[r.nextActionId as keyof typeof COMMITMENT_NEXT_ACTIONS],
        holder: holderWord(r),
        state:
          r.state === 'closed'
            ? 'Closed'
            : r.state === 'waiting'
              ? 'Waiting'
              : r.state === 'open'
                ? 'Open'
                : 'Taken',
        dueLabel: r.state === 'closed' ? null : WHEN.format(r.dueAt),
        closedBy: r.state === 'closed' ? evidenceWord(r.closingEvidence) : null,
      })),
      lead: isLead
        ? {
            overview: thread.length ? overviewOf(thread) : ['No messages yet.'],
            stage: job ? STAGE_OF_LEAD[job.stage] : 'enquiry',
          }
        : null,
      receipt: receiptOf(lastOut),
    });
  }

  items.sort((a, b) => b.lastUpdate.localeCompare(a.lastUpdate));
  const live = items.filter((i) => i.state !== 'done' && i.state !== 'stopped');
  const work = {
    ...base,
    activeSkills: SKILL_IDS.filter((s) => live.some((i) => i.skill === s)),
    needsPerson: items.filter((i) => i.state === 'needs_person').length,
    items,
  };
  return OverseeWork.parse(work);
}
