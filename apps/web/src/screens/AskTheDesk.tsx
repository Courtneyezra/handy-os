import { Button } from '@handy-os/ui';
import { useState, type FormEvent } from 'react';
import { usePost } from '../api/hooks';

/**
 * The box at the foot of Ben's Today screen: a line he types, answered from what the desk holds or
 * acted on within the short list the desk allows (`deskAsk`).
 */
export function AskTheDesk() {
  const ask = usePost('deskAsk', {}, ['deskHome', 'deskExceptions']);
  const [text, setText] = useState('');
  const [said, setSaid] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const line = text.trim();
    if (!line) return;
    setSaid(null);
    void ask
      .mutateAsync({ text: line })
      .then((answer) => {
        setSaid(answer.text);
        setText('');
      })
      .catch(() => setSaid('That did not go through.'));
  };

  return (
    <form className="hb-foot hb-ask" onSubmit={submit}>
      <input
        className="hb-ask-input"
        type="text"
        aria-label="Ask the desk"
        placeholder="Ask the desk: what is waiting on me, or tidy up"
        maxLength={300}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <Button type="submit" size="sm" block={false} disabled={ask.isPending || !text.trim()}>
        Ask
      </Button>
      {said && (
        <p role="status" className="hb-ask-said">
          {said}
        </p>
      )}
    </form>
  );
}
