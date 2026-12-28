import { Button } from '@handy-os/ui';
import { useState, type FormEvent } from 'react';
import { usePost } from '../api/hooks';

/**
 * The box at the foot of Ben's Today screen: a line he types, answered from what the desk holds
 * (`deskAsk`). It only answers; what it refuses, Ben does on the card or chat itself.
 */
export function AskTheDesk() {
  const ask = usePost('deskAsk', {}, []);
  const [text, setText] = useState('');
  const [said, setSaid] = useState<{ text: string; rows: string[] } | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const line = text.trim();
    if (!line) return;
    setSaid(null);
    void ask
      .mutateAsync({ text: line })
      .then((answer) => {
        setSaid({ text: answer.text, rows: answer.rows.map((row) => row.label) });
        setText('');
      })
      .catch(() => setSaid({ text: 'That did not go through.', rows: [] }));
  };

  return (
    <form className="hb-foot hb-ask" onSubmit={submit}>
      <input
        className="hb-ask-input"
        type="text"
        aria-label="Ask the desk"
        placeholder="Ask the desk: what is waiting, find a customer, what the watch did"
        maxLength={300}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <Button type="submit" size="sm" block={false} disabled={ask.isPending || !text.trim()}>
        Ask
      </Button>
      {said && (
        <p role="status" className="hb-ask-said">
          {said.text}
        </p>
      )}
      {said && said.rows.length > 0 && (
        <ul className="hb-ask-rows">
          {said.rows.map((row) => (
            <li key={row}>{row}</li>
          ))}
        </ul>
      )}
    </form>
  );
}
