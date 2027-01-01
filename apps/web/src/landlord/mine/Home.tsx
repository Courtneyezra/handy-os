/** The landlord's first page: what needs a yes or a day from them, then what is coming. */
import type { MyLandlordView, MyRepair, MyVisit } from '@handy-os/contracts';
import { Card, Chip } from '@handy-os/ui';
import { Link } from 'wouter';
import { usePost } from '../../api/hooks';
import { dateWords, visitDayWords } from '../../visits/words';
import { RecapStories } from '../RecapStories';
import { Address } from './Address';
import { SortedPanel } from './Issues';
import { money } from './money';
import { LimitLine } from './Limits';
import { repairPath } from './Repairs';
import { BookVisit } from './Visits';
import { firstName, PAPER_WORDS, tenantDaysWords } from './words';

/** The repairs waiting for a yes or a confirmation, and the visits still without a day. */
export const needsYou = (view: MyLandlordView) => ({
  repairs: view.repairs.filter((repair) => repair.state === 'needs_yes' || repair.toConfirm),
  visits: view.visits.filter((visit) => visit.open && !visit.open.day),
});

export function TodoRepair({
  repair,
  main = false,
}: {
  repair: MyRepair;
  /** A screen has one yellow button: the first thing that needs the landlord carries it. */
  main?: boolean;
}) {
  const { price, tenant } = repair;
  const line =
    price && price.days.length
      ? `${tenant ? firstName(tenant.name) : 'Someone'} can be in ${tenantDaysWords(price.days)}`
      : `${repair.booking?.handyman ?? 'Your handyman'} has finished the work`;
  const words = repair.toConfirm
    ? 'Confirm the work'
    : price?.lapsed
      ? "Get today's price"
      : `Review and approve ${money(price?.totalPence ?? 0)}`;
  return (
    <Card className="hs-stack">
      <p>
        <Chip tone="a">Needs your yes</Chip>
      </p>
      <h2>
        <Link className="hs-mine-title-link" href={repairPath(repair.jobId)}>
          {repair.title}
        </Link>
      </h2>
      <p className="hs-mine-sub">
        <Address address={repair.address} /> · {line}
      </p>
      {repair.quotePath && (
        <div className="hs-mine-ask">
          {price && !repair.toConfirm && !price.lapsed && (
            <b className="hs-mine-big">{money(price.totalPence)}</b>
          )}
          <a
            className={`hs-btn ${main ? 'hs-btn-hy' : 'hs-btn-line'} hs-mine-action`}
            href={repair.quotePath}
          >
            {words}
          </a>
        </div>
      )}
    </Card>
  );
}

export function TodoVisit({
  visit,
  book,
}: {
  visit: MyVisit;
  book: ReturnType<typeof usePost<'myBookVisit'>>;
}) {
  return (
    <Card className="hs-stack">
      <p>
        <Chip tone="s">Home visit</Chip>
      </p>
      <h2>{visit.open?.first ? 'Pick a day for the first visit' : 'Pick a day for the next visit'}</h2>
      <BookVisit visit={visit} book={book} dueSaid />
    </Card>
  );
}

type Coming = { key: string; sort: string; when: string; words: string; address: string; href: string };

function comingUp(view: MyLandlordView): Coming[] {
  const rows: Coming[] = [];
  for (const repair of view.repairs)
    if (repair.state === 'booked' && repair.signOff === 'none')
      rows.push({
        key: repair.jobId,
        sort: repair.booking?.day ?? '9999',
        when: repair.booking?.day ? visitDayWords(repair.booking.day) : 'Soon',
        words: repair.title,
        address: repair.address,
        href: repairPath(repair.jobId),
      });
  for (const visit of view.visits)
    if (visit.open?.day)
      rows.push({
        key: visit.open.visitId,
        sort: visit.open.day,
        when: visitDayWords(visit.open.day),
        words: 'Home visit',
        address: visit.address,
        href: `/my-homes/homes/${visit.propertyId}`,
      });
  for (const home of view.homes)
    for (const paper of home.papers)
      if (paper.due)
        rows.push({
          key: paper.paperId,
          sort: paper.dueOn,
          when: visitDayWords(paper.dueOn),
          words: `${PAPER_WORDS[paper.kind]} ${paper.overdue ? 'ran out' : 'runs out'} ${dateWords(paper.dueOn)}`,
          address: home.address,
          href: `/my-homes/homes/${home.propertyId}`,
        });
  return rows.sort((a, b) => a.sort.localeCompare(b.sort));
}

const FIRST_DAY_WORDS = 'When a tenant reports a repair, its price lands here.';

export function Home({ view }: { view: MyLandlordView }) {
  const book = usePost('myBookVisit', {}, ['myLandlord']);
  const todo = needsYou(view);
  const count = todo.repairs.length + todo.visits.length;
  const coming = comingUp(view);
  const firstDay = count === 0 && coming.length === 0;
  return (
    <div className="hs-mine-sections">
      <LimitLine />
      <section aria-label="What needs you" className="hs-stack">
        <h2>
          {count
            ? `${count} ${count === 1 ? 'thing needs' : 'things need'} you`
            : firstDay
              ? FIRST_DAY_WORDS
              : 'Nothing needs you right now'}
        </h2>
        {firstDay && view.visits.length === 0 && (
          <Link className="hs-btn hs-btn-hy hs-mine-action" href="/my-homes/plan">
            Put your homes on the plan
          </Link>
        )}
        {count > 0 && (
          <ul className="hs-stack">
            {todo.repairs.map((repair, index) => (
              <li key={repair.jobId}>
                <TodoRepair repair={repair} main={index === 0} />
              </li>
            ))}
            {todo.visits.map((visit) => (
              <li key={visit.propertyId}>
                <TodoVisit visit={visit} book={book} />
              </li>
            ))}
          </ul>
        )}
      </section>
      {!firstDay && (
        <section aria-label="Coming up" className="hs-stack">
          <h2>Coming up</h2>
          {coming.length ? (
            <Card>
              <ul>
                {coming.map((row) => (
                  <li key={row.key} className="hs-mine-row">
                    <span className="hs-mine-when">{row.when}</span>
                    <Link className="hs-mine-rowlink" href={row.href}>
                      <b>{row.words}</b>
                      <span className="hs-mine-sub">
                        <Address address={row.address} />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          ) : (
            <p className="hs-mine-sub">Nothing is booked yet.</p>
          )}
        </section>
      )}
      {view.recap && <RecapStories view={view.recap} />}
      <SortedPanel view={view} />
    </div>
  );
}
