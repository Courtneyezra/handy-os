import { guardHost } from './host-guard';

const reason = guardHost();
if (reason) {
  console.error(reason);
  process.exit(1);
}
