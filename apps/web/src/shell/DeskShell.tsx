/**
 * The frame of the desk's one screen (rulings 288 and 290): its own colours, dark unless he asks for
 * light, and one top bar holding its four views, last week's vitals, Settings and New quote.
 */
import { routeOpenTo, type MeView } from '@handy-os/contracts';
import { Body, OutlineIcon, Screen } from '@handy-os/ui';
import { type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import handyMark from '../assets/handy-mark.png';
import { deskPlace } from '../lib/deskPlace';
import { NEW_QUOTE_PATH } from '../lib/deskQuote';
import { pileAndNotes } from '../screens/deskStacks';
import { DeskThemeContext, useDeskThemeState } from './deskTheme';
import { DeskVitals } from './DeskVitals';
import { ServicesChip } from './ServicesChip';
import '../screens/desk-today.css';
import '../screens/desk-hub.css';

const VIEWS = [
  { view: 'cards', href: '/desk', label: 'Cards', route: 'deskHome' },
  { view: 'pipeline', href: '/desk/pipeline', label: 'Pipeline', route: 'deskHome' },
  { view: 'team', href: '/desk/team', label: 'Team', route: 'deskHome' },
  { view: 'landlords', href: '/desk/landlords', label: 'Landlords', route: 'deskLandlords' },
] as const;

function DeskViews({ me }: { me: MeView }) {
  const [location] = useLocation();
  const here = deskPlace(location)?.view;
  const queue = useRoute('deskExceptions', undefined, { refetchInterval: LIVE_REFRESH_MS });
  // While he is on another view, the Cards tab says how many customers wait on him.
  const waiting = here !== 'cards' && queue.data ? pileAndNotes(queue.data.items).cards.length : 0;
  return (
    <nav aria-label="Desk views" className="hb-tabs">
      {VIEWS.filter((view) => routeOpenTo(view.route, me.capabilities)).map((view) => (
        <Link key={view.href} href={view.href} aria-current={here === view.view ? 'page' : undefined}>
          {view.label}
          {view.view === 'cards' && waiting > 0 && ' '}
          {view.view === 'cards' && waiting > 0 && (
            <span className="hb-tab-count">
              {waiting} <span className="hs-sr">waiting on you</span>
            </span>
          )}
        </Link>
      ))}
    </nav>
  );
}

export function DeskShell({
  me,
  onSignOut,
  children,
}: {
  me: MeView;
  onSignOut: () => void;
  children: ReactNode;
}) {
  const [theme, swap] = useDeskThemeState();
  const [location] = useLocation();
  const place = deskPlace(location);
  const inSettings = place?.view === 'cards' && place.sheet?.kind === 'settings';
  return (
    <DeskThemeContext.Provider value={{ theme, swap }}>
      <div className="hs-bens-desk" data-theme={theme}>
        <Screen surface="internal" layout="wide" className="hb-screen">
          <header className="hb-top">
            <span className="hb-brand">
              <img src={handyMark} alt="" />
              <b>Handy</b>
            </span>
            <DeskViews me={me} />
            <DeskVitals me={me} />
            <ServicesChip me={me} />
            <Link
              className="hb-gear"
              href="/desk/settings"
              aria-label="Settings"
              title="Settings"
              aria-current={inSettings ? 'page' : undefined}
            >
              <OutlineIcon>
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.9 2.9l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.9-2.9l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.9-2.9l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.9 2.9l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
              </OutlineIcon>
            </Link>
            {routeOpenTo('deskManualQuote', me.capabilities) && (
              <Link className="hb-new-quote" href={NEW_QUOTE_PATH}>
                New quote
              </Link>
            )}
            <span className="hb-who">{me.displayName}</span>
            <button type="button" className="hb-out" onClick={onSignOut}>
              Sign out
            </button>
          </header>
          <Body>{children}</Body>
        </Screen>
      </div>
    </DeskThemeContext.Provider>
  );
}
