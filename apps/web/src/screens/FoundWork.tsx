/**
 * Extra work found on site. The handyman describes and photographs it, and never gives a time, a part
 * or a price. Handy prices it, or Ben does. He reads the work as understood, its time and his pay,
 * never the customer's price, and sends it to her.
 */
import { FOUND_WORK_MAX_PHOTOS, type JobSheetExtraWork } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button } from '@handy-os/ui';
import { useState, type FormEvent } from 'react';
import { refusalOf, useJobFileUpload, usePost, useRoute } from '../api/hooks';
import { minutesLabel, plural } from '../lib/format';

/** How often the screen looks again while an extra is unanswered: Handy's price takes about a minute. */
const ANSWER_POLL_MS = 5_000;

const refusalWords = (error: unknown): string => {
  const refusal = refusalOf(error);
  if (refusal === 'out_of_order') return 'Tap "I\'m here" first. If you have, read this again.';
  if (refusal === 'waiting_for_operator') return 'Ben is checking it. You do not need to send it.';
  return 'That did not go through. Try again.';
};

/** The words and photos of a find, given first or given again. */
function Describe({
  jobId,
  startWith = '',
  photosNote,
  action,
  busy,
  error,
  onSubmit,
}: {
  jobId: string;
  startWith?: string;
  photosNote?: string;
  action: string;
  busy: boolean;
  error: unknown;
  onSubmit: (found: { description: string; photoIds: string[] }, done: () => void) => void;
}) {
  const upload = useJobFileUpload(jobId);
  const [words, setWords] = useState(startWith);
  const [photoIds, setPhotoIds] = useState<string[]>([]);
  const [uploading, setUploading] = useState(0);
  const [photoFailed, setPhotoFailed] = useState(false);
  const ready = words.trim().length > 0 && uploading === 0 && !busy;

  const add = async (files: readonly File[]) => {
    let added = true;
    setPhotoFailed(false);
    const room = FOUND_WORK_MAX_PHOTOS - photoIds.length - uploading;
    for (const file of files.slice(0, room)) {
      setUploading((count) => count + 1);
      try {
        const stored = await upload(file, 'extra_work_photo');
        setPhotoIds((held) => [...held, stored.documentId]);
      } catch {
        added = false;
        setPhotoFailed(true);
      } finally {
        setUploading((count) => count - 1);
      }
    }
    return added;
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    onSubmit({ description: words.trim(), photoIds }, () => {
      setWords('');
      setPhotoIds([]);
    });
  };

  return (
    <form className="hs-stack" onSubmit={submit}>
      <label className="hs-stack">
        What else is needed
        <textarea
          value={words}
          maxLength={1000}
          rows={3}
          onChange={(event) => setWords(event.target.value)}
          className="hs-field"
        />
      </label>
      <label className="hs-stack">
        Photos, if it helps to see it
        <input
          type="file"
          accept="image/*"
          multiple
          className="hs-field"
          disabled={photoIds.length + uploading >= FOUND_WORK_MAX_PHOTOS}
          onChange={(event) => {
            const input = event.target;
            // The choice stays named beside the count. Only a failed one is cleared, because picking
            // the same file again would otherwise raise no change.
            void add([...(input.files ?? [])]).then((added) => {
              if (!added) input.value = '';
            });
          }}
        />
      </label>
      {(photoIds.length > 0 || uploading > 0) && (
        <p role="status">
          {uploading > 0 ? 'Adding the photo' : `${plural(photoIds.length, 'photo')} added`}
        </p>
      )}
      {photosNote && <p className="hs-tiny hs-mut">{photosNote}</p>}
      {photoFailed && <p role="alert">That photo could not be added. Try it again.</p>}
      <p className="hs-tiny hs-mut">No time, parts or price to fill in</p>
      <Button type="submit" disabled={!ready} busy={busy}>
        {action}
      </Button>
      {error ? <p role="alert">{refusalWords(error)}</p> : null}
    </form>
  );
}

