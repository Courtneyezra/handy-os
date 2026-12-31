/** `pnpm staging:demo`: play one invented customer round the loop on staging. See docs/staging.md. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gatewayCredits } from '@handy-os/agents';
import { loadProductionConfig } from '@handy-os/contracts';
import { openDatabase } from '@handy-os/db/production';
import { liveDoors } from './doors';
import { payHostedPage } from './pay-page';
import { playDemoLoop, refusalFor, type DemoDoors } from './run';

/** The gateway counts dollars; counting each as 100 pence overstates £ spend, which errs on the safe side of the cap. */
const penceOfUsage = (usd: number) => Math.round(usd * 100);

export async function main(env: NodeJS.ProcessEnv = process.env): Promise<number> {
  // Refused before any key is read or any connection opened.
  const early = refusalFor(env);
  const refused = { spendNowPence: async () => 0, doors: {} as DemoDoors, env };
  if (early) {
    const report = await playDemoLoop(refused);
    console.log(report.reason);
    return 2;
  }
  const config = loadProductionConfig(env);
  const handle = openDatabase(config.databaseUrl);
  try {
    const clerkSecretKey = env.CLERK_SECRET_KEY?.trim();
    const handymanSubject = env.STAGING_CLERK_CONTRACTOR_SUBJECT?.trim();
    if (!clerkSecretKey || !handymanSubject) {
      console.log(
        'refused: CLERK_SECRET_KEY and STAGING_CLERK_CONTRACTOR_SUBJECT are needed to act as the demo handyman',
      );
      return 2;
    }
    const report = await playDemoLoop({
      env,
      doors: liveDoors({
        config,
        db: handle.db,
        handymanSubject,
        clerkSecretKey,
        stripeSecretKey: config.stripeSecretKey,
        payHostedPage,
      }),
      spendNowPence: async () =>
        penceOfUsage((await gatewayCredits({ apiKey: config.openRouterApiKey })).totalUsage),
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

if (import.meta.url === `file://${process.argv[1]}`) void main().then((code) => process.exit(code));
