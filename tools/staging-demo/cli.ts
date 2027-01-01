/** `pnpm staging:demo`: play one invented customer round the loop on staging. See docs/staging.md. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { databaseHost, isUuid, PRODUCTION_HOST_MARKER_MIN } from '@handy-os/contracts';
import { openDatabase } from '@handy-os/db/production';
import { DemoBudgetRefusal, demoSpendMeter } from './budget';
import { liveDoors } from './doors';
import { payHostedPage } from './pay-page';
import { demoEnabled, playDemoLoop, refusalFor } from './run';

export async function main(env: NodeJS.ProcessEnv = process.env, cron = false): Promise<number> {
  if (cron && !demoEnabled(env)) {
    console.log('staging demo skipped: STAGING_DEMO_LOOP is not "on"');
    return 0;
  }
  const early = refusalFor(env);
  if (early) {
    console.error(early);
    return 2;
  }
  const {
    DATABASE_URL: databaseUrl = '',
    HANDY_PRODUCTION_HOST_MARKER: marker = '',
    HANDY_STAGING_DATABASE_HOST: stagingHost,
    HANDY_BUSINESS_ID: businessId = '',
    SITE_ADDRESS: siteAddress = '',
    STAGING_DEMO_WEB_HOST: webHost,
    OPENROUTER_API_KEY: modelKey = '',
    STAGING_DEMO_API_MODEL_KEY: apiModelKey,
    CLERK_SECRET_KEY: clerkSecretKey = '',
    STAGING_CLERK_CONTRACTOR_SUBJECT: handymanSubject = '',
    STRIPE_SECRET_KEY: stripeSecretKey = '',
  } = env;
  const host = databaseHost(databaseUrl);
  if (
    !/^postgres(?:ql)?:\/\//.test(databaseUrl) ||
    !host ||
    host !== stagingHost ||
    marker.length < PRODUCTION_HOST_MARKER_MIN ||
    host.includes(marker)
  ) {
    console.error('refused: the database must match the staging host and not the production marker');
    return 2;
  }
  if (!isUuid(businessId) || !/^[a-z0-9-]+\.up\.railway\.app$/.test(siteAddress) || siteAddress !== webHost) {
    console.error('refused: HANDY_BUSINESS_ID and SITE_ADDRESS must name the staging business and web host');
    return 2;
  }
  if (clerkSecretKey && !clerkSecretKey.startsWith('sk_test_')) {
    console.error('refused: CLERK_SECRET_KEY must be a Clerk development key');
    return 2;
  }
  if (!modelKey || modelKey !== apiModelKey) {
    console.error('refused: staging API and worker must use the same capped OpenRouter key');
    return 2;
  }

  const handle = openDatabase(databaseUrl);
  try {
    const report = await playDemoLoop({
      env,
      doors: liveDoors({
        businessId,
        webBaseUrl: `https://${siteAddress}`,
        db: handle.db,
        handymanSubject,
        clerkSecretKey,
        stripeSecretKey: stripeSecretKey.trim(),
        payHostedPage,
      }),
      spendNowPence: demoSpendMeter(modelKey),
    });
    const dir = env.STAGING_DEMO_REPORT_DIR?.trim() || join(tmpdir(), 'staging-demo');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${report.name.replaceAll(' ', '-')}.json`), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    return report.status === 'completed' ? 0 : report.status === 'stopped' ? 1 : 3;
  } finally {
    await handle.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main(process.env, process.argv.includes('--cron')).then(
    (code) => (process.exitCode = code),
    (error: unknown) => {
      console.error(error instanceof DemoBudgetRefusal ? `refused: ${error.message}` : 'staging demo failed');
      process.exitCode = error instanceof DemoBudgetRefusal ? 3 : 1;
    },
  );
}
