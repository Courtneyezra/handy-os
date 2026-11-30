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
 *                 `work_example` documents in the one object store. An item the business marks
 *                 `real` is a film or photo of a job it did (its own reels), and is labelled as its
 *                 work instead of as an example; still never tied to the handyman on this quote.
 *   team          `quoting.team`: the people the business shows on the price card, each a first name,
 *                 a short role and a photo (`team_photo` documents). Never a rating, a job count or
 *                 a check per person: business-wide claims come from the business's own settings.
 *   videos        `quoting.videos`: a few Wistia videos the page shows click to play. Until the
 *                 customer taps play, the page loads only the poster and any preview clip from Wistia.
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
  /**
   * The file is of work the business really did (its own reel of a floor it laid), not an
   * illustration. Absent or false: an example, labelled as one.
   */
  real: z.boolean().optional(),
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
export const WorkExampleStoredRequest = z.strictObject({ caption, real: z.boolean().optional() });
export type WorkExampleStoredRequest = z.infer<typeof WorkExampleStoredRequest>;

/** The gallery's order and captions, as the business wants them now: a reorder, a recaption or a removal. */
export const WorkGalleryRequest = z.strictObject({
  items: z
    .array(z.strictObject({ documentId: id, caption, real: z.boolean().optional() }))
    .max(WORK_GALLERY_MAX),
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

// ---------------------------------------------------------------- the team

/** The photo types a team member's photo takes, and the largest. */
export const TEAM_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const TEAM_PHOTO_MAX_BYTES = 8 * 1024 * 1024;

/** The most people the price card shows. */
export const TEAM_MAX = 8;

/** A first name only, as the person is called on the job ("Sam"), never a surname. */
const firstName = z
  .string()
  .trim()
  .min(1)
  .max(24)
  .regex(/^[^\s]+$/, 'A first name only.');
/** What the person does, in a few words ("Carpentry", "Runs the desk"). Never a rating or a check. */
const role = z.string().trim().min(1).max(32);

/** One person on the price card (`quoting.team`), in the order the card shows them. */
export const TeamMember = z.strictObject({ documentId: id, firstName, role });
export type TeamMember = z.infer<typeof TeamMember>;

export const Team = z.strictObject({ members: z.array(TeamMember).max(TEAM_MAX) });
export type Team = z.infer<typeof Team>;

/** Ask to upload one team photo: a signed URL bound to the declared type, size and sha256. */
export const TeamPhotoUploadRequest = z.strictObject({
  contentType: z.enum(TEAM_PHOTO_TYPES, { message: 'A photo (JPEG, PNG or WebP).' }),
  byteLength: z.number().int().positive().max(TEAM_PHOTO_MAX_BYTES),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export type TeamPhotoUploadRequest = z.infer<typeof TeamPhotoUploadRequest>;

/** The photo's bytes are in: add the person to the end of the team, or rename them if already on it. */
export const TeamMemberStoredRequest = z.strictObject({ firstName, role });
export type TeamMemberStoredRequest = z.infer<typeof TeamMemberStoredRequest>;

/** The team's order, names and roles as the business wants them now: a reorder, a rename or a removal. */
export const TeamRequest = z.strictObject({ members: z.array(TeamMember).max(TEAM_MAX) });
export type TeamRequest = z.infer<typeof TeamRequest>;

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

export const QuoteVideos = z.strictObject({ items: z.array(QuoteVideo).max(QUOTE_VIDEOS_MAX) });
export type QuoteVideos = z.infer<typeof QuoteVideos>;

/** Wistia's swatch of a media: the still a video shows when the business set no poster of its own. */
export const wistiaSwatchUrl = (wistiaId: string): string =>
  `https://fast.wistia.com/embed/medias/${wistiaId}/swatch`;

/** The videos as the business wants them now; an empty list hides them. */
export const QuoteVideosRequest = QuoteVideos;
export type QuoteVideosRequest = z.infer<typeof QuoteVideosRequest>;

/** What the quote page shows the business as, beyond the quote, as the desk keeps it. */
export const QuoteShowcaseView = z.object({
  hero: z.object({ documentId: id, url: z.string().nullable() }).nullable(),
  reviews: BusinessReviews.nullable(),
  gallery: z.array(WorkExample.extend({ url: z.string().nullable() })),
  team: z.array(TeamMember.extend({ url: z.string().nullable() })),
  videos: z.array(QuoteVideo),
});
export type QuoteShowcaseView = z.infer<typeof QuoteShowcaseView>;

/** Set the reviews, or clear them (null) so the page hides the section. */
export const BusinessReviewsRequest = z.strictObject({ reviews: BusinessReviews.nullable() });
export type BusinessReviewsRequest = z.infer<typeof BusinessReviewsRequest>;
