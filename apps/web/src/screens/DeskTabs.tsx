/**
 * The desk's one navigation: Today, the one screen Ben works from, and a More menu holding every
 * other desk page once. Builder tools sit apart at the bottom of More. Every item is gated by the
 * route it opens, so nobody is offered a screen they cannot ask for. Today wears its own top bar
 * (`DeskShell`), which offers the same pages.
 */
import { routeOpenTo, type ApiRouteKey, type Capability } from '@handy-os/contracts';
import { useEffect, useRef } from 'react';
import { Link, useLocation } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';

interface Item {
  href: string;
  label: string;
  /** The route the screen reads; whoever may not ask it is not offered the item. */
  route: ApiRouteKey;
}

/** The weekly and occasional pages, in the order Ben reaches for them. */
const MORE: readonly Item[] = [
  { href: '/desk/activity', label: 'Live conversations', route: 'deskHome' },
  { href: '/desk/email', label: 'Email', route: 'deskEmail' },
  { href: '/desk/jobs', label: 'All jobs', route: 'deskJobs' },
  { href: '/desk/handymen', label: 'Handymen, details and numbers', route: 'deskHandymen' },
  { href: '/desk/landlords', label: 'Landlords', route: 'deskLandlords' },
  { href: '/desk/payouts', label: 'Owed money', route: 'deskPayouts' },
  { href: '/desk/cis-return', label: 'CIS return', route: 'deskCisReturn' },
  { href: '/desk/quote-page', label: 'Quote page', route: 'deskQuoteShowcase' },
  { href: '/desk/feed', label: 'Feed', route: 'deskFeedPost' },
  { href: '/desk/offers', label: 'Offers', route: 'deskOffers' },
  { href: '/desk/knowledge', label: 'Knowledge base', route: 'deskKnowledge' },
  { href: '/desk/brief', label: 'This morning’s brief', route: 'deskBrief' },
  { href: '/desk/erasure', label: 'Erase a person', route: 'deskErasurePerson' },
  { href: '/founder/settings', label: 'Business settings', route: 'founderSettings' },
];

/** The tools for building the desk, not for running the day. */
const BUILDER: readonly Item[] = [
  { href: '/desk/config', label: 'Config', route: 'opsConfig' },
  { href: '/desk/evals', label: 'Evals', route: 'opsEvals' },
  { href: '/desk/ladder', label: 'Autonomy', route: 'opsLadder' },
  { href: '/desk/review', label: 'Review', route: 'opsReview' },
  { href: '/desk/metrics', label: 'Metrics', route: 'opsMetrics' },
  { href: '/desk/quality', label: 'Receipts to check', route: 'deskExceptions' },
  { href: '/desk/queue', label: 'Stuck work', route: 'deskDeadLetters' },
  { href: '/founder/scoreboard', label: 'Scoreboard', route: 'founderEvals' },
];

/** The pages More offers this person, the builder's tools apart. */
export function deskPages(capabilities: readonly Capability[]) {
  const open = (item: Item) => routeOpenTo(item.route, capabilities);
  return { more: MORE.filter(open), builder: BUILDER.filter(open) };
}

export function DeskTabs() {
  const [location] = useLocation();
  const me = useRoute('me');
  const menu = useRef<HTMLDetailsElement>(null);
  // A page opened from the menu closes it.
  useEffect(() => {
    if (menu.current) menu.current.open = false;
  }, [location]);
  // The log's unread count rides on the menu, for whoever may read it.
  const email = useRoute('deskEmail', undefined, {
    enabled: !!me.data && routeOpenTo('deskEmail', me.data.capabilities),
    refetchInterval: LIVE_REFRESH_MS,
  });
  if (!me.data) return null;
  const { capabilities } = me.data;
  const unread = email.data?.unread ?? 0;
  const named = (item: Item) =>
    item.route === 'deskEmail' && unread > 0 ? `${item.label} (${unread} unread)` : item.label;
  const { more, builder } = deskPages(capabilities);
  const current = more.find((item) => location === item.href || location.startsWith(`${item.href}/`));
  return (
    <nav aria-label="Desk" className="hs-desk-nav">
      {routeOpenTo('deskHome', capabilities) && (
        <Link href="/desk" className="hs-desk-today" aria-current={location === '/desk' ? 'page' : undefined}>
          Today
        </Link>
      )}
      {current && <span className="hs-desk-here">{current.label}</span>}
      {unread > 0 && !current && (
        <Link href="/desk/email" className="hs-desk-here">
          Email ({unread} unread)
        </Link>
      )}
      {more.length + builder.length > 0 && (
        <details ref={menu} className="hs-desk-more">
          <summary>More</summary>
          <div className="hs-desk-menu" role="group" aria-label="More">
            {more.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                aria-current={location === item.href ? 'page' : undefined}
              >
                {named(item)}
              </Link>
            ))}
            {builder.length > 0 && (
              <div role="group" aria-label="Builder tools" className="hs-desk-builder">
                <span className="hs-tiny hs-mut">Builder tools</span>
                {builder.map((item) => (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={location === item.href ? 'page' : undefined}
                  >
                    {item.label}
                  </Link>
                ))}
              </div>
            )}
          </div>
        </details>
      )}
    </nav>
  );
}
