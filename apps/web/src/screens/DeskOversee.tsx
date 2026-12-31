import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { OverseeScreen } from '../r15/desk/OverseeScreen';
import { Failed, Loading } from '../ui/states';

/** Oversee beside today's desk: every commitment of the business, read live from the commitment record. */
export function DeskOversee() {
  const oversee = useRoute('deskOversee', {}, { refetchInterval: LIVE_REFRESH_MS });
  if (oversee.isPending) return <Loading label="Loading commitments" />;
  if (oversee.isError) return <Failed what="commitments" onRetry={() => void oversee.refetch()} />;
  return <OverseeScreen view={oversee.data} />;
}
