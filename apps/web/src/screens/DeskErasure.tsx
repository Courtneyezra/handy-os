import { useState } from 'react';
import { Button } from '@handy-os/ui';
import { usePost } from '../api/hooks';
import { PageTitle } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';
import { EraseCustomer } from './EraseCustomer';

export function DeskErasure() {
  const [input, setInput] = useState('');
  const lookup = usePost('deskErasurePerson', {}, []);
  const person = lookup.data?.person;
  return (
    <div className="hs-stack hs-span">
      <PageTitle
        level={2}
        title="Erasure"
        about="Find a person by their exact phone number or email address."
      />
      <form
        className="hs-stack"
        onSubmit={(event) => {
          event.preventDefault();
          void lookup.mutateAsync({ identifier: input.trim() }).catch(() => undefined);
        }}
      >
        <label>
          Phone or email
          <input
            className="hs-field"
            required
            value={input}
            onChange={(event) => setInput(event.target.value)}
          />
        </label>
        <Button type="submit" disabled={lookup.isPending}>
          Find person
        </Button>
      </form>
      {lookup.isPending && <Loading />}
      {lookup.isError && (
        <Failed what="this person" onRetry={() => lookup.mutate({ identifier: input.trim() })} />
      )}
      {lookup.isSuccess &&
        (person ? (
          <section className="hs-stack">
            <h2>{person.name}</h2>
            <p>
              {person.jobCount} jobs · {person.contactCount} contact points
            </p>
            <EraseCustomer key={person.partyId} partyId={person.partyId} name={person.name} />
          </section>
        ) : (
          <p role="status">No person matches that phone or email.</p>
        ))}
    </div>
  );
}
