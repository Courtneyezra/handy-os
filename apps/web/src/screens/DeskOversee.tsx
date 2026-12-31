import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { OverseeScreen } from '../r15/desk/OverseeScreen';
import { Failed, Loading } from '../ui/states';

/** Oversee beside today's desk: Handy's work by skill and every commitment, read live from the record. */
export function DeskOversee() {
  const oversee = useRoute('deskOversee', {}, { refetchInterval: LIVE_REFRESH_MS });
  const work = useRoute('deskOverseeWork', {}, { refetchInterval: LIVE_REFRESH_MS });
  if (oversee.isPending || work.isPending) return <Loading label="Loading work" />;
  if (oversee.isError || work.isError)
    return (
      <Failed
        what="work"
        onRetry={() => {
          void oversee.refetch();
          void work.refetch();
        }}
      />
    );
  return <OverseeScreen view={oversee.data} work={work.data} />;
}
