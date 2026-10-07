import { reportAndExit } from '@handy-os/contracts';
import { startApi } from './production';

startApi().catch(reportAndExit);
