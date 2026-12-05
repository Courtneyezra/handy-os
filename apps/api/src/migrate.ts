import { loadProductionConfig, reportAndExit } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import { openDatabase, runMigrations } from '@handy-os/db/production';
import { backfillQuotedStages } from '@handy-os/quoting';
import { backfillBookingStarts } from '@handy-os/scheduling';

async function migrate() {
  const { databaseUrl } = loadProductionConfig(process.env);
  await runMigrations(databaseUrl);
  const handle = openDatabase(databaseUrl);
  try {
    const businesses = await handle.db.select({ businessId: schema.businesses.id }).from(schema.businesses);
    for (const business of businesses) await withBusiness(handle.db, business, backfillBookingStarts);
    for (const business of businesses) await withBusiness(handle.db, business, backfillQuotedStages);
  } finally {
    await handle.close();
  }
}

migrate().catch(reportAndExit);
