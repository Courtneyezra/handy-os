/** The live call's facts, prefilled from the enquiry and confirmed by Ben. */
import type { BenCallFacts } from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useState } from 'react';
import { LIVE_REFRESH_MS, usePost, useRoute } from '../api/hooks';

function CallFacts({
  bridgeId,
  initial,
  status,
}: {
  bridgeId: string;
  initial: BenCallFacts;
  status: string;
}) {
  const [previous, setPrevious] = useState(initial);
  const [facts, setFacts] = useState(initial);
  if (previous !== initial) {
    setPrevious(initial);
    setFacts((current) => ({
      name: current.name === previous.name ? initial.name : current.name,
      postcode: current.postcode === previous.postcode ? initial.postcode : current.postcode,
      job: current.job === previous.job ? initial.job : current.job,
      fit: current.fit === previous.fit ? initial.fit : current.fit,
    }));
  }
  const save = usePost('deskCallFacts', { bridgeId }, ['deskCalls', 'deskExceptions']);
  return (
    <form
      className="hs-card hs-stack"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate(facts);
      }}
    >
      <h3>{status === 'completed' ? 'Call follow-up' : 'Live call'}</h3>
      {(['name', 'postcode', 'job'] as const).map((field) => (
        <label key={field} className="hs-stack">
          {field === 'name' ? 'Customer name' : field === 'postcode' ? 'Job postcode' : 'What needs doing'}
          <input
            className="hs-field"
            value={facts[field]}
            required={field !== 'postcode'}
            maxLength={field === 'job' ? 500 : field === 'name' ? 120 : 12}
            onChange={(event) => setFacts({ ...facts, [field]: event.target.value })}
          />
        </label>
      ))}
      <label className="hs-stack">
        Can we take this job here?
        <select
          className="hs-field"
          value={facts.fit}
          onChange={(event) => setFacts({ ...facts, fit: event.target.value as BenCallFacts['fit'] })}
        >
          <option value="uncertain">Needs a check</option>
          <option value="clear">Yes, it fits</option>
          <option value="not_fit">No</option>
        </select>
      </label>
      <Button type="submit" disabled={save.isPending}>
        Confirm call facts
      </Button>
      {save.isSuccess && <p role="status">Call facts saved. Follow-up runs after the call and fit check.</p>}
      {save.isError && <p role="alert">The call facts did not save. Refresh and try again.</p>}
    </form>
  );
}

export function BenCalls() {
  const calls = useRoute('deskCalls', undefined, { refetchInterval: LIVE_REFRESH_MS });
  if (calls.isError) return <p role="alert">Live calls could not be loaded.</p>;
  if (!calls.data?.items.length) return null;
  return (
    <section aria-label="Ben's calls" className="hs-stack">
      <h2>Your calls</h2>
      {calls.data.items.map((call) => (
        <CallFacts key={call.bridgeId} bridgeId={call.bridgeId} initial={call.facts} status={call.status} />
      ))}
    </section>
  );
}
