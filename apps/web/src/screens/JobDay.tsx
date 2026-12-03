/**
 * The booked day: on my way, arrived, then finish. Each task needs a before and an after photo.
 * A material he bought goes to Ben with what he paid and a receipt photo. Extra work is described,
 * never priced: the engine prices it, or Ben does.
 */
import {
  JOB_CATEGORIES,
  RUNNING_LATE_MINUTES,
  type JobCategory,
  type JobReceiptResult,
  type JobSheet as Sheet,
  type RunningLateMinutes,
} from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button, ProgressBar } from '@handy-os/ui';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiFailure } from '../api/client';
import { refusalOf, useApiClient, useJobFileUpload, usePost, useRoute } from '../api/hooks';
import { dayWords, wordsOf } from '../lib/format';
import { ReceiptForm, ReceiptRefusal } from './ReceiptForm';

const VISIT_WORDS = { am: 'morning', pm: 'afternoon', full_day: 'full day' } as const;
const EXTRA_STEP = 30;
const EXTRA_MAX = 240;

const SHORT_WAITS: readonly RunningLateMinutes[] = RUNNING_LATE_MINUTES.filter((minutes) => minutes <= 60);
const LONG_WAITS: readonly RunningLateMinutes[] = RUNNING_LATE_MINUTES.filter((minutes) => minutes > 60);

const waitWords = (minutes: number): string =>
  minutes <= 60
    ? `${minutes} min`
    : `${Math.floor(minutes / 60)} hr${minutes % 60 ? ` ${minutes % 60}` : 's'}`;

const people = (count: number): string => (count === 1 ? '1 customer is' : `${count} customers are`);

/** He says how late, once; the app works out who today has to be told. */
function RunningLate({ jobId }: { jobId: string }) {
  const report = usePost('jobRunningLate', { jobId }, ['jobSheet']);
  const [asking, setAsking] = useState(false);
  const [more, setMore] = useState(false);
  const say = (minutes: RunningLateMinutes) => {
    setAsking(false);
    setMore(false);
    report.mutate({ minutes });
  };
  return (
    <>
      <Button
        variant="ghost"
        aria-expanded={asking}
        onClick={() => setAsking(!asking)}
        busy={report.isPending}
      >
        Running late
      </Button>
      {asking && (
        <div role="group" aria-label="How late are you" className="hs-stack">
          <p>How late are you? Today’s customers are told for you.</p>
          <div className="hs-row" style={{ flexWrap: 'wrap' }}>
            {SHORT_WAITS.map((minutes) => (
              <Button key={minutes} variant="ghost" onClick={() => say(minutes)}>
                {waitWords(minutes)}
              </Button>
            ))}
            <Button variant="ghost" aria-expanded={more} onClick={() => setMore(!more)}>
              More
            </Button>
          </div>
          {more && (
            <div className="hs-row" style={{ flexWrap: 'wrap' }}>
              {LONG_WAITS.map((minutes) => (
                <Button key={minutes} variant="ghost" onClick={() => say(minutes)}>
                  {waitWords(minutes)}
                </Button>
              ))}
            </div>
          )}
        </div>
      )}
      {report.isError && (
        <p role="alert">
          {refusalOf(report.error) === 'not_booked'
            ? 'You have no visit on this job today, so nobody has been told.'
            : 'Nobody has been told. Try again.'}
        </p>
      )}
      {report.data && !asking && (
        <p role="status">
          {report.data.told + report.data.toMove === 0
            ? 'Noted. There is nobody left to tell today.'
            : [
                report.data.told && `${people(report.data.told)} being told the new time.`,
                report.data.toMove &&
                  `${people(report.data.toMove)} being offered another day, as the visit no longer fits.`,
              ]
                .filter(Boolean)
                .join(' ')}
        </p>
      )}
    </>
  );
}

const MATERIAL_MAX = 500;
const SEARCH_MIN = 3;

/** A material from the price list as he chose it, with his count. Trade cost only: he never sees a customer price. */
interface ChosenMaterial {
  skuCode: string;
  name: string;
  unitCostPence: number;
  quantity: number;
}

/** The price list searched by words. Nothing is asked until he has typed enough to mean something. */
function useMaterialSearch(words: string) {
  const client = useApiClient();
  const text = words.trim();
  return useQuery({
    queryKey: ['feedMaterialSearch', text],
    queryFn: () => client.get('feedMaterialSearch', undefined, { q: text }),
    enabled: text.length >= SEARCH_MIN,
    staleTime: 60_000,
  });
}

