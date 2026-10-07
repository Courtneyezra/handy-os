import { loadProductionConfig } from '@handy-os/contracts';
import { runMigrations } from '@handy-os/db/production';
import { publicMessage } from './public-error';

const config = loadProductionConfig(process.env);
runMigrations(config.databaseUrl).catch((error: unknown) => {
  console.error(publicMessage(error));
  process.exit(1);
});
