import { routeOpenTo, type ApiRouteKey, type Capability } from '@handy-os/contracts';

/** Sent on the window when he taps the Feed tab while already on the Feed. */
export const FEED_AGAIN = 'hs-feed-again';

export interface NavItem {
  href: string;
  label: string;
  /** The route the screen reads. Whoever may ask that route sees the item; nobody else does. */
  route: ApiRouteKey;
}

/** Every screen that can be navigated to, in the order they are offered. The first one a person may open is their home. */
export const NAV: readonly NavItem[] = [
  { href: '/founder', label: 'The week', route: 'founderView' },
  { href: '/founder/bookings', label: 'Who books', route: 'founderBookings' },
  // Open to whoever takes part in the Feed: the handymen. The desk has its own Feed page.
  { href: '/feed', label: 'Feed', route: 'feedClaim' },
  { href: '/work', label: 'Work', route: 'handymanWork' },
  { href: '/day', label: 'Today', route: 'handymanDay' },
  { href: '/messages', label: 'Messages', route: 'handymanInbox' },
  { href: '/me', label: 'Me', route: 'handymanStatements' },
  { href: '/desk', label: 'Desk', route: 'deskHome' },
  // A landlord's own page, with a header and tabs of its own.
  { href: '/my-homes', label: 'Your homes', route: 'myLandlord' },
  { href: '/desk/payouts', label: 'Owed money', route: 'deskPayouts' },
  { href: '/desk/erasure', label: 'Erasure', route: 'deskErasurePerson' },
  { href: '/desk/jobs', label: 'All jobs', route: 'deskJobs' },
  { href: '/founder/settings', label: 'Settings', route: 'founderSettings' },
  { href: '/founder/scoreboard', label: 'Scoreboard', route: 'founderEvals' },
];

/**
 * The navigation for someone with these capabilities. It follows what they may do, as the API said
 * it (`MeView.capabilities`), through the contract's own table of who may ask which route: nothing
 * here knows a role's name.
 */
export const navFor = (capabilities: readonly Capability[]): NavItem[] =>
  NAV.filter((item) => routeOpenTo(item.route, capabilities));
