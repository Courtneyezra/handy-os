/**
 * The mini quote preview: the picture a messaging app shows beside a quote link, and the page head
 * that points at it. Rendered here, on the server, because the apps that unfurl a link fetch its
 * address themselves and run no script: what they are to show must be in the first answer.
 *
 * It shows the price, the jobs and the handyman's first name, and nothing that identifies the
 * customer: a preview is cached by whoever unfurls the link, and seen by anyone the message is
 * forwarded to.
 *
 * Satori lays the picture out as SVG with the text as outlines, and resvg rasterises it, so the
 * machine needs no installed font: Poppins comes from the @fontsource package.
 */
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { Resvg } from '@resvg/resvg-js';
import satori from 'satori';

export const PREVIEW_WIDTH = 1200;
export const PREVIEW_HEIGHT = 630;

/** How many jobs the picture names before it counts the rest. */
export const PREVIEW_MAX_JOBS = 3;

/** What a preview says. Whole pounds: a customer-facing price is always a whole pound. */
export interface QuotePreview {
  businessName: string;
  totalPence: number;
  /** The quote's lines, as the customer reads them. */
  jobs: string[];
  /** The assigned handyman's first name, when one is assigned. */
  handymanName: string | null;
  /** The business's hero photo, already cropped to the picture's size, drawn behind the quote. */
  photo?: Uint8Array | null;
}

/** An amount as a customer reads it: £204, or £204.50 when it is not a whole pound. */
export function pounds(amountPence: number): string {
  const whole = Math.floor(amountPence / 100).toLocaleString('en-GB');
  const rest = amountPence % 100;
  return rest ? `£${whole}.${String(rest).padStart(2, '0')}` : `£${whole}`;
}

/** The jobs the picture names, and how many more it does not. */
export function previewJobs(jobs: readonly string[]): { named: string[]; more: number } {
  const named = jobs.slice(0, PREVIEW_MAX_JOBS);
  return { named, more: jobs.length - named.length };
}

/** The preview as words: the link's title and description, for an app that shows no picture. */
export function previewText(preview: QuotePreview): { title: string; description: string } {
  const { named, more } = previewJobs(preview.jobs);
  const jobs = [...named, ...(more > 0 ? [`and ${more} more`] : [])].join(', ');
  const who = preview.handymanName ? ` With ${preview.handymanName}.` : '';
  return {
    title: `Your quote from ${preview.businessName}: ${pounds(preview.totalPence)}`,
    description: `${jobs}.${who} Pick your date and book online.`,
  };
}

// The quote page's colours, carried from the current app: navy, and the green of the brand.
const NAVY = '#0f172a';
const GREEN = '#7DB00E';
const SLATE = '#94a3b8';

type Node = {
  type: string;
  props: {
    style?: Record<string, unknown>;
    children?: Node | string | Array<Node | string>;
    src?: string;
    width?: number;
    height?: number;
  };
};
const box = (style: Record<string, unknown>, children: Node['props']['children']): Node => ({
  type: 'div',
  props: { style: { display: 'flex', ...style }, children },
});

