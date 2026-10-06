/**
 * The app's frame: the slate header with the mark, the navigation a person's capabilities give
 * them, and who is signed in. On a phone the navigation is a bar under the thumb; from a tablet up
 * it sits in the header.
 */
import type { MeView } from '@handy-os/contracts';
import { LogOut } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { cn } from '../lib/cn';
import { Brand } from '../ui/brand';
import { navFor, type NavItem } from './nav';

function NavLink({ item, active, placed }: { item: NavItem; active: boolean; placed: 'header' | 'bar' }) {
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex items-center font-semibold transition-colors',
        placed === 'header'
          ? 'gap-2 rounded-full px-4 py-2 text-sm'
          : 'min-h-14 flex-1 flex-col justify-center gap-1 text-[11px]',
        placed === 'header' &&
          (active ? 'bg-amber-400 text-slate-900' : 'text-slate-300 hover:bg-slate-800 hover:text-white'),
        placed === 'bar' && (active ? 'text-amber-400' : 'text-slate-400'),
      )}
    >
      <Icon aria-hidden className={placed === 'header' ? 'h-4 w-4' : 'h-5 w-5'} />
      {item.label}
    </Link>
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
  // With one screen there is nowhere else to go, so there is no bar to show.
  const hasBar = items.length > 1;

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-20 border-b border-slate-800 bg-slate-900">
        <div className="mx-auto flex min-h-16 w-full max-w-5xl items-center gap-3 px-4 sm:px-6">
          <Link href="/" aria-label={`${me.businessName} home`}>
            <Brand />
          </Link>
          <nav aria-label="Main" className="ml-4 hidden items-center gap-1 md:flex">
            {items.map((item) => (
              <NavLink key={item.href} item={item} active={location === item.href} placed="header" />
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3">
            <div className="flex flex-col items-end leading-tight">
              <span className="text-sm font-semibold text-white">{me.displayName}</span>
              <span className="text-xs text-slate-400">{me.businessName}</span>
            </div>
            <button
              type="button"
              onClick={onSignOut}
              className="flex h-11 w-11 items-center justify-center rounded-full text-slate-300 transition-colors hover:bg-slate-800 hover:text-white"
            >
              <LogOut aria-hidden className="h-4 w-4" />
              <span className="sr-only">Sign out</span>
            </button>
          </div>
        </div>
      </header>

      <main className={cn('mx-auto w-full max-w-5xl flex-1 px-4 py-6 sm:px-6', hasBar && 'pb-24 md:pb-6')}>
        {children}
      </main>

      {hasBar && (
        <nav
          aria-label="Main, on a phone"
          className="pb-safe fixed inset-x-0 bottom-0 z-20 flex border-t border-slate-800 bg-slate-900 md:hidden"
        >
          {items.map((item) => (
            <NavLink key={item.href} item={item} active={location === item.href} placed="bar" />
          ))}
        </nav>
      )}
    </div>
  );
}
