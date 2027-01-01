import type { OutreachRecordRef, OverseeOutreach } from '@handy-os/contracts';
import { LIVE_REFRESH_MS, useRoute } from '../../api/hooks';

/** A count with the number of records behind it. */
function Counted({
  label,
  summary,
  records,
}: {
  label: string;
  summary: string;
  records: OutreachRecordRef[];
}) {
  return (
    <li>
      <b>{label}</b> · {summary}
      {records.length ? ` · ${records.length} ${records.length === 1 ? 'record' : 'records'}` : ''}
    </li>
  );
}

/** The outreach run's checks, what became of each message, and the call it handed over, from the record. */
export function OutreachRecord() {
  const outreach = useRoute('deskOverseeOutreach', {}, { refetchInterval: LIVE_REFRESH_MS });
  if (outreach.isPending) return <p className="r15d-meta">Loading the outreach record</p>;
  if (outreach.isError) return <p className="r15d-meta">The outreach record could not be read.</p>;
  const view: OverseeOutreach = outreach.data;
  return (
    <div aria-label="Outreach record">
      <p className="r15d-note">
        {view.enabled ? 'Outreach is on.' : 'Outreach is switched off.'} Tools:{' '}
        {view.tools.map((t) => `${t.tool.replace(/_/g, ' ')} ${t.level}`).join(', ')}. Prospect counts cover
        the newest {view.window.shown} of {view.window.total} prospects; refused add attempts are
        business-wide.
      </p>
      <ul className="r15d-ow-steps" aria-label="Outreach checks">
        {view.checks.map((c) => (
          <Counted
            key={c.id}
            label={c.label}
            summary={`${c.cleared} cleared · ${c.stopped} stopped · ${c.notChecked} not checked`}
            records={c.records}
          />
        ))}
      </ul>
      <ul className="r15d-ow-steps" aria-label="Outreach results">
        {view.funnel.map((f) => (
          <Counted key={f.id} label={f.label} summary={String(f.count)} records={f.records} />
        ))}
      </ul>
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
