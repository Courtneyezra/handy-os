/**
 * The ops console's metrics (PRD.md section 10): the last closed London week, each figure with what
 * it counts and the PRD's target, then the weeks before it. A figure the record cannot count yet
 * says why rather than showing a number.
 */
import type { OpsMetric, OpsMetricsView } from '@handy-os/contracts';
import { Kpi } from '@handy-os/ui';
import { Link } from 'wouter';
import { useRoute } from '../api/hooks';
import { minutesLabel, percentLabel, spanDates } from '../lib/format';
import { Muted, PageTitle } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';

/** A metric's value in its own unit: working time, a percentage, a count or a mean per case. */
export function metricValue(unit: OpsMetric['unit'], value: number | null): string {
  if (value === null) return '—';
  if (unit === 'working_minutes') return minutesLabel(Math.round(value));
  if (unit === 'share') return percentLabel(value);
  if (unit === 'per_case') return value.toFixed(1);
  return String(value);
}

function noteOf(metric: OpsMetric): string {
  if (!metric.available) return metric.reason ?? 'Not available';
  if (metric.detail) return metric.detail;
  if (metric.unit === 'share' && metric.denominator !== null)
    return `${metric.numerator ?? 0} of ${metric.denominator}`;
  if (metric.denominator !== null) return `over ${metric.denominator}`;
  return metric.target;
}

const WEEK_OF = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' });
/** A week by its Monday: "5 Oct". */
const weekOf = (from: string) => WEEK_OF.format(new Date(`${from}T12:00:00Z`));

function Trend({ view }: { view: OpsMetricsView }) {
  return (
    <section aria-label="Week by week" className="hs-card hs-stack">
      <b>Week by week</b>
      {view.metrics.map((metric) => (
        <div key={metric.key}>
          <div className="hs-tiny">{metric.label}</div>
          <Muted>
            {view.trend
              .map(
                (week) =>
                  `${weekOf(week.from)}: ${metricValue(metric.unit, week.values[metric.key] ?? null)}`,
              )
              .join(' · ')}
          </Muted>
        </div>
      ))}
    </section>
  );
}

const LINKED_JOBS = 8;

const jobLink = (id: string, i: number) => (
  <span key={id}>
    {i ? ', ' : ''}
    <Link href={`/jobs/${id}`}>job {i + 1}</Link>
  </span>
);

/** The jobs behind a count, each a link to its page; a long list shows its first few and opens to the rest. */
function JobLinks({ ids }: { ids?: string[] | undefined }) {
  if (!ids?.length) return null;
  return (
    <span>
      ({ids.slice(0, LINKED_JOBS).map(jobLink)}
      {ids.length > LINKED_JOBS ? (
        <details className="hs-disc">
          <summary>and {ids.length - LINKED_JOBS} more</summary>
          {ids.slice(LINKED_JOBS).map((id, i) => jobLink(id, LINKED_JOBS + i))}
        </details>
      ) : null}
      )
    </span>
  );
}

type AllocationMeasureView = NonNullable<OpsMetricsView['allocation']>['measures'][number];
const poundsOf = (pence: number) => `£${(pence / 100).toFixed(2)}`;
function measureWords(m: AllocationMeasureView): string {
  if (m.value === null) return 'no data';
  return m.unit === 'pence' ? poundsOf(m.value) : `${m.value} ${m.unit}`;
}

