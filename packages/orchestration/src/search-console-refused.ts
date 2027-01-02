/** Google would not let the key read the property: wrong, revoked, or not added to it. Not worth a retry. */
export class SearchConsoleRefusedError extends Error {
  constructor(readonly status: number) {
    super(`Google refused the Search Console key (${status})`);
    this.name = 'SearchConsoleRefusedError';
  }
}
