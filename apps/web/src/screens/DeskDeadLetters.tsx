/** The queued work the worker gave up on. Nothing here retries it yet; it is the list a person reads. */
import type { DeadLetterItem } from '@handy-os/contracts';
import { Chip } from '@handy-os/ui';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { timeLabel, wordsOf } from '../lib/format';
import { Muted, PageTitle } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { DeskTabs } from './DeskTabs';

/** The ids a payload carries, as `name: id` lines. */
function payloadLines(payload: DeadLetterItem['payload']): string[] {
  return Object.entries(payload).map(([key, value]) => `${key}: ${String(value)}`);
}

export function DeskDeadLetters() {
  const list = useRoute('deskDeadLetters', {}, { refetchInterval: LIVE_REFRESH_MS });
  const now = useNow();
  if (list.isPending) return <Loading label="Loading stuck work" />;
  if (list.isError) return <Failed what="stuck work" onRetry={() => void list.refetch()} />;
  const { jobs } = list.data;
  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle
        title="Stuck work"
        about="Queued work the worker gave up on after its last attempt, newest first."
      />
      <Muted>Each one was tried as many times as its kind allows. Nothing here is retried by itself.</Muted>
      {jobs.length ? (
        <ul aria-label="Stuck work" className="hs-stack">
          {jobs.map((job) => (
            <li key={job.id} className="hs-card">
              <h2 className="hs-big">{wordsOf(job.type)}</h2>
              <Chip tone="a">
                Gave up {job.diedAt ? timeLabel(job.diedAt, now) : 'at an unknown time'} after {job.attempts}{' '}
                of {job.maxAttempts} attempts
              </Chip>
              {job.lastError ? <p>{job.lastError}</p> : <Muted>No error was recorded.</Muted>}
              {payloadLines(job.payload).map((line) => (
                <Muted key={line}>{line}</Muted>
              ))}
            </li>
          ))}
        </ul>
      ) : (
        <Empty title="Nothing is stuck" />
      )}
    </div>
  );
}