/** A week's counts with the jobs counted; what could not be measured is said once, not row by row. */
function AllocationFigures({ data }: { data: NonNullable<OpsMetricsView['allocation']> }) {
  const measured = data.measures.filter((m) => m.value !== null);
  const unmeasured = data.measures.filter((m) => m.value === null);
  return (
    <div className="hs-stack">
      <ul>
        {measured.map((m) => (
          <li key={m.key}>
            {m.label}: {measureWords(m)} <JobLinks ids={m.jobIds} />
            {m.note ? <Muted> {m.note}</Muted> : null}
          </li>
        ))}
      </ul>
      {unmeasured.length ? (
        <Muted>
          Not measured: {unmeasured.map((m) => m.label.toLowerCase()).join('; ')}.
          {unmeasured.find((m) => m.note)?.note ? ` ${unmeasured.find((m) => m.note)!.note}` : ''}
        </Muted>
      ) : null}
      {data.recruiting?.length ? (
        <>
          <b>Jobs nobody could take this week</b>
          <ul>
            {data.recruiting.map((r) => (
              <li key={`${r.subCategory}:${r.area}`}>
                {r.subCategory.replaceAll('_', ' ')} in {r.area}: {r.jobs} <JobLinks ids={r.jobIds} />
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

/** What the strategy in force did this week, five counts, each with the jobs counted. */
function Allocation({ data }: { data: NonNullable<OpsMetricsView['allocation']> }) {
  return (
    <section aria-label="Who got the jobs" className="hs-card hs-stack">
      <b>Who got the jobs</b>
      <Muted>
        Under {data.strategy.replaceAll('_', ' ')}. A week under another strategy is not comparable.
      </Muted>
      <AllocationFigures data={data} />
    </section>
  );
}

/** Closed weeks, each under the strategy that stood at its end, opened one at a time to its counts and jobs. */
function AllocationTrend({ weeks }: { weeks: NonNullable<OpsMetricsView['allocationTrend']> }) {
  return (
    <section aria-label="Who got the jobs, week by week" className="hs-card hs-stack">
      <b>Who got the jobs, week by week</b>
      <Muted>Each week under the strategy it ended with; compare weeks under the same strategy.</Muted>
      {weeks.map((week) => (
        <details key={week.from} className="hs-disc">
          <summary>
            {weekOf(week.from)}, {week.strategy.replaceAll('_', ' ')}
          </summary>
          <AllocationFigures data={week} />
        </details>
      ))}
    </section>
  );
}

/** Where to recruit: the jobs waiting now because no approved handyman covers them. */
function NobodyCouldTake({ rows }: { rows: NonNullable<OpsMetricsView['nobodyCouldTake']> }) {
  return (
    <section aria-label="Jobs nobody could take" className="hs-card hs-stack">
      <b>Jobs nobody could take</b>
      <Muted>Waiting now with no price sent, by sub-category and postcode district.</Muted>
      {rows.length ? (
        <ul>
          {rows.map((row) => (
            <li key={`${row.subCategory}:${row.area}`}>
              {row.subCategory.replaceAll('_', ' ')}, {row.area}: {row.jobs} <JobLinks ids={row.jobIds} />
            </li>
          ))}
        </ul>
      ) : (
        <Muted>None.</Muted>
      )}
    </section>
  );
}

export function OpsMetrics() {
  const view = useRoute('opsMetrics');
  if (view.isPending) return <Loading label="Loading the metrics" />;
  if (view.isError) return <Failed what="the metrics" onRetry={() => void view.refetch()} />;
  const { week, metrics } = view.data;
  return (
    <div className="hs-stack hs-span">
      <PageTitle
        title="Metrics"
        about={`The week of ${spanDates(week.from, week.to)}, counted from the event record.`}
      />
      <ul aria-label="Metrics" className="hs-kpis">
        {metrics.map((metric) => (
          <li key={metric.key} aria-label={metric.label}>
            <Kpi
              label={metric.label}
              value={metric.available ? metricValue(metric.unit, metric.value) : 'Not yet'}
              note={noteOf(metric)}
              hot={metric.key === 'time_to_quote_sent'}
            />
            <Muted>Target: {metric.target}</Muted>
          </li>
        ))}
      </ul>
      <Trend view={view.data} />
      {view.data.allocation ? <Allocation data={view.data.allocation} /> : null}
      {view.data.allocation && view.data.allocationTrend ? (
        <AllocationTrend weeks={view.data.allocationTrend} />
      ) : null}
      {view.data.nobodyCouldTake ? <NobodyCouldTake rows={view.data.nobodyCouldTake} /> : null}
    </div>
  );
}
