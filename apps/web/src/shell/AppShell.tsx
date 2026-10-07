/**
 * The app's frame, from the design system: a top bar, the navigation a person's capabilities give
 * them, and the screen. On a narrow frame the navigation sits at the bottom; from 600px it sits
 * under the top bar. Ben's desk uses the wide layout.
 */
import type { MeView } from '@handy-os/contracts';
import { Body, Button, Screen, TopBar } from '@handy-os/ui';
import type { ReactNode } from 'react';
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
  const items = navFor(me.capabilities);
  const hasBar = items.length > 1;
  const wide =
    location.startsWith('/desk') || location.startsWith('/gallery') || location.startsWith('/founder');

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
