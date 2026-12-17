/**
 * The pieces of a customer's record and of a home's that the desk draws from `deskCustomerRecord`
 * and `deskHomeRecord`: photos and videos, Ben's notes with the line saying who reads them, a call
 * with its recording and transcript, and the quote and invoice beside each job at a home.
 */
import type { DeskNote, DeskQuoteRow, JobStage, RecordPhoto } from '@handy-os/contracts';
import { useState, type ReactNode } from 'react';
import { refusalOf, useApiClient, usePost } from '../api/hooks';
import { poundsLabel, timeLabel } from '../lib/format';
import './desk-record.css';

export const QUOTE_STATE_WORDS: Record<DeskQuoteRow['state'], string> = {
  paid: 'Paid',
  declined: 'Declined',
  replaced: 'Replaced',
  from_old_app: 'From the old app',
  lapsed: 'Lapsed',
  opened: 'Opened, not booked',
  not_opened: 'Not opened',
};

/** The stages where a handyman holds the job and still has it open. */
const LIVE_STAGES: ReadonlySet<JobStage> = new Set(['scheduled', 'in_progress', 'verifying']);

/** Everyone who reads a note: the handymen on live jobs now, named, among every handyman on those jobs. */
export function readersOf(
  jobs: readonly { stage: JobStage; handyman: string | null }[],
  whose: string,
): string {
  const live = [
    ...new Set(
      jobs.flatMap((job) =>
        job.handyman && LIVE_STAGES.has(job.stage) ? [job.handyman.split(' ')[0]!] : [],
      ),
    ),
  ];
  const base = `Every handyman on ${whose} jobs reads these notes.`;
  return live.length ? `${base} On a live job now: ${live.join(', ')}.` : base;
}

export function Photos({ photos, empty }: { photos: readonly RecordPhoto[]; empty: string }) {
  if (!photos.length) return <p className="dk-quiet">{empty}</p>;
  return (
    <ul className="dr-photos" aria-label="Photos and videos">
      {photos.map((photo) => (
        <li key={photo.documentId}>
          {!photo.url ? (
            <span className="dr-gone">{photo.media === 'video' ? 'Video' : 'Photo'} not in the store</span>
          ) : photo.media === 'video' ? (
            <video controls preload="none" src={photo.url} aria-label="Video" />
          ) : (
            <a href={photo.url} target="_blank" rel="noreferrer" aria-label="Open the photo full size">
              <img src={photo.url} alt="Photo" loading="lazy" />
            </a>
          )}
          <small>{photo.jobId === null ? 'Waiting in their messages' : FROM[photo.from]}</small>
        </li>
      ))}
    </ul>
  );
}

const FROM: Record<RecordPhoto['from'], string> = {
  customer: 'From the customer',
  before: 'Before the work',
  after: 'After the work',
};

type NoteRoute = 'deskCustomerNote' | 'deskHomeNote';

/** Ben's notes, newest first, and a box for the next one, under the line saying who reads them. */
export function Notes({
  notes,
  readers,
  now,
  add,
}: {
  notes: readonly DeskNote[];
  readers: string;
  now: Date;
  /** Absent for someone who may not write notes. */
  add?: {
    route: NoteRoute;
    params: Record<string, string>;
    changes: 'deskCustomerRecord' | 'deskHomeRecord';
  };
}) {
  return (
    <div className="dr-notes">
      <p className="dr-readers">{readers}</p>
      {add && <AddNote {...add} />}
      {notes.length ? (
        <ul className="dv-list" aria-label="Notes">
          {notes.map((note) => (
            <li key={note.noteId} className="dv-card dr-note">
              <p>{note.text}</p>
              <small>{`${note.by}, ${timeLabel(note.at, now)}`}</small>
            </li>
          ))}
        </ul>
      ) : (
        <p className="dk-quiet">No notes yet.</p>
      )}
    </div>
  );
}

function AddNote({
  route,
  params,
  changes,
}: {
  route: NoteRoute;
  params: Record<string, string>;
  changes: 'deskCustomerRecord' | 'deskHomeRecord';
}) {
  const save = usePost(route, params, [changes]);
  const [text, setText] = useState('');
  const [said, setSaid] = useState<string | null>(null);
  const submit = () => {
    if (!text.trim()) return setSaid('Write the note first.');
    setSaid(null);
    void save
      .mutateAsync({ text: text.trim() })
      .then(() => setText(''))
      .catch((error: unknown) =>
        setSaid(refusalOf(error) ? 'That note was not saved.' : 'That note was not saved. Try again.'),
      );
  };
  return (
    <form
      className="dr-add"
      noValidate
      aria-label="Add a note"
      onSubmit={(event) => {
        event.preventDefault();
        if (!save.isPending) submit();
      }}
    >
      <label>
        <span className="hs-sr">Note</span>
        <textarea
          value={text}
          rows={2}
          maxLength={2000}
          placeholder="Write a note"
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <button type="submit" className="hs-btn hs-btn-dark" disabled={save.isPending}>
        Add note
      </button>
      {said && <p role="alert">{said}</p>}
    </form>
  );
}

export interface RecordCall {
  callId: string;
  at: string;
  direction: string;
  status: string;
  durationSeconds: number | null;
  transcript: string | null;
  summary: string | null;
  recording: boolean;
}

/** What a call adds to its line: a button to play it, and what was said. */
export function CallExtras({ call }: { call: RecordCall }) {
  const client = useApiClient();
  const [audio, setAudio] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const play = () => {
    setSaid(null);
    client.get('deskCallRecording', { callId: call.callId }).then(
      (answer) => setAudio(answer.url),
      () => setSaid('The recording could not be played.'),
    );
  };
  return (
    <>
      {call.recording && !audio && (
        <button type="button" className="hs-btn hs-btn-ghost dr-play" onClick={play}>
          Play
        </button>
      )}
      {audio && <audio controls autoPlay src={audio} aria-label="Call recording" />}
      {said && <p role="alert">{said}</p>}
      {call.summary && <small>{call.summary}</small>}
      {call.transcript && (
        <details>
          <summary>Transcript</summary>
          <p className="dr-transcript">{call.transcript}</p>
        </details>
      )}
    </>
  );
}

/** How a call ended, in Ben's words: minutes only for one that was answered. */
export function callWords(call: RecordCall): string {
  const who = call.direction === 'inbound' ? 'They rang' : 'We rang';
  if (call.status === 'queued' || call.status === 'ringing') return `${who}, ringing`;
  if (call.status === 'in_progress') return `${who}, in progress`;
  if (call.status !== 'completed') return `${who}, not answered`;
  return call.durationSeconds ? `${who}, ${Math.max(1, Math.round(call.durationSeconds / 60))} min` : who;
}

/** A job at a home with where its quote and invoice stand. */
export function JobMoney({
  quotes,
  invoices,
}: {
  quotes: readonly DeskQuoteRow[];
  invoices: readonly { number: number; status: string; leftPence: number; openingBalance: boolean }[];
}) {
  const lines: ReactNode[] = [
    ...quotes.map((quote) => (
      <li key={quote.versionId}>
        {`Quote ${quote.versionNo}, ${poundsLabel(quote.totalPence)}: ${QUOTE_STATE_WORDS[quote.state]}`}
      </li>
    )),
    ...invoices.map((invoice) => (
      <li key={invoice.number}>
        {`Invoice ${invoice.number}${invoice.openingBalance ? ' (from the old app)' : ''}: ${invoice.status}, ${poundsLabel(invoice.leftPence)} left`}
      </li>
    )),
  ];
  return lines.length ? <ul className="dr-money">{lines}</ul> : null;
}
