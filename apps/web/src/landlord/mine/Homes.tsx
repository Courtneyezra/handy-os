/** A landlord's homes: who rents each, what is open, its papers and what it cost this year. */
import type { MyHome, MyLandlordView } from '@handy-os/contracts';
import { Button, Card, Chip } from '@handy-os/ui';
import { useState } from 'react';
import { refusalOf, usePost } from '../../api/hooks';
import { phoneWords } from '../../screens/DeskHandymen';
import { dateWords } from '../../visits/words';
import { AddHomeForm, refusalWords } from '../HomeForms';
import { Address } from './Address';
import { money } from './money';
import { costsCsv, openWords, PAPER_WORDS, papersLine } from './words';

const NOT_SAVED = 'That was not saved. Check your connection and try again.';

function HomeCard({ home, added }: { home: MyHome; added: boolean }) {
  const papers = papersLine(home.papers);
  return (
    <Card className="hs-stack hs-mine-card">
      <div className="hs-mine-head">
        <h2>
          <Address address={home.address} />
        </h2>
        <div className="hs-mine-state">
          {added && <Chip tone="a">New</Chip>}
          <span>{openWords(home)}</span>
        </div>
      </div>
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
      <p className={papers.due ? 'hs-mine-due' : undefined}>{papers.words}</p>
      {home.papers.length > 0 && (
        <details>
          <summary>Papers for this home</summary>
          <ul>
            {home.papers.map((paper) => (
              <li key={paper.paperId}>
                {paper.url ? (
                  <a className="hs-mine-file" href={paper.url} target="_blank" rel="noreferrer">
                    {PAPER_WORDS[paper.kind]}, runs out {dateWords(paper.dueOn)}
                  </a>
                ) : (
                  <span className="hs-mine-file">
                    {PAPER_WORDS[paper.kind]}, runs out {dateWords(paper.dueOn)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      <p>Paid for repairs this year: {money(home.yearPence)}</p>
    </Card>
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
  const [adding, setAdding] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  return (
    <>
      {view.homes.length > 0 && (
        <ul aria-label="Homes" className="hs-stack">
          {view.homes.map((home) => (
            <li key={home.propertyId}>
              <HomeCard home={home} added={added.has(home.propertyId)} />
            </li>
          ))}
        </ul>
      )}
      {said && <p role="status">{said}</p>}
      {adding ? (
        <Card className="hs-stack hs-mine-card">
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
      {view.costs.length > 0 && (
        <Button variant="line" onClick={() => downloadCosts(view)}>
          Download repair costs
        </Button>
      )}
    </>
  );
}
