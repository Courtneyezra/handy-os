/** The landlord's saved limits in one line, read from the route the Plan page uses. */
import { Link } from 'wouter';
import { useRoute, LIVE_REFRESH_MS } from '../../api/hooks';
import { money } from './money';

export function LimitLine() {
  const read = useRoute('myPlan', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const plan = read.data;
  if (plan?.status !== 'active') return null;
  return (
    <p className="hs-mine-sub hs-mine-limits">
      {plan.spendingLimitPence === 0
        ? 'We ask you before every repair'
        : `Repairs up to ${money(plan.spendingLimitPence)}, emergencies up to ${money(plan.emergencyLimitPence)}, go ahead without asking you`}
      {' · '}
      <Link href="/my-homes/plan">Change</Link>
    </p>
  );
}
