/**
 * The frame of Ben's Today screen (ruling 288): its own colours, dark unless he asks for light, and
 * one top bar holding its three views, Cards, Pipeline and Team, and every other desk page. The other
 * desk pages keep `DeskTabs`.
 */
import { routeOpenTo, type MeView } from '@handy-os/contracts';
import { Body, OutlineIcon, Screen } from '@handy-os/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import handyMark from '../assets/handy-mark.png';
import { NEW_QUOTE_PATH } from '../lib/deskQuote';
import { deskPages } from '../screens/DeskTabs';
import '../screens/desk-today.css';

type Theme = 'dark' | 'light';
const THEME_KEY = 'hs-desk-theme';

function useDeskTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });
  const swap = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // Storage is refused in some private modes: the choice then lasts for this visit.
    }
  };
  return [theme, swap];
}

function MorePages({ me, theme, onTheme }: { me: MeView; theme: Theme; onTheme: () => void }) {
  const [location] = useLocation();
  const menu = useRef<HTMLDetailsElement>(null);
  const shut = () => {
    if (menu.current) menu.current.open = false;
  };
  // A page opened from the menu closes it.
  useEffect(shut, [location]);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) shut();
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, []);
  const { more, builder } = deskPages(me.capabilities);
  const link = (item: { href: string; label: string }) => (
    <Link key={item.href} href={item.href} aria-current={location === item.href ? 'page' : undefined}>
      {item.label}
    </Link>
  );
  return (
    <nav aria-label="Desk">
      <details
        ref={menu}
        className="hb-more"
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !menu.current?.open) return;
          // The screen behind also listens for Escape: this one only shuts the menu.
          event.preventDefault();
          shut();
          menu.current.querySelector('summary')?.focus();
        }}
      >
        <summary aria-label="More pages" title="More pages">
          <OutlineIcon>
            <rect x="4" y="4" width="6" height="6" rx="1" />
            <rect x="14" y="4" width="6" height="6" rx="1" />
            <rect x="4" y="14" width="6" height="6" rx="1" />
            <rect x="14" y="14" width="6" height="6" rx="1" />
          </OutlineIcon>
        </summary>
        <div className="hb-menu" role="group" aria-label="More">
          {more.map(link)}
          {builder.length > 0 && (
            <div role="group" aria-label="Builder tools">
              <span className="hb-label">Builder tools</span>
              {builder.map(link)}
            </div>
          )}
          <button type="button" onClick={onTheme}>
            {theme === 'dark' ? 'Light colours' : 'Dark colours'}
          </button>
        </div>
      </details>
    </nav>
  );
}

const VIEWS = [
  { href: '/desk', label: 'Cards' },
  { href: '/desk/pipeline', label: 'Pipeline' },
  { href: '/desk/team', label: 'Team' },
];

function DeskViews() {
  const [location] = useLocation();
  return (
    <nav aria-label="Desk views" className="hb-tabs">
      {VIEWS.map((view) => {
        // A handyman's own address is part of the Team view.
        const here =
          location === view.href || (view.href !== '/desk' && location.startsWith(`${view.href}/`));
        return (
          <Link key={view.href} href={view.href} aria-current={here ? 'page' : undefined}>
            {view.label}
          </Link>
        );
      })}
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
  const [theme, swap] = useDeskTheme();
  return (
    <div className="hs-bens-desk" data-theme={theme}>
      <Screen surface="internal" layout="wide" className="hb-screen">
        <header className="hb-top">
          <span className="hb-brand">
            <img src={handyMark} alt="" />
            <b>Handy</b>
          </span>
          <DeskViews />
          {routeOpenTo('deskManualQuote', me.capabilities) && (
            <Link className="hb-new-quote" href={NEW_QUOTE_PATH} title="New quote">
              <OutlineIcon>
                <path d="M12 5v14M5 12h14" />
              </OutlineIcon>
              <span>New quote</span>
            </Link>
          )}
          <MorePages me={me} theme={theme} onTheme={swap} />
          <span className="hb-who">{me.displayName}</span>
          <button type="button" className="hb-out" onClick={onSignOut}>
            Sign out
          </button>
        </header>
        <Body>{children}</Body>
      </Screen>
    </div>
  );
}
