/**
 * Web-sized copies of a photo the business uploaded: a gallery example, the quote page's hero, a
 * handyman's quote-page photo or scene, a team member's photo. The original is kept as it was
 * uploaded (up to 8 MB); a page shows one of these instead, so a phone downloads tens of kilobytes
 * rather than megabytes.
 *
 * Each variant is a WebP no wider than its `width` (a smaller original is never enlarged), made
 * once when the photo is confirmed as stored and recorded on the document row
 * (`documents.image_variants`). Its bytes are stored beside the original under
 * `imageVariantStorageKey`, and its `sha256` is in the address a page reads it at, so the address
 * names one set of bytes for ever and a browser may keep it.
 */
import { z } from 'zod';

/**
 * The sizes made, by name. The hero takes `w1600` and `w800`; a handyman's banner or guarantee
 * scene, `w800`; a gallery tile, a handyman's face or a team member's face, `w600`.
 */
export const IMAGE_VARIANTS = {
  w1600: { width: 1600, quality: 72 },
  w800: { width: 800, quality: 72 },
  w600: { width: 600, quality: 74 },
} as const;
export type ImageVariantName = keyof typeof IMAGE_VARIANTS;
export const IMAGE_VARIANT_NAMES = Object.keys(IMAGE_VARIANTS) as ImageVariantName[];

/** The hero's sizes, largest first: the page's `srcset`. */
export const HERO_IMAGE_VARIANTS: readonly ImageVariantName[] = ['w1600', 'w800'];
/** A gallery tile's, a handyman's face's or a team member's face's one size. */
export const THUMB_IMAGE_VARIANT: ImageVariantName = 'w600';
/** A handyman's scene where it sits in the body of the page, a column no wider than a tablet's. */
export const SCENE_IMAGE_VARIANT: ImageVariantName = 'w800';

/**
 * A video work example's poster: its first frame, made once when the video is confirmed as stored,
 * and recorded as this one copy of the video's document. A reel card is about the width of a gallery
 * tile, so the poster is the tile's size.
 */
export const VIDEO_POSTER_VARIANT: ImageVariantName = THUMB_IMAGE_VARIANT;

/**
 * Which sizes a document kind gets. A work example may become the hero, and a handyman's scene may
 * head the page, so both get them all.
 */
export const IMAGE_VARIANTS_BY_KIND: Readonly<Partial<Record<string, readonly ImageVariantName[]>>> = {
  work_example: ['w1600', 'w800', 'w600'],
  profile_photo: ['w1600', 'w800', 'w600'],
  team_photo: ['w600'],
};

/** A variant's content type. */
export const IMAGE_VARIANT_CONTENT_TYPE = 'image/webp';

/** Where a variant's bytes are stored: beside the original, so the business and party stay in the key. */
export const imageVariantStorageKey = (storageKey: string, name: ImageVariantName): string =>
  `${storageKey}.${name}.webp`;

/** One variant as the document row records it. */
export const ImageVariant = z.strictObject({
  name: z.enum(IMAGE_VARIANT_NAMES as [ImageVariantName, ...ImageVariantName[]]),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  byteLength: z.number().int().positive(),
});
export type ImageVariant = z.infer<typeof ImageVariant>;

export const ImageVariants = z.array(ImageVariant).max(IMAGE_VARIANT_NAMES.length);
export type ImageVariants = z.infer<typeof ImageVariants>;
