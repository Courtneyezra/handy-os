/**
 * What the customer's quote page shows about the business beyond the quote: its Google reviews and
 * its gallery of example work. Both are curated by the business (the founder or Ben), never by a
 * handyman, and both stay hidden while empty.
 *
 *   reviews       `quoting.reviews`: the business's overall Google rating and a few of its Google
 *                 reviews, copied as they appear there. Never one handyman's, never invented: a
 *                 rating is shown only with the count and the link it was read from.
 *   work gallery  `quoting.work_gallery`: example photos and videos of the kind of work the business
 *                 does. They are illustrations (the founder's are generated), so the page labels
 *                 them as examples and never ties one to a handyman or calls it his job. The files are
 *                 `work_example` documents in the one object store.
 */
import { z } from 'zod';

const id = z.uuid();
const day = z.iso.date();

/** One Google review as it appears on Google: who left it as Google shows the name, the stars, the words. */
export const BusinessReview = z.strictObject({
  author: z.string().trim().min(1).max(60),
  stars: z.number().int().min(1).max(5),
  text: z.string().trim().min(1).max(600),
  /** When it was left, as Google dates it. */
  on: day,
});
export type BusinessReview = z.infer<typeof BusinessReview>;

/** The most reviews the page carries. */
export const BUSINESS_REVIEWS_MAX = 6;

/**
 * The business's Google rating and reviews (`quoting.reviews`), as the founder copied them from its
 * Google profile. `url` is that profile, so a customer can read the rest.
 */
export const BusinessReviews = z.strictObject({
  source: z.literal('google'),
  rating: z
    .number()
    .min(1)
    .max(5)
    .refine(
      (value) => Math.abs(value * 10 - Math.round(value * 10)) < 1e-9,
      'One decimal place, as Google shows it.',
    ),
  count: z.number().int().positive(),
  url: z.url({ protocol: /^https$/ }),
  /** When the figures were last read from Google. */
  checkedOn: day,
  reviews: z.array(BusinessReview).max(BUSINESS_REVIEWS_MAX),
});
export type BusinessReviews = z.infer<typeof BusinessReviews>;

/** A gallery file is a photo or a short video. */
export const WORK_EXAMPLE_MEDIA = ['photo', 'video'] as const;
export type WorkExampleMedia = (typeof WORK_EXAMPLE_MEDIA)[number];

/** The file types a gallery takes, and the largest of each. */
export const WORK_EXAMPLE_TYPES: Readonly<Record<string, { media: WorkExampleMedia; maxBytes: number }>> = {
  'image/jpeg': { media: 'photo', maxBytes: 8 * 1024 * 1024 },
  'image/png': { media: 'photo', maxBytes: 8 * 1024 * 1024 },
  'image/webp': { media: 'photo', maxBytes: 8 * 1024 * 1024 },
  'video/mp4': { media: 'video', maxBytes: 60 * 1024 * 1024 },
  'video/webm': { media: 'video', maxBytes: 60 * 1024 * 1024 },
};

/** The most examples the gallery holds. */
export const WORK_GALLERY_MAX = 12;

/** A caption says what kind of work it shows ("A retiled bathroom wall"), never whose or where. */
const caption = z.string().trim().min(1).max(80);

/** One example in the gallery (`quoting.work_gallery`), in the order the page shows them. */
export const WorkExample = z.strictObject({
  documentId: id,
  media: z.enum(WORK_EXAMPLE_MEDIA),
  caption,
});
export type WorkExample = z.infer<typeof WorkExample>;

export const WorkGallery = z.strictObject({
  items: z.array(WorkExample).max(WORK_GALLERY_MAX),
});
export type WorkGallery = z.infer<typeof WorkGallery>;

