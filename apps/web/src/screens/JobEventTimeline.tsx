import { useState } from 'react';
import { Card } from '@handy-os/ui';
import { useRoute } from '../api/hooks';
import { Section } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';

/** Ben's why view: the actual ordered record, with exact actors and referenced ids. */
export function JobEventTimeline({ jobId }: { jobId: string }) {
  const timeline = useRoute('deskJobEvents', { jobId });
  const [type, setType] = useState('');
  const [actor, setActor] = useState('');
  if (timeline.isPending) return <Loading label="Loading job events" />;
  if (timeline.isError) return <Failed what="job events" onRetry={() => void timeline.refetch()} />;
  const events = timeline.data.events;
  const visible = events.filter((e) => (!type || e.type === type) && (!actor || e.actor === actor));
  return (
    <Section title="Why: event record" count={visible.length}>
      <Card className="hs-stack">
        <label>
          Event type{' '}
          <select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">All event types</option>
            {[...new Set(events.map((e) => e.type))].sort().map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </label>
        <label>
          Actor{' '}
          <select value={actor} onChange={(e) => setActor(e.target.value)}>
            <option value="">All actors</option>
            {[...new Set(events.map((e) => e.actor))].sort().map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
        </label>
        {visible.length ? (
          <ol className="hs-stack" aria-label="Job events">
            {visible.map((e) => (
              <li key={e.id}>
                <strong>{e.type}</strong> · {e.actor} · <time dateTime={e.at}>{e.at}</time>
                {e.decision && (
                  <p>
                    {e.decision.eligible
                      ? 'Auto-send allowed'
                      : `Handyman check required: ${e.decision.reasons.map((r) => r.replaceAll('_', ' ')).join(', ')}`}
                    {e.decision.reviewSample ? ' · Selected for review' : ''}
                  </p>
                )}
                <p className="hs-tiny">
                  {e.subject}: {e.subjectId}
                </p>
                {Object.keys(e.payload).length > 0 && (
                  <details>
                    <summary>Referenced ids</summary>
                    <pre>{JSON.stringify(e.payload, null, 2)}</pre>
                  </details>
                )}
              </li>
            ))}
          </ol>
        ) : (
          <Empty title="No matching events" />
        )}
      </Card>
    </Section>
  );
}
