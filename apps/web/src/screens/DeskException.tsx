/**
 * One exception, on its own screen. A quote that left the time steps shows the times and nothing
 * priced: the estimate, the limit he may take himself, and what he asks. The same card, with the
 * same actions, sits under that.
 */
import type { OutsideGuardrailsException } from '@handy-os/contracts';
import { allowedMinutes } from '@handy-os/domain';
import { useState } from 'react';
import { Link } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { minutesLabel } from '../lib/format';
import { Empty, Failed, Loading } from '../ui/states';
import { isCompletionCheck } from './CompletionCheck';
import { ExceptionCard } from './DeskExceptions';

/** The allowed time nearest what he asks, on the side of the estimate he asked for. */
function hisLimit(item: OutsideGuardrailsException): number | null {
  const allowed = allowedMinutes(item.estimatedMinutes, item.stepMinutes, item.maxSteps);
  const up = item.proposedMinutes > item.estimatedMinutes;
  const side = allowed.filter((minutes) =>
    up ? minutes > item.estimatedMinutes : minutes < item.estimatedMinutes,
  );
  if (side.length === 0) return allowed.includes(item.estimatedMinutes) ? item.estimatedMinutes : null;
  return side.reduce((best, minutes) =>
    Math.abs(minutes - item.proposedMinutes) < Math.abs(best - item.proposedMinutes) ? minutes : best,
  );
}

export function DeskException({ exceptionId }: { exceptionId: string }) {
  const queue = useRoute('deskExceptions', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const me = useRoute('me');
  const now = useNow();
  const canManage = me.data?.capabilities.includes('business.manage') ?? false;
  // What a step that took the card away did, kept for the card it was said about.
  const [said, setSaid] = useState<{ exceptionId: string; words: string }>();

  if (queue.isPending) return <Loading label="Loading the exception" />;
  if (queue.isError) return <Failed what="the exception" onRetry={() => void queue.refetch()} />;
  const item = queue.data.items.find((row) => row.id === exceptionId);
  if (!item)
    return said?.exceptionId === exceptionId ? (
      <div className="hs-stack hs-span">
        <p>
          <Link href="/desk">Back to what needs you</Link>
        </p>
        <p role="status">{said.words}</p>
      </div>
    ) : (
      <Empty title="That is not on the list" />
    );
  const times = item.kind === 'outside_guardrails' && item.reason === 'time_outside_steps' ? item : null;
  const limit = times ? hisLimit(times) : null;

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
          {limit !== null && (
            <div>
              <div className="hs-tiny hs-mut">His limit</div>
              <b>{minutesLabel(limit)}</b>
            </div>
          )}
          <div className="hs-ask">
            <div className="hs-tiny">He asks</div>
            <b>{minutesLabel(times.proposedMinutes)}</b>
          </div>
        </section>
      )}
      <ExceptionCard
        item={item}
        rank={1}
        now={now}
        canManage={canManage}
        refundLimitPence={queue.data.refundLimitPence}
        {...(isCompletionCheck(item) ? { onSaid: (words: string) => setSaid({ exceptionId, words }) } : {})}
      />
    </div>
  );
}
