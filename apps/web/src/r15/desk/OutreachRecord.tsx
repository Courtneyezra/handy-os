import type { OverseeOutreach } from '@handy-os/contracts';
import { Link } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../../api/hooks';

const STATE_WORD = { waiting: 'Waiting for a person', taken: 'Taken by a person', closed: 'Logged' } as const;

/** The outreach run's checks, what became of each message, and the call it handed over, from the record. */
export function OutreachRecord({ callCommitmentId }: { callCommitmentId?: string | undefined }) {
  const outreach = useRoute('deskOverseeOutreach', {}, { refetchInterval: LIVE_REFRESH_MS });
  if (outreach.isPending) return <p className="r15d-meta">Loading the outreach record</p>;
  if (outreach.isError) return <p className="r15d-meta">The outreach record could not be read.</p>;
  const view: OverseeOutreach = outreach.data;
  const records = (n: number) => `${n} ${n === 1 ? 'record' : 'records'}`;
  return (
    <div aria-label="Outreach record">
      <p className="r15d-note">
        {view.enabled ? 'Outreach is on.' : 'Outreach is switched off.'} Tools:{' '}
        {view.tools.map((t) => `${t.tool.replace(/_/g, ' ')} ${t.level}`).join(', ')}.
      </p>
      <ul className="r15d-ow-steps" aria-label="Outreach checks">
        {view.checks.map((c) => (
          <li key={c.id}>
            <b>{c.label}</b> · {c.passed} passed · {c.stopped} stopped ({records(c.records.length)})
          </li>
        ))}
      </ul>
      <ul className="r15d-ow-steps" aria-label="Outreach results">
        {view.funnel.map((f) => (
          <li key={f.id}>
            <b>{f.label}</b> · {f.count} ({records(f.records.length)})
          </li>
        ))}
      </ul>
      {view.calls.length ? (
        <ul className="r15d-ow-steps" aria-label="Calls handed to a person">
          {view.calls.map((c) => (
            <li key={c.commitmentId}>
              <b>Call a prospect</b> · {STATE_WORD[c.state]}
              {c.commitmentId === callCommitmentId ? (
                <>
                  {' · '}
                  <Link href="/desk/operate">Open it in Operate</Link>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {view.prospects ? (
        <ul className="r15d-ow-steps" aria-label="Prospects">
          {view.prospects.map((p) => (
            <li key={p.partyId}>
              <b>{p.name}</b> · {p.kind.replace(/_/g, ' ')} · {p.stage.replace(/_/g, ' ')}
              {p.reply ? ` · “${p.reply}”` : ''}
            </li>
          ))}
        </ul>
      ) : (
        <p className="r15d-meta">Prospect names and replies are for staff who may see contact details.</p>
      )}
    </div>
  );
}
