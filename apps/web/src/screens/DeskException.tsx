/**
 * One exception, on its own screen. A quote that left the time steps shows the times and nothing
 * priced: the estimate, the limit he may take himself, and what he asks. The same card, with the
 * same actions, sits under that.
 */
import type { OutsideGuardrailsException } from '@handy-os/contracts';
import { Link } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { minutesLabel } from '../lib/format';
import { Empty, Failed, Loading } from '../ui/states';
import { ExceptionCard } from './DeskExceptions';

/** How far he may move the estimate himself, in the direction he asked. */
function hisLimit(item: OutsideGuardrailsException): number {
  const room = item.stepMinutes * item.maxSteps;
  return item.proposedMinutes >= item.estimatedMinutes
    ? item.estimatedMinutes + room
    : Math.max(0, item.estimatedMinutes - room);
}

export function DeskException({ exceptionId }: { exceptionId: string }) {
  const queue = useRoute('deskExceptions', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const me = useRoute('me');
  const now = useNow();
  const canManage = me.data?.capabilities.includes('business.manage') ?? false;

  if (queue.isPending) return <Loading label="Loading the exception" />;
  if (queue.isError) return <Failed what="the exception" onRetry={() => void queue.refetch()} />;
  const item = queue.data.items.find((row) => row.id === exceptionId);
  if (!item) return <Empty title="That is not on the list" />;
  const times = item.kind === 'outside_guardrails' && item.reason === 'time_outside_steps' ? item : null;

  return (
    <div className="hs-stack hs-span">
      <p>
        <Link href="/desk">Back to what needs you</Link>
      </p>
      {times && (
        <section aria-label="The times" className="hs-card hs-times">
          <div>
            <div className="hs-tiny hs-mut">Estimate</div>
            <b>{minutesLabel(times.estimatedMinutes)}</b>
          </div>
          <div>
            <div className="hs-tiny hs-mut">His limit</div>
            <b>{minutesLabel(hisLimit(times))}</b>
          </div>
          <div className="hs-ask">
            <div className="hs-tiny">He asks</div>
            <b>{minutesLabel(times.proposedMinutes)}</b>
          </div>
        </section>
      )}
      <ExceptionCard item={item} rank={1} now={now} canManage={canManage} />
    </div>
  );
}
