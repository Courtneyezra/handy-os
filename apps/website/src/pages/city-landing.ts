/**
 * The two city pages, /nottingham and /derby: React components (`../landing`) drawn into the HTML at
 * build time, then taken over by one script in the visitor's browser.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';
import autoprefixer from 'autoprefixer';
import { type BuildOptions, type BuildResult, type OutputFile, build } from 'esbuild';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import { formEnquiryPath, websiteVersionToken, type WebsitePageVersion } from '@handy-os/contracts';
import { analyticsFooter } from '../analytics';
import { site } from '../config';
import { BRAND_CITIES, BRAND_FACTS, type BrandCity, landingTitle } from '../facts';
import { jsonLd } from '../html';
import type { LandingConfig, OfferConfig } from '../landing/config';
import { theme } from '../landing/tailwind';
import { content } from '../seo/content';
import { renderHead } from '../seo/layout';
import { localBusinessLd, serviceLd } from '../seo/render';
import { isTradePublished, ROLLOUT } from '../seo/rollout';
import { TREE_PATH } from '../content/tree-work';
import { absUrl } from '../seo/site-pages';
import { type LiveOffer, offerPath } from '../landing/offer';
import { showcasePath } from './showcase';

const LANDING = fileURLToPath(new URL('../landing', import.meta.url));

/** The city pages' script and the landlord offer page's, by the name each is written under. */
const SCRIPTS = {
  landing: 'client.tsx',
  offer: 'offer-client.tsx',
  strip: 'offer-strip-client.ts',
  tree: 'tree-client.tsx',
};

interface Rendering {
  renderLanding: (config: LandingConfig) => string;
  renderOffer: (config: OfferConfig) => string;
  renderTree: (config: LandingConfig) => string;
}

export interface LandingBundle extends Rendering {
  /** The pictures, the fonts and the scripts, by the path each is served at. */
  files: Map<string, Uint8Array>;
  css: string;
  scriptPaths: Record<keyof typeof SCRIPTS, string>;
}

const OPTIONS = {
  absWorkingDir: LANDING,
  bundle: true,
  write: false,
  minify: true,
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  loader: { '.webp': 'file', '.woff2': 'file' },
  // The same in every bundle: the HTML and the script must name a picture by the same address.
  assetNames: '[name]-[hash]',
  publicPath: '/assets/',
  outdir: 'out',
  logLevel: 'error',
} satisfies BuildOptions;

async function makeBundle(): Promise<LandingBundle> {
  const sheet = join(LANDING, 'styles.css');
  const pages = fileURLToPath(new URL('.', import.meta.url));
  const tailwind = tailwindcss({
    content: [
      join(LANDING, '*.tsx'),
      join(pages, 'city-landing.ts'),
      join(pages, 'landlord-offer.ts'),
      join(pages, 'tree-surgeon.ts'),
      join(pages, '..', 'seo', 'tree-town.ts'),
    ],
    theme,
  });
  const { css } = await postcss([tailwind, autoprefixer]).process(readFileSync(sheet, 'utf8'), {
    from: sheet,
  });
  const [script, styles, server] = await Promise.all([
    build({
      ...OPTIONS,
      entryPoints: Object.entries(SCRIPTS).map(([out, entry]) => ({ in: entry, out })),
      entryNames: '[name]-[hash]',
      target: 'es2020',
    }),
    build({ ...OPTIONS, stdin: { contents: css, loader: 'css', resolveDir: LANDING, sourcefile: sheet } }),
    build({ ...OPTIONS, entryPoints: ['server.tsx'], platform: 'node', format: 'cjs', packages: 'external' }),
  ]);
  const output = (result: BuildResult<{ write: false }>, type: string): OutputFile => {
    const file = result.outputFiles.find(({ path }) => extname(path) === type);
    if (!file) throw new Error(`the landing pages' build wrote no ${type} file`);
    return file;
  };
  const sheetFile = output(styles, '.css');
  const files = new Map<string, Uint8Array>();
  for (const file of [...script.outputFiles, ...styles.outputFiles])
    if (file !== sheetFile) files.set(`assets/${basename(file.path)}`, file.contents);

  const scriptPath = (name: string): string => {
    const file = script.outputFiles.find(({ path }) =>
      new RegExp(`^${name}-[^-]+\\.js$`).test(basename(path)),
    );
    if (!file) throw new Error(`the landing pages' build wrote no ${name} script`);
    return `/assets/${basename(file.path)}`;
  };

  const module = { exports: {} as Rendering };
  compileFunction(output(server, '.js').text, ['require', 'module', 'exports'])(
    createRequire(import.meta.url),
    module,
    module.exports,
  );
  return {
    files,
    css: sheetFile.text,
    scriptPaths: {
      landing: scriptPath('landing'),
      offer: scriptPath('offer'),
      strip: scriptPath('strip'),
      tree: scriptPath('tree'),
    },
    renderLanding: module.exports.renderLanding,
    renderOffer: module.exports.renderOffer,
    renderTree: module.exports.renderTree,
  };
}

