import { routeOpenTo, type ApiRouteKey, type Capability } from '@handy-os/contracts';

/** Sent on the window when he taps the Feed tab while already on the Feed. */
export const FEED_AGAIN = 'hs-feed-again';

export interface NavItem {
  href: string;
  label: string;
  /** The route the screen reads. Whoever may ask that route sees the item; nobody else does. */
  route: ApiRouteKey;
  /**
   * A page that left the desk (ruling 290): the founder's alone, whoever else may ask its route.
   * The founder is whoever may open the founder's week.
   */
  founder?: true;
}

/** Every screen that can be navigated to, in the order they are offered. The first one a person may open is their home. */
export const NAV: readonly NavItem[] = [
  { href: '/founder', label: 'The week', route: 'founderView' },
  { href: '/founder/bookings', label: 'Who books', route: 'founderBookings' },
  // Open to whoever takes part in the Feed: the handymen. The desk's own Feed page is the founder's.
  { href: '/feed', label: 'Feed', route: 'feedClaim' },
  { href: '/work', label: 'Work', route: 'handymanWork' },
  { href: '/day', label: 'Today', route: 'handymanDay' },
  { href: '/messages', label: 'Messages', route: 'handymanInbox' },
  { href: '/me', label: 'Me', route: 'handymanStatements' },
  { href: '/desk', label: 'Desk', route: 'deskHome' },
  // A landlord's own page, with a header and tabs of its own.
  { href: '/my-homes', label: 'Your homes', route: 'myLandlord' },
  { href: '/desk/cis-return', label: 'CIS return', route: 'deskCisReturn', founder: true },
  { href: '/desk/quote-page', label: 'Quote page', route: 'deskQuoteShowcase', founder: true },
  { href: '/desk/feed', label: 'Feed', route: 'deskFeedPost', founder: true },
  { href: '/founder/settings', label: 'Settings', route: 'founderSettings' },
  { href: '/founder/scoreboard', label: 'Scoreboard', route: 'founderEvals', founder: true },
];

/** The tools for building the desk, not for running the day: a row of their own beside the founder's menu. */
export const BUILDER_TOOLS: readonly NavItem[] = [
  { href: '/desk/config', label: 'Config', route: 'opsConfig', founder: true },
  { href: '/desk/evals', label: 'Evals', route: 'opsEvals', founder: true },
  { href: '/desk/ladder', label: 'Autonomy', route: 'opsLadder', founder: true },
  { href: '/desk/review', label: 'Review', route: 'opsReview' },
  { href: '/desk/metrics', label: 'Metrics', route: 'opsMetrics', founder: true },
  { href: '/desk/operate', label: 'Operate', route: 'deskOperate' },
  { href: '/desk/oversee', label: 'Oversee', route: 'deskOversee' },
  { href: '/desk/queue', label: 'Stuck work', route: 'deskDeadLetters', founder: true },
];

/** Whether this person may open a page: its route is theirs to ask, and a founder's page only the founder's. */
export const pageOpenTo = (
  item: Pick<NavItem, 'route' | 'founder'>,
  capabilities: readonly Capability[],
): boolean =>
  routeOpenTo(item.route, capabilities) && (!item.founder || routeOpenTo('founderView', capabilities));

/**
 * The navigation for someone with these capabilities. It follows what they may do, as the API said
 * it (`MeView.capabilities`), through the contract's own table of who may ask which route: nothing
 * here knows a role's name.
 */
export const navFor = (capabilities: readonly Capability[]): NavItem[] =>
  NAV.filter((item) => pageOpenTo(item, capabilities));

/** The builder's tools this person may open. */
export const builderToolsFor = (capabilities: readonly Capability[]): NavItem[] =>
  BUILDER_TOOLS.filter((item) => pageOpenTo(item, capabilities));

const BUSINESS = ['/founder', '/founder/bookings', '/founder/settings', '/founder/scoreboard'];
const SET_UP = ['/desk/cis-return', '/desk/quote-page', '/desk/feed'];

/**
 * The pages outside the desk that the desk's Settings offers under The business: the founder's own,
 * the set-up pages the desk did not take in, and the builder's tools.
 */
export const businessPagesFor = (capabilities: readonly Capability[]): NavItem[] => {
  const mine = navFor(capabilities);
  return [
    ...BUSINESS.flatMap((href) => mine.filter((item) => item.href === href)),
    ...SET_UP.flatMap((href) => mine.filter((item) => item.href === href)),
    ...builderToolsFor(capabilities),
  ];
};
