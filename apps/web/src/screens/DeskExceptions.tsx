/**
 * The desk's exceptions: the one queue of what needs a person, in the order to deal with it. A job
 * that needs no decision is not here.
 *
 * Each item carries what Ben needs to decide it on the card itself: what happened, why it stopped,
 * and what he can do. The screen reads; deciding from it arrives with the lanes that own each kind,
 * and until then the card opens the job.
 */
import type { ExceptionItem, ExceptionKind } from '@handy-os/contracts';
import { Hourglass } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { minutesLabel, plural, spanLabel, timeLabel, wordsOf } from '../lib/format';
import { Badge, type BadgeTone } from '../ui/badge';
import { Card } from '../ui/card';
import { Empty, Failed, Loading } from '../ui/states';
import { Eyebrow, PageTitle } from '../ui/text';
import { jobHref } from './HandymanWork';
import { JobFacts } from './JobFacts';
import { OfferChain } from './JobSheet';

const KINDS: Record<ExceptionKind, { label: string; tone: BadgeTone }> = {
  unassigned: { label: 'Unassigned', tone: 'amber' },
  outside_guardrails: { label: 'Outside guardrails', tone: 'outline' },
  held: { label: 'Held', tone: 'red' },
};

/** The context of one exception, in the three things a decision needs. */
interface Context {
  happened: ReactNode;
  stopped: string;
  options: string[];
}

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
            options: ['Assign a handyman by hand'],
          };
    case 'outside_guardrails': {
      const change = item.proposedMinutes - item.estimatedMinutes;
      const percent = item.estimatedMinutes
        ? Math.round((Math.abs(change) / item.estimatedMinutes) * 100)
        : null;
      return {
        happened: (
          <p>
            {item.handymanName} asked for {minutesLabel(item.proposedMinutes)}; the estimate was{' '}
            {minutesLabel(item.estimatedMinutes)}
            {percent !== null && ` (${percent}% ${change >= 0 ? 'more' : 'less'})`}.
          </p>
        ),
        stopped: `He may change the time by up to ${item.bandPercent}% himself. Beyond that it is yours to approve.`,
        options: ["Approve the handyman's time", 'Keep the estimate'],
      };
    }
    case 'held':
      return {
        happened: <p>The desk held this for a person: {wordsOf(item.reason).toLowerCase()}.</p>,
        stopped: 'It goes no further until someone decides.',
        options: ['Open the job and decide'],
      };
  }
}

export function ExceptionCard({ item, rank, now }: { item: ExceptionItem; rank: number; now: Date }) {
  const kind = KINDS[item.kind];
  const context = contextOf(item, now);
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
            </dd>
          </div>
        </dl>
      </Card>
    </li>
  );
}

export function DeskExceptions() {
  const queue = useRoute('deskExceptions', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const now = useNow();

  if (queue.isPending) return <Loading label="Loading what needs you" />;
  if (queue.isError) return <Failed what="the queue" onRetry={() => void queue.refetch()} />;
  const { items } = queue.data;

  return (
    <div className="flex flex-col gap-6">
      <PageTitle
        title="Needs you"
        about={
          items.length
            ? `${plural(items.length, 'thing')} waiting, the longest wait first.`
            : 'Only what needs a decision shows here.'
        }
      />
      {items.length ? (
        <ol aria-label="What needs you, in order" className="flex flex-col gap-4">
          {items.map((item, index) => (
            <ExceptionCard key={item.id} item={item} rank={index + 1} now={now} />
          ))}
        </ol>
      ) : (
        <Empty title="Nothing needs you">Jobs that are going fine do not show here.</Empty>
      )}
    </div>
  );
}
