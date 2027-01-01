/**
 * Maps the screen contract's fixture adapter to the props of the handyman's Today, HandyCam and the
 * payer's page. Every view and layout is checked against the viewer's own projection first, so a
 * handyman's view with a price in it, or a layout with unapproved copy, is refused here and never
 * drawn. Only the payer's mapping reads the lines and totals; the handyman's props have no field for
 * one.
 */
import {
  checkScreenView,
  checkViewSpec,
  fixtureProjection,
  handycamPayerFixture,
  payerProjection,
  screenViewFixture,
  specCopyOf,
  viewCopyOf,
  viewSpecFixture,
  type ScreenMoment,
  type ScreenObligation,
  type ScreenView,
  type ViewSpec,
} from '@handy-os/contracts';
import type { HeadlineProps, Obligation } from '@handy-os/ui';
import type {
  CamStage,
  HandyCamProps,
  PayerApprovalProps,
  PayerLine,
  TodayScreenProps,
  Visit,
  WaitingOnYou,
} from './types';

function checked(m: ScreenMoment): { view: ScreenView; spec: ViewSpec } {
  const projection = fixtureProjection(m);
  const view = checkScreenView(screenViewFixture(m), projection);
  const spec = checkViewSpec(viewSpecFixture(m), projection);
  if (!view.ok || !spec.ok)
    throw new Error(
      `${m.screen} ${m.moment} is refused: ${[
        ...(view.ok ? [] : view.issues),
        ...(spec.ok ? [] : spec.issues),
      ]
        .map((i) => `${i.code} at ${i.at}`)
        .join('; ')}`,
    );
  return { view: view.view, spec: spec.spec };
}

function bandOf(spec: ViewSpec): HeadlineProps {
  const h = spec.blocks[0];
  if (h?.block !== 'headline') throw new Error('a layout opens with the headline');
  return { label: h.label, lead: h.lead, accent: h.accent, sub: h.sub };
}

/** The band kit's obligation, its subjects named by the labels of the subjects the view carries. */
function obligationOf(o: ScreenObligation, view: ScreenView, skip: (kind: string) => boolean): Obligation {
  const labels = o.subjects.flatMap((r) => {
    const s = view.subjects.find((x) => x.id === r.id);
    return s && !skip(s.kind) ? [s.label] : [];
  });
  return {
    subjects: labels,
    accountableRole: o.accountableLabel ?? o.accountableRole,
    ...(o.dueLabel ? { dueAt: o.dueLabel } : {}),
    ...(o.nextAction ? { nextAction: o.nextAction.label } : {}),
    ...(o.closingEvidence ? { closureEvidence: o.closingEvidence } : {}),
  };
}

const STAGE: Record<string, CamStage> = {
  recording: 'record',
  read: 'read',
  waiting: 'waiting',
  approved: 'approved',
  declined: 'declined',
  offline: 'no-signal',
  checked: 'checked',
  pricing: 'pricing',
  asking: 'asking',
};

/**
 * Said when nothing is booked. It is the screen's own copy, not a value of the view: an empty day has
 * no subject to carry it.
 */
const EMPTY_TODAY_NOTE = 'You have no visits today. A job you take in the Feed will show here.';

export function todayProps(moment: string): TodayScreenProps {
  const { view, spec } = checked({ screen: 'handyman-today', moment } as ScreenMoment);
  const visits: Visit[] = [];
  for (const s of view.subjects) {
    const f = s.facts.visit;
    if (s.kind !== 'visit' || !f?.status || !f.slot || !f.area) continue;
    const o = view.obligations.find((x) => x.subjects[0]?.id === s.id);
    if (!o) throw new Error(`visit ${s.id} carries no obligation`);
    visits.push({
      id: s.id,
      slot: f.slot,
      title: s.label,
      area: f.area,
      status: f.status as Visit['status'],
      chips: f.chips ?? [],
      actions: f.actions ?? [],
      ...obligationOf(o, view, (k) => k === 'visit'),
    });
  }
  const waiting: WaitingOnYou[] = view.subjects
    .filter((s) => s.kind === 'scope' && s.facts.handycam?.status === 'waiting')
    .map((s) => ({ id: s.id, title: s.label, line: s.facts.handycam?.note ?? '' }));
  return {
    band: bandOf(spec),
    visits,
    waiting,
    ...(visits.length === 0 ? { emptyNote: EMPTY_TODAY_NOTE } : {}),
  };
}

