/** The ops console (WP9): Review threads. */
import { PageTitle } from '../ui/chrome';
import { DeskTabs } from './DeskTabs';

export function OpsReview() {
  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle title="Review threads" />
    </div>
  );
}
