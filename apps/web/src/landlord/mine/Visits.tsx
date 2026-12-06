/** A landlord's home visits: the day of the next one, and what the last one found. */
import type { MyLandlordView, MyVisit } from '@handy-os/contracts';
import { Card, Chip } from '@handy-os/ui';
import { refusalOf, usePost } from '../../api/hooks';
import { monthWords, reportStateWords, STATE_TONE } from '../../visits/words';
import { Empty } from '../../ui/states';
import { HomeVisitBooking } from '../HomeVisitBooking';
import { Address } from './Address';
import { instantDate } from './words';

function Visit({ visit, book }: { visit: MyVisit; book: ReturnType<typeof usePost<'myBookVisit'>> }) {
  const { open, last } = visit;
  const mine = (book.variables as { visitId?: string } | undefined)?.visitId === open?.visitId;
  return (
    <Card className="hs-stack hs-mine-card">
      {last && (
        <p>
          <Chip tone="s">Visited {instantDate(last.finishedAt)}</Chip>
        </p>
      )}
      <h2>
        <Address address={visit.address} />
      </h2>
      {last && open && <p className="hs-mine-sub">Next visit: {monthWords(open.day ?? open.dueOn)}</p>}
      {last && last.checks.length > 0 && (
        <ul aria-label={`Checks at ${visit.address}`} className="hs-mine-checks">
          {last.checks.map((check, index) => (
            <li key={index}>
              <div className="hs-mine-head">
                <b>{check.name}</b>
                <Chip tone={STATE_TONE[check.state]}>
                  {check.state === 'needs_work' ? 'Watch' : reportStateWords(check)}
                </Chip>
              </div>
              {check.note && <p className="hs-mine-sub">{check.note}</p>}
            </li>
          ))}
        </ul>
      )}
      {open && (
        <HomeVisitBooking
          visit={open}
          address={visit.address}
          dueSaid={!!last}
          pending={book.isPending && mine}
          said={
            book.isError && mine
              ? refusalOf(book.error) === 'day_taken'
                ? 'That day has just been taken. Pick another.'
                : 'That was not saved. Check your connection and try again.'
              : null
          }
          onPick={(day) => book.mutate({ visitId: open.visitId, ...day })}
        />
      )}
    </Card>
  );
}

export function Visits({ view }: { view: MyLandlordView }) {
  // One at a time: a day booked for one home changes the days left for the others.
  const book = usePost('myBookVisit', {}, ['myLandlord']);
  if (!view.visits.length)
    return (
      <Empty title="No home visits yet">
        Visits are part of the landlord plan. Join under Plan to book a home’s first visit.
      </Empty>
    );
  return (
    <ul aria-label="Home visits" className="hs-stack">
      {view.visits.map((visit) => (
        <li key={visit.propertyId}>
          <Visit visit={visit} book={book} />
        </li>
      ))}
    </ul>
  );
}
