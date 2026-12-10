/**
 * A night make-safe visit, from the handyman's phone: the ask with its minutes, accepting it with the
 * time he will arrive, marking that he is there, filing a before and an after photo, and marking the
 * home safe. Before he accepts he sees the area and his pay; the door is given once he has it.
 */
import { NIGHT_VISIT_REFUSALS, type NightVisitRefusal, type NightVisitView } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button } from '@handy-os/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'wouter';
import { refusalOf, useApiClient, usePost, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { uploadJobFile } from '../lib/files';
import { PageTitle } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';

const CHANGES = ['handymanNightVisit', 'handymanWork'] as const;

const REFUSED: Readonly<Record<NightVisitRefusal, string>> = {
  not_offered: 'This visit is not yours to take.',
  too_late: 'The time to answer has run out.',
  taken: 'Someone else has taken this visit.',
  bad_arrival: 'Give a time from now to six hours ahead.',
  card_declined: 'The landlord’s card did not pay, so nobody is being sent.',
  wrong_state: 'This visit is not at that step.',
  photos_needed: 'File a before photo and an after photo first.',
  not_payable: 'You cannot be paid for this visit yet. Ring the office.',
};

const refusedWords = (error: unknown): string => {
  const code = refusalOf(error);
  return NIGHT_VISIT_REFUSALS.some((known) => known === code)
    ? REFUSED[code as NightVisitRefusal]
    : 'That did not go through. Try again.';
};

/** How long from now he says he will be there. */
const ARRIVALS = [
  { minutes: 15, label: 'In 15 minutes' },
  { minutes: 30, label: 'In 30 minutes' },
  { minutes: 45, label: 'In 45 minutes' },
  { minutes: 60, label: 'In an hour' },
  { minutes: 90, label: 'In an hour and a half' },
  { minutes: 120, label: 'In two hours' },
] as const;

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/London',
  });

function Ask({ view, visitId }: { view: NightVisitView; visitId: string }) {
  const now = useNow();
  const accept = usePost('handymanNightVisitAccept', { visitId }, CHANGES);
  const [minutes, setMinutes] = useState<number>(30);
  const waiting = accept.data?.outcome === 'waiting';
  return (
    <>
      <p role="note">
        <b>Make a home safe tonight{view.area ? ` near ${view.area}` : ''}.</b> You stop the danger and do
        nothing more.
      </p>
      <p>
        It pays you {formatPence(view.payPence)} for up to {view.minutes} minutes.
        {view.answerBy ? ` Answer by ${clock(view.answerBy)}.` : ''}
      </p>
      <label>
        When will you be there?
        <select
          className="hs-field"
          value={minutes}
          onChange={(event) => setMinutes(Number(event.target.value))}
        >
          {ARRIVALS.map((choice) => (
            <option key={choice.minutes} value={choice.minutes}>
              {choice.label}
            </option>
          ))}
        </select>
      </label>
      <Button
        size="lg"
        busy={accept.isPending}
        disabled={waiting}
        onClick={() =>
          accept.mutate({ arrivalAt: new Date(new Date(now).getTime() + minutes * 60_000).toISOString() })
        }
      >
        Take this visit
      </Button>
      {waiting && (
        <p role="status">
          The landlord’s card is being charged. This page will show the address once it has.
        </p>
      )}
      {accept.isError && <p role="alert">{refusedWords(accept.error)}</p>}
    </>
  );
}

function PhotoButton({ view, kind }: { view: NightVisitView; kind: 'before' | 'after' }) {
  const client = useApiClient();
  const queries = useQueryClient();
  const [said, setSaid] = useState<string | null>(null);
  const have = view.photos.some((photo) => photo.kind === kind);
  const label = kind === 'before' ? 'Before photo' : 'After photo';
  return (
    <label>
      {label}
      {have && <span role="status"> filed</span>}
      <input
        type="file"
        accept="image/jpeg,image/png,image/webp"
        aria-label={label}
        className="hs-field"
        onChange={(event) => {
          const file = event.target.files?.[0] ?? null;
          event.target.value = '';
          if (!file) return;
          if (!file.type.startsWith('image/')) return setSaid('Add a photo.');
          setSaid('Uploading the photo');
          void uploadJobFile(client, view.visitJobId, file, kind).then(
            () => {
              setSaid(null);
              return queries.invalidateQueries({ queryKey: ['handymanNightVisit'] });
            },
            () => setSaid('That photo could not be filed. Take another.'),
          );
        }}
      />
      {said && <span role="status">{said}</span>}
    </label>
  );
}

