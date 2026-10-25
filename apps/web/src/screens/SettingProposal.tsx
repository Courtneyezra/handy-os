/**
 * A founder setting change waiting for its co-sign (the captain's answer D8): what would change, why,
 * and who asked. Its signer co-signs it, which makes it live, or declines it; the person who asked for
 * it sees it waiting and cannot co-sign it themselves.
 */
import type { SettingProposalView } from '@handy-os/contracts';
import { Button, KeyValue } from '@handy-os/ui';
import { ApiFailure } from '../api/client';
import { usePost } from '../api/hooks';
import { dayTimeLabel } from '../lib/format';

const failureWords = (error: unknown): string =>
  error instanceof ApiFailure && error.reason ? error.reason : 'That did not go through. Try again.';

export function SettingProposalCard({ proposal }: { proposal: SettingProposalView }) {
  const decide = usePost('settingProposalDecide', { proposalId: proposal.id }, [
    'settingProposals',
    'founderSettings',
    'founderView',
  ]);
  const waitingOn = proposal.signer === 'ben' ? 'Ben’s co-sign' : 'a second signer';
  return (
    <section aria-label={`${proposal.label}: waiting for ${waitingOn}`} className="hs-card hs-stack">
      <b>
        {proposal.label}: waiting for {waitingOn}
      </b>
      {proposal.changes.length ? (
        <KeyValue rows={proposal.changes.map((c) => [c.label, `${c.before} → ${c.after}`])} />
      ) : null}
      {proposal.notes.map((note) => (
        <p key={note} className="hs-tiny hs-mut">
          {note}
        </p>
      ))}
      <p className="hs-tiny">
        Asked for by {proposal.proposedBy}, {dayTimeLabel(proposal.proposedAt)}
        {proposal.reason ? `: “${proposal.reason}”` : '.'}
      </p>
      {proposal.canDecide ? (
        <div className="hs-row">
          <Button
            block={false}
            disabled={decide.isPending}
            onClick={() => void decide.mutateAsync({ decision: 'approve' }).catch(() => undefined)}
          >
            Co-sign and make it live
          </Button>
          <Button
            variant="ghost"
            block={false}
            disabled={decide.isPending}
            onClick={() => void decide.mutateAsync({ decision: 'decline' }).catch(() => undefined)}
          >
            Decline
          </Button>
        </div>
      ) : null}
      {decide.isError ? (
        <p role="alert" className="hs-alert">
          {failureWords(decide.error)}
        </p>
      ) : null}
    </section>
  );
}
