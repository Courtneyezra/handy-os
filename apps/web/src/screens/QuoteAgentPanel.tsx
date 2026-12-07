/**
 * The measuring agent's weekly report on the who-books screen: what it read, what it moved and why,
 * and the founder's controls: its mode, a lock on a test and undo of its last change to one. The
 * agent moves how many links each approved page variant is shown to, and nothing else.
 */
import {
  QUOTE_PAGE_EXPERIMENTS,
  QUOTE_PAGE_TEST_WORDS,
  type QuoteAgentEdit,
  type QuoteAgentLogEntry,
  type QuoteAgentView,
  type QuotePageExperiment,
} from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { usePost, useRoute, reasonOf } from '../api/hooks';
import { Muted } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';

const GROUP_WORDS: Record<string, string> = {
  own_home: 'Their own home',
  landlord: 'A landlord',
  managing_agent: 'A managing agent',
  business_premises: 'Business premises',
  unknown: 'Not read',
};

const OUTCOME_WORDS: Record<string, string> = {
  moved: 'moved the split',
  proposed: 'proposes a move (no split changed)',
  unchanged: 'left the split as it was',
  too_little_data: 'read too few opened links to move anything',
  locked: 'left alone: locked',
};

const VARIANT_WORDS: Record<string, string> = {
  express: 'Express page',
  live: 'Earlier page',
  preset: 'Day already chosen',
  required: 'Day to pick',
  dark: 'Dark bar',
  light: 'Light bar',
  shown: 'Gift card shown',
  hidden: 'Gift card hidden',
};
const variantWord = (v: string) => VARIANT_WORDS[v] ?? v;
/** A split in the test's own variant order: the database hands its keys back shortest first. */
const splitWords = (test: QuotePageExperiment, split: Record<string, number>) =>
  QUOTE_PAGE_EXPERIMENTS[test].map((v) => `${variantWord(v)} ${split[v] ?? 0}%`).join(', ');

function Latest({ entry }: { entry: QuoteAgentLogEntry | undefined }) {
  const report = entry?.report;
  if (!report) return <Muted>The agent has not run yet. It runs once a week, on Monday morning.</Muted>;
  return (
    <div className="hs-stack">
      <p>
        <strong>Last run</strong> {entry.at.slice(0, 10)}: read links first opened {report.from} to{' '}
        {report.to}, mode {report.mode}.
      </p>
      {report.tests.length === 0 ? (
        <Muted>No page test is running, so there was nothing to read.</Muted>
      ) : (
        <ul>
          {report.tests.map((t) => (
            <li key={t.test}>
              <strong>{QUOTE_PAGE_TEST_WORDS[t.test]}</strong>: {OUTCOME_WORDS[t.outcome]}.
              {t.groups
                .filter((g) => QUOTE_PAGE_EXPERIMENTS[t.test].some((v) => g.from[v] !== g.to[v]))
                .map((g) => (
                  <div key={g.group} className="hs-tiny">
                    {GROUP_WORDS[g.group]}: {splitWords(t.test, g.from)} to {splitWords(t.test, g.to)}
                    {g.stopped.length ? `; stopped ${g.stopped.map(variantWord).join(', ')}` : ''}. Read:{' '}
                    {QUOTE_PAGE_EXPERIMENTS[t.test]
                      .map(
                        (v) =>
                          `${variantWord(v)} ${g.evidence[v]?.booked ?? 0} of ${g.evidence[v]?.opened ?? 0}`,
                      )
                      .join(', ')}
                    .
                  </div>
                ))}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function QuoteAgentPanel() {
  const view = useRoute('quoteAgent');
  const edit = usePost('quoteAgentEdit', {}, ['quoteAgent']);
  if (view.isPending) return <Loading label="Loading the measuring agent" />;
  if (view.isError) return <Failed what="the measuring agent" onRetry={() => void view.refetch()} />;
  const data: QuoteAgentView = view.data;
  const send = (body: QuoteAgentEdit) => edit.mutate(body);
  const changedBy = (test: QuotePageExperiment) =>
    data.log.some((l) => l.by === 'agent' && l.changed.includes(test));
  const latest = data.log.find((l) => l.by === 'agent' && l.report);

  return (
    <section className="hs-stack" aria-label="Measuring agent">
      <h3 className="hs-ey">Measuring agent</h3>
      <Muted>
        Once a week it reads how each running page test has booked, across every kind of customer together,
        and shifts how many links each variant is shown to. It keeps a fifth of links on the standard page,
        stops a variant that books clearly worse, and changes no price and no words.
      </Muted>
      <Latest entry={latest} />
      <div className="hs-stack">
        <p>
          Mode: <strong>{data.mode === 'shift' ? 'shifts the split' : 'proposes only'}</strong>
        </p>
        <div>
          <Button
            variant="slate"
            size="sm"
            block={false}
            disabled={edit.isPending}
            onClick={() => send({ action: 'mode', mode: data.mode === 'shift' ? 'propose' : 'shift' })}
          >
            {data.mode === 'shift' ? 'Only propose' : 'Let it shift the split'}
          </Button>
        </div>
      </div>
      {data.tests
        .filter((t) => t.running || t.locked)
        .map((t) => (
          <div key={t.test} className="hs-stack">
            <p>
              <strong>{QUOTE_PAGE_TEST_WORDS[t.test]}</strong>
              {t.locked ? ' (locked)' : ''}
            </p>
            <ul className="hs-tiny">
              {Object.entries(t.split).map(([group, split]) => (
                <li key={group}>
                  {GROUP_WORDS[group]}: {splitWords(t.test, split)}
                </li>
              ))}
            </ul>
            <div>
              <Button
                variant="slate"
                size="sm"
                block={false}
                disabled={edit.isPending}
                onClick={() => send({ action: t.locked ? 'unlock' : 'lock', test: t.test })}
              >
                {t.locked
                  ? `Unlock ${QUOTE_PAGE_TEST_WORDS[t.test]}`
                  : `Lock ${QUOTE_PAGE_TEST_WORDS[t.test]}`}
              </Button>{' '}
              {changedBy(t.test) ? (
                <Button
                  variant="slate"
                  size="sm"
                  block={false}
                  disabled={edit.isPending}
                  onClick={() => send({ action: 'undo', test: t.test })}
                >
                  {`Undo its last change to ${QUOTE_PAGE_TEST_WORDS[t.test]}`}
                </Button>
              ) : null}
            </div>
          </div>
        ))}
      {edit.isError ? <p role="alert">{reasonOf(edit.error) ?? 'That did not go through.'}</p> : null}
      {data.log.length ? (
        <details>
          <summary>Log of every change</summary>
          <ul className="hs-tiny">
            {data.log.map((l) => (
              <li key={l.version}>
                {l.at.slice(0, 10)}, {l.by === 'agent' ? 'agent' : 'founder'}: {l.reason ?? 'no reason kept'}
                {l.changed.length
                  ? ` (moved ${l.changed.map((t) => QUOTE_PAGE_TEST_WORDS[t]).join(', ')})`
                  : ''}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
