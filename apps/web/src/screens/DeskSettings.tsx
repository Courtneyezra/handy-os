/**
 * Settings, opened from the gear in the desk's top bar onto the stage (ruling 290): the calendar
 * with each offer on its dates, the knowledge base, erasing a person, the desk's colours, and under
 * The business the pages outside the desk this person may open. Each page is offered only to whoever
 * may ask the route it reads.
 */
import { routeOpenTo, type ApiRouteKey, type Capability } from '@handy-os/contracts';
import type { ReactElement } from 'react';
import { Link } from 'wouter';
import type { DeskSettingsPage } from '../lib/deskPlace';
import { useDeskTheme } from '../shell/deskTheme';
import { businessPagesFor } from '../shell/nav';
import { Empty } from '../ui/states';
import { DeskErasure } from './DeskErasure';
import { DeskKnowledge } from './DeskKnowledge';
import { DeskOffers } from './DeskOffers';
import { DeskSheet } from './DeskSheet';

const PAGES: readonly {
  page: DeskSettingsPage;
  href: string;
  label: string;
  route: ApiRouteKey;
  render: () => ReactElement;
}[] = [
  {
    page: 'offers',
    href: '/desk/offers',
    label: 'Calendar and offers',
    route: 'deskOffers',
    render: () => <DeskOffers />,
  },
  {
    page: 'knowledge',
    href: '/desk/knowledge',
    label: 'Knowledge base',
    route: 'deskKnowledge',
    render: () => <DeskKnowledge />,
  },
  {
    page: 'erasure',
    href: '/desk/erasure',
    label: 'Erase a person',
    route: 'deskErasurePerson',
    render: () => <DeskErasure />,
  },
];

export function DeskSettings({
  page,
  capabilities,
  narrow,
  onClose,
}: {
  /** The page the address names; null on Settings' own address. */
  page: DeskSettingsPage | null;
  capabilities: readonly Capability[];
  narrow: boolean;
  onClose: () => void;
}) {
  const { theme, swap } = useDeskTheme();
  const pages = PAGES.filter((one) => routeOpenTo(one.route, capabilities));
  const business = businessPagesFor(capabilities);
  // A computer shows the list and a page side by side, so Settings opens at its first page; a phone
  // shows the list, then the page he picks.
  const shown = page ? pages.find((one) => one.page === page) : narrow ? undefined : pages[0];
  return (
    <DeskSheet label="Settings" onClose={onClose} className="hb-sheet-wide">
      <div className="ds">
        {(!narrow || (!shown && !page)) && (
          <nav aria-label="Settings" className="ds-menu">
            {pages.map((one) => (
              <Link key={one.page} href={one.href} aria-current={shown === one ? 'page' : undefined}>
                {one.label}
              </Link>
            ))}
            <button type="button" onClick={swap}>
              {theme === 'dark' ? 'Light colours' : 'Dark colours'}
            </button>
            {business.length > 0 && (
              <div role="group" aria-label="The business">
                <span className="hb-label">The business</span>
                {business.map((item) => (
                  <Link key={item.href} href={item.href}>
                    {item.label}
                  </Link>
                ))}
              </div>
            )}
          </nav>
        )}
        {(shown || page) && (
          <div className="ds-page">
            {narrow && (
              <Link href="/desk/settings" className="hb-btn">
                All settings
              </Link>
            )}
            {shown ? shown.render() : <Empty title="There is nothing at this address" />}
          </div>
        )}
      </div>
    </DeskSheet>
  );
}
