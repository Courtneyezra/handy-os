/**
 * Navigation follows capabilities. The handyman uses the approved dark shell, the desk's one screen
 * its own (`DeskShell`) and the founder's pages, with the ones that left the desk, theirs (`FounderShell`),
 * both in the staff look; a job's own page keeps the reference shell.
 */
import { routeOpenTo, type MeView } from '@handy-os/contracts';
import { Body, Button, HandymanTabs, OutlineIcon, Screen, TopBar } from '@handy-os/ui';
import type { HandycamJob } from '@handy-os/contracts';
import { Fragment, useEffect, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import handyMark from '../assets/handy-mark.png';
import { useNow } from '../lib/clock';
import { builderToolsFor, FEED_AGAIN, navFor, type NavItem } from './nav';
import { DeskShell } from './DeskShell';
import { FounderShell, founderPlace } from './FounderShell';
import { HandycamCentre, useHandycam } from './Handycam';
import { ServicesChip } from './ServicesChip';
import { deskPlace } from '../lib/deskPlace';

function NavLinks({ items, location }: { items: NavItem[]; location: string }) {
  return (
    <div className="hs-in">
      {items.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          className="hs-tab"
          aria-current={location === item.href ? 'page' : undefined}
        >
          {item.label}
        </Link>
      ))}
    </div>
  );
}

/** Where HandyCam's button sits: after the first two tabs, the bar's middle of five. */
const CENTRE_AFTER = 2;

function HandymanNavigation({
  items,
  location,
  handycam,
  partyId,
}: {
  items: NavItem[];
  location: string;
  handycam: readonly HandycamJob[] | null;
  partyId: string;
}) {
  const enabled =
    location === '/' ||
    items.some((item) => item.href === location) ||
    /^\/jobs\/[^/]+(?:\/messages)?$/.test(location);
  const work = useRoute('handymanWork', undefined, {
    enabled: enabled && items.some((item) => item.route === 'handymanWork'),
    refetchInterval: LIVE_REFRESH_MS,
  });
  const inbox = useRoute('handymanInbox', undefined, {
    enabled: enabled && items.some((item) => item.route === 'handymanInbox'),
    refetchInterval: LIVE_REFRESH_MS,
  });
  const now = useNow(1_000);
  const workCount =
    work.data && !work.isError
      ? work.data.offers.filter((offer) => Date.parse(offer.expiresAt) > now.getTime()).length
      : undefined;
  const replyCount =
    inbox.data && !inbox.isError
      ? inbox.data.conversations.filter((row) => row.needsReply).length
      : undefined;
  const inThread = /^\/jobs\/[^/]+\/messages$/.test(location);
  return (
    <HandymanTabs>
      {items.map((item, index) => {
        const count = item.href === '/work' ? workCount : item.href === '/messages' ? replyCount : undefined;
        const current =
          location === item.href ||
          (item.href === '/work' && location.startsWith('/jobs') && !inThread) ||
          (item.href === '/messages' && inThread) ||
          (item.href === '/me' &&
            (location === '/days' || location === '/statements' || location === '/what-i-can-do'));
        return (
          <Fragment key={item.href}>
            {handycam && index === CENTRE_AFTER && <HandycamCentre jobs={handycam} partyId={partyId} />}
            <Link
              href={item.href}
              className="hs-handyman-tab"
              aria-current={current ? 'page' : undefined}
              // A tap on the Feed tab while he is on the Feed takes him to the top and reads it again.
              onClick={
                item.href === '/feed' && location === '/feed'
                  ? () => window.dispatchEvent(new Event(FEED_AGAIN))
                  : undefined
              }
            >
              <span className="hs-handyman-tab-icon">
                <OutlineIcon>
                  {item.href === '/day' ? (
                    <>
                      <circle cx="12" cy="12" r="4" />
                      <path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5" />
                    </>
                  ) : item.href === '/feed' ? (
                    <>
                      <rect x="5" y="3" width="14" height="18" rx="2.5" />
                      <path d="M10.5 9.5v5l4-2.5z" />
                    </>
                  ) : item.href === '/messages' ? (
                    <path d="M4 5h16v11H9l-5 4z" />
                  ) : item.href === '/me' ? (
                    <>
                      <circle cx="12" cy="8" r="4" />
                      <path d="M4 21a8 8 0 0 1 16 0" />
                    </>
                  ) : (
                    <>
                      <rect x="3" y="7" width="18" height="13" rx="2" />
                      <path d="M9 7V4h6v3M3 12h18" />
                    </>
                  )}
                </OutlineIcon>
                {!!count && (
                  <span
                    className="hs-handyman-tab-badge"
                    aria-label={`${count} ${item.href === '/work' ? 'need you' : 'need a reply'}`}
                  >
                    {count}
                  </span>
                )}
              </span>
              {item.label}
            </Link>
          </Fragment>
        );
      })}
    </HandymanTabs>
  );
}

