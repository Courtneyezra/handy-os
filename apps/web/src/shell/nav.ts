import { routeOpenTo, type ApiRouteKey, type Capability } from '@handy-os/contracts';

export interface NavItem {
  href: string;
  label: string;
  /** The route the screen reads. Whoever may ask that route sees the item; nobody else does. */
  route: ApiRouteKey;
}

/** Every screen that can be navigated to, in the order they are offered. The first one a person may open is their home. */
export const NAV: readonly NavItem[] = [
  { href: '/founder', label: 'The week', route: 'founderView' },
  { href: '/work', label: 'Work', route: 'handymanWork' },
  { href: '/day', label: 'Today', route: 'handymanDay' },
  { href: '/messages', label: 'Messages', route: 'handymanInbox' },
  { href: '/statements', label: 'Statements', route: 'handymanStatements' },
  { href: '/desk', label: 'Needs you', route: 'deskExceptions' },
  { href: '/desk/payouts', label: 'Owed money', route: 'deskPayouts' },
  { href: '/desk/erasure', label: 'Erasure', route: 'deskErasurePerson' },
  { href: '/desk/jobs', label: 'All jobs', route: 'deskJobs' },
  { href: '/founder/settings', label: 'Settings', route: 'founderSettings' },
  { href: '/founder/scoreboard', label: 'Scoreboard', route: 'founderEvals' },
];

/** The wall screen: the street with `?tv=1`. Nobody is at it, so nothing on it waits for a person. */
export const isTvView = (location: string, search: string): boolean =>
  location === '/desk/town' && new URLSearchParams(search).get('tv') === '1';

/**
 * The navigation for someone with these capabilities. It follows what they may do, as the API said
 * it (`MeView.capabilities`), through the contract's own table of who may ask which route: nothing
 * here knows a role's name.
 */
export const navFor = (capabilities: readonly Capability[]): NavItem[] =>
  NAV.filter((item) => routeOpenTo(item.route, capabilities));
