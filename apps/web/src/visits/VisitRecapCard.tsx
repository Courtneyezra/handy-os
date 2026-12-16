import type { HomeCheckState } from '@handy-os/contracts';
import { Card } from '@handy-os/ui';
import './visit-recap.css';

interface Check {
  name: string;
  state: HomeCheckState;
}

/** A short reading of the visit, with the detailed checks kept below it. */
export function VisitRecapCard({ checks }: { checks: readonly Check[] }) {
  const fixed = checks.filter((check) => check.state === 'fixed').map((check) => check.name);
  const attention = checks.filter((check) => check.state === 'needs_work').map((check) => check.name);
  return (
    <Card className="hs-stack hs-visit-recap">
      <p className="hs-visit-recap-label">Your home visit</p>
      <h2>Visit recap</h2>
      {fixed.length > 0 && (
        <p>
          <b>Fixed during the visit:</b> {fixed.join(', ')}.
        </p>
      )}
      {attention.length > 0 ? (
        <p>
          <b>Needs attention:</b> {attention.join(', ')}.
        </p>
      ) : checks.length > 0 ? (
        <p>Nothing was marked as needing further work.</p>
      ) : (
        <p>The visit is complete.</p>
      )}
      {checks.length > 0 && <p>See the checks below for the full details.</p>}
    </Card>
  );
}
