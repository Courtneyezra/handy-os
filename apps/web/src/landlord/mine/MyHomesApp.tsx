/**
 * The signed-in landlord's page: Repairs, Homes, Visits and Plan, in the customer look. It draws its own
 * header and tabs, outside the staff shell.
 */
import { Body, Button, Screen, TopBar } from '@handy-os/ui';
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../../api/hooks';
import { PrivacyLink } from '../../privacy/PrivacyLink';
import { Failed, Loading } from '../../ui/states';
import { Homes } from './Homes';
import { Plan } from './Plan';
import { Repair, Repairs, REPAIRS_PATH } from './Repairs';
import { Visits } from './Visits';
import './mine.css';

const TABS = [
  { href: REPAIRS_PATH, label: 'Repairs' },
  { href: `${REPAIRS_PATH}/homes`, label: 'Homes' },
  { href: `${REPAIRS_PATH}/visits`, label: 'Visits' },
  { href: `${REPAIRS_PATH}/plan`, label: 'Plan' },
] as const;

const REPAIR_ADDRESS = /^\/my-homes\/repairs\/([0-9a-f-]{36})$/;

export function MyHomesApp({ onSignOut }: { onSignOut: () => void }) {
  const [location] = useLocation();
  const read = useRoute('myLandlord', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set());
  const jobId = REPAIR_ADDRESS.exec(location)?.[1];
  const tab = TABS.find((each) => each.href === location)?.href ?? REPAIRS_PATH;
  const view = read.data;
  const homes = view?.homes.length ?? 0;

  return (
    <Screen surface="customer" layout="column" className="hs-mine" style={{ minHeight: '100dvh' }}>
      <TopBar
        surface="customer"
        logo
        title="Your homes"
        sub={view && `${view.name}, ${homes} ${homes === 1 ? 'home' : 'homes'}`}
        right={
          <Button variant="slate" block={false} onClick={onSignOut}>
            Sign out
          </Button>
        }
      />
      <nav aria-label="Your homes" className="hs-tabbar">
        <div className="hs-in">
          {TABS.map((each) => (
            <Link
              key={each.href}
              href={each.href}
              className="hs-tab"
              aria-current={tab === each.href ? 'page' : undefined}
            >
              {each.label}
            </Link>
          ))}
        </div>
      </nav>
      <Body className="hs-landlord">
        {read.isPending ? (
          <Loading label="Opening your homes" />
        ) : !view ? (
          <Failed what="your homes" onRetry={() => void read.refetch()} />
        ) : jobId ? (
          <Repair jobId={jobId} />
        ) : tab === `${REPAIRS_PATH}/homes` ? (
          <Homes view={view} added={added} onAdded={(id) => setAdded((held) => new Set(held).add(id))} />
        ) : tab === `${REPAIRS_PATH}/visits` ? (
          <Visits view={view} />
        ) : tab === `${REPAIRS_PATH}/plan` ? (
          <Plan />
        ) : (
          <Repairs view={view} />
        )}
        <PrivacyLink />
      </Body>
    </Screen>
  );
}
