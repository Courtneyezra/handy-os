/**
 * The durable workflows running for the business: which step each is on, what it waits on and until
 * when, and the ones that finished in error recently. Read only; nothing here resumes or cancels one.
 */
import type { WorkflowRunItem } from '@handy-os/contracts';
import { Chip } from '@handy-os/ui';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { plural, timeLabel } from '../lib/format';
import { Muted, PageTitle } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { DeskTabs } from './DeskTabs';

const STATUS: Record<WorkflowRunItem['status'], { label: string; tone: 'a' | 'g' | 'r' | 's' }> = {
  PENDING: { label: 'Running', tone: 'g' },
  ENQUEUED: { label: 'Queued', tone: 's' },
  DELAYED: { label: 'Delayed', tone: 's' },
  ERROR: { label: 'Failed', tone: 'r' },
  MAX_RECOVERY_ATTEMPTS_EXCEEDED: { label: 'Gave up recovering', tone: 'r' },
};

const CASE_KIND: Record<NonNullable<WorkflowRunItem['caseKind']>, string> = {
  job: 'Job',
  case_file: 'Case',
};

function waitLine(flow: WorkflowRunItem, now: Date): string | null {
  if (!flow.waiting) return null;
  const until = timeLabel(flow.waiting.until, now);
  const late = Date.parse(flow.waiting.until) < now.getTime() ? ' (overdue)' : '';
  return flow.waiting.on === 'message'
    ? `Waiting for a message until ${until}${late}`
    : `Sleeping until ${until}${late}`;
}

export function DeskWorkflowRuns() {
  const list = useRoute('deskWorkflowRuns', {}, { refetchInterval: LIVE_REFRESH_MS });
  const now = useNow();
  if (list.isPending) return <Loading label="Loading running flows" />;
  if (list.isError) return <Failed what="running flows" onRetry={() => void list.refetch()} />;
  const { flows, windowHours } = list.data;
  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle
        title="Running flows"
        about="The durable workflows in flight for this business, latest change first."
      />
      <Muted>
        Flows that failed in the last {plural(windowHours, 'hour')} are listed too. Nothing here is changed.
      </Muted>
      {flows.length ? (
        <ul aria-label="Running flows" className="hs-stack">
          {flows.map((flow) => {
            const status = STATUS[flow.status];
            const wait = waitLine(flow, now);
            return (
              <li key={flow.workflowId} className="hs-card">
                <h2 className="hs-big">{flow.name}</h2>
                <Chip tone={status.tone}>{status.label}</Chip>
                <Muted>
                  {flow.caseKind ? CASE_KIND[flow.caseKind] : 'Case'}: {flow.caseId}
                </Muted>
                <p>
                  {flow.step ? `Step: ${flow.step}` : 'No step recorded yet'} (
                  {plural(flow.stepsRecorded, 'step')} recorded)
                </p>
                {wait && <p>{wait}</p>}
                <Muted>
                  Started {timeLabel(flow.startedAt, now)}, last changed {timeLabel(flow.updatedAt, now)}
                  {flow.finishedAt ? `, failed ${timeLabel(flow.finishedAt, now)}` : ''}
                </Muted>
                {flow.attempts > 1 && <Muted>Recovered {plural(flow.attempts - 1, 'time')}</Muted>}
                {flow.stepErrors > 0 && <Muted>{plural(flow.stepErrors, 'step error')}</Muted>}
                {flow.lastError && <p>{flow.lastError}</p>}
              </li>
            );
          })}
        </ul>
      ) : (
        <Empty title="No flows are running" />
      )}
    </div>
  );
}