/** An optional video of whatever is still to fix: Handy prices the repair from it, to be booked in working hours. */
function MoreVideo({ view }: { view: NightVisitView }) {
  const client = useApiClient();
  const [said, setSaid] = useState<string | null>(null);
  return (
    <label>
      Video of anything still to fix (optional)
      <input
        type="file"
        accept="video/mp4,video/quicktime,video/webm"
        aria-label="Video of anything still to fix"
        className="hs-field"
        onChange={(event) => {
          const file = event.target.files?.[0] ?? null;
          event.target.value = '';
          if (!file) return;
          if (!file.type.startsWith('video/')) return setSaid('Add a video.');
          setSaid('Uploading the video');
          void uploadJobFile(client, view.visitJobId, file, 'extra_work_video').then(
            () => setSaid('Video filed. Handy will price what is left from it.'),
            () => setSaid('That video could not be filed. Try again.'),
          );
        }}
      />
      {said && <span role="status">{said}</span>}
    </label>
  );
}

function OnTheWay({ view, visitId }: { view: NightVisitView; visitId: string }) {
  const reached = usePost('handymanNightVisitReached', { visitId }, CHANGES);
  const safe = usePost('handymanNightVisitSafe', { visitId }, CHANGES);
  const there = view.status === 'reached';
  const photos = ['before', 'after'].every((kind) => view.photos.some((photo) => photo.kind === kind));
  const address = view.address
    ? [view.address.line1, view.address.line2, view.address.town, view.address.postcode]
        .filter(Boolean)
        .join(', ')
    : null;
  return (
    <>
      {address && (
        <p>
          <b>{address}</b>
        </p>
      )}
      {view.arrivalAt && <p>You said you would be there at {clock(view.arrivalAt)}.</p>}
      <p>It pays you {formatPence(view.payPence)}.</p>
      {!there ? (
        <>
          <Button size="lg" busy={reached.isPending} onClick={() => reached.mutate({})}>
            I am here
          </Button>
          {reached.isError && <p role="alert">{refusedWords(reached.error)}</p>}
        </>
      ) : (
        <>
          <p>Photograph the danger before you start, and the home once it is safe.</p>
          <PhotoButton view={view} kind="before" />
          <PhotoButton view={view} kind="after" />
          <MoreVideo view={view} />
          <Button size="lg" busy={safe.isPending} disabled={!photos} onClick={() => safe.mutate({})}>
            The home is safe
          </Button>
          {!photos && <p className="hs-tiny">The button opens once both photos are filed.</p>}
          {safe.isError && <p role="alert">{refusedWords(safe.error)}</p>}
        </>
      )}
    </>
  );
}

export function NightVisit({ visitId }: { visitId: string }) {
  const read = useRoute('handymanNightVisit', { visitId });
  if (read.isPending) return <Loading label="Loading the visit" />;
  if (read.isError)
    return refusalOf(read.error) === 'not_found' ? (
      <div className="hs-stack">
        <Link href="/work">Your work</Link>
        <p role="status">This visit is no longer yours to take.</p>
      </div>
    ) : (
      <Failed what="this visit" onRetry={() => void read.refetch()} />
    );
  const view = read.data;
  const mine = view.status === 'accepted' || view.status === 'reached';
  return (
    <div className="hs-stack">
      <Link href="/work">Your work</Link>
      <PageTitle title="Night visit" about="Make the home safe" />
      {view.status === 'offered' || view.status === 'with_ben' ? (
        <Ask view={view} visitId={visitId} />
      ) : mine ? (
        <OnTheWay view={view} visitId={visitId} />
      ) : view.status === 'safe' ? (
        <p role="status">The home is safe. The tenant and the landlord have been told.</p>
      ) : (
        <p role="status">This visit has ended.</p>
      )}
    </div>
  );
}
