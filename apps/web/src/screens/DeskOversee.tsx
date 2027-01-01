import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { OverseeScreen } from '../r15/desk/OverseeScreen';
import { Failed, Loading } from '../ui/states';

/** Oversee beside today's desk: Handy's work by skill, every commitment and the growth loop, read live from the record. */
export function DeskOversee() {
  const oversee = useRoute('deskOversee', {}, { refetchInterval: LIVE_REFRESH_MS });
  const work = useRoute('deskOverseeWork', {}, { refetchInterval: LIVE_REFRESH_MS });
  const loop = useRoute('deskOverseeLoop', {}, { refetchInterval: LIVE_REFRESH_MS });
  if (oversee.isPending || work.isPending || loop.isPending) return <Loading label="Loading work" />;
  if (oversee.isError || work.isError || loop.isError)
    return (
      <Failed
        what="work"
        onRetry={() => {
          void oversee.refetch();
          void work.refetch();
          void loop.refetch();
        }}
      />
    );
  return <OverseeScreen view={oversee.data} work={work.data} loop={loop.data} />;
}
