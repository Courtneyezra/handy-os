/**
 * One home visit on site: start it, walk the home a room at a time, then the alarms and damp, and
 * finish. The finish button stays shut while anything is missing, and the page says what.
 */
import {
  HOME_VISIT_REFUSALS,
  type HandymanVisitView,
  type HomeVisitRefusal,
  type VisitCheck,
  type VisitGap,
} from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button, Chip } from '@handy-os/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'wouter';
import { refusalOf, useApiClient, usePost, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { uploadVisitPhoto } from '../lib/files';
import { Muted, PageTitle } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';
import { SLOT_WORDS, STATE_TONE, visitDayWords } from '../visits/words';
import { PayAmounts } from './JobMoney';
import { ukDay } from './handymanWords';
import { RunningLate } from './RunningLate';

const CHANGES = ['handymanVisit', 'handymanWork'] as const;

const REFUSED: Readonly<Record<HomeVisitRefusal, string>> = {
  day_taken: 'That day has just been taken.',
  not_open: 'This visit has changed. Go back to your work and open it again.',
  not_the_day: 'It can be started only on the day it is booked.',
  tenant_not_told: 'The tenant has not had a day’s written notice. Do not go in: ring the office.',
  not_started: 'Start the visit first.',
  too_much_fixing: 'That is more fixing than the visit includes. Mark it as needing work instead.',
  photo_missing: 'A photo did not upload. Take it again.',
  not_finished: 'Something on the checklist is still missing.',
  name_missing: 'Give the room a name that is not on the list already.',
};

const refusedWords = (error: unknown): string => {
  const code = refusalOf(error);
  return HOME_VISIT_REFUSALS.some((known) => known === code)
    ? REFUSED[code as HomeVisitRefusal]
    : 'That did not go through. Try again.';
};

const GAP_WORDS: Readonly<Record<VisitGap, string>> = {
  answer: 'an answer',
  note: 'a note',
  photo: 'a photo',
  before_photo: 'a before photo',
  after_photo: 'an after photo',
  fix_minutes: 'the minutes it took',
};

type State = NonNullable<VisitCheck['state']>;
type Kind = VisitCheck['kind'];

function stateWords(kind: Kind, state: State): string {
  if (state === 'fixed') return 'Fixed';
  if (state === 'needs_work') return 'Needs work';
  if (state === 'not_here') return 'Not here';
  if (kind === 'smoke_alarm' || kind === 'co_alarm') return 'Works';
  return kind === 'damp' ? 'No signs' : 'Good';
}

const statesOf = (kind: Kind): State[] => [
  'good',
  'fixed',
  'needs_work',
  ...(kind === 'room' || kind === 'co_alarm' ? (['not_here'] as const) : []),
];

interface Photo {
  documentId: string;
  url: string | null;
}

function PhotoField({
  visitId,
  label,
  photo,
  onStored,
}: {
  visitId: string;
  label: string;
  photo: Photo | null;
  onStored: (photo: Photo) => void;
}) {
  const client = useApiClient();
  const [said, setSaid] = useState<string | null>(null);
  const add = (file: File | null) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) return setSaid('Add a photo.');
    setSaid('Uploading the photo');
    void uploadVisitPhoto(client, visitId, file).then(
      (stored) => {
        setSaid(null);
        onStored(stored);
      },
      () => setSaid('That photo could not be filed. Take another.'),
    );
  };
  return (
    <label className="hs-day-photo">
      {label}
      {photo?.url && <img src={photo.url} alt={label} />}
      <input
        type="file"
        accept="image/jpeg,image/png,image/webp"
        aria-label={label}
        className="hs-field"
        onChange={(event) => {
          const file = event.target.files?.[0] ?? null;
          event.target.value = '';
          add(file);
        }}
      />
      {said && <span role="status">{said}</span>}
    </label>
  );
}

const MINUTE_CHOICES = [5, 10, 15, 20, 30, 45, 60] as const;