let bundle: Promise<LandingBundle> | undefined;

/** The one build every page drawn from `../landing` shares. */
export function landingBundle(): Promise<LandingBundle> {
  bundle ??= makeBundle();
  return bundle;
}

/** The part of a page's configuration that is the same on every page of the deployment. */
export function sharedConfig(): Omit<LandingConfig, 'city' | 'cityName' | 'services'> {
  const { brandName, businessId, phoneDisplay, phoneE164, whatsappDigits } = site();
  return {
    brandName,
    phoneE164,
    phoneDisplay: phoneDisplay.replace(/^\+44 /, '0'),
    whatsappDigits,
    enquiryPath: formEnquiryPath(businessId),
    showcasePath: showcasePath(businessId),
    offerPath: offerPath(businessId),
    year: new Date().getFullYear(),
  };
}

/** The order the city pages list the trades in; one not named here comes after these. */
const TRADE_ORDER = [
  'painter-decorator',
  'plasterer',
  'fencing',
  'gutter-cleaning',
  'landscaping',
  'kitchen-fitting',
  'bathroom-fitting',
  'carpenter',
  'tiler',
  'flooring',
  'fitted-wardrobes',
  'decking',
  'pressure-washing',
  'artificial-grass',
  'garage-door',
  'roof-cleaning',
  'loft-boarding',
];
const place = (slug: string): number => TRADE_ORDER.indexOf(slug) + 1 || TRADE_ORDER.length + 1;

function pageConfig(
  city: BrandCity,
  version: WebsitePageVersion | undefined,
  liveOffer: LiveOffer | null,
): LandingConfig {
  return {
    ...sharedConfig(),
    ...(version === 'price-first' ? { version } : {}),
    ...(liveOffer ? { liveOffer } : {}),
    city: city.slug,
    cityName: city.name,
    // This page is the city's own handyman page, so it does not link to a second one.
    services: content
      .listServices()
      .filter(({ slug }) => slug !== 'handyman' && isTradePublished(city.slug, slug))
      .sort((a, b) => place(a.slug) - place(b.slug))
      .map(({ slug, label }): LandingConfig['services'][number] => ({ slug, label }))
      .concat(
        city.slug === 'nottingham' && ROLLOUT.TREE_PUBLISHED
          ? [{ slug: TREE_PATH, label: 'Tree surgeon', href: `/${TREE_PATH}` }]
          : [],
      ),
  };
}

function page(
  city: BrandCity,
  { css, scriptPaths, renderLanding }: LandingBundle,
  version: WebsitePageVersion | undefined,
  offer: LiveOffer | null,
): string {
  const config = pageConfig(city, version, offer);
  const near = city.neighbourhoods.slice(0, 3).join(', ');
  const where = city.slug === 'derby' ? `${city.name}, ${city.county}` : city.name;
  const description =
    `Looking for a local handyman near you in ${city.name}? Trusted, vetted handymen for repairs, painting, ` +
    `gutters & home improvements across ${near} & all of ${where}. ${BRAND_FACTS.insuredShort}. Free fixed quote.`;
  const seoCity = content.getCity(city.slug);
  if (!seoCity) throw new Error(`no city page for ${city.slug}`);
  return `<!doctype html>
<html lang="en-GB">
${renderHead({
  title: `${landingTitle(city.slug)} | ${config.brandName}`,
  metaDescription: description,
  canonicalUrl: absUrl(city.slug),
  jsonLdBlocks: [localBusinessLd(seoCity), serviceLd('Handyman', city.name, description)],
  pageVersion: version ? websiteVersionToken('city', version) : '',
  style: css,
})}
<body>
    <div id="landing">${renderLanding(config)}</div>
    <div class="bg-slate-800 text-white/40 text-sm text-center px-4 pb-40 lg:pb-8 [&_a]:underline [&_button]:underline">
            <p><a href="/privacy">Privacy</a></p>
${analyticsFooter()}
    </div>
    <script type="application/json" id="landing-config">${jsonLd(config)}</script>
    <script src="${scriptPaths.landing}" defer></script>
</body>
</html>`;
}

/** The city pages by their path, and every file they load. */
/** `offer` is the one offer snapshot of the build, so the pages and the expiry manifest cannot disagree. */
export async function renderCityLandings(offer: LiveOffer | null): Promise<{
  pages: {
    path: string;
    html: string;
    priceFirst: string;
    /** The same two pages with no offer, written only when the build wrote an offer into the others. */
    noOffer?: { html: string; priceFirst: string };
  }[];
  files: Map<string, Uint8Array>;
}> {
  const built = await landingBundle();
  return {
    pages: BRAND_CITIES.map((city) => ({
      path: city.slug,
      html: page(city, built, undefined, offer),
      priceFirst: page(city, built, 'price-first', offer),
      ...(offer
        ? {
            noOffer: {
              html: page(city, built, undefined, null),
              priceFirst: page(city, built, 'price-first', null),
            },
          }
        : {}),
    })),
    files: built.files,
  };
}
