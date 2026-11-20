/**
 * The call follow-up form, inline on a "Needs you" call card: the call's facts prefilled from the
 * enquiry or the post-call reading, for Ben to confirm.
 *
 * The call itself rings Ben's phone and is answered there (the call bridge); nothing on the desk
 * answers it and a live call shows nothing here. The card is raised with the key `call_fit:<bridgeId>`
 * and the card's id is that key, so the call is found from the card without any new field.
 */
import type { BenCallFacts } from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useState } from 'react';
import { LIVE_REFRESH_MS, usePost, useRoute } from '../api/hooks';

export function CallFacts({ bridgeId, initial }: { bridgeId: string; initial: BenCallFacts }) {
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
      className="hs-stack"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate(facts);
      }}
    >
      <h3>Call follow-up</h3>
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

const BLANK_FACTS: BenCallFacts = { name: '', postcode: '', job: '', fit: 'uncertain' };

/** The bridge a card is about: the exception key is `call_fit:<bridgeId>`, and the card's id is the key. */
export function callBridgeOf(item: { kind: string; id: string; reason?: string }): string | null {
  if (item.kind !== 'held' || (item.reason !== 'call_fit_uncertain' && item.reason !== 'call_not_fit'))
    return null;
  return item.id.startsWith('call_fit:') ? item.id.slice('call_fit:'.length) : null;
}

/** The follow-up form for the call a card is about, prefilled from what the desk read of that call. */
export function CallFollowUp({ bridgeId }: { bridgeId: string }) {
  const calls = useRoute('deskCalls', undefined, { refetchInterval: LIVE_REFRESH_MS });
  if (calls.isPending) return null;
  if (calls.isError) return <p className="hs-tiny hs-mut">The call facts could not be loaded.</p>;
  // A call the read no longer lists can still be confirmed: the form starts empty.
  const call = calls.data.items.find((item) => item.bridgeId === bridgeId);
  return <CallFacts key={bridgeId} bridgeId={bridgeId} initial={call?.facts ?? BLANK_FACTS} />;
}
