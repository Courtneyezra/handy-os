/**
 * The founder's week and month. Figures come from the API for the last closed London week and
 * month, each against the one before. A figure the record cannot count says so. Tapping a figure
 * opens the jobs behind it. The refunds that are the founder's are listed; the provider still takes the refund.
 * So are the jobs waiting for a handyman and the under-floor prices honoured lately, which raise no card.
 */
import {
  BEN_REFUND_LIMIT_PENCE,
  type Channel,
  type ExceptionKind,
  type FounderView as FounderBody,
  type FounderWeek,
} from '@handy-os/contracts';
import { Button, Funnel, KeyValue, Kpi, Meter, TabBar } from '@handy-os/ui';
import { useState } from 'react';
import { Link } from 'wouter';
import { useRoute } from '../api/hooks';
import {
  countComparison,
  durationComparison,
  durationLabel,
  percentLabel,
  poundsLabel,
  rateComparison,
  spanDates,
} from '../lib/format';
import { exceptionLabel } from './DeskExceptions';
import { PageTitle } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { jobHref } from './HandymanWork';
import { GrowthDrafts, LivePages } from './FounderGrowthDrafts';

const CHANNEL_LABEL: Record<Channel, string> = {
  whatsapp: 'WhatsApp',
  sms: 'Text message',
  email: 'Email',
  form: 'Web form',
  call: 'Phone call',
};

interface JobRef {
  jobId: string;
  title: string;
}

