import { reportAndExit } from '@handy-os/contracts';
import { startWorker } from './production';

startWorker().catch(reportAndExit);
