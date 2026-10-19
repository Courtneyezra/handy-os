/** The ops console (WP9): Metrics. */
import { PageTitle } from '../ui/chrome';
import { DeskTabs } from './DeskTabs';

export function OpsMetrics() {
  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle title="Metrics" />
    </div>
  );
}
