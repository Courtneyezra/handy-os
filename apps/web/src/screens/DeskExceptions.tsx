/**
 * The desk's exceptions: the one queue of what needs a person, most urgent first and, within that,
 * the longest wait first. A job that needs no decision is not here.
 *
 * Each item carries what Ben needs to decide it. Resolving, reassigning and placing a handyman go
 * through the API. A message held because it named none of her live jobs (`which_job`) is shown on
 * its card with the jobs, and he puts it on one from there, or marks it Done.
 */
import type { ExceptionItem, ExceptionKind, ExceptionResolution } from '@handy-os/contracts';
import { Hourglass } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { LIVE_REFRESH_MS, useExceptionAction, usePost, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { minutesLabel, plural, spanLabel, timeLabel, wordsOf } from '../lib/format';
import { Badge, type BadgeTone } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Empty, Failed, Loading } from '../ui/states';
import { Eyebrow, PageTitle } from '../ui/text';
import { jobHref } from './HandymanWork';
import { JobFacts } from './JobFacts';
import { OfferChain } from './JobSheet';

const KINDS: Record<ExceptionKind, { label: string; tone: BadgeTone }> = {
  unassigned: { label: 'Unassigned', tone: 'amber' },
  outside_guardrails: { label: 'Outside guardrails', tone: 'outline' },
  complaint: { label: 'Complaint', tone: 'red' },
  refund: { label: 'Refund', tone: 'red' },
  unallocated_payment: { label: 'Money to place', tone: 'amber' },
  paid_without_date: { label: 'Paid, no date', tone: 'amber' },
  receipt_to_check: { label: 'Receipt to check', tone: 'slate' },
  message_unsent: { label: 'Message not sent', tone: 'outline' },
  call_to_reconcile: { label: 'Call to reconcile', tone: 'outline' },
  held: { label: 'Held', tone: 'red' },
};

/** The context of one exception, in the three things a decision needs. */
interface Context {
  happened: ReactNode;
  stopped: string;
  options: string[];
}

const poundsLabel = (pence: number) => `£${(pence / 100).toFixed(2)}`;

