import { reportAndExit, startApi } from './production';

startApi().catch(reportAndExit);
