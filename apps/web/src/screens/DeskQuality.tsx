/**
 * Receipts waiting to be looked at. They also stay on the main queue. Checking one does not hold
 * the job up.
 */
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { PageTitle } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { DeskTabs } from './DeskTabs';
import { ExceptionCard } from './DeskExceptions';

export function DeskQuality() {
  const queue = useRoute('deskExceptions', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const me = useRoute('me');
  const now = useNow();
  const canManage = me.data?.capabilities.includes('business.manage') ?? false;

  if (queue.isPending) return <Loading label="Loading receipts" />;
  if (queue.isError) return <Failed what="the receipts" onRetry={() => void queue.refetch()} />;
  const items = queue.data.items.filter((item) => item.kind === 'receipt_to_check');

  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle title="Quality" about="Receipts do not hold the job up." />
      {items.length ? (
        <ol aria-label="Receipts to check" className="hs-stack">
          {items.map((item, index) => (
            <li key={item.id}>
              <ExceptionCard item={item} rank={index + 1} now={now} canManage={canManage} />
            </li>
          ))}
        </ol>
      ) : (
        <Empty title="Nothing to check." />
      )}
    </div>
  );
}
