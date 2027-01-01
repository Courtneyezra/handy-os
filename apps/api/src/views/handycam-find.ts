/**
 * A job's latest find as HandyCam draws it, built as the screen contract's view and layout for the
 * handyman's role. Both are checked against a projection the server owns before they leave: a view
 * that carries a price fact, a layout with a price block, or copy the role was not approved for is
 * refused, never sent. The find the view is built from (`HandycamRead`) has no money field, so the
 * refusal is a second lock, not the only one.
 */
import {
  checkScreenView,
  checkViewSpec,
  type HandycamFind,
  type HandycamFindView,
  type ScreenObligation,
  type ScreenSubject,
  type ScreenView,
  type TrustedProjection,
  type ViewSpec,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import {
  handycamFindOf,
  readHandycamEnabled,
  type HandycamRead,
  type HandycamStage,
} from '@handy-os/orchestration';
import { and, eq, isNull } from 'drizzle-orm';
import { loadJobs } from './jobs';

const { assignments } = schema;

/** Thrown when a view or layout fails the role check; the route answers a server fault and sends nothing. */
export class HandycamViewRefused extends Error {
  constructor(readonly issues: readonly { code: string; at: string }[]) {
    super(`the HandyCam view is refused: ${issues.map((i) => `${i.code} at ${i.at}`).join('; ')}`);
  }
}

interface StageWords {
  lead: string;
  accent: string;
  sub: string;
  accountable: string;
  due?: string;
  next: string;
  closing: string;
  state: ScreenObligation['state'];
  note?: string;
  actions: { id: string; label: string; quiet?: boolean }[];
}

const CARRY_ON = 'Carry on with the agreed work';

/** Every word the screen says that is not the handyman's own or a line of his job. */
const WORDS: Record<HandycamStage, StageWords> = {
  pricing: {
    lead: 'Handy is reading it.',
    accent: 'Carry on.',
    sub: 'Agreed work carries on while it is priced.',
    accountable: 'Handy',
    next: CARRY_ON,
    closing: 'Handy’s read for you to confirm',
    state: 'waiting',
    note: 'Nothing changes until the customer says yes.',
    actions: [],
  },
  asking: {
    lead: 'One thing first.',
    accent: 'Answer Handy.',
    sub: 'It needs your answer before it can price the work.',
    accountable: 'You, on site',
    next: 'Answer Handy’s questions',
    closing: 'Handy’s read for you to confirm',
    state: 'open',
    actions: [],
  },
  read: {
    lead: 'Is this right?',
    accent: 'Check the changes.',
    sub: 'Confirm Handy’s read before it goes to the customer.',
    accountable: 'You, on site',
    due: 'Confirm before you leave site',
    next: 'Confirm the changes, or record again',
    closing: 'The customer’s approval',
    state: 'open',
    actions: [
      { id: 'confirm', label: 'Confirm and send' },
      { id: 'again', label: 'Record again', quiet: true },
    ],
  },
  waiting: {
    lead: 'Sent to the customer.',
    accent: 'Carry on.',
    sub: 'Only the changed lines wait.',
    accountable: 'Customer answers, Ben follows up',
    next: CARRY_ON,
    closing: 'The customer’s yes or no',
    state: 'waiting',
    note: 'Do not start the changed lines until they are approved.',
    actions: [{ id: 'back', label: 'Back to Today', quiet: true }],
  },
  approved: {
    lead: 'Approved.',
    accent: 'Do the extra work.',
    sub: 'The customer said yes to the changes.',
    accountable: 'You, on site',
    next: 'Do the changed lines with the agreed ones',
    closing: 'Your after photos of each line',
    state: 'approved',
    actions: [{ id: 'go', label: 'Back to the job' }],
  },
  declined: {
    lead: 'Declined.',
    accent: 'Agreed work stands.',
    sub: 'The customer left out the changes.',
    accountable: 'You, on site',
    next: 'Finish the agreed work as booked',
    closing: 'Your after photos of the agreed lines',
    state: 'declined',
    actions: [{ id: 'go', label: 'Back to the job' }],
  },
};

const BEN_CHECKING = 'Ben is checking it.';
const LABEL = 'HandyCam';
const SCOPE_LABEL = 'Extra or changed work';

/** Time on site as the screen says it, such as "About 1 hr 30 min". Never money. */
export function aboutTime(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `About ${[hours ? `${hours} hr` : '', rest ? `${rest} min` : ''].filter(Boolean).join(' ') || '0 min'}`;
}

function madeOf(find: HandycamRead): string | undefined {
  const changed = find.lines.filter((line) => line.changed);
  if (find.stage === 'pricing' || find.stage === 'asking' || !changed.length) return undefined;
  const titles = changed.map((line) => line.title).join('; ');
  return changed.length === 1
    ? `Handy read one change: ${titles}.`
    : `Handy read ${changed.length} changes: ${titles}.`;
}

export interface HandycamScreen {
  view: ScreenView;
  spec: ViewSpec;
  /** The copy the handyman's role is approved to see here: fixed words and what comes from his own job. */
  approvedCopy: string[];
  /** The subjects he may read, named from the job and the find, never from the view. */
  readable: { business: string; id: string }[];
}

/** The view and layout of a find for the handyman `partyId`, with the copy approved for them. */
export function handycamScreen(
  find: HandycamRead,
  ctx: { businessId: string; partyId: string; jobId: string; jobTitle: string },
): HandycamScreen {
  const words = WORDS[find.stage];
  const made = madeOf(find);
  const note = find.stage === 'pricing' && find.withBen ? BEN_CHECKING : words.note;
  const items = find.lines.map((line) => ({
    id: line.id,
    title: line.title,
    ...(line.detail ? { detail: line.detail } : {}),
    time: aboutTime(line.minutes),
    status: line.status,
    changed: line.changed,
  }));
  const job: ScreenSubject = {
    business: ctx.businessId,
    id: ctx.jobId,
    kind: 'job',
    label: ctx.jobTitle,
    facts: {},
  };
  const scope: ScreenSubject = {
    business: ctx.businessId,
    id: find.extraWorkId,
    kind: 'scope',
    label: SCOPE_LABEL,
    facts: {
      handycam: {
        status: find.stage,
        scope_revision: find.version,
        answers: {},
        evidence: [],
        scope_items: items,
        ...(find.stage === 'read' && find.heard && made ? { heard: find.heard, made } : {}),
        ...(find.stage === 'asking' ? { questions: find.questions } : {}),
        ...(note ? { note } : {}),
        actions: words.actions,
      },
    },
  };
  const refs = [job, scope].map((s) => ({ business: s.business, id: s.id }));
  const obligation: ScreenObligation = {
    subjects: refs,
    accountableRole: 'contractor',
    accountableLabel: find.stage === 'pricing' && find.withBen ? 'Ben' : words.accountable,
    holder: { kind: 'party', id: ctx.partyId },
    ...(words.due ? { dueLabel: words.due } : {}),
    nextAction: { id: 'next', label: words.next },
    closingEvidence: words.closing,
    acknowledgement: { state: 'none' },
    state: words.state,
  };
  const view: ScreenView = {
    surface: 'handyman',
    role: 'contractor',
    business: ctx.businessId,
    subjects: [scope, job],
    obligations: [obligation],
  };
  const spec: ViewSpec = {
    surface: 'handyman',
    role: 'contractor',
    subjects: refs,
    version: 1,
    blocks: [{ block: 'headline', label: LABEL, lead: words.lead, accent: words.accent, sub: words.sub }],
  };
  const approvedCopy = [
    LABEL,
    SCOPE_LABEL,
    find.stage,
    words.lead,
    words.accent,
    words.sub,
    words.accountable,
    'Ben',
    ...(words.due ? [words.due] : []),
    words.next,
    words.closing,
    ...(words.note ? [words.note] : []),
    BEN_CHECKING,
    ...words.actions.map((a) => a.label),
    ctx.jobTitle,
    ...find.lines.flatMap((line) => [
      line.title,
      aboutTime(line.minutes),
      line.status,
      ...(line.detail ? [line.detail] : []),
    ]),
    ...(find.stage === 'read' && find.heard ? [find.heard] : []),
    ...(made ? [made] : []),
    ...find.questions,
  ];
  const readable = [
    { business: ctx.businessId, id: ctx.jobId },
    { business: ctx.businessId, id: find.extraWorkId },
  ];
  return { view, spec, approvedCopy, readable };
}

/** The role check. The projection is built from the server's own facts, never from the view it checks. */
export function checkHandycamScreen(
  screen: HandycamScreen,
  businessId: string,
): { view: ScreenView; spec: ViewSpec } {
  const projection: TrustedProjection = {
    business: businessId,
    role: 'contractor',
    readable: screen.readable,
    approvedCopy: screen.approvedCopy,
  };
  const view = checkScreenView(screen.view, projection);
  const spec = checkViewSpec(screen.spec, projection);
  if (!view.ok || !spec.ok)
    throw new HandycamViewRefused([...(view.ok ? [] : view.issues), ...(spec.ok ? [] : spec.issues)]);
  return { view: view.view, spec: spec.spec };
}

/** The job's handyman reads its latest find; another person, or a job with none, reads nothing. */
export async function handymanHandycamFind(
  scope: BusinessScope,
  partyId: string,
  jobId: string,
): Promise<HandycamFindView | null> {
  if (!(await readHandycamEnabled(scope))) return { enabled: false, find: null };
  const [lead] = await scope.tx
    .select({ id: assignments.id })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.contractorPartyId, partyId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  if (!lead) return null;
  const read = await handycamFindOf(scope, jobId);
  if (!read) return { enabled: true, find: null };
  const base = { extraWorkId: read.extraWorkId, canCorrect: read.canCorrect, questions: read.questions };
  // Gas and asbestos words are safety steps; they stay on today's Found Work, not a screen built from fixed copy.
  if (read.neverPriced) return { enabled: true, find: { ...base, questions: [] } satisfies HandycamFind };
  const record = (await loadJobs(scope, [jobId])).get(jobId);
  const screen = handycamScreen(read, {
    businessId: scope.businessId,
    partyId,
    jobId,
    jobTitle: record?.card.title ?? 'This job',
  });
  return { enabled: true, find: { ...base, ...checkHandycamScreen(screen, scope.businessId) } };
}
