/**
 * One home's record as a card on Today's stage: its landlord and tenants, now and past, every job
 * there with where its quote and invoice stand, the photos from them, the office's getting-in and
 * parking words (changed in place) and notes, then the home file, visits and papers.
 */
import {
  HOME_LET_ROOMS_MAX,
  HOME_LET_ROOMS_MIN,
  routeOpenTo,
  type DeskHomeRecordView,
} from '@handy-os/contracts';
import { useState } from 'react';
import { Link } from 'wouter';
import { refusalOf, usePost, useRoute } from '../api/hooks';
import { HomeFileRead, homeFileEmpty } from '../landlord/HomeFileRead';
import { PAPER_WORDS } from '../landlord/mine/words';
import { STAGE_LABELS, timeLabel } from '../lib/format';
import { dateWords } from '../visits/words';
import type { DeskCardTarget } from './DeskCard';
import { DeskHomeVisits } from './DeskHomeVisits';
import { JobMoney, Notes, Photos, readersOf } from './DeskRecord';
import './desk-record.css';

function Access({ home }: { home: DeskHomeRecordView }) {
  const save = usePost('deskHomeAccess', { propertyId: home.propertyId }, ['deskHomeRecord']);
  const [access, setAccess] = useState(home.accessNotes ?? '');
  const [parking, setParking] = useState(home.parkingNotes ?? '');
  const [said, setSaid] = useState<string | null>(null);
  return (
    <form
      className="dr-add"
      noValidate
      aria-label="Getting in and parking"
      onSubmit={(event) => {
        event.preventDefault();
        if (save.isPending) return;
        setSaid(null);
        void save
          .mutateAsync({ accessNotes: access.trim(), parkingNotes: parking.trim() })
          .then(() => setSaid('Saved.'))
          .catch((error: unknown) =>
            setSaid(refusalOf(error) ? 'That was not saved.' : 'That was not saved. Try again.'),
          );
      }}
    >
      <label>
        Getting in
        <textarea
          value={access}
          rows={2}
          maxLength={2000}
          onChange={(event) => setAccess(event.target.value)}
        />
      </label>
      <label>
        Parking
        <textarea
          value={parking}
          rows={2}
          maxLength={2000}
          onChange={(event) => setParking(event.target.value)}
        />
      </label>
      <button type="submit" className="hs-btn hs-btn-dark" disabled={save.isPending}>
        Save
      </button>
      {said && <p role="status">{said}</p>}
    </form>
  );
}

function LetRooms({ home }: { home: DeskHomeRecordView }) {
  const save = usePost('deskHomeLetRooms', { propertyId: home.propertyId }, ['deskHomeRecord']);
  const [rooms, setRooms] = useState(home.letRooms === null ? '' : String(home.letRooms));
  const [said, setSaid] = useState<string | null>(null);
  const number = rooms === '' ? null : Number(rooms);
  const valid =
    number === null ||
    (Number.isInteger(number) && number >= HOME_LET_ROOMS_MIN && number <= HOME_LET_ROOMS_MAX);
  return (
    <form
      className="dr-add"
      noValidate
      aria-label="Rooms let on their own"
      onSubmit={(event) => {
        event.preventDefault();
        if (save.isPending || !valid) return;
        setSaid(null);
        void save
          .mutateAsync({ letRooms: number })
          .then(() => setSaid('Saved.'))
          .catch(() => setSaid('That was not saved. Try again.'));
      }}
    >
      <label>
        Rooms let on their own
        <input
          type="number"
          min={HOME_LET_ROOMS_MIN}
          max={HOME_LET_ROOMS_MAX}
          value={rooms}
          onChange={(event) => setRooms(event.target.value)}
        />
      </label>
      <small>
        {home.letRoomsSeen === null
          ? 'Blank means one household. The handyman checks it at each visit.'
          : `The handyman found ${home.letRoomsSeen} at the last visit.`}
      </small>
      <button type="submit" className="hs-btn hs-btn-dark" disabled={save.isPending || !valid}>
        Save
      </button>
      {said && <p role="status">{said}</p>}
    </form>
  );
}

