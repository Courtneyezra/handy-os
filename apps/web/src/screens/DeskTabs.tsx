/**
 * The operator's one navigation: five sections, and under the current one its own few links.
 * Builder tools live behind Settings in a clearly separate Advanced group. Every item is gated by
 * the route it opens, so nobody is offered a screen they cannot ask for.
 */
import { routeOpenTo, type ApiRouteKey, type Capability } from '@handy-os/contracts';
import { Link, useLocation } from 'wouter';
import { useRoute } from '../api/hooks';

interface Item {
  href: string;
  label: string;
  /** The route the screen reads; whoever may not ask it is not offered the item. */
  route: ApiRouteKey;
}

interface Section extends Item {
  /** The addresses that belong to this section, so it stays marked while one is open. */
  within: readonly string[];
  /** Links shown under the section while it is current. */
  links: readonly Item[];
  /** Builder tools, shown apart under the links. */
  advanced?: readonly Item[];
}

/** The desk's own address matches only itself; every other prefix matches what is under it too. */
const startsWith = (location: string, prefix: string) =>
  location === prefix || (prefix !== '/desk' && location.startsWith(`${prefix}/`));

const SECTIONS: readonly Section[] = [
  {
    href: '/desk',
    label: 'Today',
    route: 'deskHome',
    within: ['/desk', '/desk/needs', '/desk/activity', '/desk/brief', '/desk/item', '/desk/calls'],
    links: [],
  },
  { href: '/desk/jobs', label: 'Jobs', route: 'deskJobs', within: ['/desk/jobs'], links: [] },
  {
    href: '/desk/team',
    label: 'Team',
    route: 'deskHome',
    within: ['/desk/team', '/desk/handymen', '/desk/quote-page'],
    links: [
      { href: '/desk/team', label: 'Board', route: 'deskHome' },
      { href: '/desk/handymen', label: 'Handymen, days and numbers', route: 'deskHandymen' },
      { href: '/desk/quote-page', label: 'Quote page', route: 'deskQuoteShowcase' },
    ],
  },
  {
    href: '/desk/payouts',
    label: 'Money',
    route: 'deskPayouts',
    within: ['/desk/payouts', '/desk/cis-return'],
    links: [
      { href: '/desk/payouts', label: 'Owed money', route: 'deskPayouts' },
      { href: '/desk/cis-return', label: 'CIS return', route: 'deskCisReturn' },
    ],
  },
  {
    href: '/desk/config',
    label: 'Settings',
    route: 'opsConfig',
    within: [
      '/desk/config',
      '/desk/knowledge',
      '/desk/evals',
      '/desk/ladder',
      '/desk/review',
      '/desk/metrics',
      '/desk/quality',
      '/desk/queue',
      '/desk/erasure',
    ],
    links: [
      { href: '/desk/config', label: 'Config', route: 'opsConfig' },
      { href: '/desk/knowledge', label: 'Knowledge base', route: 'deskKnowledge' },
      { href: '/founder/settings', label: 'Business settings', route: 'founderSettings' },
    ],
    advanced: [
      { href: '/desk/evals', label: 'Evals', route: 'opsEvals' },
      { href: '/desk/ladder', label: 'Autonomy', route: 'opsLadder' },
      { href: '/desk/review', label: 'Review', route: 'opsReview' },
      { href: '/desk/metrics', label: 'Metrics', route: 'opsMetrics' },
      { href: '/desk/quality', label: 'Quality', route: 'deskExceptions' },
      { href: '/desk/queue', label: 'Stuck work', route: 'deskDeadLetters' },
      { href: '/desk/erasure', label: 'Erasure', route: 'deskErasurePerson' },
      { href: '/founder/scoreboard', label: 'Scoreboard', route: 'founderEvals' },
    ],
  },
];

const open = (items: readonly Item[] | undefined, capabilities: readonly Capability[]) =>
  (items ?? []).filter((item) => routeOpenTo(item.route, capabilities));

function Links({ items, location, label }: { items: readonly Item[]; location: string; label: string }) {
  return (
    <div className="hs-in" role="group" aria-label={label}>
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

export function DeskTabs() {
  const [location] = useLocation();
  const me = useRoute('me');
  if (!me.data) return null;
  const { capabilities } = me.data;
  const sections = SECTIONS.filter((section) => routeOpenTo(section.route, capabilities));
  const current = sections.find((section) => section.within.some((at) => startsWith(location, at)));
  const links = open(current?.links, capabilities);
  const advanced = open(current?.advanced, capabilities);
  return (
    <nav aria-label="Desk" className="hs-tabbar hs-desk-tabs">
      <div className="hs-in">
        {sections.map((section) => (
          <Link
            key={section.href}
            href={section.href}
            className="hs-tab"
            aria-current={section === current ? 'page' : undefined}
          >
            {section.label}
          </Link>
        ))}
      </div>
      {links.length > 1 && (
        <Links items={links} location={location} label={`${current?.label ?? ''} links`} />
      )}
      {advanced.length > 0 && (
        <div className="hs-desk-advanced">
          <span className="hs-tiny hs-mut">Advanced</span>
          <Links items={advanced} location={location} label="Advanced" />
        </div>
      )}
    </nav>
  );
}
