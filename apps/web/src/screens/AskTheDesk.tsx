import { ASK_ACTION_ROUTES, type ApiRouteKey, type AskProposal, type ApiResponse } from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useApiClient, usePost } from '../api/hooks';

type Answer = ApiResponse<'deskAsk'>;

/**
 * The box at the foot of Ben's Today screen. A line he types is answered from the record
 * (`deskAsk` writes nothing); a proposal waits on his click, which sends the button's own route.
 */
export function AskTheDesk() {
  const ask = usePost('deskAsk', {}, []);
  const client = useApiClient();
  const queries = useQueryClient();
  const [text, setText] = useState('');
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const commit = useMutation({
    mutationFn: (proposal: AskProposal) =>
      client.post(ASK_ACTION_ROUTES[proposal.action] as ApiRouteKey, proposal.params, proposal.body ?? {}),
    onSuccess: () =>
      Promise.all(
        ['deskHome', 'deskExceptions', 'deskThread', 'deskJobThread'].map((key) =>
          queries.invalidateQueries({ queryKey: [key] }),
        ),
      ),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const line = text.trim();
    if (!line) return;
    setDone(null);
    setAnswer(null);
    void ask
      .mutateAsync({ text: line })
      .then((reply) => {
        setAnswer(reply);
        setText('');
      })
      .catch(() => setDone('That did not go through.'));
  };

  const confirm = (proposal: AskProposal) => {
    void commit
      .mutateAsync(proposal)
      .then((result) => {
        setAnswer(null);
        // A take-over or hand-back the chat was already in is not a change: say so rather than "Done".
        const unchanged =
          !!result && typeof result === 'object' && 'changed' in result && result.changed === false;
        setDone(unchanged ? 'Nothing changed: it was already like that.' : 'Done.');
      })
      .catch(() => {
        setAnswer(null);
        setDone('That did not go through.');
      });
  };

  const proposal = answer?.proposal;
  return (
    <form className="hb-foot hb-ask" onSubmit={submit}>
      <input
        className="hb-ask-input"
        type="text"
        aria-label="Ask the desk"
        placeholder="Ask the desk: what is waiting, find a customer, take over a chat"
        maxLength={300}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <Button type="submit" size="sm" block={false} disabled={ask.isPending || !text.trim()}>
        Ask
      </Button>
      {(answer || done) && (
        <p role="status" className="hb-ask-said">
          {proposal ? proposal.words : (answer?.text ?? done)}
        </p>
      )}
      {answer && !proposal && answer.rows.length > 0 && (
        <ul className="hb-ask-rows">
          {answer.rows.map((row) => (
            <li key={row.partyId}>{row.label}</li>
          ))}
        </ul>
      )}
      {proposal && (
        <div className="hb-ask-confirm">
          <Button
            type="button"
            size="sm"
            block={false}
            disabled={commit.isPending}
            onClick={() => confirm(proposal)}
          >
            Do it
          </Button>
          <Button type="button" size="sm" block={false} variant="ghost" onClick={() => setAnswer(null)}>
            Cancel
          </Button>
        </div>
      )}
    </form>
  );
}
