/**
 * Which model each role runs on, as configuration rather than code.
 *
 * Every role has a default (`./clients.ts`, TECHNICAL-DECISIONS.md decision 6; Gemini Flash for
 * photos and videos), and a deploy may name another with `HANDY_MODEL_<ROLE>`. A setting is taken
 * only when it names a model this product can both reach through the gateway (`GATEWAY_SLUGS`) and
 * price (`./cost.ts`), so a changed model never runs unpriced past the spend caps. Anything else is
 * ignored with a warning and the default stands: a typo must not stop the desk.
 *
 * Read once, when the module that names the role is loaded. No key is read here.
 */
import { GATEWAY_SLUGS } from './gateway';
import { priceForModel } from './cost';

/** The roles a deploy may set a model for, each with its variable. */
export const MODEL_SETTINGS = {
  router: 'HANDY_MODEL_ROUTER',
  specialist: 'HANDY_MODEL_SPECIALIST',
  composer: 'HANDY_MODEL_COMPOSER',
  lead: 'HANDY_MODEL_LEAD',
  quote: 'HANDY_MODEL_QUOTE',
  media: 'HANDY_MODEL_MEDIA',
} as const;
export type ModelSettingRole = keyof typeof MODEL_SETTINGS;

type EnvLike = Record<string, string | undefined>;

/** Whether `model` may serve `role`: reachable and priced, and for media one that reads photos and video. */
export function modelServes(role: ModelSettingRole, model: string): boolean {
  if (!(model in GATEWAY_SLUGS) || !priceForModel(model)) return false;
  return role === 'media' ? /^gemini-/.test(model) : true;
}

/** The model `role` runs on: the deploy's setting where it is one the product can serve, else `fallback`. */
export function modelSetting(role: ModelSettingRole, fallback: string, env: EnvLike = process.env): string {
  const name = MODEL_SETTINGS[role];
  const set = env[name]?.trim();
  if (!set) return fallback;
  if (modelServes(role, set)) return set;
  console.warn(`[models] ${name} names a model this product cannot reach or price; ${fallback} runs instead`);
  return fallback;
}
