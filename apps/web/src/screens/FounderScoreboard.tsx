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
import { ChatMarksSection, DeskScoreSection } from './DeskScorePanels';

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

/** A run's verdict and where it came from: what stands beside its tables. */
function RunFacts({ run }: { run: EvalScoreboard }) {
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
    </>
  );
}

function RunTables({ run, label }: { run: EvalScoreboard; label: string }) {
  const shown = run.topFailures.length;
  return (
    <>
      <div>
        <h3>Finish line</h3>
        {run.finishLine.rows.length ? (
          <Scrolls>
            <table aria-label={`Finish line, ${label}`}>
              <thead>
                <tr>
                  <th scope="col">Measure</th>
                  <th scope="col" className="fp-num">
                    Count
                  </th>
                  <th scope="col" className="fp-num">
                    Rate
                  </th>
                  <th scope="col">Bar</th>
                  <th scope="col">Met</th>
                </tr>
              </thead>
              <tbody>
                {run.finishLine.rows.map((row) => (
                  <tr key={row.measure}>
                    <th scope="row">{row.label}</th>
                    <td className="fp-num">
                      {row.n} of {row.of}
                    </td>
                    <td className="fp-num">{percentLabel(row.rate)}</td>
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
      </div>

      <div>
        <h3>Sets</h3>
        {run.sets.length ? (
          <Scrolls>
            <table aria-label={`Sets, ${label}`}>
              <thead>
                <tr>
                  <th scope="col">Set</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="fp-num">
                    Passed
                  </th>
                  <th scope="col" className="fp-num">
                    Outside
                  </th>
                  <th scope="col" className="fp-num">
                    Spent
                  </th>
                  <th scope="col" className="fp-num">
                    Time
                  </th>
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
                    <td className="fp-num">
                      {set.passed} of {set.items}
                    </td>
                    <td className="fp-num">{set.outside}</td>
                    <td className="fp-num">{poundsLabel(set.spentPence)}</td>
                    <td className="fp-num">{durationLabel(Math.round(set.durationMs / 1000))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Scrolls>
        ) : (
          <Muted>No set was played.</Muted>
        )}
      </div>

      <div>
        <h3>Top failures</h3>
        {shown ? (
          <>
            {run.failureCount > shown ? (
              <Muted>
                The worst {shown} of {run.failureCount}.
              </Muted>
            ) : null}
            <Scrolls>
              <table aria-label={`Top failures, ${label}`}>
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
      </div>
    </>
  );
}

export function FounderScoreboard() {
  const view = useRoute('founderEvals');
  const me = useRoute('me');
  if (view.isPending) return <Loading label="Loading the scoreboard" />;
  if (view.isError) return <Failed what="the scoreboard" onRetry={() => void view.refetch()} />;
  const { source, tiers, unavailable } = view.data;
  return (
    <div className="fp-page">
      <div className="fp-head">
        <PageTitle
          title="Scoreboard"
          about="The evaluation harness's latest run of each tier, held to the finish line set for the messaging. Read only."
        />
        <Chip tone={source === 'none' ? 'a' : 's'}>{SOURCE_LABEL[source]}</Chip>
      </div>
      {unavailable ? <p role="status">{unavailable}</p> : null}
      {tiers.map(({ tier, latest }) => (
        <section key={tier} aria-label={TIER_LABEL[tier]} className="fp-group">
          <div className="fp-group-head">
            <h2>{TIER_LABEL[tier]}</h2>
            {latest ? <RunFacts run={latest} /> : null}
          </div>
          <div className="fp-group-body">
            {latest ? <RunTables run={latest} label={TIER_LABEL[tier]} /> : <Muted>No {tier} run yet.</Muted>}
          </div>
        </section>
      ))}
      <DeskScoreSection />
      <ChatMarksSection canMark={me.data?.capabilities.includes('desk.reply') ?? false} />
    </div>
  );
}
