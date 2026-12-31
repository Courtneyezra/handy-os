/**
 * Oversee's read: the commitment record as the screen-view contract (`ScreenView`, contracts'
 * `screen-view.ts`), checked against the viewer's own projection before it leaves.
 *
 * The desk's seats (owner, admin, operator) read every commitment of the business. Any other role
 * reads only the commitments it holds itself, and its view carries no price: the adapter reads no
 * money, labels every subject with fixed words, and drops the closing evidence, so the role check
 * (`checkScreenView`) has nothing to refuse. The route is the desk's alone (`desk.view_all`); the
 * restricted path stays here so a later seat cannot be given a view that shows a price.
 */
import {
  checkScreenView,
  COMMITMENT_NEXT_ACTIONS,
  NO_PRICE_ROLES,
  ROLES,
  type Role,
  type ScreenObligation,
  type ScreenSubject,
  type ScreenView,
  type SubjectRef,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import type { Principal } from '@handy-os/identity';
import { readCommitments, toScreenObligation, type Commitment } from '@handy-os/orchestration';
import { and, eq, inArray } from 'drizzle-orm';

const { jobs, objectives } = schema;

/** How many closed commitments the Closed filter reads: the latest ones, never the whole history. */
export const OVERSEE_CLOSED_LIMIT = 50;

const DESK_ROLES: readonly Role[] = ['owner', 'admin', 'operator'];

export const ZONE_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export const SUBJECT_WORD = { job: 'Job', chat: 'Conversation', visit: 'Home visit' } as const;
export const ACCOUNTABLE_WORD: Partial<Record<Role, string>> = {
  owner: 'The founder',
  admin: 'The desk',
  operator: 'The desk',
};

/** A due time in words that keep an agreed time apart from the desk's own review target. */
export function dueLabelOf(row: Commitment): string {
  const when = ZONE_TIME.format(row.dueAt);
  return row.dueBasis === 'agreed' ? `Promised for ${when}` : `Review by ${when}`;
}

export function subjectOf(row: Commitment): {
  ref: SubjectRef;
  kind: ScreenSubject['kind'];
  word: keyof typeof SUBJECT_WORD;
} {
  if (row.jobId) return { ref: { business: row.businessId, id: row.jobId }, kind: 'job', word: 'job' };
  if (row.conversationId)
    return { ref: { business: row.businessId, id: row.conversationId }, kind: 'chat', word: 'chat' };
  return { ref: { business: row.businessId, id: row.homeVisitId! }, kind: 'visit', word: 'visit' };
}

export async function jobTitles(scope: BusinessScope, ids: readonly string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await scope.tx
    .select({ jobId: jobs.id, title: objectives.title })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.id, [...ids])));
  return new Map(rows.map((r) => [r.jobId, r.title]));
}

/** The role whose view the person asks for: the most trusted one they hold. */
export const roleOf = (principal: Pick<Principal, 'roles'>): Role =>
  ROLES.find((r) => principal.roles.includes(r))!;

export async function overseeView(
  scope: BusinessScope,
  principal: Pick<Principal, 'partyId' | 'roles'>,
): Promise<ScreenView> {
  const role = roleOf(principal);
  const all = await readCommitments(scope);
  const seesAll = DESK_ROLES.includes(role);
  const mine = all.filter((row) => seesAll || row.holderPartyId === principal.partyId);
  const closed = mine
    .filter((row) => row.state === 'closed')
    .sort((a, b) => b.closedAt!.getTime() - a.closedAt!.getTime())
    .slice(0, OVERSEE_CLOSED_LIMIT);
  const rows = [...mine.filter((row) => row.state !== 'closed'), ...closed];

  const restricted = NO_PRICE_ROLES.includes(role);
  const titles = restricted
    ? new Map<string, string>()
    : await jobTitles(scope, [...new Set(rows.flatMap((r) => (r.jobId ? [r.jobId] : [])))]);

  const subjects = new Map<string, ScreenSubject>();
  const obligations: ScreenObligation[] = rows.map((row) => {
    const { ref, kind, word } = subjectOf(row);
    if (!subjects.has(ref.id))
      subjects.set(ref.id, {
        ...ref,
        kind,
        label: (kind === 'job' && titles.get(ref.id)) || SUBJECT_WORD[word],
        facts: {},
      });
    const base = toScreenObligation(row);
    const { closingEvidence, ...open } = base;
    return {
      ...open,
      ...(closingEvidence && !restricted ? { closingEvidence } : {}),
      accountableLabel: ACCOUNTABLE_WORD[row.accountableRole] ?? row.accountableRole,
      dueLabel: dueLabelOf(row),
    };
  });

  const view: ScreenView = {
    surface: 'desk',
    role,
    business: scope.businessId,
    subjects: [...subjects.values()],
    obligations,
  };
  // The projection is worked out from the viewer and the rows, not from the view: what the role may
  // read, and for a restricted role the only words it may be shown.
  const checked = checkScreenView(view, {
    business: scope.businessId,
    role,
    readable: [...new Map(rows.map((r) => [subjectOf(r).ref.id, subjectOf(r).ref])).values()],
    approvedCopy: [...Object.values(SUBJECT_WORD), ...Object.values(COMMITMENT_NEXT_ACTIONS)],
  });
  if (!checked.ok)
    throw new Error(
      `the oversee view is refused: ${checked.issues.map((i) => `${i.code} at ${i.at}`).join('; ')}`,
    );
  return checked.view;
}
