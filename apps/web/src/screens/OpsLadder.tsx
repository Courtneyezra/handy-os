/** The ops console (WP9): The autonomy ladder. */
import { PageTitle } from '../ui/chrome';
import { DeskTabs } from './DeskTabs';

export function OpsLadder() {
  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle title="The autonomy ladder" />
    </div>
  );
}
