/** A landlord's homes: who rents each, what is open, its papers and what it cost this year. */
import type { HomeListView, MyHome, MyLandlordView } from '@handy-os/contracts';
import { Button, Card, Chip, OutlineIcon } from '@handy-os/ui';
import { useState } from 'react';
import { Link } from 'wouter';
import { refusalOf, usePost } from '../../api/hooks';
import { phoneWords } from '../../screens/DeskHandymen';
import { dateWords } from '../../visits/words';
import { VisitRecapCard } from '../../visits/VisitRecapCard';
import { Empty } from '../../ui/states';
import { AddHomeForm, PasteHomesForm, refusalWords } from '../HomeForms';
import { HomeFileEditor } from '../HomeFileEditor';
import { HomeAccess } from '../HomeFileRead';
import { RecapStories } from '../RecapStories';
import { Address } from './Address';
import { HomeIssues } from './Issues';
import { TodoRepair, TodoVisit, needsYou } from './Home';
import { RepairRow } from './Repairs';
import { RentalPanel } from './Rental';
import { Visit } from './Visits';
import { money } from './money';
import { costsCsv, fileWords, openWords, PAPER_WORDS, papersLine } from './words';

const NOT_SAVED = 'That was not saved. Check your connection and try again.';

const timeWords = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/London',
  });

/** The one line a home's page opens with, made only from what the existing read holds. */
export const summaryWords = (home: MyHome): string =>
  [
    home.tenants.length ? home.tenants.map((tenant) => tenant.name).join(', ') : 'Empty',
    openWords(home),
    papersLine(home.papers).words,
    `${money(home.yearPence)} paid for repairs this year`,
  ].join(' · ');

export const homePath = (propertyId: string) => `/my-homes/homes/${propertyId}`;

function HomeRow({ home, added }: { home: MyHome; added: boolean }) {
  const papers = papersLine(home.papers);
  return (
    <Card className="hs-mine-pressable hs-mine-rowcard">
      <span className="hs-mine-rowtext">
        <h2>
          <Link className="hs-mine-open" href={homePath(home.propertyId)}>
            <Address address={home.address} />
          </Link>
        </h2>
        <span className="hs-mine-sub">
          {home.tenants.length ? home.tenants.map((tenant) => tenant.name).join(', ') : 'Empty'} ·{' '}
          {openWords(home)}
        </span>
        {(added || papers.due) && (
          <span className="hs-mine-chips">
            {added && <Chip tone="g">New</Chip>}
            {papers.due && <Chip tone="a">{papers.words}</Chip>}
          </span>
        )}
      </span>
      <OutlineIcon>
        <path d="M9 5l7 7-7 7" />
      </OutlineIcon>
    </Card>
  );
}