/** Ask to upload one example: a signed URL bound to the declared type, size and sha256. */
export const WorkExampleUploadRequest = z
  .strictObject({
    contentType: z.string().refine((type) => Object.hasOwn(WORK_EXAMPLE_TYPES, type), {
      message: 'A photo (JPEG, PNG or WebP) or a video (MP4 or WebM).',
    }),
    byteLength: z.number().int().positive(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .refine((value) => value.byteLength <= (WORK_EXAMPLE_TYPES[value.contentType]?.maxBytes ?? 0), {
    message: 'The file is too large.',
    path: ['byteLength'],
  });
export type WorkExampleUploadRequest = z.infer<typeof WorkExampleUploadRequest>;

/** Where to PUT the example's bytes, and the document to confirm once they are in. */
export const WorkExampleUploadView = z.object({
  documentId: id,
  uploadUrl: z.string().min(1),
  headers: z.record(z.string(), z.string()),
});
export type WorkExampleUploadView = z.infer<typeof WorkExampleUploadView>;

/** The bytes are in: add the example to the end of the gallery with its caption. */
export const WorkExampleStoredRequest = z.strictObject({ caption });
export type WorkExampleStoredRequest = z.infer<typeof WorkExampleStoredRequest>;

/** The gallery's order and captions, as the business wants them now: a reorder, a recaption or a removal. */
export const WorkGalleryRequest = z.strictObject({
  items: z.array(z.strictObject({ documentId: id, caption })).max(WORK_GALLERY_MAX),
});
export type WorkGalleryRequest = z.infer<typeof WorkGalleryRequest>;

/**
 * The quote page's hero image (`quoting.hero_image`): one photo the business chose to set behind the
 * greeting, darkened so the words stay readable. Decoration, never a photo of the customer's job or
 * of the handyman's work. `false` once cleared; the plain hero shows while unset.
 */
export const HeroImage = z.union([z.strictObject({ documentId: id }), z.literal(false)]);
export type HeroImage = z.infer<typeof HeroImage>;

/** Set the hero to an uploaded photo (asked for as a work example, never added to the gallery), or clear it. */
export const HeroImageRequest = z.strictObject({ documentId: id.nullable() });
export type HeroImageRequest = z.infer<typeof HeroImageRequest>;

/** What the quote page shows the business as, beyond the quote, as the desk keeps it. */
export const QuoteShowcaseView = z.object({
  hero: z.object({ documentId: id, url: z.string().nullable() }).nullable(),
  reviews: BusinessReviews.nullable(),
  gallery: z.array(WorkExample.extend({ url: z.string().nullable() })),
});
export type QuoteShowcaseView = z.infer<typeof QuoteShowcaseView>;

/** Set the reviews, or clear them (null) so the page hides the section. */
export const BusinessReviewsRequest = z.strictObject({ reviews: BusinessReviews.nullable() });
export type BusinessReviewsRequest = z.infer<typeof BusinessReviewsRequest>;

// ---------------------------------------------------------------- the videos

/** The most videos the page carries. */
export const QUOTE_VIDEOS_MAX = 4;

/** Wistia's own hosts: a poster or a preview clip is served from one of these, never anywhere else. */
export const WISTIA_HOSTS = /^([a-z0-9-]+\.)*wistia\.(com|net)$/;

const wistiaUrl = z
  .url({ protocol: /^https$/ })
  .refine((value) => WISTIA_HOSTS.test(new URL(value).hostname), 'An address on Wistia.');

/** A Wistia media id, as it appears in the video's Wistia address ("abc123defg"). */
export const WistiaMediaId = z.string().regex(/^[a-z0-9]{10}$/, 'A Wistia media id: ten letters and digits.');

/**
 * One video on the quote page (`quoting.videos`): which Wistia media, the shape of its frame, what
 * shows before it plays, and what it is. Shown click to play: the poster, or the muted preview clip
 * once near the screen, with a play button; the player loads only on tap.
 */
export const QuoteVideo = z.strictObject({
  wistiaId: WistiaMediaId,
  /** Width over height (16:9 is 1.7777...): the frame is this shape before anything loads. */
  aspect: z.number().min(0.25).max(4),
  /** The still shown before it plays. Wistia's own swatch of the media while unset. */
  posterUrl: wistiaUrl.optional(),
  /** A short muted clip that loops in place of the poster once the video is near the screen. */
  previewUrl: wistiaUrl.optional(),
  caption: z.string().trim().min(1).max(80),
});
export type QuoteVideo = z.infer<typeof QuoteVideo>;
