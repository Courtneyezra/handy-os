/**
 * The name on a job's quote and invoice. Ben puts a payer's name on it (an owner, a company) or goes
 * back to the customer's own; messages to the customer greet them either way.
 */
import type { JobSheet } from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useState } from 'react';
import { refusalOf, usePost } from '../api/hooks';
import { Muted } from '../ui/chrome';

const LOCKED = {
  invoiced: 'The invoice has been issued, so the name on it stays.',
  tenant_repair: "A landlord pays for this tenant's repair, so the quote stays in the landlord's name.",
} as const;

const REFUSED: Record<string, string> = {
  not_a_name: "That is not a name. Enter the person's or company's name.",
  ...LOCKED,
};

export function QuoteName({
  jobId,
  quoteName,
}: {
  jobId: string;
  quoteName: NonNullable<JobSheet['quoteName']>;
}) {
  const { name, organisation, locked } = quoteName;
  const save = usePost('deskSetQuoteName', { jobId }, ['jobSheet']);
  const [editing, setEditing] = useState(false);
  const [typed, setTyped] = useState('');
  const [company, setCompany] = useState(false);
  const refused = save.isError
    ? (REFUSED[refusalOf(save.error) ?? ''] ?? 'That did not go through. Try again.')
    : null;
  const send = (next: string | null) =>
    save.mutate(
      { name: next, ...(next === null ? {} : { organisation: company }) },
      { onSuccess: () => setEditing(false) },
    );
  const close = () => {
    save.reset();
    setEditing(false);
  };

  return (
    <div className="hs-stack" role="group" aria-label="Name on the quote">
      <p>
        <b>Name on the quote: </b>
        {name ?? "the customer's own"}
      </p>
      {locked ? (
        <Muted>{LOCKED[locked]}</Muted>
      ) : editing ? (
        <form
          className="hs-stack"
          onSubmit={(event) => {
            event.preventDefault();
            send(typed);
          }}
        >
          <label className="hs-stack">
            Who the quote and invoice are for
            <input
              className="hs-field"
              value={typed}
              maxLength={120}
              onChange={(event) => setTyped(event.target.value)}
            />
          </label>
          <label className="hs-row">
            <input type="checkbox" checked={company} onChange={(event) => setCompany(event.target.checked)} />
            A company or organisation
          </label>
          <Muted>Messages to the customer still use their own name.</Muted>
          <div className="hs-row">
            <Button
              type="submit"
              variant="dark"
              block={false}
              size="sm"
              busy={save.isPending}
              disabled={!typed.trim()}
            >
              Save name
            </Button>
            <Button variant="ghost" block={false} size="sm" onClick={close}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="hs-row">
          <Button
            variant="ghost"
            block={false}
            size="sm"
            onClick={() => {
              setTyped(name ?? '');
              setCompany(organisation);
              setEditing(true);
            }}
          >
            Change the name
          </Button>
          {name && (
            <Button variant="ghost" block={false} size="sm" busy={save.isPending} onClick={() => send(null)}>
              Use the customer&apos;s name
            </Button>
          )}
        </div>
      )}
      {refused && <span role="alert">{refused}</span>}
    </div>
  );
}
