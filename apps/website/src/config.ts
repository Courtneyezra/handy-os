/**
 * What the website is told at build time. Every address, the brand name and the number come from
 * variables the deployment sets, never from page code, so a new brand domain is a change of
 * variables and not of pages (HAO-203, "Ready for a new domain").
 *
 *   WEBSITE_ADDRESS        the website's own address, e.g. `handyservices.app` (no scheme, no path)
 *   SITE_ADDRESS           the app's address, where sign-in and quote links live
 *   WEBSITE_BRAND_NAME     the trading name (`HANDY_BUSINESS_TRADING_NAME` in the deployment)
 *   WEBSITE_MAIN_NUMBER    the main number in E.164 (`TWILIO_FROM_NUMBER`, the number Handy OS sends from)
 *   WEBSITE_BUSINESS_ID    the business the enquiry form joins (`HANDY_BUSINESS_ID`)
 *   WEBSITE_STREET_ADDRESS the street address the Business Profile shows: `street, area, postcode`
 *   WEBSITE_PROFILE_URL    the Business Profile's Google Maps link (optional; `sameAs` in the business data)
 *   WEBSITE_INSTAGRAM_URL  the Instagram account's address (optional; `sameAs`)
 *   WEBSITE_POSTHOG_KEY    PostHog's public project key; unset, the site counts nothing
 *   WEBSITE_POSTHOG_HOST   PostHog's ingestion host
 *   WEBSITE_INDEXABLE      `true` on production only; otherwise the pages ask not to be indexed
 */
export interface SiteConfig {
  /** `https://<WEBSITE_ADDRESS>`. */
  origin: string;
  /** `<WEBSITE_ADDRESS>`. */
  host: string;
  /** `https://<SITE_ADDRESS>`: sign-in and quotes. */
  appOrigin: string;
  brandName: string;
  /** `+447700900123`. */
  phoneE164: string;
  /** `+44 7700 900123`. */
  phoneDisplay: string;
  /** Digits only, the form wa.me takes. */
  whatsappDigits: string;
  businessId: string;
  /** `75 Holden St, Radford`: everything before the postcode. */
  streetAddress: string;
  /** `NG7 3QH`. */
  postalCode: string;
  /** The profile and Instagram addresses that are set. */
  sameAs: string[];
  posthogKey: string | null;
  posthogHost: string;
  /** False off production: pages are written noindex and robots.txt refuses every crawler. */
  indexable: boolean;
}

export class SiteConfigError extends Error {
  constructor(readonly missing: readonly string[]) {
    super(`the website cannot be built: missing or invalid: ${missing.join(', ')}`);
    this.name = 'SiteConfigError';
  }
}

const bareAddress = (value: string): boolean =>
  /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(value) && value.includes('.');

/** `+447700900123` as people read a UK mobile: `+44 7700 900123`. Any other number is kept as typed. */
export function displayNumber(e164: string): string {
  const uk = /^\+44(\d{4})(\d{6})$/.exec(e164);
  return uk ? `+44 ${uk[1]} ${uk[2]}` : e164;
}

const UK_POSTCODE = /^[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}$/i;

const httpsAddress = (value: string): boolean => {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
};

export function readSiteConfig(env: Record<string, string | undefined>): SiteConfig {
  const get = (name: string): string => (env[name] ?? '').trim();
  const missing: string[] = [];
  const host = get('WEBSITE_ADDRESS').toLowerCase();
  const app = get('SITE_ADDRESS').toLowerCase();
  const brandName = get('WEBSITE_BRAND_NAME');
  const phoneE164 = get('WEBSITE_MAIN_NUMBER');
  const businessId = get('WEBSITE_BUSINESS_ID');
  const parts = get('WEBSITE_STREET_ADDRESS')
    .split(',')
    .map((part) => part.trim());
  const postalCode = (parts.length > 1 ? parts.pop() : '')?.toUpperCase() ?? '';
  const streetAddress = parts.join(', ');
  if (!streetAddress || !UK_POSTCODE.test(postalCode)) missing.push('WEBSITE_STREET_ADDRESS');
  const sameAs = ['WEBSITE_PROFILE_URL', 'WEBSITE_INSTAGRAM_URL'].flatMap((name) => {
    const value = get(name);
    if (!value) return [];
    if (!httpsAddress(value)) missing.push(name);
    return [value];
  });
  if (!bareAddress(host)) missing.push('WEBSITE_ADDRESS');
  if (!bareAddress(app)) missing.push('SITE_ADDRESS');
  if (!brandName) missing.push('WEBSITE_BRAND_NAME');
  if (!/^\+[1-9]\d{7,14}$/.test(phoneE164)) missing.push('WEBSITE_MAIN_NUMBER');
  if (!/^[0-9a-f-]{36}$/i.test(businessId)) missing.push('WEBSITE_BUSINESS_ID');
  if (missing.length) throw new SiteConfigError(missing);
  return {
    origin: `https://${host}`,
    host,
    appOrigin: `https://${app}`,
    brandName,
    phoneE164,
    phoneDisplay: displayNumber(phoneE164),
    whatsappDigits: phoneE164.slice(1),
    businessId,
    streetAddress,
    postalCode,
    sameAs,
    posthogKey: get('WEBSITE_POSTHOG_KEY') || null,
    posthogHost: get('WEBSITE_POSTHOG_HOST') || 'https://us.i.posthog.com',
    indexable: get('WEBSITE_INDEXABLE') === 'true',
  };
}

let current: SiteConfig | null = null;

/** The configuration of this build, read once from the environment. */
export function site(): SiteConfig {
  current ??= readSiteConfig(process.env);
  return current;
}

/** For a test: use this configuration, or the environment again when none is given. */
export function useSiteConfig(config: SiteConfig | null): void {
  current = config;
}
