/** R1: gas or asbestos words. The hold the model cannot unsay; the desk decides whether the work is alone or beside work we do. */
import { netLine, quoted } from '../types';
import type { NetContext } from './context';

export function regulatedNet(ctx: NetContext): void {
  if (ctx.belts.regulated && !ctx.portal)
    ctx.nets.push(
      netLine(
        'R1',
        `regulated words in the turn (${quoted(ctx.belts.regulated)}): held for Ben, the model cannot unsay it`,
      ),
    );
}
