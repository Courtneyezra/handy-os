/**
 * One finished home visit's payment: Ben approves it, pays by bank transfer and records that here.
 * It opens on the desk's stage, and under its row on the Payments due card.
 */
import { formatPence } from '@handy-os/domain';
import { Link } from 'wouter';
import { LIVE_REFRESH_MS, usePost, useRoute } from '../api/hooks';
import { PageTitle } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';
import { dayOf } from './landlordWords';
import { DeskPayment } from './JobMoney';

const CHANGES = ['deskVisitMoney', 'deskPayouts', 'handymanWork', 'handymanVisit'] as const;

export function DeskVisitPay({
  visitId,
  bare = false,
}: {
  visitId: string;
  /** Under a row that already names the visit. */ bare?: boolean;
}) {
  const view = useRoute('deskVisitMoney', { visitId }, { refetchInterval: LIVE_REFRESH_MS });
  const sign = usePost('signOffVisit', { visitId }, CHANGES);
  const record = usePost('recordManualVisitPayout', { visitId }, CHANGES);
  if (view.isPending) return <Loading label="Loading the visit’s payment" />;
  if (view.isError) return <Failed what="the visit’s payment" onRetry={() => void view.refetch()} />;
  const { address, visitedOn, handymanName, landlordId, money } = view.data;
  return (
    <div className="hs-stack hs-span">
      {!bare && <PageTitle level={2} title="Home visit payment" about={address} />}
      <p>
        {handymanName} finished the visit on {dayOf(visitedOn)}. It pays{' '}
        {formatPence(money.approvedPayPence ?? 0)} before any tax withheld, the walk round and the small fixes
        together.
      </p>
      <Link className="hs-tap" href={`/desk/landlords/${landlordId}`}>
        Open the landlord and the home’s visits
      </Link>
      <DeskPayment
        money={money}
        busy={sign.isPending || record.isPending}
        approve={() => sign.mutateAsync({})}
        record={(transfer) => record.mutateAsync(transfer)}
        changes={CHANGES}
        waiting="Payout approval is waiting on his paperwork. Check the records and try again."
      />
    </div>
  );
}