function contextOf(item: ExceptionItem, now: Date): Context {
  switch (item.kind) {
    case 'unassigned':
      return item.reason === 'offers_ran_out'
        ? {
            happened: (
              <>
                <p>Offered to {plural(item.offers.length, 'handyman', 'handymen')}; nobody took it.</p>
                <OfferChain offers={item.offers} now={now} />
              </>
            ),
            stopped: `The offers ran out ${timeLabel(item.since, now)}, so nobody holds the job.`,
            options: ['Assign a handyman by hand', 'Offer it round again'],
          }
        : {
            happened: <p>There was no handyman to offer it to.</p>,
            stopped: `It came to the desk ${timeLabel(item.since, now)} with nobody matched.`,
            options: ['Assign a handyman by hand', 'Offer it round again'],
          };
    case 'outside_guardrails': {
      const options = guardrailChoices(item).map((choice) => choice.label);
      if (item.reason === 'total_outside_envelope')
        return {
          happened: (
            <p>{item.handymanName} changed the quote, and its price is now outside what the job allows.</p>
          ),
          stopped: 'He may approve a price only inside the envelope. Beyond that it is yours to approve.',
          options,
        };
      if (item.reason === 'no_ai_estimate')
        return {
          happened: <p>{item.handymanName} added work the estimate has no time for.</p>,
          stopped: 'There is no estimate to measure it against, so it is yours to approve.',
          options,
        };
      const change = item.proposedMinutes - item.estimatedMinutes;
      const percent = item.estimatedMinutes
        ? Math.round((Math.abs(change) / item.estimatedMinutes) * 100)
        : null;
      return {
        happened: (
          <p>
            {item.handymanName} asked for {minutesLabel(item.proposedMinutes)} for one of the jobs; its
            estimate was {minutesLabel(item.estimatedMinutes)}
            {percent !== null && ` (${percent}% ${change >= 0 ? 'more' : 'less'})`}.
          </p>
        ),
        stopped: `He may change the time by up to ${item.bandPercent}% himself. Beyond that it is yours to approve.`,
        options,
      };
    }
    case 'complaint':
      return {
        happened: <p>A customer complained ({wordsOf(item.reason).toLowerCase()}).</p>,
        stopped: `It came to the desk ${timeLabel(item.since, now)}.`,
        options: ['Look at the job and close it'],
      };
    case 'refund':
      return {
        happened: <p>A refund of {poundsLabel(item.amountPence)} was asked for.</p>,
        stopped:
          item.assignee === 'founder'
            ? 'Above £250 it is the founder’s. You can see it, and you do not decide it.'
            : `It came to the desk ${timeLabel(item.since, now)}. Up to £250 it is yours.`,
        options: item.assignee === 'founder' ? ['Leave it with the founder'] : ['Refund it'],
      };
    case 'unallocated_payment':
      return {
        happened: <p>{poundsLabel(item.amountPence)} arrived and is not on a job yet.</p>,
        stopped: 'The money is received. It needs placing.',
        options: ['Place the money'],
      };
    case 'paid_without_date':
      return {
        happened: <p>The job is paid and has no date.</p>,
        stopped: `It has waited since ${timeLabel(item.since, now)}.`,
        options: ['Give it a date'],
      };
    case 'receipt_to_check':
      return {
        happened: <p>A receipt is waiting to be looked at.</p>,
        stopped: 'It does not hold the job up.',
        options: ['Mark it checked'],
      };
    case 'message_unsent':
      return {
        happened: <p>A handyman’s message could not be sent ({wordsOf(item.reason).toLowerCase()}).</p>,
        stopped: 'The customer has not had it.',
        options: ['Send it another way'],
      };
    case 'call_to_reconcile':
      return {
        happened: <p>A call is waiting to be reconciled.</p>,
        stopped: `It has waited since ${timeLabel(item.since, now)}.`,
        options: ['Reconcile the call'],
      };
    case 'held':
      if (item.reason === 'which_job' && item.turnId)
        return {
          happened: <HeldMessage turnId={item.turnId} now={now} />,
          stopped: 'She has more than one live job and the message names none, so no handyman has it yet.',
          options: [
            'Put it on the job it is about, while it is live',
            'Mark it done once you have answered her',
          ],
        };
      return {
        happened: <p>The desk held this for a person: {wordsOf(item.reason).toLowerCase()}.</p>,
        stopped: 'It goes no further until someone decides.',
        options: ['Open the job and decide'],
      };
  }
}

/** The held message, the jobs it was held between, the action that puts it on a live one, and Done. */
function HeldMessage({ turnId, now }: { turnId: string; now: Date }) {
  const held = useRoute('deskHeldTurn', { turnId });
  const route = usePost('deskRouteHeldTurn', { turnId }, ['deskExceptions']);
  const done = usePost('deskCloseHeldTurn', { turnId }, ['deskExceptions']);
  const busy = route.isPending || done.isPending;
  if (held.isPending) return <Loading label="Loading her message" />;
  if (held.isError) return <Failed what="her message" onRetry={() => void held.refetch()} />;
  return (
    <>
      <ul aria-label="Her message" className="flex flex-col gap-1">
        {held.data.messages.map((message) => (
          <li key={message.id}>
            <p className="whitespace-pre-wrap">{message.body}</p>
            <p className="text-xs text-slate-400">
              {timeLabel(message.at, now)}
              {message.photos > 0 && `, ${plural(message.photos, 'photo')}`}
            </p>
          </li>
        ))}
      </ul>
      <ul aria-label="Her jobs" className="flex flex-col gap-2">
        {held.data.jobs.map((job) => (
          <li key={job.jobId} className="flex flex-wrap items-center gap-2">
            <span>{job.title}</span>
            {held.data.routableJobIds.includes(job.jobId) ? (
              <Button variant="quiet" disabled={busy} onClick={() => route.mutate({ jobId: job.jobId })}>
                Put it on this job
              </Button>
            ) : (
              <span className="text-xs text-slate-400">No longer live</span>
            )}
          </li>
        ))}
      </ul>
      <div>
        <Button variant="quiet" disabled={busy} onClick={() => done.mutate({})}>
          Done, I have answered her
        </Button>
      </div>
      {(route.isError || done.isError) && <p className="text-red-300">That did not go through. Try again.</p>}
    </>
  );
}

