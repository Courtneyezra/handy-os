import { loadProductionConfig } from '@handy-os/contracts';
import { ensureBusiness, openDatabase } from '@handy-os/db/production';
import { ensureProductionSenders } from './production-senders';
import { publicMessage } from './public-error';

async function main(): Promise<void> {
  const config = loadProductionConfig(process.env);
  const handle = openDatabase(config.databaseUrl);
  try {
    const outcome = await ensureBusiness(handle.db, {
      id: config.businessId,
      slug: config.businessSlug,
      tradingName: config.businessTradingName,
    });
    await ensureProductionSenders(handle.db, config);
    console.log(outcome === 'created' ? 'business created' : 'business already present');
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(publicMessage(error));
  process.exit(1);
});
