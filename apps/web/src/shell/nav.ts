import { routeOpenTo, type ApiRouteKey, type Capability } from '@handy-os/contracts';
import { Hammer, Inbox, ListChecks, Route, type LucideIcon } from 'lucide-react';

export interface NavItem {
  href: string;
  label: string;
  /** The route the screen reads. Whoever may ask that route sees the item; nobody else does. */
  route: ApiRouteKey;
  icon: LucideIcon;
}

/** Every screen that can be navigated to, in the order they are offered. The first one a person may open is their home. */
export const NAV: readonly NavItem[] = [
  { href: '/work', label: 'My work', route: 'handymanWork', icon: Hammer },
  { href: '/day', label: 'Suggested day', route: 'handymanDay', icon: Route },
  { href: '/desk', label: 'Needs you', route: 'deskExceptions', icon: Inbox },
  { href: '/desk/jobs', label: 'All jobs', route: 'deskJobs', icon: ListChecks },
];

/**
 * The navigation for someone with these capabilities. It follows what they may do, as the API said
 * it (`MeView.capabilities`), through the contract's own table of who may ask which route: nothing
 * here knows a role's name.
 */
export const navFor = (capabilities: readonly Capability[]): NavItem[] =>
  NAV.filter((item) => routeOpenTo(item.route, capabilities));
