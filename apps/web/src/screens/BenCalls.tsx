/**
 * The desk's phone, on every desk screen: a pop-up while a call is ringing, live or waiting for its
 * follow-up, with the call's facts prefilled from the enquiry for Ben to confirm.
 *
 * The call itself rings Ben's phone and is answered there (the call bridge); nothing here answers
 * it. The pop-up asks every few seconds whether there is a call, so it shows while the phone is
 * still ringing, whichever desk screen he is on. It is not on the wall screen: nobody is at it.
 */
import type { BenCallFacts } from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useState } from 'react';
import { CALLS_REFRESH_MS, usePost, useRoute } from '../api/hooks';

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
  const calls = useRoute('deskCalls', undefined, { refetchInterval: CALLS_REFRESH_MS });
  // The calls he has put aside, so the screen under the pop-up can be used. A new call shows again.
  const [hidden, setHidden] = useState<string | null>(null);
  // Said plainly, not announced: it is asked again every few seconds, and the screen has its own failures.
  if (calls.isError) return <p className="hs-callpop hs-callpop-note">Live calls could not be loaded.</p>;
  const items = calls.data?.items ?? [];
  if (!items.length) return null;
  const shown = items.map((call) => call.bridgeId).join(',');
  const aside = hidden === shown;
  const live = items.some((call) => call.status !== 'completed');
  return (
    <section aria-label="Ben's calls" className={`hs-callpop hs-stack${aside ? ' hs-callpop-aside' : ''}`}>
      <div className="hs-row">
        <h2 style={{ marginRight: 'auto' }}>
          {aside ? (live ? 'Live call' : 'Call follow-up') : 'Your calls'}
        </h2>
        <Button variant="ghost" size="sm" block={false} onClick={() => setHidden(aside ? null : shown)}>
          {aside ? 'Show' : 'Hide'}
        </Button>
      </div>
      {/* Put aside, not thrown away: what he has typed is still there when he shows it again. */}
      <div className="hs-stack" hidden={aside}>
        <p className="hs-tiny hs-mut">
          The call rings your phone. Answer it there, and confirm what you hear here.
        </p>
        {items.map((call) => (
          <CallFacts key={call.bridgeId} bridgeId={call.bridgeId} initial={call.facts} status={call.status} />
        ))}
      </div>
    </section>
  );
}
