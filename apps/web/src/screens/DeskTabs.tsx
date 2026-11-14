/** The desk's own sections. They are routes, so they are links, and they are not the app's main navigation. */
import { Link, useLocation } from 'wouter';

const TABS = [
  { href: '/desk', label: 'Home' },
  { href: '/desk/needs', label: 'Needs me' },
  { href: '/desk/team', label: 'Team' },
  { href: '/desk/quality', label: 'Quality' },
  { href: '/desk/handymen', label: 'Handymen' },
  { href: '/desk/knowledge', label: 'Knowledge base' },
  { href: '/desk/payouts', label: 'Owed money' },
  { href: '/desk/queue', label: 'Stuck work' },
  { href: '/desk/jobs', label: 'All jobs' },
  { href: '/desk/review', label: 'Review' },
  { href: '/desk/ladder', label: 'Autonomy' },
  { href: '/desk/metrics', label: 'Metrics' },
  { href: '/desk/evals', label: 'Evals' },
  { href: '/desk/config', label: 'Config' },
] as const;

export function DeskTabs() {
  const [location] = useLocation();
  return (
    <nav aria-label="Desk" className="hs-tabbar hs-desk-tabs">
      <div className="hs-in">
        {TABS.map((tab) => (
          <Link
            key={tab.href}
            href={tab.href}
            className="hs-tab"
            aria-current={location === tab.href ? 'page' : undefined}
          >
            {tab.label}
          </Link>
        ))}
      </div>
    </nav>
  );
}
