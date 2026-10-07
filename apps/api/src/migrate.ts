import { loadProductionConfig, reportAndExit } from '@handy-os/contracts';
import { runMigrations } from '@handy-os/db/production';

runMigrations(loadProductionConfig(process.env).databaseUrl).catch(reportAndExit);
