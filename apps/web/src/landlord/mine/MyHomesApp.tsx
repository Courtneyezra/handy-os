/**
 * The signed-in landlord's page: Home, Repairs, Homes and Plan, in the customer look. It draws its own
 * frame outside the staff shell: a navy bar and tabs that stay on screen (at the foot of a phone, in a
 * side menu on a laptop), and an account menu.
 */
import { OutlineIcon, Wordmark } from '@handy-os/ui';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../../api/hooks';
import { PrivacyLink } from '../../privacy/PrivacyLink';
import { whatsappLink } from '../../quote/format';
import { Failed, Loading } from '../../ui/states';
import { needsYou } from './Home';
import { firstName } from './words';
import { Homes, HomePage } from './Homes';
import { Plan } from './Plan';
import { Home } from './Home';
import { Repair, Repairs, REPAIRS_PATH, HOME_PATH } from './Repairs';
import { Visits } from './Visits';
import './mine.css';

const TABS = [
  {
    href: HOME_PATH,
    label: 'Home',
    icon: <path d="M4 11l8-7 8 7M6 10v10h12V10M10 20v-5h4v5" />,
  },
  {
    href: REPAIRS_PATH,
    label: 'Repairs',
    icon: <path d="M14.7 6.3a4 4 0 0 0-5 5L4 17l3 3 5.7-5.7a4 4 0 0 0 5-5l-2.4 2.4-2.3-.7-.7-2.3z" />,
  },
  {
    href: `${HOME_PATH}/homes`,
    label: 'Homes',
    icon: <path d="M3 21h18M5 21V7l7-4 7 4v14M9 11h2M13 11h2M9 15h2M13 15h2" />,
  },
  {
    href: `${HOME_PATH}/plan`,
    label: 'Plan',
    icon: <path d="M3 6h18v12H3zM3 10h18M7 15h4" />,
  },
] as const;

const REPAIR_ADDRESS = /^\/my-homes\/repairs\/([0-9a-f-]{36})$/;
const HOME_ADDRESS = /^\/my-homes\/homes\/([0-9a-f-]{36})$/;

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]!.toUpperCase())
    .join('');

function AccountMenu({
  name,
  homes,
  whatsapp,
  onSignOut,
  onClose,
}: {
  name: string;
  homes: number;
  whatsapp: string | null;
  onSignOut: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <>
      <div className="hs-mine-scrim" onClick={onClose} aria-hidden="true" />
      <div className="hs-mine-menu" role="dialog" aria-label="Your account">
        <p className="hs-mine-menu-who">
          <b>{name}</b>
          <span className="hs-mine-sub">
            {homes} {homes === 1 ? 'home' : 'homes'}
          </span>
        </p>
        {whatsapp && (
          <a
            className="hs-mine-menu-row"
            href={whatsappLink(whatsapp, 'Hello Handy: ')}
            target="_blank"
            rel="noreferrer"
          >
            Ask Handy on WhatsApp
          </a>
        )}
        <PrivacyLink />
        <button type="button" className="hs-mine-menu-row" onClick={onSignOut}>
          Sign out
        </button>
      </div>
    </>
  );
}

export function MyHomesApp({ onSignOut }: { onSignOut: () => void }) {
  const [location] = useLocation();
  const read = useRoute('myLandlord', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set());
  const [menu, setMenu] = useState(false);
  const jobId = REPAIR_ADDRESS.exec(location)?.[1];
  const homeId = HOME_ADDRESS.exec(location)?.[1];
  // A repair belongs to Repairs; a home's page and the old Visits address belong to Homes.
  const tab = jobId
    ? REPAIRS_PATH
    : homeId || location === `${HOME_PATH}/visits`
      ? `${HOME_PATH}/homes`
      : (TABS.find((each) => each.href === location)?.href ?? HOME_PATH);
  const view = read.data;
  const homes = view?.homes.length ?? 0;

  // What waits for the landlord: on Home, every yes and every visit without a day; on Repairs, the yeses.
  const todo = view ? needsYou(view) : null;
  const counts: Record<string, number> = {
    [HOME_PATH]: todo ? todo.repairs.length + todo.visits.length : 0,
    [REPAIRS_PATH]: todo?.repairs.length ?? 0,
  };

  const tabLabel = TABS.find((each) => each.href === tab)!.label;
  const title = homeId
    ? null
    : jobId
      ? null
      : tab === HOME_PATH && view
        ? `Hello ${firstName(view.name)}`
        : tabLabel;
  let page: ReactNode;
  if (read.isPending) page = <Loading label="Opening your homes" />;
  else if (!view) page = <Failed what="your homes" onRetry={() => void read.refetch()} />;
  else if (jobId) page = <Repair jobId={jobId} />;
  else if (homeId) page = <HomePage view={view} propertyId={homeId} />;
  else if (location === `${HOME_PATH}/visits`) page = <Visits view={view} />;
  else if (tab === `${HOME_PATH}/homes`)
    page = <Homes view={view} added={added} onAdded={(id) => setAdded((held) => new Set(held).add(id))} />;
  else if (tab === `${HOME_PATH}/plan`)
    page = (
      <div className="hs-mine-cols">
        <Plan />
      </div>
    );
  else if (tab === REPAIRS_PATH) page = <Repairs view={view} />;
  else page = <Home view={view} />;

  return (
    <div className="hs hs-cust hs-mine hs-mine-app">
      <div className="hs-mine-side">
        <header className="hs-mine-top">
          {jobId || homeId ? (
            <Link className="hs-mine-backlink" href={jobId ? REPAIRS_PATH : `${HOME_PATH}/homes`}>
              <OutlineIcon>
                <path d="M15 5l-7 7 7 7" />
              </OutlineIcon>
              {jobId ? 'Repairs' : 'Homes'}
            </Link>
          ) : (
            <Wordmark />
          )}
          <button
            type="button"
            className="hs-mine-account"
            aria-haspopup="dialog"
            aria-expanded={menu}
            onClick={() => setMenu((open) => !open)}
          >
            <span className="hs-mine-avatar" aria-hidden="true">
              {view ? initials(view.name) : ''}
            </span>
            <span className="hs-mine-who">
              {view ? (
                <>
                  <b>{view.name}</b>
                  <small>
                    {homes} {homes === 1 ? 'home' : 'homes'}
                  </small>
                </>
              ) : (
                'Your account'
              )}
            </span>
          </button>
        </header>
        <nav aria-label="Your homes" className="hs-mine-tabs">
          {TABS.map((each) => {
            const count = counts[each.href] ?? 0;
            return (
              <Link
                key={each.href}
                href={each.href}
                className="hs-mine-tab"
                aria-current={tab === each.href ? 'page' : undefined}
              >
                <OutlineIcon>{each.icon}</OutlineIcon>
                <span>{each.label}</span>
                {count > 0 && (
                  <span className="hs-mine-count">
                    {count}
                    <span className="hs-sr"> need you</span>
                  </span>
                )}
              </Link>
            );
          })}
        </nav>
        {menu && (
          <AccountMenu
            name={view?.name ?? ''}
            homes={homes}
            whatsapp={view?.whatsapp ?? null}
            onSignOut={onSignOut}
            onClose={() => setMenu(false)}
          />
        )}
      </div>
      <main className="hs-mine-main">
        {title && <h1 className="hs-mine-title">{title}</h1>}
        <div className="hs-body hs-landlord">{page}</div>
      </main>
    </div>
  );
}