function Priced({ priced }: { priced: NonNullable<JobSheetExtraWork['priced']> }) {
  return (
    <>
      <h3>{priced.title}</h3>
      <div className="hs-card hs-times hs-times-two">
        <div>
          <div className="hs-tiny hs-mut">Time allowed</div>
          <b>{minutesLabel(priced.minutes)}</b>
        </div>
        <div>
          <div className="hs-tiny hs-mut">Your pay</div>
          <b>{formatPence(priced.payPence)}</b>
        </div>
      </div>
      {priced.parts.length > 0 && (
        <ul aria-label="Parts" className="hs-tiny">
          {priced.parts.map((part, index) => (
            <li key={index}>
              {part.quantity} × {part.name}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** The job's one unanswered extra, from his words to her answer. */
function Standing({ jobId, extra }: { jobId: string; extra: JobSheetExtraWork }) {
  const send = usePost('jobExtraWorkSend', { jobId }, ['jobSheet']);
  const notRight = usePost('jobExtraWorkNotRight', { jobId }, ['jobSheet']);
  const [correcting, setCorrecting] = useState(false);
  const { extraWorkId, status, priced } = extra;
  const waiting = 'Carry on with the agreed work. Do not start the extra until she says yes.';

  if (status === 'pricing' || status === 'held')
    return (
      <div role="status" className="hs-stack">
        <b>
          {status === 'held'
            ? 'Ben is checking it'
            : extra.withBen
              ? 'Ben is pricing it'
              : 'Handy is pricing it'}
        </b>
        {extra.description && <p>{extra.description}</p>}
        {extra.photoCount > 0 && <p className="hs-tiny hs-mut">{plural(extra.photoCount, 'photo')}</p>}
        <p>{waiting}</p>
      </div>
    );

  if (status === 'proposed')
    return (
      <div role="status" className="hs-stack">
        <b>Sent. She has a fixed price to accept.</b>
        {priced ? <Priced priced={priced} /> : extra.description && <p>{extra.description}</p>}
        <p>{waiting}</p>
      </div>
    );

  const correct = (found: { description?: string; photoIds?: string[] }) =>
    notRight.mutate(
      {
        extraWorkId,
        ...(found.description ? { description: found.description } : {}),
        ...(found.photoIds?.length ? { photoIds: found.photoIds } : {}),
      },
      { onSuccess: () => setCorrecting(false) },
    );

  return (
    <div className="hs-stack">
      {priced && <Priced priced={priced} />}
      {correcting ? (
        <>
          <p>Say what is different. Handy prices it once more.</p>
          <Describe
            jobId={jobId}
            startWith={extra.description}
            {...(extra.photoCount > 0 ? { photosNote: 'New photos replace the ones you sent.' } : {})}
            action="Get the price again"
            busy={notRight.isPending}
            error={notRight.error}
            onSubmit={correct}
          />
          <Button type="button" variant="ghost" onClick={() => setCorrecting(false)}>
            Back
          </Button>
        </>
      ) : (
        <>
          <Button busy={send.isPending} onClick={() => send.mutate({ extraWorkId })}>
            Send to customer
          </Button>
          <Button
            variant="ghost"
            busy={notRight.isPending}
            onClick={() => (extra.canCorrect ? setCorrecting(true) : correct({}))}
          >
            That&rsquo;s not right
          </Button>
          {!extra.canCorrect && <p className="hs-tiny hs-mut">If it is still not right, Ben prices it.</p>}
          {send.isError && <p role="alert">{refusalWords(send.error)}</p>}
          {notRight.isError && <p role="alert">{refusalWords(notRight.error)}</p>}
        </>
      )}
    </div>
  );
}

export function FoundWork({ jobId, extra }: { jobId: string; extra: JobSheetExtraWork | undefined }) {
  const report = usePost('jobExtraWork', { jobId }, ['jobSheet']);
  useRoute('jobSheet', { jobId }, { refetchInterval: ANSWER_POLL_MS, enabled: extra !== undefined });
  return (
    <details className="hs-disc" open={extra !== undefined || undefined}>
      <summary>Found more work</summary>
      {extra ? (
        <Standing key={extra.extraWorkId} jobId={jobId} extra={extra} />
      ) : (
        <Describe
          jobId={jobId}
          action="Get the price"
          busy={report.isPending}
          error={report.error}
          onSubmit={({ description, photoIds }, done) =>
            report.mutate({ description, ...(photoIds.length ? { photoIds } : {}) }, { onSuccess: done })
          }
        />
      )}
    </details>
  );
}
