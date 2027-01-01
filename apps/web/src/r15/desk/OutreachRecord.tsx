import type { OutreachRecordRef, OverseeOutreach } from '@handy-os/contracts';
import { useState } from 'react';
import { Link } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../../api/hooks';

const STATE_WORD = { waiting: 'Waiting for a person', taken: 'Taken by a person', closed: 'Logged' } as const;

/** One record behind a count, read only when the reader opens it. */
function RecordDetail({ record }: { record: OutreachRecordRef }) {
  const detail = useRoute('deskOverseeOutreachRecord', { kind: record.kind, id: record.id });
  if (detail.isPending) return <p className="r15d-meta">Loading the record</p>;
  if (detail.isError) return <p className="r15d-meta">That record is not available to you.</p>;
  return (
    <div className="r15d-note" role="group" aria-label={detail.data.title}>
      <b>{detail.data.title}</b>
      <ul>
        {detail.data.lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

/** A count with the records behind it: each opens to what the record says. */
function Counted({
  label,
  summary,
  records,
}: {
  label: string;
  summary: string;
  records: OutreachRecordRef[];
}) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <li>
      <b>{label}</b> · {summary}
      {records.length ? (
        <ul aria-label={`Records for ${label}`}>
          {records.map((record, n) => (
            <li key={record.id}>
              <button
                type="button"
                className="r15d-ow-back"
                aria-expanded={open === record.id}
                onClick={() => setOpen(open === record.id ? null : record.id)}
              >
                {`Record ${n + 1}`}
              </button>
              {open === record.id ? <RecordDetail record={record} /> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** The outreach run's checks, what became of each message, and the call it handed over, from the record. */
export function OutreachRecord() {
  const outreach = useRoute('deskOverseeOutreach', {}, { refetchInterval: LIVE_REFRESH_MS });
  const [call, setCall] = useState<string | null>(null);
  if (outreach.isPending) return <p className="r15d-meta">Loading the outreach record</p>;
  if (outreach.isError) return <p className="r15d-meta">The outreach record could not be read.</p>;
  const view: OverseeOutreach = outreach.data;
  return (
    <div aria-label="Outreach record">
      <p className="r15d-note">
        {view.enabled ? 'Outreach is on.' : 'Outreach is switched off.'} Tools:{' '}
        {view.tools.map((t) => `${t.tool.replace(/_/g, ' ')} ${t.level}`).join(', ')}. Counts cover the newest{' '}
        {view.window.shown} of {view.window.total} prospects.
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
      {view.calls.length ? (
        <ul className="r15d-ow-steps" aria-label="Calls handed to a person">
          {view.calls.map((c) => (
            <li key={c.commitmentId}>
              <b>Call a prospect</b> · {STATE_WORD[c.state]} · {c.holder}
              {c.actionable ? (
                <>
                  {' · '}
                  <Link href={`/desk/operate?open=${c.commitmentId}`}>Open this call in Operate</Link>
                </>
              ) : null}{' '}
              <button
                type="button"
                className="r15d-ow-back"
                aria-expanded={call === c.commitmentId}
                onClick={() => setCall(call === c.commitmentId ? null : c.commitmentId)}
              >
                {c.state === 'closed' ? 'Open the outcome' : 'Open the call record'}
              </button>
              {call === c.commitmentId ? (
                <RecordDetail record={{ kind: 'commitment', id: c.commitmentId }} />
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