export function handyCamProps(moment: string): HandyCamProps {
  const { view, spec } = checked({ screen: 'handycam', moment } as ScreenMoment);
  return handyCamPropsOf(view, spec);
}

/**
 * HandyCam's props from a live find. The server checked the view against its own projection before
 * sending it; this is the phone's own lock, and it refuses a view that is not a handyman's or that
 * carries any price fact or price block by name. Copy cannot be judged here: the approved list is the
 * server's.
 */
export function liveHandyCamProps(input: { view: ScreenView; spec: ViewSpec }): HandyCamProps {
  const { view, spec } = input;
  const projection = {
    business: view.business,
    role: 'contractor' as const,
    readable: view.subjects.map((s) => ({ business: s.business, id: s.id })),
    approvedCopy: [...viewCopyOf(view), ...spec.blocks.flatMap(specCopyOf)],
  };
  const seen = checkScreenView(view, projection);
  const laid = checkViewSpec(spec, projection);
  if (!seen.ok || !laid.ok)
    throw new Error(
      `HandyCam is refused: ${[...(seen.ok ? [] : seen.issues), ...(laid.ok ? [] : laid.issues)]
        .map((i) => i.code)
        .join(', ')}`,
    );
  return handyCamPropsOf(seen.view, laid.spec);
}

function handyCamPropsOf(view: ScreenView, spec: ViewSpec): HandyCamProps {
  const scope = view.subjects.find((s) => s.kind === 'scope');
  const cam = scope?.facts.handycam;
  const o = view.obligations[0];
  if (!cam?.status || cam.scope_revision === undefined || !o) throw new Error('HandyCam needs its scope');
  const offline = cam.status === 'offline';
  return {
    band: bandOf(spec),
    stage: STAGE[cam.status]!,
    signal: offline ? 'none' : 'ok',
    ...(cam.recording_elapsed
      ? { recording: { elapsed: cam.recording_elapsed, live: cam.status === 'recording' } }
      : {}),
    ...(cam.heard && cam.made ? { read: { heard: cam.heard, made: cam.made } } : {}),
    scope: { version: cam.scope_revision, items: cam.scope_items ?? [] },
    ...(cam.draft_saved_at
      ? {
          draft: {
            savedAt: cam.draft_saved_at,
            ...(cam.draft_checked_against ? { checkedAgainst: cam.draft_checked_against } : {}),
            ...(cam.draft_changed_since ? { changedSince: cam.draft_changed_since } : {}),
          },
        }
      : {}),
    obligation: obligationOf(o, view, () => false),
    ...(cam.note ? { note: cam.note } : {}),
    actions: cam.actions ?? [],
    ...(cam.questions?.length ? { questions: cam.questions } : {}),
  };
}

const pounds = (pence: number) => `£${(pence / 100).toFixed(2)}`;

const OUTCOME: Record<string, PayerApprovalProps['outcome']> = {
  waiting: 'ask',
  approved: 'approved',
  declined: 'declined',
};

/** The payer's page: the only mapping that reads an amount, and only from a view the payer's own projection allows. */
export function payerProps(moment: 'waiting' | 'approved' | 'declined'): PayerApprovalProps {
  const checkedView = checkScreenView(handycamPayerFixture(moment), payerProjection(moment));
  if (!checkedView.ok)
    throw new Error(`the payer page is refused: ${checkedView.issues.map((i) => i.code).join(', ')}`);
  const view = checkedView.view;
  const scope = view.subjects.find((s) => s.kind === 'scope');
  const quote = scope?.facts.quote;
  const page = scope?.facts.payer;
  if (!quote?.lines || quote.old_pence === undefined || !page?.heading || !page.intro || !page.contact)
    throw new Error('the payer page needs its lines, totals and words');
  const lines: PayerLine[] = quote.lines.map((l) => ({
    id: l.id,
    title: l.title,
    ...(l.detail ? { detail: l.detail } : {}),
    price: pounds(l.price_pence),
    kind: l.kind,
  }));
  return {
    heading: page.heading,
    intro: page.intro,
    lines,
    newTotal: pounds(quote.preview_pence ?? quote.old_pence),
    previousTotal: pounds(quote.old_pence),
    outcome: OUTCOME[moment]!,
    contact: page.contact,
  };
}