function Trace({
  noun,
  jobs,
  open,
  onToggle,
}: {
  noun: string;
  jobs: readonly JobRef[];
  open: boolean;
  onToggle: () => void;
}) {
  if (!jobs.length) return null;
  const name = `Show the ${jobs.length} ${noun}`;
  return (
    <div className="fp-show">
      <Button variant="ghost" block={false} aria-expanded={open} onClick={onToggle}>
        {name}
      </Button>
      {open && (
        <ul aria-label={name}>
          {jobs.map((job) => (
            <li key={job.jobId}>
              <Link href={jobHref(job.jobId)}>{job.title}</Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const TOUCH_WORDS: Record<string, string> = {
  took_thread: 'a person took the chat',
  replied: 'a person replied',
};

/** The paid jobs that were touched, each with who touched it and why. */
function Touched({
  jobs,
  open,
  onToggle,
}: {
  jobs: FounderWeek['touched'];
  open: boolean;
  onToggle: () => void;
}) {
  if (!jobs.length) return null;
  const name = `Show the ${jobs.length} paid ${jobs.length === 1 ? 'job' : 'jobs'} somebody touched`;
  return (
    <div className="fp-show">
      <Button variant="ghost" block={false} aria-expanded={open} onClick={onToggle}>
        {name}
      </Button>
      {open && (
        <ul aria-label={name}>
          {jobs.map((job) => (
            <li key={job.jobId}>
              <Link href={jobHref(job.jobId)}>{job.title}</Link>{' '}
              {job.touches
                .map(
                  (t) =>
                    TOUCH_WORDS[t.why] ?? exceptionLabel({ kind: t.why as ExceptionKind, reason: t.reason }),
                )
                .join(', ')}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const funnelRows = (steps: FounderWeek['funnel']) =>
  steps.map((step) => ({ label: step.label, value: step.count }));

function rateNote(now: FounderWeek['quoteToBooking'], before: FounderWeek['quoteToBooking']): string {
  if (now.rate === null) return 'not available';
  const of = `${now.numerator} of ${now.denominator}`;
  const moved = rateComparison(now.rate, before.rate);
  return moved ? `${of} · ${moved}` : of;
}

function WeekPanel({
  week,
  previous,
  open,
  onToggle,
}: {
  week: FounderWeek;
  previous: FounderWeek;
  open: string | null;
  onToggle: (id: string) => void;
}) {
  return (
    <>
      <div className="fp-figs">
        <div className="hs-kpis">
          <Kpi
            label="Fully paid jobs nobody touched"
            value={percentLabel(week.untouched.rate)}
            note={rateNote(week.untouched, previous.untouched)}
            hot
          />
          <Kpi
            label="Enquiries"
            value={String(week.enquiries.count)}
            note={countComparison(week.enquiries.count, previous.enquiries.count, 'week')}
          />
          <Kpi
            label="Quote to booking"
            value={percentLabel(week.quoteToBooking.rate)}
            note={rateNote(week.quoteToBooking, previous.quoteToBooking)}
          />
          <Kpi
            label="First reply (typical)"
            value={week.firstReply.seconds === null ? '—' : durationLabel(week.firstReply.seconds)}
            note={durationComparison(week.firstReply.seconds, previous.firstReply.seconds)}
          />
          <Kpi
            label="Enquiry to quote (typical)"
            value={week.enquiryToQuote.seconds === null ? '—' : durationLabel(week.enquiryToQuote.seconds)}
            note={durationComparison(week.enquiryToQuote.seconds, previous.enquiryToQuote.seconds)}
          />
        </div>
        <Trace
          noun={`fully paid ${week.untouched.jobs.length === 1 ? 'job' : 'jobs'} nobody touched`}
          jobs={week.untouched.jobs}
          open={open === 'untouched'}
          onToggle={() => onToggle('untouched')}
        />
        <Touched jobs={week.touched} open={open === 'touched'} onToggle={() => onToggle('touched')} />
        <Trace
          noun={week.enquiries.count === 1 ? 'enquiry' : 'enquiries'}
          jobs={week.enquiries.jobs}
          open={open === 'enquiries'}
          onToggle={() => onToggle('enquiries')}
        />
        <Trace
          noun={`${week.quoteToBooking.jobs.length === 1 ? 'job' : 'jobs'} booked from a sent quote`}
          jobs={week.quoteToBooking.jobs}
          open={open === 'booked'}
          onToggle={() => onToggle('booked')}
        />
      </div>
      {week.enquiries.count > 0 ? (
        <section aria-label="Where enquiries went" className="fp-sec">
          <h2>Where enquiries went</h2>
          <Funnel rows={funnelRows(week.funnel)} />
          {week.largestDrop && (
            <p className="fp-drop">
              Biggest drop: {week.largestDrop.count} from {week.largestDrop.from} to {week.largestDrop.to}.
            </p>
          )}
          <Trace
            noun="jobs in that drop"
            jobs={week.largestDrop?.jobs ?? []}
            open={open === 'drop'}
            onToggle={() => onToggle('drop')}
          />
        </section>
      ) : (
        <p>No enquiries that week.</p>
      )}
      {week.channels.length > 0 && (
        <section aria-label="By channel" className="fp-sec">
          <h2>By channel</h2>
          <div className="fp-channels">
            {week.channels.map((row) => {
              const name = CHANNEL_LABEL[row.channel];
              return (
                <div key={row.channel} role="group" aria-label={name} className="hs-stack">
                  <h3>{name}</h3>
                  <Funnel rows={funnelRows(row.funnel)} />
                  <Trace
                    noun={`${name} enquiries`}
                    jobs={row.funnel[0]?.jobs ?? []}
                    open={open === row.channel}
                    onToggle={() => onToggle(row.channel)}
                  />
                </div>
              );
            })}
          </div>
        </section>
      )}
      <div className="fp-pair">
        <div>
          {week.ring.linePence > 0 && (
            <section aria-label="Quotes Ben rings" className="fp-sec">
              <h2>Quotes of {poundsLabel(week.ring.linePence)} or more</h2>
              <KeyValue
                rows={[
                  ['Due a ring, Ben rang', ringShare(week.ring.rung)],
                  ['Due a ring, Ben did not ring', ringShare(week.ring.notRung)],
                  ['No ring was due', ringShare(week.ring.rest)],
                ]}
              />
            </section>
          )}
          <section aria-label="Flexible bookings" className="fp-sec">
            <h2>Flexible bookings</h2>
            <KeyValue rows={[['Booked with Let us pick', String(week.flexible.booked.count)]]} />
            <Trace
              noun={week.flexible.booked.count === 1 ? 'flexible booking' : 'flexible bookings'}
              jobs={week.flexible.booked.jobs}
              open={open === 'flexible'}
              onToggle={() => onToggle('flexible')}
            />
            <KeyValue rows={[['Days handymen picked', String(week.flexible.picked.count)]]} />
            <Trace
              noun={week.flexible.picked.count === 1 ? 'day a handyman picked' : 'days handymen picked'}
              jobs={week.flexible.picked.jobs}
              open={open === 'picked-days'}
              onToggle={() => onToggle('picked-days')}
            />
          </section>
        </div>
        <section aria-label="Handymen" className="fp-sec">
          <h2>Handymen</h2>
          <div className="fp-rated">
            <div className="hs-row hs-sp">
              <span>Offers taken by the first handyman</span>
              <b>{percentLabel(week.handymen.firstTook.rate)}</b>
            </div>
            <Meter
              value={Math.round((week.handymen.firstTook.rate ?? 0) * 100)}
              max={100}
              label="Offers taken by the first handyman"
            />
            <Trace
              noun="jobs the first handyman took"
              jobs={week.handymen.firstTook.jobs}
              open={open === 'first'}
              onToggle={() => onToggle('first')}
            />
          </div>
          <KeyValue
            rows={[
              [
                'Typical time to answer an offer',
                week.handymen.typicalAnswer.seconds === null
                  ? '—'
                  : durationLabel(week.handymen.typicalAnswer.seconds),
              ],
            ]}
          />
          <div className="fp-rated">
            <div className="hs-row hs-sp">
              <span>Quotes sent as drafted</span>
              <b>{percentLabel(week.handymen.draftedAsIs.rate)}</b>
            </div>
            <Meter
              value={Math.round((week.handymen.draftedAsIs.rate ?? 0) * 100)}
              max={100}
              label="Quotes sent as drafted"
            />
            <Trace
              noun="quotes sent as drafted"
              jobs={week.handymen.draftedAsIs.jobs}
              open={open === 'drafted'}
              onToggle={() => onToggle('drafted')}
            />
          </div>
          <div className="fp-rated">
            <div className="hs-row hs-sp">
              <span>Quotes sent with no photos or video</span>
              <b>{percentLabel(week.handymen.sentWithoutMedia.rate)}</b>
            </div>
            <p className="hs-tiny hs-mut">
              {rateNote(week.handymen.sentWithoutMedia, previous.handymen.sentWithoutMedia)}
            </p>
            <Trace
              noun="quotes sent with no photos or video"
              jobs={week.handymen.sentWithoutMedia.jobs}
              open={open === 'no-media'}
              onToggle={() => onToggle('no-media')}
            />
          </div>
          <KeyValue rows={[['Things that needed Ben', String(week.handymen.neededBen.count)]]} />
          <Trace
            noun="things that needed Ben"
            jobs={week.handymen.neededBen.jobs}
            open={open === 'ben'}
            onToggle={() => onToggle('ben')}
          />
        </section>
      </div>
    </>
  );
}

function JobList({ title, rows }: { title: string; rows: readonly { job: JobRef; note: string }[] }) {
  if (!rows.length) return null;
  return (
    <section aria-label={title} className="fp-sec">
      <h2>{title}</h2>
      <ul className="fp-lines">
        {rows.map((row) => (
          <li key={`${row.job.jobId}:${row.note}`}>
            <Link href={jobHref(row.job.jobId)}>{row.job.title}</Link>
            <span> {row.note}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const ringShare = ({ quotes, paid }: { quotes: number; paid: number }) =>
  quotes === 0 ? 'none' : `${quotes}, ${paid} paid (${Math.round((paid / quotes) * 100)}%)`;

export function FounderView() {
  const view = useRoute('founderView');
  const [period, setPeriod] = useState<'week' | 'month'>('week');
  const [open, setOpen] = useState<string | null>(null);

  if (view.isPending) return <Loading label="Loading the week" />;
  if (view.isError) return <Failed what="the week" onRetry={() => void view.refetch()} />;
  const data = view.data;
  const limit = poundsLabel(data.refundLimitPence ?? BEN_REFUND_LIMIT_PENCE);
  const week = period === 'week';
  const toggle = (id: string) => setOpen((current) => (current === id ? null : id));

  return (
    <div className="fp-page">
      <div className="fp-head">
        <div>
          <PageTitle title={week ? 'Your week' : 'Your month'} />
          <p className="fp-when">
            {spanDates(week ? data.week.from : data.month.from, week ? data.week.to : data.month.to)}
          </p>
        </div>
        <TabBar
          label="Period"
          tabs={['Weekly', 'Monthly']}
          current={week ? 0 : 1}
          onChange={(index) => {
            setPeriod(index === 0 ? 'week' : 'month');
            setOpen(null);
          }}
        />
      </div>
      <div className="fp-cols">
        <div className="fp-main">
          {week ? (
            <WeekPanel week={data.week} previous={data.previousWeek} open={open} onToggle={toggle} />
          ) : (
            <MonthPanel data={data} open={open} onToggle={toggle} />
          )}
        </div>
        <div className="fp-side">
          <GrowthDrafts waiting={data.growthDraftsWaiting} />
          <LivePages />
          <section aria-label={`Refunds past ${limit} on the job`} className="fp-sec fp-stand">
            <h2>Past {limit} on the job</h2>
            {data.founderRefunds.length ? (
              <ul className="fp-lines">
                {data.founderRefunds.map((refund) => (
                  <li key={refund.id}>
                    <Link href={jobHref(refund.job.jobId)}>{refund.job.title}</Link>
                    <span className="fp-num"> {poundsLabel(refund.amountPence)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="hs-mut">No refund past {limit} on a job is waiting.</p>
            )}
            <p>
              <Link href="/desk">Open the queue</Link>
            </p>
          </section>
          <JobList
            title="Waiting for a handyman"
            rows={data.waitingForHandyman.map((row) => ({
              ...row,
              note: row.why === 'nobody_fits' ? 'no handyman fits yet' : 'no day is free',
            }))}
          />
          <JobList
            title="Honoured below the floor, last 7 days"
            rows={data.honouredBelowFloor.map((row) => ({ ...row, note: 'price agreed before' }))}
          />
        </div>
      </div>
    </div>
  );
}

function MonthPanel({
  data,
  open,
  onToggle,
}: {
  data: FounderBody;
  open: string | null;
  onToggle: (id: string) => void;
}) {
  return (
    <>
      <div className="fp-figs">
        <div className="hs-kpis">
          <Kpi label="Reviews" value="—" note="not available" />
          <Kpi label="Rework" value="—" note="not available" />
          <Kpi
            label="Repeat customers"
            value={data.month.repeatCustomers.count === null ? '—' : String(data.month.repeatCustomers.count)}
            note={
              data.month.repeatCustomers.available && data.previousMonth.repeatCustomers.count !== null
                ? countComparison(
                    data.month.repeatCustomers.count ?? 0,
                    data.previousMonth.repeatCustomers.count,
                    'month',
                  )
                : 'not available'
            }
          />
          <Kpi
            label="Handymen"
            value={data.month.roster.count === null ? '—' : String(data.month.roster.count)}
            note={
              data.month.roster.count !== null && data.previousMonth.roster.count !== null
                ? countComparison(data.month.roster.count, data.previousMonth.roster.count, 'month')
                : 'not available'
            }
          />
          <Kpi
            label="New handymen"
            value={data.month.rosterNew.count === null ? '—' : String(data.month.rosterNew.count)}
            note={
              data.month.rosterNew.count !== null && data.previousMonth.rosterNew.count !== null
                ? countComparison(data.month.rosterNew.count, data.previousMonth.rosterNew.count, 'month')
                : 'not available'
            }
          />
        </div>
        <Trace
          noun="repeat jobs"
          jobs={data.month.repeatCustomers.jobs}
          open={open === 'repeat'}
          onToggle={() => onToggle('repeat')}
        />
      </div>
      <section aria-label="The roster" className="fp-sec">
        <h2>The roster</h2>
        {data.month.roster.people.length ? (
          <ul aria-label="Handymen on the roster" className="fp-lines">
            {data.month.roster.people.map((person) => (
              <li key={person.partyId}>{person.name}</li>
            ))}
          </ul>
        ) : (
          <Empty title="No handymen on the roster." />
        )}
      </section>
    </>
  );
}
