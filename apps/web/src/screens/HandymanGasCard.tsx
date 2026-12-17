/**
 * My Gas Safe card, on Me: where it stands, and sending it. He types the licence number and
 * photographs both sides; it counts for nothing until Ben has checked it against the register.
 */
import { GAS_WORK_KINDS, type GasCardSummary, type HandymanGasCardView } from '@handy-os/contracts';
import { Button, Chip } from '@handy-os/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useApiClient, useRoute } from '../api/hooks';
import { uploadGasCardPhoto } from '../lib/files';
import { Muted } from '../ui/chrome';
import { GAS_KIND_WORDS } from './gasWords';
import { dateWords } from './handymanWords';

const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

function Dates({ card }: { card: GasCardSummary }) {
  return (
    <ul className="hs-stack hs-tiny">
      {card.registrationEndsOn && <li>Registration until {dateWords(card.registrationEndsOn)}</li>}
      {GAS_WORK_KINDS.map((kind) => {
        const ends = card.kinds[kind];
        return ends ? (
          <li key={kind}>
            {GAS_KIND_WORDS[kind]} until {dateWords(ends)}
          </li>
        ) : null;
      })}
    </ul>
  );
}

function Standing({ view }: { view: HandymanGasCardView }) {
  const { checked, sent, covers } = view;
  return (
    <>
      {checked && (
        <div className="hs-stack">
          <div className="hs-row">
            <Chip tone={covers ? 'g' : 'a'}>{covers ? 'Checked' : 'Lapsed: no gas work'}</Chip>
          </div>
          <Dates card={checked} />
        </div>
      )}
      {sent?.status === 'sent' && (
        <p className="hs-tiny">
          Sent {dateWords(sent.sentAt.slice(0, 10))}. Ben is checking it.
          {covers ? ' Your checked card still counts.' : ''}
        </p>
      )}
      {sent?.status === 'refused' && (
        <p className="hs-tiny">The card you sent was not accepted. Check it and send it again.</p>
      )}
      {!checked && !sent && <Muted>Send your card to be given gas work.</Muted>}
    </>
  );
}

function SendForm({ onSent }: { onSent: (view: HandymanGasCardView) => void }) {
  const client = useApiClient();
  const [number, setNumber] = useState('');
  const [front, setFront] = useState<File | null>(null);
  const [back, setBack] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  const send = async () => {
    const licenceNumber = number.replace(/\s/g, '');
    if (!/^\d{7}$/.test(licenceNumber)) return setSaid('The licence number is the 7 digits on your card.');
    if (!front || !back) return setSaid('Add a photo of the front and of the back.');
    if ([front, back].some((file) => !PHOTO_TYPES.includes(file.type.toLowerCase())))
      return setSaid('Choose JPEG, PNG or WebP photos.');
    if ([front, back].some((file) => file.size > 8 * 1024 * 1024))
      return setSaid('A photo is over 8 MB. Choose a smaller one.');
    setBusy(true);
    setSaid(null);
    try {
      const frontDocumentId = await uploadGasCardPhoto(client, front);
      const backDocumentId = await uploadGasCardPhoto(client, back);
      onSent(
        await client.post('handymanGasCardSend', {}, { licenceNumber, frontDocumentId, backDocumentId }),
      );
    } catch {
      setSaid('Your card was not sent. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const side = (label: string, choose: (file: File | null) => void) => (
    <label className="hs-stack">
      {label}
      <input
        type="file"
        accept="image/jpeg,image/png,image/webp"
        disabled={busy}
        onChange={(event) => choose(event.target.files?.[0] ?? null)}
      />
    </label>
  );

  return (
    <form
      className="hs-stack"
      noValidate
      aria-label="Send my Gas Safe card"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) void send();
      }}
    >
      <label className="hs-stack">
        Licence number
        <input
          className="hs-field"
          inputMode="numeric"
          autoComplete="off"
          maxLength={9}
          value={number}
          onChange={(event) => setNumber(event.target.value)}
        />
      </label>
      {side('Front of the card', setFront)}
      {side('Back of the card', setBack)}
      <Button variant="amber" type="submit" disabled={busy}>
        {busy ? 'Sending' : 'Send for checking'}
      </Button>
      {said && <p role="status">{said}</p>}
    </form>
  );
}

export function HandymanGasCard() {
  const read = useRoute('handymanGasCard');
  const queries = useQueryClient();
  const [open, setOpen] = useState(false);
  if (!read.data) return null;
  const view = read.data;
  return (
    <section className="hs-card hs-stack" aria-label="My Gas Safe card">
      <h2 className="hs-ey">My Gas Safe card</h2>
      <Standing view={view} />
      {open ? (
        <SendForm
          onSent={(next) => {
            queries.setQueryData(['handymanGasCard', null], next);
            setOpen(false);
          }}
        />
      ) : (
        <Button variant="ghost" onClick={() => setOpen(true)}>
          {view.checked || view.sent ? 'Send a new card' : 'Send my card'}
        </Button>
      )}
    </section>
  );
}
