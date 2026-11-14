/**
 * Ben's 8am brief, read on the desk. Before 8am London the API says it has not opened. The lines
 * are the morning's words. This screen sends nothing.
 */
import { Message } from '@handy-os/ui';
import { Link } from 'wouter';
import { useRoute } from '../api/hooks';
import { plural, runningFineLabel } from '../lib/format';
import { PageTitle } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';

export function DeskBrief() {
  const brief = useRoute('deskBrief');

  if (brief.isPending) return <Loading label="Loading this morning's brief" />;
  if (brief.isError) return <Failed what="the brief" onRetry={() => void brief.refetch()} />;
  const view = brief.data;

  if (!view.available) {
    return (
      <div className="hs-stack hs-span">
        <PageTitle title="8am brief" about="Today's brief arrives at 8am. The queue is there until then." />
        <p>
          <Link href="/desk/needs">Open the queue</Link>
        </p>
      </div>
    );
  }

  return (
    <div className="hs-stack hs-span">
      <PageTitle title="8am brief" about="This morning, as the desk has it. Nothing here is sent." />
      <section aria-label="This morning's brief" className="hs-stack">
        {view.lines.map((line, index) => (
          <Message key={`${index}-${line}`} from="them">
            {line}
          </Message>
        ))}
      </section>
      <Link href="/desk/needs" className="hs-card hs-stack">
        <b>Open today's list</b>
        <span>{plural(view.needsYou, 'thing needs you', 'things need you')}</span>
        <span>{runningFineLabel(view.runningFine)}</span>
      </Link>
    </div>
  );
}