interface Action {
  label: string;
  key: 'resolveException' | 'reassignException';
  body: { resolution: ExceptionResolution } | { to: 'desk' } | { reoffer: true } | Record<string, never>;
  /** What Ben must give before it can be sent: how he settled it, or who takes the job. */
  needs?: 'note' | 'handyman';
}

const takeIt = (): Action[] => [{ label: 'Take it', key: 'reassignException', body: { to: 'desk' } }];

function actionsFor(item: ExceptionItem, canManage: boolean): Action[] {
  // A held message carries its own actions on the card (`HeldMessage`).
  if (item.kind === 'held' && item.turnId) return [];
  if (item.assignee === 'founder') {
    if (!canManage) return [];
    if (item.kind === 'held' || item.kind === 'unassigned') return takeIt();
    return [...takeIt(), done(item)];
  }
  if (item.kind === 'unassigned')
    return [
      { label: 'Assign', key: 'reassignException', body: {}, needs: 'handyman' },
      { label: 'Offer it round again', key: 'reassignException', body: { reoffer: true } },
    ];
  if (item.kind === 'held') return [{ ...done(item), needs: 'note' }];
  if (item.kind === 'outside_guardrails') {
    return guardrailChoices(item);
  }
  return [done(item)];
}

function guardrailChoices(item: Extract<ExceptionItem, { kind: 'outside_guardrails' }>): Action[] {
  const [approve, keep] =
    item.reason === 'time_outside_band'
      ? ["Approve the handyman's time", 'Keep the estimate']
      : ["Approve the handyman's change", 'Keep the quote as it was'];
  return [
    { label: approve, key: 'resolveException', body: { resolution: 'approved' } },
    { label: keep, key: 'resolveException', body: { resolution: 'declined' } },
  ];
}

function done(item: ExceptionItem): Action {
  const resolution: ExceptionResolution =
    item.kind === 'refund'
      ? 'refunded'
      : item.kind === 'receipt_to_check'
        ? 'checked'
        : item.kind === 'message_unsent'
          ? 'sent'
          : item.kind === 'call_to_reconcile'
            ? 'reconciled'
            : item.kind === 'outside_guardrails'
              ? 'approved'
              : 'cleared';
  return { label: 'Done', key: 'resolveException', body: { resolution } };
}

