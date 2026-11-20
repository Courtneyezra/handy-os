/**
 * Navigation follows capabilities. The handyman uses the approved dark shell; desk and founder
 * retain the reference shell and wide layout.
 */
import { routeOpenTo, type MeView } from '@handy-os/contracts';
import {
  Avatar,
  Body,
  Button,
  HandymanTabs,
  OutlineIcon,
  RoundButton,
  Screen,
  Sheet,
  TopBar,
} from '@handy-os/ui';
import { useState, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { navFor, type NavItem } from './nav';
import handyMark from '../assets/handy-mark.png';
import './desk-dark.css';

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

function HandymanNavigation({ items, location }: { items: NavItem[]; location: string }) {
  const enabled =
    location === '/' ||
    items.some((item) => item.href === location) ||
    /^\/jobs\/[^/]+(?:\/(?:quote|messages))?$/.test(location);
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
      ? work.data.offers.filter((offer) => Date.parse(offer.expiresAt) > now.getTime()).length +
        work.data.toApprove.length
      : undefined;
  const replyCount =
    inbox.data && !inbox.isError
      ? inbox.data.conversations.filter((row) => row.needsReply).length
      : undefined;
  const inThread = /^\/jobs\/[^/]+\/messages$/.test(location);
  return (
    <HandymanTabs>
      {items.map((item) => {
        const count = item.href === '/work' ? workCount : item.href === '/messages' ? replyCount : undefined;
        const current =
          location === item.href ||
          (item.href === '/work' && location.startsWith('/jobs') && !inThread) ||
          (item.href === '/messages' && inThread) ||
          (item.href === '/me' && (location === '/days' || location === '/statements'));
        return (
          <Link
            key={item.href}
            href={item.href}
            className="hs-handyman-tab"
            aria-current={current ? 'page' : undefined}
          >
            <span className="hs-handyman-tab-icon">
              <OutlineIcon>
                {item.href === '/day' ? (
                  <>
                    <circle cx="12" cy="12" r="4" />
                    <path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5" />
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
  const [account, setAccount] = useState(false);
  const items = navFor(me.capabilities);
  // The desk's own navigation (DeskTabs) is Ben's only one. Founder screens are not the desk's, so
  // the main bar stays there for whoever has no other way back.
  const deskOnly = routeOpenTo('deskHome', me.capabilities) && !routeOpenTo('founderView', me.capabilities);
  const mainBar = !(deskOnly && !location.startsWith('/founder'));
  const hasBar = mainBar && items.length > 1;
  const wide =
    location.startsWith('/desk') || location.startsWith('/gallery') || location.startsWith('/founder');

  const handyman = routeOpenTo('handymanWork', me.capabilities) && !wide;
  if (handyman) {
    const initials = me.displayName
      .split(/\s+/)
      .map((part) => part[0])
      .join('')
      .slice(0, 2);
    return (
      <Screen surface="dark" className="hs-handyman" style={{ minHeight: '100dvh' }}>
        <header className="hs-handyman-top">
          <RoundButton aria-label="Your account: profile and sign out" onClick={() => setAccount(true)}>
            <Avatar initials={initials} size={32} />
          </RoundButton>
          <b>{me.displayName}</b>
          {me.capabilities.includes('diary.manage_own') && (
            <Link href="/days" className="hs-round hs-handyman-days" aria-label="My days">
              <OutlineIcon>
                <rect x="3" y="5" width="18" height="16" rx="2" />
                <path d="M3 10h18M8 3v4M16 3v4" />
              </OutlineIcon>
            </Link>
          )}
        </header>
        <Body>{children}</Body>
        <HandymanNavigation items={items} location={location} />
        {account && (
          <Sheet title={me.displayName} onClose={() => setAccount(false)}>
            <Link href="/work" className="hs-btn hs-btn-ghost" onClick={() => setAccount(false)}>
              My work
            </Link>
            {me.capabilities.includes('diary.manage_own') && (
              <Link href="/days" className="hs-btn hs-btn-ghost" onClick={() => setAccount(false)}>
                My working days
              </Link>
            )}
            <Button variant="amber" onClick={onSignOut}>
              Sign out
            </Button>
          </Sheet>
        )}
      </Screen>
    );
  }

  // Ben's one screen wears the handyman app's look: dark slate, amber, the Handy mark top left.
  if (location === '/desk') {
    return (
      <Screen surface="dark" layout="wide" className="hs-desk-dark" style={{ minHeight: '100dvh' }}>
        <header className="dk-top">
          <img src={handyMark} alt="" />
          <b>Handy</b>
          <span className="dk-who">{me.displayName}</span>
          <button type="button" className="dk-out" onClick={onSignOut}>
            Sign out
          </button>
        </header>
        <Body>{children}</Body>
      </Screen>
    );
  }

  return (
    <Screen surface="internal" layout={wide ? 'wide' : 'column'} style={{ minHeight: '100dvh' }}>
      <TopBar
        eyebrow={me.businessName}
        title={me.displayName}
        logo
        right={
          <Button variant="ghost" block={false} onClick={onSignOut}>
            Sign out
          </Button>
        }
      />
      {mainBar && (
        <nav aria-label="Main" className="hs-tabbar hs-nav-wide">
          <NavLinks items={items} location={location} />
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
