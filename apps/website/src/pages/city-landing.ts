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
import { formEnquiryPath } from '@handy-os/contracts';
import { analyticsFooter } from '../analytics';
import { site } from '../config';
import { BRAND_CITIES, BRAND_FACTS, type BrandCity, landingTitle } from '../facts';
import { jsonLd } from '../html';
import type { LandingConfig } from '../landing/config';
import { theme } from '../landing/tailwind';
import { content } from '../seo/content';
import { renderHead } from '../seo/layout';
import { localBusinessLd, serviceLd } from '../seo/render';
import { isTradePublished } from '../seo/rollout';
import { absUrl } from '../seo/site-pages';
import { showcasePath } from './showcase';

const LANDING = fileURLToPath(new URL('../landing', import.meta.url));

interface Bundle {
  /** The pictures, the fonts and the script, by the path each is served at. */
  files: Map<string, Uint8Array>;
  css: string;
  scriptPath: string;
  render: (config: LandingConfig) => string;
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

async function makeBundle(): Promise<Bundle> {
  const sheet = join(LANDING, 'styles.css');
  const tailwind = tailwindcss({ content: [join(LANDING, '*.tsx'), fileURLToPath(import.meta.url)], theme });
  const { css } = await postcss([tailwind, autoprefixer]).process(readFileSync(sheet, 'utf8'), {
    from: sheet,
  });
  const [script, styles, server] = await Promise.all([
    build({
      ...OPTIONS,
      entryPoints: ['client.tsx'],
      entryNames: 'landing-[hash]',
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

  const module = { exports: {} as { renderLanding: Bundle['render'] } };
  compileFunction(output(server, '.js').text, ['require', 'module', 'exports'])(
    createRequire(import.meta.url),
    module,
    module.exports,
  );
  return {
    files,
    css: sheetFile.text,
    scriptPath: `/assets/${basename(output(script, '.js').path)}`,
    render: module.exports.renderLanding,
  };
}

let bundle: Promise<Bundle> | undefined;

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

function pageConfig(city: BrandCity): LandingConfig {
  const { brandName, businessId, phoneDisplay, phoneE164, whatsappDigits } = site();
  return {
    city: city.slug,
    cityName: city.name,
    brandName,
    phoneE164,
    phoneDisplay: phoneDisplay.replace(/^\+44 /, '0'),
    whatsappDigits,
    enquiryPath: formEnquiryPath(businessId),
    showcasePath: showcasePath(businessId),
    // This page is the city's own handyman page, so it does not link to a second one.
    services: content
      .listServices()
      .filter(({ slug }) => slug !== 'handyman' && isTradePublished(city.slug, slug))
      .sort((a, b) => place(a.slug) - place(b.slug))
      .map(({ slug, label }) => ({ slug, label })),
    year: new Date().getFullYear(),
  };
}

function page(city: BrandCity, { css, scriptPath, render }: Bundle): string {
  const config = pageConfig(city);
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
  style: css,
})}
<body>
    <div id="landing">${render(config)}</div>
    <div class="bg-slate-800 text-white/40 text-sm text-center px-4 pb-40 lg:pb-8 [&_a]:underline [&_button]:underline">
            <p><a href="/privacy">Privacy</a></p>
${analyticsFooter()}
    </div>
    <script type="application/json" id="landing-config">${jsonLd(config)}</script>
    <script src="${scriptPath}" defer></script>
</body>
</html>`;
}

/** The city pages by their path, and every file they load. */
export async function renderCityLandings(): Promise<{
  pages: { path: string; html: string }[];
  files: Map<string, Uint8Array>;
}> {
  bundle ??= makeBundle();
  const built = await bundle;
  return {
    pages: BRAND_CITIES.map((city) => ({ path: city.slug, html: page(city, built) })),
    files: built.files,
  };
}
