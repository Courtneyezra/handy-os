/**
 * The booked day: on my way, arrived, then finish. Each task needs a before and an after photo.
 * A material he bought goes to Ben with what he paid and a receipt photo. Extra work is described,
 * never priced: the engine prices it, or Ben does.
 */
import { JOB_CATEGORIES, type JobCategory, type JobSheet as Sheet } from '@handy-os/contracts';
import { Button, ProgressBar } from '@handy-os/ui';
import { useState } from 'react';
import { ApiFailure } from '../api/client';
import { refusalOf, useJobFileUpload, usePost } from '../api/hooks';
import { wordsOf } from '../lib/format';
import { ReceiptForm, ReceiptRefusal } from './ReceiptForm';

const EXTRA_STEP = 30;
const EXTRA_MAX = 240;

let messageKeys = 0;
const freshKey = (): string => {
  messageKeys += 1;
  return `day-${messageKeys}-${Date.now()}`;
};

function sentence(name: string, step: 'on_my_way' | 'arrived' | 'complete' | null): string {
  if (step === 'on_my_way') return `${name} has arrived.`;
  if (step === 'arrived' || step === 'complete') return `${name} has finished the work.`;
  return `${name} is on the way.`;
}

/** A receipt he bought on the day goes to Ben to check. It does not change the quote. */
function DayReceipt({ jobId }: { jobId: string }) {
  const upload = useJobFileUpload(jobId);
  const file = usePost('jobReceipt', { jobId }, []);
  return (
    <div className="hs-stack">
      <ReceiptForm
        onAdd={async ({ name, quantity, receiptUnitPence, file: photo }) => {
          const stored = await upload(photo, 'receipt');
          await file
            .mutateAsync({ name, quantity, receiptUnitPence, documentId: stored.documentId })
            .catch((error: unknown) => {
              if (refusalOf(error) === 'already_checked')
                throw new ReceiptRefusal('Ben has already checked this receipt.');
              throw error;
            });
        }}
      />
      {file.isSuccess && <p role="status">Receipt sent. Ben will check it.</p>}
    </div>
  );
}