export function HomeRecord({
  home,
  now,
  phone,
  onOpen,
  onClose,
}: {
  home: DeskHomeRecordView;
  now: Date;
  phone: boolean;
  onOpen: (target: DeskCardTarget) => void;
  onClose: () => void;
}) {
  const me = useRoute('me');
  const caps = me.data?.capabilities ?? [];
  const canNote = routeOpenTo('deskHomeNote', caps);
  const canAccess = routeOpenTo('deskHomeAccess', caps);
  const photos = home.jobs.flatMap((job) => job.photos);
  const handymen = home.jobs.flatMap((job) =>
    job.quotes.map((quote) => ({ stage: job.stage, handyman: quote.handyman })),
  );
  return (
    <>
      {phone && (
        <button type="button" className="hb-btn dr-back" onClick={onClose}>
          Back to cards
        </button>
      )}
      <section className="dr-section" aria-label="People">
        <h3>Who lives and lets here</h3>
        <ul className="dv-list">
          {home.landlord && (
            <li className="dv-card dr-note">
              <Link href={`/desk/landlords/${home.landlord.landlordId}`} className="dk-link">
                {home.landlord.name}
              </Link>
              <small>Landlord</small>
            </li>
          )}
          {home.tenants.map((tenant) => (
            <li key={tenant.tenancyId} className="dv-card dr-note">
              <button
                type="button"
                className="dk-link"
                onClick={() => onOpen({ kind: 'customer', partyId: tenant.partyId })}
              >
                {tenant.name}
              </button>
              <small>
                {tenant.endedAt
                  ? `Tenant, ${dateWords(tenant.startedAt.slice(0, 10))} to ${dateWords(tenant.endedAt.slice(0, 10))}`
                  : `Tenant since ${dateWords(tenant.startedAt.slice(0, 10))}`}
              </small>
            </li>
          ))}
          {!home.landlord && !home.tenants.length && <li className="dk-quiet">Nobody is on file here.</li>}
        </ul>
      </section>
      <section className="dr-section" aria-label="Jobs here">
        <h3>Jobs here</h3>
        {home.jobs.length ? (
          <ul className="dv-list">
            {home.jobs.map((job) => (
              <li key={job.jobId} className="dv-card dr-note">
                <button
                  type="button"
                  className="dk-link"
                  onClick={() => onOpen({ kind: 'job', jobId: job.jobId })}
                >
                  {job.title}
                </button>
                <small>{`${job.customer.name} · ${STAGE_LABELS[job.stage]} · ${timeLabel(job.createdAt, now)}`}</small>
                <JobMoney quotes={job.quotes} invoices={job.invoices} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="dk-quiet">No jobs here yet.</p>
        )}
      </section>
      <section className="dr-section" aria-label="Photos from the jobs here">
        <h3>Photos and videos</h3>
        <Photos photos={photos} empty="No photos from the jobs here." />
      </section>
      <section className="dr-section" aria-label="Getting in and parking">
        <h3>Getting in and parking</h3>
        {canAccess ? (
          <Access key={home.propertyId} home={home} />
        ) : (
          <p className="dk-quiet">
            {[home.accessNotes, home.parkingNotes].filter(Boolean).join(' · ') || 'Nothing noted.'}
          </p>
        )}
      </section>
      {home.landlord && routeOpenTo('deskHomeLetRooms', caps) && (
        <section className="dr-section" aria-label="Let rooms">
          <h3>Let rooms</h3>
          <LetRooms key={`${home.propertyId}:${home.letRooms}`} home={home} />
        </section>
      )}
      <section className="dr-section" aria-label="Notes on this home">
        <h3>Notes on this home</h3>
        <Notes
          notes={home.notes}
          now={now}
          readers={readersOf(handymen, 'this home’s')}
          add={
            canNote
              ? {
                  route: 'deskHomeNote',
                  params: { propertyId: home.propertyId },
                  changes: 'deskHomeRecord',
                }
              : undefined
          }
        />
      </section>
      <section className="dr-section" aria-label="Home file">
        <h3>Home file</h3>
        {homeFileEmpty(home.file, false) ? (
          <p className="dk-quiet">Nothing on file yet.</p>
        ) : (
          <HomeFileRead file={home.file} withAccess={false} />
        )}
        <DeskHomeVisits visits={home.visits} address={home.address} canManage={false} />
        {home.papers.length > 0 && (
          <ul aria-label="Papers">
            {home.papers.map((paper) => (
              <li key={paper.paperId} className="hs-tiny">
                {PAPER_WORDS[paper.kind]}, runs out {dateWords(paper.dueOn)}
              </li>
            ))}
          </ul>
        )}
      </section>
      {home.jobs.some((job) => job.leftovers.length) && (
        <section className="dr-section" aria-label="Left by the handymen">
          <h3>What the handymen left written down</h3>
          <ul className="dv-list">
            {home.jobs.flatMap((job) =>
              job.leftovers.map((left) => (
                <li key={`${job.jobId}${left.at}`} className="dv-card dr-note">
                  <small>{`${job.title}, ${timeLabel(left.at, now)}`}</small>
                  {left.snags && <p>{`Snags: ${left.snags}`}</p>}
                  {left.extras && <p>{`Extras: ${left.extras}`}</p>}
                  {left.accessNotes && <p>{`Getting in: ${left.accessNotes}`}</p>}
                </li>
              )),
            )}
          </ul>
        </section>
      )}
    </>
  );
}