/** The picture, as the tree satori lays out. Pure: the same preview is the same tree. */
export function previewTree(preview: QuotePreview): Node {
  const photo = preview.photo
    ? `data:image/jpeg;base64,${Buffer.from(preview.photo).toString('base64')}`
    : null;
  const { named, more } = previewJobs(preview.jobs);
  const job = (text: string): Node =>
    box({ alignItems: 'center', fontSize: 34, color: '#e2e8f0', marginTop: 14 }, [
      box(
        { width: 14, height: 14, borderRadius: 7, backgroundColor: GREEN, marginRight: 20, flexShrink: 0 },
        [],
      ),
      box({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 640 }, text),
    ]);
  const content = box(
    {
      width: PREVIEW_WIDTH,
      height: PREVIEW_HEIGHT,
      backgroundColor: photo ? 'transparent' : NAVY,
      color: 'white',
      fontFamily: 'Poppins',
      padding: 64,
      flexDirection: 'column',
      justifyContent: 'space-between',
    },
    [
      box({ justifyContent: 'space-between', alignItems: 'center' }, [
        box({ fontSize: 34, fontWeight: 800 }, preview.businessName),
        box(
          {
            fontSize: 24,
            fontWeight: 600,
            color: GREEN,
            border: `2px solid ${GREEN}`,
            borderRadius: 999,
            padding: '8px 24px',
          },
          'Your quote',
        ),
      ]),
      box({ justifyContent: 'space-between', alignItems: 'flex-end' }, [
        box({ flexDirection: 'column', maxWidth: 700 }, [
          ...named.map(job),
          ...(more > 0
            ? [box({ fontSize: 28, color: SLATE, marginTop: 14, marginLeft: 34 }, `and ${more} more`)]
            : []),
        ]),
        box({ flexDirection: 'column', alignItems: 'flex-end' }, [
          box({ fontSize: 26, color: SLATE }, 'Fixed price'),
          box({ fontSize: 132, fontWeight: 800, lineHeight: 1, color: 'white' }, pounds(preview.totalPence)),
        ]),
      ]),
      box(
        {
          justifyContent: 'space-between',
          alignItems: 'center',
          borderTop: '2px solid #1e293b',
          paddingTop: 28,
        },
        [
          box(
            { fontSize: 30, color: '#e2e8f0' },
            preview.handymanName
              ? `Your handyman: ${preview.handymanName}`
              : 'Your handyman is being arranged',
          ),
          box({ fontSize: 26, fontWeight: 600, color: GREEN }, 'Pick your date and book'),
        ],
      ),
    ],
  );
  if (!photo) return content;
  // The photo sits under a navy wash dark enough for the white price and jobs to stay readable.
  const fill = { position: 'absolute', top: 0, left: 0, width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT };
  return box({ position: 'relative', width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT }, [
    { type: 'img', props: { src: photo, width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT, style: fill } },
    box({ ...fill, backgroundColor: 'rgba(15, 23, 42, 0.72)' }, []),
    content,
  ]);
}

const require = createRequire(import.meta.url);
type Weight = 400 | 600 | 800;
let fonts: Promise<Array<{ name: string; data: Buffer; weight: Weight; style: 'normal' }>> | undefined;
/** Poppins, read once. Satori reads WOFF, which the package ships beside its WOFF2. */
const loadFonts = () =>
  (fonts ??= Promise.all(
    ([400, 600, 800] as const).map(async (weight) => ({
      name: 'Poppins',
      data: await readFile(require.resolve(`@fontsource/poppins/files/poppins-latin-${weight}-normal.woff`)),
      weight,
      style: 'normal' as const,
    })),
  ));

/** The preview as a PNG, 1200 by 630: the size link previews are shown at. */
export async function renderQuotePreview(preview: QuotePreview): Promise<Uint8Array> {
  const svg = await satori(previewTree(preview) as unknown as Parameters<typeof satori>[0], {
    width: PREVIEW_WIDTH,
    height: PREVIEW_HEIGHT,
    fonts: await loadFonts(),
  });
  return new Resvg(svg, { fitTo: { mode: 'width', value: PREVIEW_WIDTH }, font: { loadSystemFonts: false } })
    .render()
    .asPng();
}

const escapeHtml = (text: string): string =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

/**
 * The document a quote link answers with: the preview in its head for whatever unfurls the link,
 * and the way on to the quote page for a person. It says nothing the preview does not. A person
 * never sees it: it paints the quote page's dark slate and moves on at once, the link kept only
 * for a reader without scripts or refresh.
 */
export function quoteLinkDocument(input: {
  preview: QuotePreview;
  /** The quote page in the web app: where a person is sent. */
  pageUrl: string;
  /** The link itself, and the address of its picture. */
  linkUrl: string;
  imageUrl: string;
}): string {
  const { title, description } = previewText(input.preview);
  const [t, d, page, link, image] = [title, description, input.pageUrl, input.linkUrl, input.imageUrl].map(
    escapeHtml,
  );
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${t}</title>
<meta name="description" content="${d}">
<meta property="og:type" content="website">
<meta property="og:title" content="${t}">
<meta property="og:description" content="${d}">
<meta property="og:url" content="${link}">
<meta property="og:image" content="${image}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="${PREVIEW_WIDTH}">
<meta property="og:image:height" content="${PREVIEW_HEIGHT}">
<meta property="og:image:alt" content="${t}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${t}">
<meta name="twitter:description" content="${d}">
<meta name="twitter:image" content="${image}">
<meta http-equiv="refresh" content="0;url=${page}">
<meta name="theme-color" content="#0f172a">
<style>html,body{margin:0;height:100%;background:#0f172a}a{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}</style>
<script>location.replace(${JSON.stringify(input.pageUrl).replace(/</g, '\\u003c')});</script>
</head>
<body>
<a href="${page}">Open your quote</a>
</body>
</html>
`;
}