export function JobDay({ jobId, sheet }: { jobId: string; sheet: Sheet }) {
  const progress = usePost('jobProgress', { jobId }, ['jobSheet']);
  const upload = useJobFileUpload(jobId);
  const complete = usePost('jobComplete', { jobId }, ['jobSheet', 'handymanWork']);
  const extra = usePost('jobExtraWork', { jobId }, ['jobSheet']);
  const message = usePost('handymanMessage', { jobId }, ['handymanThread', 'handymanInbox']);
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const [confirmed, setConfirmed] = useState(false);
  const [note, setNote] = useState('');
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [signature, setSignature] = useState<File | null>(null);
  const [signatureError, setSignatureError] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [lateError, setLateError] = useState(false);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<JobCategory>('general_fixing');
  const [minutes, setMinutes] = useState(EXTRA_STEP);

  const step = sheet.progress?.step ?? null;
  const current = step == null ? 0 : step === 'on_my_way' ? 1 : 2;
  const name = sheet.lead?.name || 'Your handyman';
  const covered = (taskId: string, kind: 'before' | 'after') =>
    sheet.photos.some((item) => item.taskId === taskId && item.kind === kind && item.url !== null);
  const photosReady = sheet.tasks.every(
    (task) => covered(task.taskId, 'before') && covered(task.taskId, 'after'),
  );
  const canFinish = step === 'arrived' && confirmed && photosReady;

  const onPhoto = (taskId: string, phase: 'before' | 'after', file: File | null) => {
    if (!file || !file.type.startsWith('image/')) {
      setPhotoError('Add a photo.');
      return;
    }
    setPhotoError(null);
    void upload(file, phase, taskId).catch((reason: unknown) => {
      setPhotoError(
        reason instanceof ApiFailure
          ? 'That photo could not be filed. Take another.'
          : 'That photo could not be read. Take another.',
      );
    });
  };

  const tellHerLate = () => {
    setLateError(false);
    message.mutate(
      { preset: 'running_late', idempotencyKey: freshKey() },
      {
        onSuccess: (result) => {
          if (result.outcome !== 'sent') setLateError(true);
        },
        onError: () => setLateError(true),
      },
    );
  };

  const finish = () => {
    if (!canFinish || complete.isPending || finishing) return;
    const leftover = note.trim();
    setSignatureError(null);
    setFinishing(true);
    void (async () => {
      let signatureDocumentId: string | undefined;
      if (signature) {
        try {
          const stored = await upload(signature, 'signature');
          signatureDocumentId = stored.documentId;
        } catch {
          setSignatureError('That signature could not be filed. Take another.');
          setFinishing(false);
          return;
        }
      }
      complete.mutate(
        {
          verdict: 'happy',
          nothingToReport: leftover.length === 0,
          ...(leftover ? { extras: leftover } : {}),
          ...(signatureDocumentId ? { signatureDocumentId } : {}),
        },
        { onSettled: () => setFinishing(false) },
      );
    })();
  };

  return (
    <section aria-label="On the day" className="hs-stack">
      <ProgressBar current={step === 'complete' ? 3 : current} steps={['On my way', 'Arrived', 'Complete']} />
      <p>Paid after sign-off.</p>
      {sheet.tasks.length > 0 && (
        <ul className="hs-stack">
          {sheet.tasks.map((task) => (
            <li key={task.taskId}>
              <label>
                <input
                  type="checkbox"
                  checked={ticked[task.taskId] ?? false}
                  onChange={(event) =>
                    setTicked((currentTicks) => ({ ...currentTicks, [task.taskId]: event.target.checked }))
                  }
                />{' '}
                {task.title}
              </label>
            </li>
          ))}
        </ul>
      )}
      {step !== 'complete' && (
        <p>
          She gets, from Handy Services: <b>{sentence(name, step)}</b>
        </p>
      )}
      {progress.data && <p role="status">{progress.data.words}</p>}
      {progress.isError && <p role="alert">That did not go through. She has not been told. Try again.</p>}
      {step === 'complete' ? (
        <p role="status">The job is finished. Paid after sign-off.</p>
      ) : step === 'arrived' ? (
        <div className="hs-stack">
          {sheet.tasks.map((task) => (
            <div key={task.taskId} className="hs-day-photos">
              <label className="hs-day-photo">
                Before photo for {task.title}
                {sheet.photos.find(
                  (photo) => photo.taskId === task.taskId && photo.kind === 'before' && photo.url,
                )?.url && (
                  <img
                    src={
                      sheet.photos.find(
                        (photo) => photo.taskId === task.taskId && photo.kind === 'before' && photo.url,
                      )!.url!
                    }
                    alt={`Before ${task.title}`}
                  />
                )}
                <input
                  type="file"
                  accept="image/*"
                  aria-label={`Before photo for ${task.title}`}
                  className="hs-field"
                  onChange={(event) => {
                    const file = event.target.files?.[0] ?? null;
                    event.target.value = '';
                    onPhoto(task.taskId, 'before', file);
                  }}
                />
              </label>
              <label className="hs-day-photo">
                After photo for {task.title}
                {sheet.photos.find(
                  (photo) => photo.taskId === task.taskId && photo.kind === 'after' && photo.url,
                )?.url && (
                  <img
                    src={
                      sheet.photos.find(
                        (photo) => photo.taskId === task.taskId && photo.kind === 'after' && photo.url,
                      )!.url!
                    }
                    alt={`After ${task.title}`}
                  />
                )}
                <input
                  type="file"
                  accept="image/*"
                  aria-label={`After photo for ${task.title}`}
                  className="hs-field"
                  onChange={(event) => {
                    const file = event.target.files?.[0] ?? null;
                    event.target.value = '';
                    onPhoto(task.taskId, 'after', file);
                  }}
                />
              </label>
            </div>
          ))}
          {photoError && <p role="alert">{photoError}</p>}
          <label className="hs-confirmation">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />{' '}
            She confirmed the work
          </label>
          <label className="hs-stack">
            Customer signature
            <input
              type="file"
              accept="image/*"
              className="hs-field"
              onChange={(event) => {
                setSignature(event.target.files?.[0] ?? null);
                setSignatureError(null);
              }}
            />
          </label>
          {signatureError && <p role="alert">{signatureError}</p>}
          <label className="hs-stack">
            Anything left over
            <textarea value={note} onChange={(event) => setNote(event.target.value)} className="hs-field" />
          </label>
          <Button disabled={!canFinish} onClick={finish} busy={complete.isPending || finishing}>
            Finish job
          </Button>
          {complete.isError && <p role="alert">The job was not finished. Check the photos and try again.</p>}
          {complete.data && <p role="status">{complete.data.words}</p>}
        </div>
      ) : (
        <Button
          size="lg"
          busy={progress.isPending}
          onClick={() => progress.mutate({ step: step === 'on_my_way' ? 'arrived' : 'on_my_way' })}
        >
          {step === 'on_my_way' ? "I've arrived" : "I'm on my way"}
        </Button>
      )}
      {step !== 'complete' && (
        <>
          <Button variant="ghost" onClick={tellHerLate} busy={message.isPending}>
            Running late
          </Button>
          {lateError && <p role="alert">She has not been told. Try again.</p>}
          {message.data?.outcome === 'sent' && <p role="status">Sent. {message.data.body}</p>}
          <details className="hs-disc">
            <summary>Add a receipt</summary>
            <DayReceipt jobId={jobId} />
          </details>
          <details className="hs-disc">
            <summary>Found more work</summary>
            <form
              className="hs-stack"
              onSubmit={(event) => {
                event.preventDefault();
                if (!title.trim() || extra.isPending) return;
                extra.mutate({ title: title.trim(), category, minutes });
              }}
            >
              <p>She gets a fixed price to accept before you start. You do not price it.</p>
              <label className="hs-stack">
                What else is needed
                <input
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  className="hs-field"
                />
              </label>
              <label className="hs-stack">
                Category
                <select
                  value={category}
                  onChange={(event) => setCategory(event.target.value as JobCategory)}
                  className="hs-field"
                >
                  {JOB_CATEGORIES.map((item) => (
                    <option key={item} value={item}>
                      {wordsOf(item)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="hs-row">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    setMinutes((currentMinutes) => Math.max(EXTRA_STEP, currentMinutes - EXTRA_STEP))
                  }
                  disabled={minutes <= EXTRA_STEP}
                >
                  Less extra time
                </Button>
                <span>{minutes} min</span>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    setMinutes((currentMinutes) => Math.min(EXTRA_MAX, currentMinutes + EXTRA_STEP))
                  }
                  disabled={minutes >= EXTRA_MAX}
                >
                  More extra time
                </Button>
              </div>
              <Button type="submit" disabled={title.trim().length === 0} busy={extra.isPending}>
                Send the extra work
              </Button>
              {extra.isError && (
                <p role="alert">That extra work was not sent. Try again. You do not price it.</p>
              )}
              {extra.data && (
                <p role="status">
                  {extra.data.status === 'held'
                    ? 'Sent to Ben to check. You do not start it yet.'
                    : 'Sent. She gets a fixed price to accept before you start.'}
                </p>
              )}
            </form>
          </details>
        </>
      )}
    </section>
  );
}