export function AppShell({
  me,
  onSignOut,
  children,
}: {
  me: MeView;
  onSignOut: () => void;
  children: ReactNode;
}) {
  const [location] = useLocation();
  const items = navFor(me.capabilities);
  // The desk's own top bar is Ben's only navigation; the founder's pages have a frame of their own.
  const deskOnly = routeOpenTo('deskHome', me.capabilities) && !routeOpenTo('founderView', me.capabilities);
  const mainBar = !deskOnly;
  const hasBar = mainBar && items.length > 1;
  const tools = builderToolsFor(me.capabilities);
  const onTool = tools.some((item) => item.href === location);
  const wide =
    location.startsWith('/desk') || location.startsWith('/gallery') || location.startsWith('/founder');

  const homes = location.startsWith('/my-homes') && routeOpenTo('myLandlord', me.capabilities);
  const handyman = routeOpenTo('handymanWork', me.capabilities) && !wide && !homes;
  const his = routeOpenTo('handymanWork', me.capabilities);
  // index.html reads this on the next cold start at the home address: his app opens on its splash.
  useEffect(() => {
    try {
      if (his) localStorage.setItem('hs-shell', 'handyman');
      else localStorage.removeItem('hs-shell');
    } catch {
      // Storage is refused in some private modes: the splash is then only on his own addresses.
    }
  }, [his]);
  const handycam = useHandycam(handyman && routeOpenTo('handymanHandycam', me.capabilities));
  if (homes) return <>{children}</>;
  if (handyman) {
    const meTab = handycam ? items.find((item) => item.href === '/me') : undefined;
    const bar = handycam ? items.filter((item) => item !== meTab) : items;
    // The brand, and nothing else: his diary, his working days and Sign out are on Me. With HandyCam
    // on, Me is the round button at the top right and HandyCam has the bar's middle.
    return (
      <Screen surface="dark" className="hs-handyman" style={{ minHeight: '100dvh' }}>
        <header className="hs-handyman-top">
          <img className="hs-handyman-brand" src={handyMark} alt="" />
          <b>Handy</b>
          {meTab && (
            <Link
              href={meTab.href}
              className="hs-round hs-handyman-me"
              aria-label={meTab.label}
              aria-current={
                ['/me', '/days', '/statements', '/what-i-can-do'].includes(location) ? 'page' : undefined
              }
            >
              <OutlineIcon>
                <circle cx="12" cy="8" r="4" />
                <path d="M4 21a8 8 0 0 1 16 0" />
              </OutlineIcon>
            </Link>
          )}
        </header>
        <Body>{children}</Body>
        <HandymanNavigation
          items={bar}
          location={location}
          handycam={handycam?.jobs ?? null}
          partyId={me.partyId}
        />
      </Screen>
    );
  }

  if (routeOpenTo('deskHome', me.capabilities) && deskPlace(location))
    return (
      <DeskShell me={me} onSignOut={onSignOut}>
        {children}
      </DeskShell>
    );

  if (founderPlace(location))
    return (
      <FounderShell me={me} onSignOut={onSignOut}>
        {children}
      </FounderShell>
    );

  return (
    <Screen surface="internal" layout={wide ? 'wide' : 'column'} style={{ minHeight: '100dvh' }}>
      <TopBar
        eyebrow={me.businessName}
        title={me.displayName}
        logo
        right={
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <ServicesChip me={me} />
            <Button variant="ghost" block={false} onClick={onSignOut}>
              Sign out
            </Button>
          </span>
        }
      />
      {mainBar && (
        <nav aria-label="Main" className="hs-tabbar hs-nav-wide">
          <NavLinks items={items} location={location} />
        </nav>
      )}
      {onTool && (
        <nav aria-label="Builder tools" className="hs-tabbar hs-nav-wide">
          <NavLinks items={tools} location={location} />
        </nav>
      )}
      <Body>{children}</Body>
      {hasBar && (
        <nav aria-label="Main, on a phone" className="hs-tabbar hs-nav-phone">
          <NavLinks items={items} location={location} />
        </nav>
      )}
    </Screen>
  );
}
