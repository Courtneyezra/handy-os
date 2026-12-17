/**
 * The first touch: the website page a customer first landed on and the campaign tags that brought
 * them. Only a closed shape is ever kept, so a tag a visitor edited by hand, or any words, cannot
 * reach the record: every field is checked against a pattern, and a field that fails is dropped
 * without refusing the enquiry that carried it.
 */
import { z } from 'zod';
import { WEBSITE_VERSION_TOKEN } from './website-tests';

/** A tag's value (`utm_source`, `utm_medium`, `utm_campaign`), lower case. */
export const TOUCH_TAG = /^[a-z0-9][a-z0-9-]{0,47}$/;
/** A site path with no host, query or fragment: up to six segments of lower-case letters, digits and hyphens. */
export const TOUCH_PAGE = /^\/(?:[a-z0-9-]{1,48}(?:\/[a-z0-9-]{1,48}){0,5})?$/;

export const TOUCH_VIAS = ['form', 'whatsapp'] as const;
export type TouchVia = (typeof TOUCH_VIAS)[number];

export interface Touch {
  /** The path of the page the visitor first landed on: `/boiler-repair/leeds`, or `/` for the home page. */
  page?: string;
  source?: string;
  medium?: string;
  campaign?: string;
  /** The version of a tested page the visitor was shown on that first landing: `home-price-first`. */
  version?: string;
}

/** What a form carries. A field of the wrong kind is dropped here, so a bad tag never fails a form. */
const claim = z.string().max(200).optional().catch(undefined);
export const TouchClaim = z.object({
  page: claim,
  source: claim,
  medium: claim,
  campaign: claim,
  version: claim,
});

/** The same shape as an event payload carries it. */
export const TouchPayload = z.strictObject({
  page: z.string().regex(TOUCH_PAGE).optional(),
  source: z.string().regex(TOUCH_TAG).optional(),
  medium: z.string().regex(TOUCH_TAG).optional(),
  campaign: z.string().regex(TOUCH_TAG).optional(),
  version: z.string().regex(WEBSITE_VERSION_TOKEN).optional(),
  via: z.enum(TOUCH_VIAS),
});

export type TouchPayload = z.infer<typeof TouchPayload>;

const tagOf = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const tag = value.trim().toLowerCase();
  return TOUCH_TAG.test(tag) ? tag : undefined;
};

/** The touch a claim holds once every field is checked, or null when nothing in it passes. */
export function cleanTouch(raw: unknown): Touch | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const claimed = raw as Record<string, unknown>;
  const path =
    typeof claimed.page === 'string'
      ? claimed.page
          .trim()
          .toLowerCase()
          .replace(/(?<=.)\/+$/, '')
      : undefined;
  const touch: Touch = {
    ...(path !== undefined && TOUCH_PAGE.test(path) ? { page: path } : {}),
    ...(tagOf(claimed.source) ? { source: tagOf(claimed.source)! } : {}),
    ...(tagOf(claimed.medium) ? { medium: tagOf(claimed.medium)! } : {}),
    ...(tagOf(claimed.campaign) ? { campaign: tagOf(claimed.campaign)! } : {}),
    ...(typeof claimed.version === 'string' && WEBSITE_VERSION_TOKEN.test(claimed.version.trim())
      ? { version: claimed.version.trim() }
      : {}),
  };
  return Object.keys(touch).length ? touch : null;
}

/**
 * The short reference a WhatsApp button adds to its prefilled words: `(ref page.source.medium.campaign)`.
 * A page's slashes become `_` (`/boiler-repair/leeds` is `boiler-repair_leeds`, the home page `_`), and
 * a field that is not known is `-`. The intake reads it and strips it before the desk sees the words,
 * as it does a landlord's join message.
 */
export function touchRef(touch: Touch | null): string | null {
  const clean = cleanTouch(touch);
  if (!clean) return null;
  const page = clean.page ? (clean.page === '/' ? '_' : clean.page.slice(1).replaceAll('/', '_')) : '-';
  const version = clean.version ? `.${clean.version}` : '';
  return `(ref ${page}.${clean.source ?? '-'}.${clean.medium ?? '-'}.${clean.campaign ?? '-'}${version})`;
}

const REF_AT_END =
  /\s*\(ref ([a-z0-9_-]{1,300})\.([a-z0-9-]{1,48})\.([a-z0-9-]{1,48})\.([a-z0-9-]{1,48})(?:\.([a-z0-9-]{1,48}))?\)\s*$/i;

/**
 * A message's words without the reference at their end, and the touch it named (null when it
 * named nothing that passes). Only a reference of exactly the shape `touchRef` writes is removed.
 */
export function splitTouchRef(body: string): { body: string; touch: Touch | null } {
  const found = REF_AT_END.exec(body);
  if (!found) return { body, touch: null };
  const [, page, source, medium, campaign, version] = found as unknown as [
    string,
    string,
    string,
    string,
    string,
    string | undefined,
  ];
  const field = (value: string): string | undefined => (value === '-' ? undefined : value);
  const words = body.slice(0, found.index).trim();
  return {
    body: words,
    touch: cleanTouch({
      page: page === '-' ? undefined : page === '_' ? '/' : `/${page.replaceAll('_', '/')}`,
      source: field(source),
      medium: field(medium),
      campaign: field(campaign),
      version: version?.toLowerCase(),
    }),
  };
}
