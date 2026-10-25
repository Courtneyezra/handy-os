/** The token in a quote page's address, or null when the address is not a quote page. */
export function quoteTokenOf(pathname: string): string | null {
  return /^\/quote\/([A-Za-z0-9_-]+)\/?$/.exec(pathname)?.[1] ?? null;
}
