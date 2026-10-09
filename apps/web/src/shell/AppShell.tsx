/**
 * The app's frame, from the design system: a top bar, the navigation a person's capabilities give
 * them, and the screen. On a narrow frame the navigation sits at the bottom; from 600px it sits
 * under the top bar. Ben's desk uses the wide layout.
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
import { navFor, type NavItem } from './nav';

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
  const hasBar = items.length > 1;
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
        </header>
        <Body>{children}</Body>
        <HandymanTabs>
          {items.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="hs-handyman-tab"
              aria-current={
                location === item.href || (item.href === '/work' && location.startsWith('/jobs'))
                  ? 'page'
                  : undefined
              }
            >
              <OutlineIcon>
                {item.href === '/day' ? (
                  <>
                    <circle cx="12" cy="12" r="4" />
                    <path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5" />
                  </>
                ) : (
                  <>
                    <rect x="3" y="7" width="18" height="13" rx="2" />
                    <path d="M9 7V4h6v3M3 12h18" />
                  </>
                )}
              </OutlineIcon>
              {item.href === '/work' ? 'Work' : item.href === '/day' ? 'Today' : item.label}
            </Link>
          ))}
        </HandymanTabs>
        {account && (
          <Sheet title={me.displayName} onClose={() => setAccount(false)}>
            <Link href="/work" className="hs-btn hs-btn-ghost" onClick={() => setAccount(false)}>
              My work
            </Link>
            <Button variant="amber" onClick={onSignOut}>
              Sign out
            </Button>
          </Sheet>
        )}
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
      <nav aria-label="Main" className="hs-tabbar hs-nav-wide">
        <NavLinks items={items} location={location} />
      </nav>
      <Body>{children}</Body>
      {hasBar && (
        <nav aria-label="Main, on a phone" className="hs-tabbar hs-nav-phone">
          <NavLinks items={items} location={location} />
        </nav>
      )}
    </Screen>
  );
}
