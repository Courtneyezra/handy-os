/** Intake assumptions and exclusions, for whoever reads the job sheet. */
import type { JobSheet } from '@handy-os/contracts';

type ScopeLine = NonNullable<JobSheet['scope']['lines']>[number];

export function ScopeChecks({ lines }: { lines?: readonly ScopeLine[] }) {
  const checked = (lines ?? []).filter((line) => line.assumptions.length || line.notIncluded.length);
  if (!checked.length) return null;

  return (
    <section className="hs-stack" aria-labelledby="scope-checks-title">
      <h2 id="scope-checks-title">What the price assumes</h2>
      <p>Noted when the job was taken in.</p>
      {checked.map((line) => (
        <div className="hs-stack" key={line.description}>
          <h3>{line.description}</h3>
          {line.assumptions.length > 0 && (
            <div>
              <b>Assumptions</b>
              <ul>
                {line.assumptions.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            </div>
          )}
          {line.notIncluded.length > 0 && (
            <div>
              <b>Not included</b>
              <ul>
                {line.notIncluded.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ))}
    </section>
  );
}