/** One home on its own page: who lives there, what needs the landlord, its repairs, visit, papers and costs. */
export function HomePage({ view, propertyId }: { view: MyLandlordView; propertyId: string }) {
  const book = usePost('myBookVisit', {}, ['myLandlord']);
  const home = view.homes.find((each) => each.propertyId === propertyId);
  if (!home) return <Empty title="That home is not on your page">Go back to Homes and pick another.</Empty>;
  const visit = view.visits.find((each) => each.propertyId === propertyId);
  const here = view.repairs.filter((repair) => repair.propertyId === propertyId);
  const todo = needsYou({ ...view, repairs: here, visits: visit ? [visit] : [] });
  const rest = here.filter((repair) => !todo.repairs.includes(repair));
  // A visit still without a day is asked for once, under Needs you here.
  const asked = todo.visits.length > 0;
  return (
    <div className="hs-mine-sections">
      <Card className="hs-stack">
        <h1>
          <Address address={home.address} />
        </h1>
        <p className="hs-mine-summary">{summaryWords(home)}</p>
        {home.ownerName && <p className="hs-mine-sub">Owner: {home.ownerName}</p>}
        {home.tenants.map((tenant, index) => (
          <p key={index} className="hs-mine-sub">
            {tenant.name}
            {tenant.mobile && (
              <>
                {', '}
                <a className="hs-mine-tel" href={`tel:${tenant.mobile}`}>
                  {phoneWords(tenant.mobile)}
                </a>
              </>
            )}
          </p>
        ))}
      </Card>
      {(todo.repairs.length > 0 || todo.visits.length > 0) && (
        <section aria-label="Needs you here" className="hs-stack">
          <h2>Needs you here</h2>
          {todo.repairs.map((repair, index) => (
            <TodoRepair key={repair.jobId} repair={repair} main={index === 0} />
          ))}
          {todo.visits.map((each) => (
            <TodoVisit key={each.propertyId} visit={each} book={book} />
          ))}
        </section>
      )}
      <HomeIssues view={view} propertyId={propertyId} />
      <section aria-label="Repairs here" className="hs-stack">
        <h2>Repairs</h2>
        {rest.length ? (
          <ul className="hs-stack">
            {rest.map((repair) => (
              <li key={repair.jobId}>
                <RepairRow repair={repair} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="hs-mine-sub">No other repairs here.</p>
        )}
      </section>
      {view.recap && (
        <RecapStories
          view={{ ...view.recap, homes: view.recap.homes.filter((item) => item.propertyId === propertyId) }}
        />
      )}
      {visit && (visit.last || !asked) && (
        <section aria-label="Home visits here" className="hs-stack">
          {visit.last && <VisitRecapCard checks={visit.last.checks} />}
          <h2>Home visits</h2>
          <Visit visit={asked ? { ...visit, open: null } : visit} book={book} />
        </section>
      )}
      <section aria-label="Papers" className="hs-stack">
        <h2>Papers</h2>
        {home.papers.length ? (
          <Card>
            <ul>
              {home.papers.map((paper) => (
                <li key={paper.paperId} className="hs-mine-row">
                  <span>
                    {paper.url ? (
                      <a className="hs-mine-file" href={paper.url} target="_blank" rel="noreferrer">
                        {PAPER_WORDS[paper.kind]}, runs out {dateWords(paper.dueOn)}
                      </a>
                    ) : (
                      <span className="hs-mine-file">
                        {PAPER_WORDS[paper.kind]}, runs out {dateWords(paper.dueOn)}
                      </span>
                    )}
                  </span>
                  {paper.due ? (
                    <Chip tone="a" className="hs-chip-warn">
                      Due soon
                    </Chip>
                  ) : (
                    <Chip tone="g">In date</Chip>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        ) : (
          <p className="hs-mine-sub">No papers kept yet.</p>
        )}
      </section>
      <section aria-label="Rental database" className="hs-stack">
        <h2>Rental database</h2>
        <Card>
          <details className="hs-mine-shut">
            <summary>{home.rental ? 'Answers ready to copy' : 'Part of the landlord plan'}</summary>
            <RentalPanel home={home} />
          </details>
        </Card>
      </section>
      <section aria-label="Home file" className="hs-stack">
        <h2>Home file</h2>
        <p className="hs-mine-sub">
          Where things are, so a handyman, a tenant or Handy can find them quickly.
        </p>
        <Card>
          <details>
            <summary>{fileWords(home.file)}</summary>
            <div className="hs-stack">
              <HomeAccess file={home.file} />
              <HomeFileEditor
                file={home.file}
                params={{ propertyId }}
                routes={{
                  place: 'myHomeSetPlace',
                  add: 'myHomeAddItem',
                  remove: 'myHomeRemoveItem',
                  photo: 'myHomePrepareItemPhoto',
                }}
                changes={['myLandlord']}
              />
            </div>
          </details>
        </Card>
      </section>
      {home.nightVisits.length > 0 && (
        <section aria-label="Night visits" className="hs-stack">
          <h2>Night visits</h2>
          {home.nightVisits.map((night) => (
            <Card key={night.visitId} className="hs-stack">
              <p>
                <b>{night.handyman ?? 'A handyman'}</b>{' '}
                {night.state === 'safe'
                  ? 'made this home safe after an emergency was reported.'
                  : 'is dealing with an emergency reported at this home.'}{' '}
                Charged {money(night.pricePence)}.
              </p>
              <ul aria-label="Times" className="hs-stack">
                <li>Reported {timeWords(night.reportedAt)}</li>
                {night.acceptedAt && <li>Accepted {timeWords(night.acceptedAt)}</li>}
                {night.arrivalAt && <li>Expected to arrive {timeWords(night.arrivalAt)}</li>}
                {night.reachedAt && <li>Arrived {timeWords(night.reachedAt)}</li>}
                {night.safeAt && <li>Made safe {timeWords(night.safeAt)}</li>}
              </ul>
              {night.photos.map(
                (photo) =>
                  photo.url && (
                    <img
                      key={photo.photoId}
                      src={photo.url}
                      alt={`${photo.kind === 'before' ? 'Before' : 'After'} the visit`}
                      className="hs-mine-photo"
                    />
                  ),
              )}
            </Card>
          ))}
        </section>
      )}
      <section aria-label="Costs and plan" className="hs-stack">
        <h2>Costs and plan</h2>
        <Card className="hs-stack">
          <p>Paid for repairs this year: {money(home.yearPence)}</p>
          <Link className="hs-mine-file" href="/my-homes/plan">
            {visit ? 'On the plan. See the plan' : 'Not on the plan. See the plan'}
          </Link>
        </Card>
      </section>
    </div>
  );
}

/** Made here from what the page already holds, so no address of the file exists to be passed on. */
function downloadCosts(view: MyLandlordView) {
  const url = URL.createObjectURL(new Blob([costsCsv(view.costs)], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'repair-costs.csv';
  link.click();
  URL.revokeObjectURL(url);
}

export function Homes({
  view,
  added,
  onAdded,
}: {
  view: MyLandlordView;
  /** The homes added since the page opened. */
  added: ReadonlySet<string>;
  onAdded: (propertyId: string) => void;
}) {
  const add = usePost('myAddHome', {}, ['myLandlord']);
  const list = usePost('myAddHomeList', {}, ['myLandlord']);
  const [adding, setAdding] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  return (
    <>
      {view.homes.length > 0 && (
        <ul aria-label="Homes" className="hs-stack">
          {view.homes.map((home) => (
            <li key={home.propertyId}>
              <HomeRow home={home} added={added.has(home.propertyId)} />
            </li>
          ))}
        </ul>
      )}
      {said && <p role="status">{said}</p>}
      {adding ? (
        <Card className="hs-stack">
          <h2>Add a home</h2>
          <AddHomeForm
            manager={view.manager}
            primary="hy"
            secondary="line"
            pending={add.isPending}
            note="Handy welcomes the tenant. Put the home on your plan, under Plan, to give it visits."
            onCancel={() => setAdding(false)}
            onSave={(request) =>
              add.mutateAsync(request).then(
                (answer) => {
                  onAdded((answer as { propertyId: string }).propertyId);
                  setAdding(false);
                  setSaid('Home saved.');
                  return { saved: true, said: 'Home saved.' };
                },
                (error: unknown) => ({ saved: false, said: refusalWords(refusalOf(error), NOT_SAVED) }),
              )
            }
          />
        </Card>
      ) : (
        <Button
          variant="navy"
          onClick={() => {
            setSaid(null);
            setAdding(true);
          }}
        >
          Add a home
        </Button>
      )}
      {adding && (
        <Card className="hs-stack">
          <h2>Or paste a list</h2>
          <PasteHomesForm
            manager={view.manager}
            primary="navy"
            pending={list.isPending}
            onSave={(text) =>
              list
                .mutateAsync({ text })
                .then((answer) => answer as HomeListView)
                .catch((error: unknown) => refusalWords(refusalOf(error), NOT_SAVED))
            }
          />
        </Card>
      )}
      {view.homes.length > 0 && (
        <p className="hs-mine-sub">If a tenant moves out, tell us and we will take them off.</p>
      )}
      {view.costs.length > 0 && (
        <Button variant="line" onClick={() => downloadCosts(view)}>
          Download repair costs
        </Button>
      )}
    </>
  );
}
