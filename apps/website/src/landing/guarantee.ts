/**
 * How long the guarantee runs, as the city and offer pages state it. It is the quote page's
 * `QUOTE_GUARANTEE_MONTHS` (ruling 140), typed here because the pages' browser script does not bundle
 * the contracts; `src/guarantee.test.ts` fails when a built page or script states another period.
 */
export const GUARANTEE_MONTHS = 12;

export const GUARANTEE_SHORT = `${GUARANTEE_MONTHS}-month guarantee`;