function CheckForm({
  view,
  check,
  onSaved,
}: {
  view: HandymanVisitView;
  check: VisitCheck;
  onSaved: () => void;
}) {
  const save = usePost('handymanVisitCheck', { visitId: view.visitId, checkId: check.checkId }, CHANGES);
  const [state, setState] = useState<State | null>(check.state);
  const [note, setNote] = useState(check.note);
  const [minutes, setMinutes] = useState(check.fixMinutes);
  const [photo, setPhoto] = useState<Photo | null>(check.photo);
  const [before, setBefore] = useState<Photo | null>(check.before);
  const [after, setAfter] = useState<Photo | null>(check.after);
  const left = view.fixMinutesIncluded - (view.fixMinutesUsed - check.fixMinutes);
  const choices = MINUTE_CHOICES.filter((choice) => choice <= left);
  const submit = () => {
    if (!state) return;
    save.mutate(
      {
        state,
        note: note.trim(),
        fixMinutes: state === 'fixed' ? minutes : 0,
        photoId: photo?.documentId ?? null,
        beforeId: state === 'fixed' ? (before?.documentId ?? null) : null,
        afterId: state === 'fixed' ? (after?.documentId ?? null) : null,
      },
      { onSuccess: onSaved },
    );
  };
  return (
    <div className="hs-stack">
      <div role="group" aria-label={`How is ${check.name}`} className="hs-visit-states">
        {statesOf(check.kind).map((each) => (
          <Button
            key={each}
            variant={state === each ? 'amber' : 'ghost'}
            aria-pressed={state === each}
            onClick={() => setState(each)}
          >
            {stateWords(check.kind, each)}
          </Button>
        ))}
      </div>
      {state && state !== 'not_here' && (
        <>
          {(check.kind === 'room' || state === 'needs_work') && (
            <PhotoField
              visitId={view.visitId}
              label={`Photo of ${check.name}`}
              photo={photo}
              onStored={setPhoto}
            />
          )}
          {state === 'fixed' && (
            <>
              <PhotoField
                visitId={view.visitId}
                label={`Before photo of ${check.name}`}
                photo={before}
                onStored={setBefore}
              />
              <PhotoField
                visitId={view.visitId}
                label={`After photo of ${check.name}`}
                photo={after}
                onStored={setAfter}
              />
              <label className="hs-stack">
                Minutes spent fixing
                <select
                  className="hs-field"
                  value={choices.some((choice) => choice === minutes) ? minutes : 0}
                  onChange={(event) => setMinutes(Number(event.target.value))}
                >
                  <option value={0}>Choose</option>
                  {choices.map((choice) => (
                    <option key={choice} value={choice}>
                      {choice} minutes
                    </option>
                  ))}
                </select>
              </label>
              {!choices.length && <Muted>No fixing time is left on this visit.</Muted>}
            </>
          )}
          <label className="hs-stack">
            {state === 'fixed'
              ? 'What you fixed'
              : state === 'needs_work'
                ? 'What needs doing'
                : 'Note, if there is one'}
            <textarea
              className="hs-field"
              rows={3}
              maxLength={1000}
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
        </>
      )}
      <Button disabled={!state} busy={save.isPending} onClick={submit}>
        Save {check.name}
      </Button>
      {save.isError && <p role="alert">{refusedWords(save.error)}</p>}
    </div>
  );
}

function WishLine({ visitId, wish }: { visitId: string; wish: HandymanVisitView['wishes'][number] }) {
  const done = usePost('handymanVisitWishDone', { visitId, issueId: wish.issueId }, CHANGES);
  return (
    <li className="hs-card hs-stack">
      <b>{wish.title}</b>
      {wish.done ? (
        <Chip tone="g">Done</Chip>
      ) : (
        <Button variant="ghost" busy={done.isPending} onClick={() => done.mutate({})}>
          Done
        </Button>
      )}
      {done.isError && <p role="alert">{refusedWords(done.error)}</p>}
    </li>
  );
}

function Checklist({ view }: { view: HandymanVisitView }) {
  const params = { visitId: view.visitId };
  const room = usePost('handymanVisitRoom', params, CHANGES);
  const finish = usePost('handymanVisitFinish', params, CHANGES);
  const [open, setOpen] = useState<string | null>(() => view.missing[0]?.checkId ?? null);
  const [name, setName] = useState('');
  const gaps = new Map(view.missing.map((missing) => [missing.checkId, missing.needs]));
  const after = (checkId: string) => {
    const index = view.checks.findIndex((check) => check.checkId === checkId);
    const next = view.checks.slice(index + 1).find((check) => check.state === null);
    setOpen(next?.checkId ?? null);
  };
  return (
    <>
      <p className="hs-tiny">
        Small fixes: {view.fixMinutesUsed} of {view.fixMinutesIncluded} minutes used
      </p>
      <ul aria-label="Checklist" className="hs-stack">
        {view.checks.map((check) => (
          <li key={check.checkId} className="hs-card hs-stack">
            <button
              type="button"
              className="hs-visit-line"
              aria-expanded={open === check.checkId}
              onClick={() => setOpen(open === check.checkId ? null : check.checkId)}
            >
              <b>{check.name}</b>
              <Chip tone={!check.state ? 's' : gaps.has(check.checkId) ? 'a' : STATE_TONE[check.state]}>
                {check.state ? stateWords(check.kind, check.state) : 'To check'}
              </Chip>
            </button>
            {open === check.checkId && (
              <CheckForm view={view} check={check} onSaved={() => after(check.checkId)} />
            )}
          </li>
        ))}
      </ul>
      {view.wishes.length > 0 && (
        <section aria-label="Asked for" className="hs-stack">
          <b>The landlord asked for these in the hour of fixes</b>
          <ul className="hs-stack">
            {view.wishes.map((wish) => (
              <WishLine key={wish.issueId} visitId={view.visitId} wish={wish} />
            ))}
          </ul>
        </section>
      )}
      <details className="hs-card">
        <summary>Add a room</summary>
        <div className="hs-stack">
          <label className="hs-stack">
            Room name
            <input
              className="hs-field"
              maxLength={60}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <Button
            variant="ghost"
            disabled={!name.trim()}
            busy={room.isPending}
            onClick={() => room.mutate({ name: name.trim() }, { onSuccess: () => setName('') })}
          >
            Add room
          </Button>
          {room.isError && <p role="alert">{refusedWords(room.error)}</p>}
        </div>
      </details>
      {view.missing.length > 0 && (
        <section aria-label="Still missing" className="hs-card hs-stack">
          <b>Still missing before you can finish</b>
          {view.missing.map((missing) => (
            <p key={missing.checkId} className="hs-tiny">
              {missing.name}: {missing.needs.map((need) => GAP_WORDS[need]).join(', ')}
            </p>
          ))}
        </section>
      )}
      <Button
        size="lg"
        disabled={view.missing.length > 0}
        busy={finish.isPending}
        onClick={() => finish.mutate({})}
      >
        Finish the visit
      </Button>
      {finish.isError && <p role="alert">{refusedWords(finish.error)}</p>}
    </>
  );
}

