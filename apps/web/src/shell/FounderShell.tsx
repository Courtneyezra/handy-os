/**
 * The frame of the founder's pages, in the staff look (`PRODUCT.md`, who sees what): the desk's
 * colours, dark or light as chosen in the desk's Settings, and one top bar holding the founder's own
 * pages, the way to the desk and every other page this person may open.
 */
import { routeOpenTo, type MeView } from '@handy-os/contracts';
import { Body, Screen } from '@handy-os/ui';
import { useEffect, useRef, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import handyMark from '../assets/handy-mark.png';
import { useDeskThemeState } from './deskTheme';
import { builderToolsFor, navFor, type NavItem } from './nav';
import { ServicesChip } from './ServicesChip';
import '../screens/desk-today.css';
import '../screens/founder.css';

/** Whether an address is one of the founder's four own pages, the bar's tabs. */
const ownPage = (location: string): boolean => location === '/founder' || location.startsWith('/founder/');

/** The pages that left the desk (ruling 290): the founder's, reached from More, under the same bar. */
const OUTSIDE_THE_DESK: readonly string[] = [
  '/desk/cis-return',
  '/desk/quote-page',
  '/desk/feed',
  '/desk/config',
  '/desk/evals',
  '/desk/ladder',
  '/desk/review',
  '/desk/metrics',
  '/desk/queue',
  '/desk/operate',
  '/desk/oversee',
];

/** Whether an address wears the founder's frame: the four pages and the ones that left the desk. */
export const founderPlace = (location: string): boolean =>
  ownPage(location) || OUTSIDE_THE_DESK.includes(location);

function OtherPages({ pages, tools }: { pages: NavItem[]; tools: NavItem[] }) {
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
  if (pages.length + tools.length === 0) return null;
  const link = (item: NavItem) => (
    <Link key={item.href} href={item.href} aria-current={location === item.href ? 'page' : undefined}>
      {item.label}
    </Link>
  );
  return (
    <nav aria-label="Other pages">
      <details
        ref={menu}
        className="fp-more"
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !menu.current?.open) return;
          shut();
          menu.current.querySelector('summary')?.focus();
        }}
      >
        <summary>More</summary>
        <div className="hb-menu">
          {pages.map(link)}
          {tools.length > 0 && (
            <div role="group" aria-label="Builder tools">
              <span className="hb-label">Builder tools</span>
              {tools.map(link)}
            </div>
          )}
        </div>
      </details>
    </nav>
  );
}

export function FounderShell({
  me,
  onSignOut,
  children,
}: {
  me: MeView;
  onSignOut: () => void;
  children: ReactNode;
}) {
  const [theme] = useDeskThemeState();
  const [location] = useLocation();
  const mine = navFor(me.capabilities);
  const own = mine.filter((item) => ownPage(item.href));
  const others = mine.filter((item) => !ownPage(item.href) && item.href !== '/desk');
  return (
    <div className="hs-bens-desk fp-frame" data-theme={theme}>
      <Screen surface="internal" layout="wide" className="hb-screen">
        <header className="hb-top fp-top">
          <span className="hb-brand">
            <img src={handyMark} alt="" />
            <b>Handy</b>
          </span>
          <nav aria-label="Main" className="hb-tabs">
            {own.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                aria-current={location === item.href ? 'page' : undefined}
              >
                {item.label}
              </Link>
            ))}
          </nav>
          {routeOpenTo('deskHome', me.capabilities) && (
            <Link className="fp-desk" href="/desk">
              Desk
            </Link>
          )}
          <OtherPages pages={others} tools={builderToolsFor(me.capabilities)} />
          <ServicesChip me={me} />
          <span className="hb-who">{me.displayName}</span>
          <button type="button" className="hb-out" onClick={onSignOut}>
            Sign out
          </button>
        </header>
        <Body>
          <main className={ownPage(location) ? 'fp' : 'fp fp-tool'}>{children}</main>
        </Body>
      </Screen>
    </div>
  );
}
