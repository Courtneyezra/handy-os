/**
 * The handymen the desk can offer work to. Read-only: a profile is onboarded, and identity and
 * insurance say "not on file" when this record does not hold the document.
 */
import { Chip } from '@handy-os/ui';
import { useRoute } from '../api/hooks';
import { PageTitle } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { DeskTabs } from './DeskTabs';

export function DeskHandymen() {
  const list = useRoute('deskHandymen');

  if (list.isPending) return <Loading label="Loading the handymen" />;
  if (list.isError) return <Failed what="the handymen" onRetry={() => void list.refetch()} />;
  const { people } = list.data;

  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle title="Handymen" about="Who can be offered work. To look, not to change." />
      {people.length ? (
        <ul aria-label="Handymen" className="hs-stack">
          {people.map((person) => (
            <li key={person.partyId} className="hs-card hs-stack">
              <div className="hs-row">
                <b>{person.name}</b>
                <Chip tone={person.stage === 'onboarded' ? 'g' : 's'}>
                  {person.stage === 'onboarded' ? 'Onboarded' : 'Applied'}
                </Chip>
              </div>
              <p className="hs-tiny hs-mut">Identity: {person.identityOnFile ? 'On file' : 'Not on file'}</p>
              <p className="hs-tiny hs-mut">
                Insurance: {person.insuranceOnFile ? 'On file' : 'Not on file'}
                {person.insuranceExpiresOn ? `, until ${person.insuranceExpiresOn}` : ''}
              </p>
            </li>
          ))}
        </ul>
      ) : (
        <Empty title="No handymen yet" />
      )}
    </div>
  );
}
