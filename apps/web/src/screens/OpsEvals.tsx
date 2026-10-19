/**
 * The eval view (EVALS.md section 6, PRD.md section 10's launch gate): each suite's last nightly
 * run and its trend over ten runs. The reported pass rate counts production fixtures only; invented
 * and simulated fixtures are shown apart and never in it (EVALS.md section 9).
 */
import type { EvalRunView, OpsEvalsView } from '@handy-os/contracts';
import { Chip } from '@handy-os/ui';
import { useRoute } from '../api/hooks';
import { percentLabel, wordsOf } from '../lib/format';
import { Muted, PageTitle } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { DeskTabs } from './DeskTabs';

const SOURCE_LABEL: Record<OpsEvalsView['source'], string> = {
  langfuse: 'Read from Langfuse',
  none: 'No eval source',
};

/** A tally as "3 of 4 (75%)", or "none" when there were no cases of that kind. */
const tallyLabel = (t: EvalRunView['reported']) =>
  t.cases ? `${t.passed} of ${t.cases} (${percentLabel(t.passRate)})` : 'none';

function RunLine({ run }: { run: EvalRunView }) {
  if (!run.complete)
    return (
      <p>
        <b>{run.ranAt.slice(0, 10)}</b> · Incomplete export
      </p>
    );
  return (
    <p>
      <b>{run.ranAt.slice(0, 10)}</b> · pass^{run.k} · reported {tallyLabel(run.reported)} · synthetic{' '}
      {tallyLabel(run.synthetic)}
    </p>
  );
}

export function OpsEvals() {
  const view = useRoute('opsEvals');
  if (view.isPending) return <Loading label="Loading the evals" />;
  if (view.isError) return <Failed what="the evals" onRetry={() => void view.refetch()} />;
  const { source, reason, suites } = view.data;
  const withRuns = suites.filter((suite) => suite.lastRun || suite.latestLabelRun);
  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle
        title="Evals"
        about="Each suite's last live nightly run, and its trend over the last ten live runs."
      />
      <Chip tone={source === 'none' ? 'a' : 's'}>{SOURCE_LABEL[source]}</Chip>
      {reason ? <Muted>{reason}</Muted> : null}
      {withRuns.length ? (
        <ul aria-label="Suites" className="hs-stack">
          {suites.map((suite) => (
            <li key={suite.suite} aria-label={wordsOf(suite.suite)} className="hs-card hs-stack">
              <h2 className="hs-big">{wordsOf(suite.suite)}</h2>
              {suite.lastRun ? (
                <>
                  <RunLine run={suite.lastRun} />
                  <Muted>
                    Trend over {suite.trend.length} {suite.trend.length === 1 ? 'run' : 'runs'}:{' '}
                    {suite.trend
                      .map((run) =>
                        run.complete
                          ? percentLabel(run.reported.cases ? run.reported.passRate : run.synthetic.passRate)
                          : 'Incomplete',
                      )
                      .join(' · ')}
                    {suite.trend.every((run) => !run.reported.cases) ? ' (synthetic only)' : ''}
                  </Muted>
                </>
              ) : (
                <Muted>No live runs yet.</Muted>
              )}
              {suite.latestLabelRun ? (
                <Muted>
                  Label self-check · {suite.latestLabelRun.ranAt.slice(0, 10)} · No model calls; not
                  evaluation evidence.{suite.latestLabelRun.complete ? '' : ' Incomplete export.'}
                </Muted>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <Empty title="No nightly runs yet" />
      )}
    </div>
  );
}
