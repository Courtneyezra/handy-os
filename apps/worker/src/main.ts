import { reportAndExit, startWorker } from './production';

startWorker().catch(reportAndExit);