/** Add a material from the price list to the extra work: search, tap to add, set how many, or take it off. */
function MaterialPicker({
  chosen,
  onChange,
}: {
  chosen: readonly ChosenMaterial[];
  onChange: (next: ChosenMaterial[]) => void;
}) {
  const [words, setWords] = useState('');
  const search = useMaterialSearch(words);
  const searching = words.trim().length >= SEARCH_MIN;
  const results = (search.data?.items ?? []).filter(
    (item) => !chosen.some((material) => `sku:${material.skuCode}` === item.ref),
  );
  const setQuantity = (skuCode: string, quantity: number) =>
    onChange(
      chosen.map((material) =>
        material.skuCode === skuCode
          ? { ...material, quantity: Math.min(MATERIAL_MAX, Math.max(1, quantity)) }
          : material,
      ),
    );
  return (
    <section className="hs-stack" aria-label="Materials for the extra work">
      <b>Materials</b>
      {chosen.length === 0 ? (
        <p className="hs-tiny hs-mut">No materials added.</p>
      ) : (
        <ul className="hs-mat-on">
          {chosen.map((material) => (
            <li key={material.skuCode}>
              <span>
                {material.name}
                <small className="hs-tiny hs-mut">
                  {' '}
                  · {formatPence(material.unitCostPence)} each ·{' '}
                  {formatPence(material.unitCostPence * material.quantity)}
                </small>
              </span>
              <span className="hs-qty">
                <Button
                  type="button"
                  variant="ghost"
                  block={false}
                  disabled={material.quantity <= 1}
                  onClick={() => setQuantity(material.skuCode, material.quantity - 1)}
                >
                  <span aria-hidden="true">−</span>
                  <span className="hs-sr">Fewer {material.name}</span>
                </Button>
                <span className="hs-qty-n">{material.quantity}</span>
                <Button
                  type="button"
                  variant="ghost"
                  block={false}
                  disabled={material.quantity >= MATERIAL_MAX}
                  onClick={() => setQuantity(material.skuCode, material.quantity + 1)}
                >
                  <span aria-hidden="true">+</span>
                  <span className="hs-sr">More {material.name}</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  block={false}
                  onClick={() => onChange(chosen.filter((item) => item.skuCode !== material.skuCode))}
                >
                  <span aria-hidden="true">Remove</span>
                  <span className="hs-sr">Remove {material.name}</span>
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <label className="hs-stack">
        Add a material
        <input
          type="search"
          value={words}
          onChange={(event) => setWords(event.target.value)}
          className="hs-field"
          placeholder="Search for a material"
        />
      </label>
      {searching && search.isError && <p role="alert">The price list could not be searched. Try again.</p>}
      {searching && search.isSuccess && results.length === 0 && <p>Nothing on the list matches.</p>}
      {searching && results.length > 0 && (
        <ul className="hs-mat-add">
          {results.map((item) => (
            <li key={item.ref}>
              <span>
                {item.name}
                <small className="hs-tiny hs-mut"> · {formatPence(item.unitCostPence)} each</small>
              </span>
              <Button
                type="button"
                variant="line"
                size="sm"
                block={false}
                onClick={() => {
                  onChange([
                    ...chosen,
                    {
                      skuCode: item.ref.replace(/^sku:/, ''),
                      name: item.name,
                      unitCostPence: item.unitCostPence,
                      quantity: 1,
                    },
                  ]);
                  setWords('');
                }}
              >
                <span aria-hidden="true">Add</span>
                <span className="hs-sr">Add {item.name}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** What became of a receipt, in his words. Absent outcome: the old wording stands. */
function receiptWords(result: JobReceiptResult | undefined): string[] {
  if (!result) return [];
  if (result.outcome === 'repaid') return ['Within the quote. It goes in your pay, no check needed.'];
  if (result.outcome === 'overspend')
    return [
      `${formatPence(result.overspendPence ?? 0)} over what the quote allowed for materials. Ben will check the receipt.`,
      result.askedCustomer
        ? 'The customer has been asked to approve the extra before you carry on.'
        : 'Call Ben before you carry on.',
    ];
  return ['Receipt sent. Ben will check it.'];
}

/** A receipt he bought on the day goes to Ben to check. It does not change the quote. */
function DayReceipt({ jobId }: { jobId: string }) {
  const upload = useJobFileUpload(jobId);
  const file = usePost('jobReceipt', { jobId }, []);
  // The quote's lines, when the screen can read them: the receipt says which one it was bought for.
  const quote = useRoute('handymanQuote', { jobId });
  const lines = quote.data?.lines ?? [];
  const [lineKey, setLineKey] = useState('');
  const words = receiptWords(file.data);
  return (
    <div className="hs-stack">
      {lines.length > 0 && (
        <label className="hs-stack">
          Which part of the job is it for
          <select value={lineKey} onChange={(event) => setLineKey(event.target.value)} className="hs-field">
            <option value="">The job as a whole</option>
            {lines.map((line) => (
              <option key={line.lineKey} value={line.lineKey}>
                {line.description}
              </option>
            ))}
          </select>
        </label>
      )}
      <ReceiptForm
        onAdd={async ({ name, quantity, receiptUnitPence, file: photo }) => {
          const stored = await upload(photo, 'receipt');
          await file
            .mutateAsync({
              name,
              quantity,
              receiptUnitPence,
              documentId: stored.documentId,
              ...(lineKey && lines.some((line) => line.lineKey === lineKey) ? { lineKey } : {}),
            })
            .catch((error: unknown) => {
              if (refusalOf(error) === 'already_checked')
                throw new ReceiptRefusal('Ben has already checked this receipt.');
              throw error;
            });
        }}
      />
      {file.isSuccess && (
        <div role="status" className="hs-stack">
          {words.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      )}
    </div>
  );
}

export function JobDay({ jobId, sheet }: { jobId: string; sheet: Sheet }) {
  const progress = usePost('jobProgress', { jobId }, ['jobSheet']);
  const upload = useJobFileUpload(jobId);
  const complete = usePost('jobComplete', { jobId }, ['jobSheet', 'handymanWork']);
  const extra = usePost('jobExtraWork', { jobId }, ['jobSheet']);
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const [confirmed, setConfirmed] = useState(false);
  const [note, setNote] = useState('');
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<JobCategory>('general_fixing');
  const [minutes, setMinutes] = useState(EXTRA_STEP);
  const [extraMaterials, setExtraMaterials] = useState<ChosenMaterial[]>([]);

  const step = sheet.progress?.step ?? null;
  const current = step == null ? 0 : step === 'on_my_way' ? 1 : 2;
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

  const finish = () => {
    if (!canFinish || complete.isPending || finishing) return;
    const leftover = note.trim();
    setFinishing(true);
    complete.mutate(
      {
        nothingToReport: leftover.length === 0,
        ...(leftover ? { extras: leftover } : {}),
      },
      { onSettled: () => setFinishing(false) },
    );
  };

  return (
    <section aria-label="On the day" className="hs-stack">
      <ProgressBar current={step === 'complete' ? 3 : current} steps={['On my way', 'Arrived', 'Complete']} />
      <p>Paid after sign-off.</p>
      {sheet.extraVisits?.map((visit) => (
        <p key={visit.days[0]} role="note">
          Extra work is booked for{' '}
          {visit.days.map((day) => dayWords(new Date(`${day}T12:00:00Z`))).join(', ')},{' '}
          {VISIT_WORDS[visit.slot]}. Finish the job after that visit.
        </p>
      ))}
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
      {progress.data && <p role="status">{progress.data.words}</p>}
      {progress.isError && <p role="alert">That did not go through. She has not been told. Try again.</p>}
      {step === 'complete' ? (
        <p role="status">You have signed off. Waiting for the customer to confirm the work.</p>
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
            I confirm the work is complete
          </label>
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
          {step === 'on_my_way' ? "I'm here" : "I'm on my way"}
        </Button>
      )}
      {step !== 'complete' && (
        <>
          <RunningLate jobId={jobId} />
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
                extra.mutate({
                  title: title.trim(),
                  category,
                  minutes,
                  ...(extraMaterials.length
                    ? {
                        materials: extraMaterials.map(({ skuCode, quantity }) => ({ skuCode, quantity })),
                      }
                    : {}),
                });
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
              <MaterialPicker chosen={extraMaterials} onChange={setExtraMaterials} />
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
