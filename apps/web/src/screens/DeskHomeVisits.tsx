/** A home's visits on the landlord's page: the day of the open one, and what each finished one found. */
import type { DeskHomeVisits as Visits } from '@handy-os/contracts';
import { Button, Chip } from '@handy-os/ui';
import { Link } from 'wouter';
import { refusalOf, usePost } from '../api/hooks';
import { DayPicker } from '../visits/DayPicker';
import { monthWords, whenWords } from '../visits/words';
import { dayOf } from './landlordWords';

const CHANGES = ['deskLandlord'] as const;

const refusedWords = (error: unknown): string =>
  refusalOf(error) === 'day_taken'
    ? 'That day has just been taken. Pick another.'
    : refusalOf(error) === 'not_open'
      ? 'The visit is already under way.'
      : 'That was not saved. Try again.';

type Open = NonNullable<Visits['open']>;

function stateWords(open: Open): string {
  const which = open.first ? 'First visit' : 'Next visit';
  if (open.started) return 'Visit under way';
  if (open.status === 'planned')
    return open.first ? 'First visit: no day yet' : `Next visit due ${monthWords(open.dueOn)}`;
  return `${which} booked ${whenWords({ day: open.day!, slot: open.slot! })}`;
}

function OpenRow({ open, address, canManage }: { open: Open; address: string; canManage: boolean }) {
  const params = { visitId: open.visitId };
  const book = usePost('deskBookVisit', params, CHANGES);
  const unbook = usePost('deskUnbookVisit', params, CHANGES);
  const booked = open.status === 'booked' && !open.started;
  const failed = book.error ?? unbook.error;
  const picker = (
    <DayPicker
      label={`Day for the visit to ${address}`}
      action={booked ? 'Move the visit' : 'Book the visit'}
      variant="dark"
      options={open.options}
      pending={book.isPending}
      onPick={(day) => book.mutate(day)}
    />
  );
  return (
    <div className="hs-stack">
      <p>{stateWords(open)}</p>
      {booked && (
        <p className="hs-row" style={{ flexWrap: 'wrap' }}>
          <span className="hs-tiny">{open.handyman}</span>
          <Chip tone={open.missed ? 'a' : open.tenantsTold ? 'g' : 's'}>
            {open.missed
              ? 'Day passed with no visit'
              : open.tenantsTold
                ? 'Notice sent'
                : 'Notice not sent yet'}
          </Chip>
        </p>
      )}
      {canManage && !open.started && (
        <>
          {booked ? (
            <details>
              <summary>Change the day</summary>
              <div className="hs-stack">
                {picker}
                <Button variant="ghost" busy={unbook.isPending} onClick={() => unbook.mutate({})}>
                  Take it out of the diary
                </Button>
              </div>
            </details>
          ) : (
            picker
          )}
          {failed && <p role="alert">{refusedWords(failed)}</p>}
        </>
      )}
    </div>
  );
}

function Done({ visit, canManage }: { visit: Visits['done'][number]; canManage: boolean }) {
  const make = usePost('deskVisitReportLink', { visitId: visit.visitId }, []);
  const link = make.data;
  return (
    <li className="hs-stack">
      <p className="hs-row" style={{ flexWrap: 'wrap' }}>
        <span>Visited {dayOf(visit.finishedAt)}</span>
        <Chip tone={visit.reportSentAt ? 'g' : 'a'}>
          {visit.reportSentAt ? 'Report texted' : 'Report not texted yet'}
        </Chip>
      </p>
      {visit.findings.map((finding, index) => (
        <p key={index} className="hs-tiny">
          {finding.name}: {finding.note || 'needs work'}{' '}
          {finding.jobId ? (
            <Link href={`/jobs/${finding.jobId}`}>
              <b>Open the repair</b>
            </Link>
          ) : (
            <span className="hs-mut">(repair not opened yet)</span>
          )}
        </p>
      ))}
      <Link className="hs-tap" href={`/desk/visits/${visit.visitId}`}>
        Handyman payment
      </Link>
      {canManage && (
        <>
          <Button variant="ghost" busy={make.isPending} onClick={() => make.mutate({})}>
            Make a new report link
          </Button>
          {link && (
            <label className="hs-stack">
              Report link. Earlier links to this report no longer open.
              <input
                className="hs-field"
                readOnly
                value={link.url}
                onFocus={(event) => event.target.select()}
              />
            </label>
          )}
          {make.isError && <p role="alert">No link was made. Try again.</p>}
        </>
      )}
    </li>
  );
}

export function DeskHomeVisits({
  visits,
  address,
  canManage,
}: {
  visits: Visits;
  address: string;
  canManage: boolean;
}) {
  if (!visits.open && !visits.done.length) return null;
  return (
    <section aria-label={`Home visits at ${address}`} className="hs-stack hs-home-visits">
      <h3 className="hs-ey">Home visits</h3>
      {visits.open && <OpenRow open={visits.open} address={address} canManage={canManage} />}
      {visits.done.length > 0 && (
        <ul className="hs-stack">
          {visits.done.map((visit) => (
            <Done key={visit.visitId} visit={visit} canManage={canManage} />
          ))}
        </ul>
      )}
    </section>
  );
}
