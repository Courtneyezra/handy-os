import { useState } from 'react';
import { Button } from '@handy-os/ui';
import { useRoute } from '../api/hooks';
import { PageTitle } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';
import { EraseCustomer } from './EraseCustomer';

function Person({ identifier }: { identifier: string }) {
  const view = useRoute('deskErasurePerson', { identifier });
  if (view.isPending) return <Loading />;
  if (view.isError) return <Failed what="this person" onRetry={() => void view.refetch()} />;
  const person = view.data.person;
  if (!person) return <p role="status">No person matches that phone or email.</p>;
  return (
    <section className="hs-stack">
      <h2>{person.name}</h2>
      <p>
        {person.jobCount} jobs · {person.contactCount} contact points
      </p>
      <EraseCustomer partyId={person.partyId} name={person.name} />
    </section>
  );
}

export function DeskErasure() {
  const [input, setInput] = useState('');
  const [identifier, setIdentifier] = useState('');
  return (
    <div className="hs-stack hs-span">
      <PageTitle title="Erasure" about="Find a person by their exact phone number or email address." />
      <form
        className="hs-stack"
        onSubmit={(event) => {
          event.preventDefault();
          setIdentifier(input.trim());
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
        <Button type="submit">Find person</Button>
      </form>
      {identifier && <Person key={identifier} identifier={identifier} />}
    </div>
  );
}
