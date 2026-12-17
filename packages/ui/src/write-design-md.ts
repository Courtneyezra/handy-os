import { writeFileSync } from 'node:fs';
import { designMd } from './design-md';

writeFileSync(new URL('../../../DESIGN.md', import.meta.url), designMd());
