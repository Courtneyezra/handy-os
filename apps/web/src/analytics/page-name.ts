/**
 * The name PostHog is given for a page: its route with every id left out. An address carries a
 * quote's token or a job's id, and a token opens that quote, so neither may reach analytics.
 */
const NAMED_ROUTES: readonly [RegExp, string][] = [
  [/^\/quote\/[^/]+/, '/quote/:token'],

  [/^\/enquire\/[^/]+/, '/enquire/:business'],
  [/^\/join\/[^/]+/, '/join/:token'],
  [/^\/landlord\/[^/]+/, '/landlord/:token'],
  [/^\/handy-home\/[A-Za-z0-9_-]{44}\/?$/, '/handy-home/:token'],
  [/^\/visit-report\/[^/]+/, '/visit-report/:token'],
  [/^\/landlord-recap\/[^/]+/, '/landlord-recap/:token'],
  [/^\/pick-a-day\/[^/]+/, '/pick-a-day/:token'],
];

// A word of a fixed route is lowercase letters and hyphens; an id or a token is not, or is long.
const ROUTE_WORD = /^[a-z]+(-[a-z]+)*$/;
const LONGEST_ROUTE_WORD = 30;

export function pageNameOf(pathname: string): string {
  for (const [pattern, name] of NAMED_ROUTES) if (pattern.test(pathname)) return name;
  const words = pathname
    .split('/')
    .filter(Boolean)
    .map((word) => (ROUTE_WORD.test(word) && word.length <= LONGEST_ROUTE_WORD ? word : ':id'));
  return `/${words.join('/')}`;
}