function BeforeStart({ view }: { view: HandymanVisitView }) {
  const params = { visitId: view.visitId };
  const start = usePost('handymanVisitStart', params, CHANGES);
  const hand = usePost('handymanVisitCannotMake', params, ['handymanWork']);
  const queries = useQueryClient();
  const [sure, setSure] = useState(false);
  if (hand.isSuccess)
    return (
      <p role="status">
        Handed back. A new day will be picked.{' '}
        <Link href="/work" onClick={() => queries.removeQueries({ queryKey: ['handymanVisit'] })}>
          <b>Back to your work</b>
        </Link>
      </p>
    );
  return (
    <>
      <p>Check each room, then the smoke and carbon monoxide alarms and any signs of damp.</p>
      <p>Small fixes are included, up to {view.fixMinutesIncluded} minutes.</p>
      {view.blocked && <p role="note">{REFUSED[view.blocked]}</p>}
      <Button
        size="lg"
        disabled={view.blocked !== null}
        busy={start.isPending}
        onClick={() => start.mutate({})}
      >
        Start the visit
      </Button>
      {start.isError && <p role="alert">{refusedWords(start.error)}</p>}
      <Button variant="ghost" busy={hand.isPending} onClick={() => (sure ? hand.mutate({}) : setSure(true))}>
        {sure ? 'Yes, hand this visit back' : 'I cannot make this visit'}
      </Button>
      {hand.isError && <p role="alert">{refusedWords(hand.error)}</p>}
    </>
  );
}

function Finished({ view }: { view: HandymanVisitView }) {
  return (
    <>
      <p role="status">Visit finished. The landlord is being sent the report.</p>
      <PayAmounts pay={view.pay} label="This visit pays you" />
      <ul aria-label="Checklist" className="hs-stack">
        {view.checks.map((check) => (
          <li key={check.checkId} className="hs-card hs-stack">
            <span className="hs-visit-line">
              <b>{check.name}</b>
              <Chip tone={check.state ? STATE_TONE[check.state] : 's'}>
                {check.state && stateWords(check.kind, check.state)}
              </Chip>
            </span>
            {check.note && <p className="hs-tiny">{check.note}</p>}
          </li>
        ))}
      </ul>
    </>
  );
}

function VisitRunningLate({ visitId }: { visitId: string }) {
  const report = usePost('handymanVisitRunningLate', { visitId }, CHANGES);
  const code = refusalOf(report.error);
  return (
    <RunningLate
      report={report}
      asks="Everyone still to come today is told for you."
      one="household"
      refused={
        code === 'not_open' || code === 'not_the_day'
          ? 'This visit is no longer booked for today, so nobody has been told.'
          : null
      }
    />
  );
}

export function HomeVisit({ visitId }: { visitId: string }) {
  const now = useNow();
  const read = useRoute('handymanVisit', { visitId });
  if (read.isPending) return <Loading label="Loading the visit" />;
  if (read.isError) return <Failed what="this visit" onRetry={() => void read.refetch()} />;
  const view = read.data;
  return (
    <div className="hs-stack">
      <Link href="/work">Your work</Link>
      <PageTitle title="Home visit" about={`${visitDayWords(view.day)}, ${SLOT_WORDS[view.slot]}`} />
      <p>
        <b>{view.address}</b>
      </p>
      {view.tenants.length > 0 && <p>Living there: {view.tenants.join(', ')}</p>}
      {!view.finished && view.pay.approvedPayPence !== null && (
        <p>This visit pays you {formatPence(view.pay.approvedPayPence)}.</p>
      )}
      {view.finished ? (
        <Finished view={view} />
      ) : view.started ? (
        <Checklist view={view} />
      ) : (
        <BeforeStart view={view} />
      )}
      {!view.finished && view.day === ukDay(now) && <VisitRunningLate visitId={visitId} />}
    </div>
  );
}
