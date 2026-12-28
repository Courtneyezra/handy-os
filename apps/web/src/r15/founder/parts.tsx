import type { MoneyPower, SuggestionRow, UntouchedShare } from './types';

/** The share of paid jobs nobody touched, opening onto the jobs behind it. */
export function Untouched({ share }: { share: UntouchedShare }) {
  return (
    <section className="bk-card r15f-card" aria-label="Paid with nobody touching it">
      <div className="bk-eyebrow">Nobody touched · {share.period}</div>
      <p className="r15f-big">{share.percent}%</p>
      <p className="r15f-note">of paid jobs reached paid with nobody touching them.</p>
      <details className="r15f-jobs" open={share.open}>
        <summary>{share.open ? 'Hide the jobs behind it' : 'Open the jobs behind it'}</summary>
        <ul>
          {share.jobs.map((job) => (
            <li key={job.ref}>
              <span className="r15f-ref">{job.ref}</span>
              <span>{job.title}</span>
              <span className="r15f-when">{job.paidAt}</span>
            </li>
          ))}
        </ul>
        <p className="r15f-note">{share.touchedCount} other paid jobs had a person touch them.</p>
      </details>
    </section>
  );
}

/** Handy's private suggestion appears only on rows where Ben has already decided. */
export function Suggestions({ rows, note }: { rows: readonly SuggestionRow[]; note: string }) {
  return (
    <section className="bk-card r15f-card" aria-label="Handy’s suggestions beside Ben’s decisions">
      <div className="bk-eyebrow">Handy vs Ben · sample</div>
      <table className="r15f-compare">
        <thead>
          <tr>
            <th scope="col">Case</th>
            <th scope="col">Ben decided</th>
            <th scope="col">Handy suggested</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <th scope="row">{row.subject}</th>
              <td>{row.benDecision ?? 'Not decided yet'}</td>
              <td className={row.benDecision === null ? 'r15f-hidden' : undefined}>
                {row.benDecision === null ? 'Hidden until Ben decides' : row.handySuggested}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="r15f-note">{note}</p>
    </section>
  );
}

export function PowerRow({ power }: { power: MoneyPower }) {
  const on = power.state === 'on';
  return (
    <li className="r15f-power">
      <div>
        <b>{power.name}</b>
        <span className="r15f-note">{power.subjects}</span>
      </div>
      <span className={`r15f-state ${on ? 'r15f-on' : 'r15f-off'}`}>
        {on ? `On · ${power.limit ?? ''}` : `Off · ${power.offWord}`}
      </span>
      <dl className="r15f-fields" aria-label={`${power.name}: obligation`}>
        {(
          [
            ['Owner', power.accountable],
            [on ? 'Review on' : 'Needs', power.dueAt],
            ['Next', power.nextAction],
            ['Closes with', power.closureEvidence],
          ] as const
        ).map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </li>
  );
}
