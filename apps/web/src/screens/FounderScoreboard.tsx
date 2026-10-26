/**
 * The scoreboard: the evaluation harness's latest run of each tier, the gate against the scripted
 * models and the live run against the real ones. Each shows the finish line the captain set for the
 * messaging, how each set did, and the worst failures. It only reads: nothing here starts a run.
 */
import type { EvalScoreboard, EvalScoreboardView, EvalSetResult, EvalTier } from '@handy-os/contracts';
import { Chip, KeyValue } from '@handy-os/ui';
import type { ReactNode } from 'react';
import { useRoute } from '../api/hooks';
import { dayTimeLabel, durationLabel, percentLabel, poundsLabel, wordsOf } from '../lib/format';
import { Muted, PageTitle } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';

const TIER_LABEL: Record<EvalTier, string> = {
  gate: 'Gate: scripted models',
  live: 'Live: real models',
};

const SOURCE_LABEL: Record<EvalScoreboardView['source'], string> = {
  langfuse: 'Read from Langfuse',
  directory: 'Read from the results directory',
  none: 'No scoreboard source',
};

const STATUS_LABEL: Record<EvalSetResult['status'], string> = {
  passed: 'Passed',
  failed: 'Failed',
  error: 'Error',
  refused: 'Refused',
  skipped: 'Skipped',
  spend_stopped: 'Stopped at the spend cap',
};

/** A table that scrolls inside its own box on a phone, so the page itself never does. */
function Scrolls({ children }: { children: ReactNode }) {
  return <div style={{ overflowX: 'auto' }}>{children}</div>;
}

/** An id or a commit, which may be long and has no spaces to break at. */
const Code = ({ children }: { children: string }) => (
  <code style={{ overflowWrap: 'anywhere' }}>{children}</code>
);

function Run({ run, label }: { run: EvalScoreboard; label: string }) {
  const shown = run.topFailures.length;
  return (
    <>
      <div className="hs-row">
        <Chip tone={run.pass ? 'g' : 'r'}>{run.pass ? 'Passed' : 'Not passed'}</Chip>
        <Chip tone={run.finishLine.pass ? 'g' : 'a'}>
          {run.finishLine.pass ? 'Finish line met' : 'Finish line not met'}
        </Chip>
      </div>
      <KeyValue
        rows={[
          ['Run', <Code key="run">{run.runId}</Code>],
          ['Ended', dayTimeLabel(run.endedAt)],
          ['Commit', run.commit ? <Code key="commit">{run.commit}</Code> : 'Not recorded'],
          ['Spent', poundsLabel(run.spentPence)],
        ]}
      />

      <h3 className="hs-ey">Finish line</h3>
      {run.finishLine.rows.length ? (
        <Scrolls>
          <table className="hs-tiny" aria-label={`Finish line, ${label}`}>
            <thead>
              <tr>
                <th scope="col">Measure</th>
                <th scope="col">Count</th>
                <th scope="col">Rate</th>
                <th scope="col">Bar</th>
                <th scope="col">Met</th>
              </tr>
            </thead>
            <tbody>
              {run.finishLine.rows.map((row) => (
                <tr key={row.measure}>
                  <th scope="row">{row.label}</th>
                  <td>
                    {row.n} of {row.of}
                  </td>
                  <td>{percentLabel(row.rate)}</td>
                  <td>{row.bar}</td>
                  <td>{row.pass ? 'Yes' : 'No'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Scrolls>
      ) : (
        <Muted>Nothing was measured against the finish line.</Muted>
      )}

      <h3 className="hs-ey">Sets</h3>
      {run.sets.length ? (
        <Scrolls>
          <table className="hs-tiny" aria-label={`Sets, ${label}`}>
            <thead>
              <tr>
                <th scope="col">Set</th>
                <th scope="col">Status</th>
                <th scope="col">Passed</th>
                <th scope="col">Outside</th>
                <th scope="col">Spent</th>
                <th scope="col">Time</th>
              </tr>
            </thead>
            <tbody>
              {run.sets.map((set) => (
                <tr key={set.set}>
                  <th scope="row">{wordsOf(set.set)}</th>
                  <td>
                    {STATUS_LABEL[set.status]}
                    {set.note ? <div className="hs-mut">{set.note}</div> : null}
                  </td>
                  <td>
                    {set.passed} of {set.items}
                  </td>
                  <td>{set.outside}</td>
                  <td>{poundsLabel(set.spentPence)}</td>
                  <td>{durationLabel(Math.round(set.durationMs / 1000))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Scrolls>
      ) : (
        <Muted>No set was played.</Muted>
      )}

      <h3 className="hs-ey">Top failures</h3>
      {shown ? (
        <>
          {run.failureCount > shown ? (
            <Muted>
              The worst {shown} of {run.failureCount}.
            </Muted>
          ) : null}
          <Scrolls>
            <table className="hs-tiny" aria-label={`Top failures, ${label}`}>
              <thead>
                <tr>
                  <th scope="col">Set</th>
                  <th scope="col">Id</th>
                  <th scope="col">Misses</th>
                  <th scope="col">Detail</th>
                </tr>
              </thead>
              <tbody>
                {run.topFailures.map((failure) => (
                  <tr key={`${failure.set}:${failure.id}`}>
                    <td>{wordsOf(failure.set)}</td>
                    <td>
                      <Code>{failure.id}</Code>
                    </td>
                    <td>{failure.misses.map(wordsOf).join(', ')}</td>
                    <td>{failure.detail ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Scrolls>
        </>
      ) : (
        <Muted>No failures.</Muted>
      )}
    </>
  );
}

export function FounderScoreboard() {
  const view = useRoute('founderEvals');
  if (view.isPending) return <Loading label="Loading the scoreboard" />;
  if (view.isError) return <Failed what="the scoreboard" onRetry={() => void view.refetch()} />;
  const { source, tiers, unavailable } = view.data;
  return (
    <div className="hs-stack hs-span">
      <PageTitle
        title="Scoreboard"
        about="The evaluation harness's latest run of each tier, held to the finish line set for the messaging. Read only."
      />
      <div>
        <Chip tone={source === 'none' ? 'a' : 's'}>{SOURCE_LABEL[source]}</Chip>
      </div>
      {unavailable ? <p role="status">{unavailable}</p> : null}
      {tiers.map(({ tier, latest }) => (
        <section key={tier} aria-label={TIER_LABEL[tier]} className="hs-card hs-stack">
          <h2 className="hs-big">{TIER_LABEL[tier]}</h2>
          {latest ? <Run run={latest} label={TIER_LABEL[tier]} /> : <Muted>No {tier} run yet.</Muted>}
        </section>
      ))}
    </div>
  );
}
