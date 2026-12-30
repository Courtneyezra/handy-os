/**
 * The ops console's routes (WP9, PRD section 6 requirements 26 to 28): each area in its own file,
 * mounted behind the same login middleware as the rest of /v1.
 */
import type { Hono } from 'hono';
import type { AppOptions } from '../app';
import { mountInsight } from './insight';
import { mountLadder } from './ladder';
import { mountMoneyActions } from './money';
import type { OpsEnv } from './serve';
import { mountKnowledge } from './knowledge';
import { mountOffers } from './offers';
import { mountGrowth } from './growth';
import { mountOutreach } from './outreach';
import { mountThreads } from './threads';

export function mountOpsConsole(app: Hono<OpsEnv>, options: AppOptions): void {
  const ctx = { app, options };
  mountMoneyActions(ctx);
  mountThreads(ctx);
  mountLadder(ctx);
  mountInsight(ctx);
  mountKnowledge(ctx);
  mountOffers(ctx);
  mountGrowth(ctx);
  mountOutreach(ctx);
}