export function ExceptionCard({
  item,
  rank,
  now,
  canManage,
}: {
  item: ExceptionItem;
  rank: number;
  now: Date;
  canManage: boolean;
}) {
  const kind = KINDS[item.kind];
  const context = contextOf(item, now);
  const actions = actionsFor(item, canManage);
  const action = useExceptionAction();
  const [failed, setFailed] = useState(false);
  const [nobodyNew, setNobodyNew] = useState(false);
  const [note, setNote] = useState('');
  const [handyman, setHandyman] = useState('');
  const given = { note: note.trim(), handyman };
  const bodyOf = (next: Action) =>
    next.needs === 'note'
      ? { ...next.body, note: given.note }
      : next.needs === 'handyman'
        ? { contractorPartyId: given.handyman }
        : next.body;
  return (
    <li>
      <Card className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <span
            aria-label={`Number ${rank} in the queue`}
            className="flex h-7 min-w-7 items-center justify-center rounded-full bg-slate-800 px-2 text-xs font-bold text-white"
          >
            {rank}
          </span>
          <Badge tone={kind.tone}>
            {kind.label}
            {item.kind === 'held' && `: ${wordsOf(item.reason).toLowerCase()}`}
          </Badge>
          {item.assignee === 'founder' && <Badge tone="slate">With the founder</Badge>}
          <span className="ml-auto inline-flex items-center gap-1.5 text-xs font-semibold text-slate-300">
            <Hourglass aria-hidden className="h-3.5 w-3.5 text-slate-500" />
            Waiting {spanLabel(new Date(item.since), now)}
          </span>
        </div>

        <div className="flex flex-col gap-2">
          <h2 className="text-lg leading-snug font-bold text-white">
            <Link href={jobHref(item.job.jobId)} className="hover:text-amber-300">
              {item.job.title}
            </Link>
          </h2>
          <p className="text-sm text-slate-400">For {item.customerName}</p>
          <JobFacts job={item.job} />
        </div>

        <dl className="grid gap-4 border-t border-slate-800 pt-4 text-sm sm:grid-cols-3">
          <div className="flex flex-col gap-1.5">
            <dt>
              <Eyebrow>What happened</Eyebrow>
            </dt>
            <dd className="flex flex-col gap-2 text-slate-200">{context.happened}</dd>
          </div>
          <div className="flex flex-col gap-1.5">
            <dt>
              <Eyebrow>Why it stopped</Eyebrow>
            </dt>
            <dd className="text-slate-200">{context.stopped}</dd>
          </div>
          <div className="flex flex-col gap-1.5">
            <dt>
              <Eyebrow>Your options</Eyebrow>
            </dt>
            <dd>
              <ul className="flex list-disc flex-col gap-1 pl-4 text-slate-200">
                {context.options.map((option) => (
                  <li key={option}>{option}</li>
                ))}
              </ul>
              {actions.some((next) => next.needs === 'note') && (
                <label className="mt-3 flex flex-col gap-1.5 text-slate-300">
                  How you settled it
                  <textarea
                    value={note}
                    maxLength={500}
                    rows={2}
                    onChange={(event) => setNote(event.target.value)}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
                  />
                </label>
              )}
              {item.kind === 'unassigned' && actions.some((next) => next.needs === 'handyman') && (
                <label className="mt-3 flex flex-col gap-1.5 text-slate-300">
                  Handyman
                  <select
                    value={handyman}
                    onChange={(event) => setHandyman(event.target.value)}
                    className="min-h-11 rounded-lg border border-slate-700 bg-slate-900 px-3 text-slate-100"
                  >
                    <option value="">Choose a handyman</option>
                    {item.handymen.map((person) => (
                      <option key={person.partyId} value={person.partyId}>
                        {person.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {actions.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {actions.map((next) => (
                    <Button
                      key={next.label}
                      variant={
                        next.label === 'Done' || next.label === 'Assign' || next.label.startsWith('Approve')
                          ? 'primary'
                          : 'quiet'
                      }
                      disabled={action.isPending || (next.needs !== undefined && !given[next.needs])}
                      onClick={() => {
                        setFailed(false);
                        setNobodyNew(false);
                        void action
                          .mutateAsync({ key: next.key, exceptionId: item.id, body: bodyOf(next) })
                          .then((answer) => setNobodyNew(answer.outcome === 'escalated'))
                          .catch(() => setFailed(true));
                      }}
                    >
                      {next.label}
                    </Button>
                  ))}
                </div>
              )}
              {failed && <p className="mt-2 text-red-300">It did not save.</p>}
              {nobodyNew && (
                <p className="mt-2 text-amber-300">There was nobody new to offer it to. It is still yours.</p>
              )}
            </dd>
          </div>
        </dl>
      </Card>
    </li>
  );
}

export function DeskExceptions() {
  const queue = useRoute('deskExceptions', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const me = useRoute('me');
  const now = useNow();
  const canManage = me.data?.capabilities.includes('business.manage') ?? false;

  if (queue.isPending) return <Loading label="Loading what needs you" />;
  if (queue.isError) return <Failed what="the queue" onRetry={() => void queue.refetch()} />;
  const { items } = queue.data;

  return (
    <div className="flex flex-col gap-6">
      <PageTitle
        title="Needs you"
        about={
          items.length
            ? `${plural(items.length, 'thing')} waiting, the most urgent first, and the longest wait when they are equal.`
            : 'Only what needs a decision shows here.'
        }
      />
      {items.length ? (
        <ol aria-label="What needs you, in order" className="flex flex-col gap-4">
          {items.map((item, index) => (
            <ExceptionCard key={item.id} item={item} rank={index + 1} now={now} canManage={canManage} />
          ))}
        </ol>
      ) : (
        <Empty title="Nothing needs you">Jobs that are going fine do not show here.</Empty>
      )}
    </div>
  );
}
