import { loadProductionConfig, reportAndExit } from '@handy-os/contracts';
import { ensureBusiness, openDatabase } from '@handy-os/db/production';
import { ensureProductionSenders, ensurePublicOrigin } from './production-senders';

async function main(): Promise<void> {
  const config = loadProductionConfig(process.env);
  const handle = openDatabase(config.databaseUrl);
  try {
    const outcome = await ensureBusiness(handle.db, {
      id: config.businessId,
      slug: config.businessSlug,
      tradingName: config.businessTradingName,
      isTest: config.staging ?? false,
    });
    await ensureProductionSenders(handle.db, config);
    if ((await ensurePublicOrigin(handle.db, config)) === 'set') console.log('app.public_origin set');
    console.log(outcome === 'created' ? 'business created' : 'business already present');
  } finally {
    await handle.close();
  }
}

main().catch(reportAndExit);
