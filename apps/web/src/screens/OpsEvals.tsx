/** The ops console (WP9): Evals. */
import { PageTitle } from '../ui/chrome';
import { DeskTabs } from './DeskTabs';

export function OpsEvals() {
  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle title="Evals" />
    </div>
  );
}
