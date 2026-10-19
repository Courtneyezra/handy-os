/** The ops console (WP9): Config. */
import { PageTitle } from '../ui/chrome';
import { DeskTabs } from './DeskTabs';

export function OpsConfig() {
  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle title="Config" />
    </div>
  );
}
